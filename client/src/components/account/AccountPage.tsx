import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  Check,
  KeyRound,
  LogOut,
  Monitor,
  MonitorSmartphone,
  Moon,
  Palette,
  RefreshCw,
  ShieldCheck,
  SlidersHorizontal,
  Smartphone,
  Sun,
  Terminal,
  Trash2,
  User as UserIcon,
} from 'lucide-react';
import { ApiError, defaultApiClient } from '../../api/client';
import type { SSOStatus, User, UserPreferences, UserSessionSummary } from '../../types/auth';
import { formatRelativeTime } from '../../ui/presets';
import { buildAccountUrl, navigate, type AccountSection } from '../../ui/router';
import { useTheme } from '../../ui/themes';
import { parseUserAgent, type DeviceKind } from '../../ui/userAgent';
import { Avatar } from '../ui/Primitives';

const NAV_ITEMS: Array<{
  id: AccountSection;
  label: string;
  description: string;
  icon: typeof UserIcon;
}> = [
  {
    id: 'profile',
    label: 'Profile',
    description: 'Name & identity',
    icon: UserIcon,
  },
  {
    id: 'security',
    label: 'Security',
    description: 'Change password',
    icon: KeyRound,
  },
  {
    id: 'sessions',
    label: 'Active Sessions',
    description: 'Signed-in devices',
    icon: MonitorSmartphone,
  },
  {
    id: 'preferences',
    label: 'Preferences',
    description: 'Theme, alerts & cache',
    icon: SlidersHorizontal,
  },
];

function formatDateTime(iso: string): string {
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return iso;
  return dt.toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function DeviceIcon({ kind }: { kind: DeviceKind }) {
  if (kind === 'mobile') return <Smartphone className="h-4 w-4 text-text-secondary shrink-0" />;
  if (kind === 'cli') return <Terminal className="h-4 w-4 text-text-secondary shrink-0" />;
  return <Monitor className="h-4 w-4 text-text-secondary shrink-0" />;
}

export function AccountPage({
  section,
  user,
  preferences,
  sso,
  localLoginEnabled,
  appVersion,
  onUserUpdated,
  onPreferencesUpdated,
  onSignOutAndWipe,
}: {
  section: AccountSection;
  user: User;
  preferences: UserPreferences | null;
  sso: SSOStatus;
  localLoginEnabled: boolean;
  appVersion: string;
  onUserUpdated: (user: User) => void;
  onPreferencesUpdated: (prefs: UserPreferences) => void;
  onSignOutAndWipe: () => Promise<void>;
}) {
  return (
    <div className="min-h-[calc(100vh-52px)] bg-bg-projects px-4 sm:px-8 py-8">
      <div className="max-w-5xl mx-auto space-y-6">
        <div>
          <h1 className="text-2xl font-bold text-text-projects">Account Settings</h1>
          <p className="mt-1 text-xs text-text-projects-muted">
            Manage your display name, password, active devices, theme, notification preferences, and
            local offline cache.
          </p>
        </div>

        <div className="flex flex-col md:flex-row gap-6 items-start">
          {/* Left section navigation */}
          <nav
            aria-label="Account sections"
            className="w-full md:w-56 shrink-0 bg-surface-modal border border-border-light shadow-block-md"
          >
            <div className="grid grid-cols-2 md:grid-cols-1">
              {NAV_ITEMS.map((item) => {
                const Icon = item.icon;
                const active = section === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => navigate(buildAccountUrl(item.id))}
                    className={`w-full flex items-center gap-2.5 md:gap-3 px-3.5 md:px-4 py-3 text-left transition-colors cursor-pointer border-l-3 border-b border-border-light odd:border-r md:odd:border-r-0 [&:nth-last-child(-n+2)]:border-b-0 md:[&:nth-last-child(-n+2)]:border-b md:last:border-b-0 ${
                      active
                        ? 'bg-surface-subtle border-l-brand-primary text-text-primary'
                        : 'bg-surface-modal border-l-transparent text-text-secondary hover:bg-surface-hover hover:text-text-primary'
                    }`}
                  >
                    <Icon
                      className={`h-4 w-4 shrink-0 ${
                        active ? 'text-brand-primary' : 'text-text-muted'
                      }`}
                    />
                    <div className="min-w-0">
                      <p className="text-xs font-semibold truncate">{item.label}</p>
                      <p className="text-[11px] text-text-muted truncate hidden md:block">
                        {item.description}
                      </p>
                    </div>
                  </button>
                );
              })}
            </div>
            <div className="border-t border-border-light bg-surface-subtle px-4 py-2.5 flex items-center justify-between gap-2">
              <span className="text-[11px] font-medium text-text-muted">Version</span>
              <span
                data-testid="app-version"
                className="font-mono text-[11px] font-semibold text-text-primary"
                title={`Donezo Kanban ${appVersion}`}
              >
                {appVersion}
              </span>
            </div>
          </nav>

          {/* Active section panel */}
          <div className="flex-1 min-w-0 w-full space-y-6">
            {section === 'profile' && (
              <ProfileSection user={user} onUserUpdated={onUserUpdated} />
            )}
            {section === 'security' && (
              <SecuritySection
                user={user}
                sso={sso}
                localLoginEnabled={localLoginEnabled}
                onUserUpdated={onUserUpdated}
              />
            )}
            {section === 'sessions' && <SessionsSection />}
            {section === 'preferences' && (
              <PreferencesSection
                preferences={preferences}
                onPreferencesUpdated={onPreferencesUpdated}
                onSignOutAndWipe={onSignOutAndWipe}
              />
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function ProfileSection({
  user,
  onUserUpdated,
}: {
  user: User;
  onUserUpdated: (user: User) => void;
}) {
  const [name, setName] = useState(user.name);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState(false);

  useEffect(() => {
    setName(user.name);
  }, [user.name]);

  const trimmedName = name.trim();
  const isDirty = trimmedName !== user.name;

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!trimmedName) {
      setError('Display name cannot be empty.');
      return;
    }
    setSaving(true);
    setError(null);
    setSavedNotice(false);
    try {
      const { user: updated } = await defaultApiClient.updateMe({ name: trimmedName });
      onUserUpdated(updated);
      setName(updated.name);
      setSavedNotice(true);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to update display name.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="bg-surface-modal text-text-primary border border-border-light shadow-block-md">
      <div className="px-5 py-4 border-b border-border-light flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-[15px] font-semibold text-text-primary">Profile</h2>
          <p className="text-xs text-text-secondary">
            How teammates see you on cards, comments, and board member lists.
          </p>
        </div>
        <div className="flex items-center gap-2">
          {user.ssoLinked && (
            <span className="h-6 inline-flex items-center bg-teal-50 border border-teal-300 px-2.5 text-[11px] font-semibold text-teal-900">
              SSO Linked
            </span>
          )}
          {user.isAdmin && (
            <span className="h-6 inline-flex items-center bg-violet-100 border border-violet-300 px-2.5 text-[11px] font-semibold text-violet-900">
              Instance Admin
            </span>
          )}
        </div>
      </div>

      <div className="p-5 space-y-5">
        <div className="flex items-center gap-3.5 bg-surface-subtle border border-border-light p-3.5 shadow-block-xs">
          <Avatar name={user.name} seed={user.id} size="lg" />
          <div className="min-w-0">
            <p className="text-sm font-semibold text-text-primary truncate">{user.name}</p>
            <p className="text-xs text-text-secondary truncate">{user.email}</p>
            <p className="mt-0.5 text-[11px] text-text-muted">
              Account created {formatDateTime(user.createdAt)}
            </p>
          </div>
        </div>

        {error && (
          <div className="border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-700">
            {error}
          </div>
        )}

        {savedNotice && (
          <div className="border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs text-emerald-800 flex items-center gap-2">
            <Check className="h-3.5 w-3.5 shrink-0" />
            Display name updated.
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="block text-xs font-medium text-text-secondary mb-1">
              Email address
            </label>
            <div className="h-9 flex items-center justify-between border border-border-light bg-surface-subtle px-3 text-xs text-text-primary">
              <span className="truncate">{user.email}</span>
              <span className="text-[11px] font-medium text-text-muted ml-2 shrink-0">
                Read-only
              </span>
            </div>
          </div>

          <div>
            <label
              htmlFor="account-display-name"
              className="block text-xs font-medium text-text-secondary mb-1"
            >
              Display name
            </label>
            <input
              id="account-display-name"
              type="text"
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                if (savedNotice) setSavedNotice(false);
              }}
              maxLength={120}
              required
              className="w-full h-9 border border-border-light bg-surface-modal px-3 text-xs text-text-primary focus:border-brand-action focus:outline-none focus:ring-2 focus:ring-brand-action/20 shadow-block-xs"
            />
            <p className="mt-1 text-[11px] text-text-muted">1 to 120 characters.</p>
          </div>

          <div className="flex items-center justify-end pt-1">
            <button
              type="submit"
              disabled={saving || !isDirty || !trimmedName}
              className="h-9 inline-flex items-center justify-center bg-brand-primary border border-brand-primary-hover px-4 text-xs font-medium text-white hover:bg-brand-primary-hover disabled:opacity-50 cursor-pointer shadow-block-xs"
            >
              {saving ? 'Saving...' : 'Save display name'}
            </button>
          </div>
        </form>
      </div>
    </section>
  );
}

function SecuritySection({
  user,
  sso,
  localLoginEnabled,
  onUserUpdated,
}: {
  user: User;
  sso: SSOStatus;
  localLoginEnabled: boolean;
  onUserUpdated: (user: User) => void;
}) {
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  const ssoLabel = sso.displayName?.trim() || 'your SSO provider';
  const canManageLocalPassword = user.hasPassword && localLoginEnabled;

  if (!canManageLocalPassword) {
    return (
      <section className="bg-surface-modal text-text-primary border border-border-light shadow-block-md">
        <div className="px-5 py-4 border-b border-border-light flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-[15px] font-semibold text-text-primary">Security &amp; Sign-In</h2>
            <p className="text-xs text-text-secondary">
              Authentication credentials for this account are managed externally via Single Sign-On.
            </p>
          </div>
          <span className="h-6 inline-flex items-center bg-teal-50 border border-teal-300 px-2.5 text-[11px] font-semibold text-teal-900">
            Managed by {ssoLabel}
          </span>
        </div>

        <div className="p-5 space-y-4">
          <div className="border border-teal-200 bg-teal-50/70 px-3.5 py-3 text-xs text-teal-900 flex items-start gap-2.5">
            <ShieldCheck className="h-4 w-4 text-teal-700 shrink-0 mt-0.5" />
            <p className="leading-relaxed">
              {!user.hasPassword
                ? `This account has no local Donezo password. Update your password or multi-factor authentication directly in ${ssoLabel}.`
                : `Local password sign-in is disabled by your instance administrator. Sign in and manage credentials through ${ssoLabel}.`}{' '}
              You can still inspect and revoke your active Donezo device sessions under{' '}
              <strong>Active Sessions</strong>.
            </p>
          </div>
        </div>
      </section>
    );
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setSuccessMessage(null);

    if (newPassword.length < 12) {
      setError('New password must be at least 12 characters.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setError('New password and confirmation do not match.');
      return;
    }
    if (currentPassword === newPassword) {
      setError('New password must differ from your current password.');
      return;
    }

    setSubmitting(true);
    try {
      const res = await defaultApiClient.changeMyPassword({
        currentPassword,
        newPassword,
      });
      onUserUpdated(res.user);
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      if (res.revokedOtherSessions > 0) {
        setSuccessMessage(
          `Password updated. Your current session was rotated and ${res.revokedOtherSessions} other ${
            res.revokedOtherSessions === 1 ? 'device was' : 'devices were'
          } signed out immediately.`,
        );
      } else {
        setSuccessMessage('Password updated and current session token rotated.');
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to change password.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <section className="bg-surface-modal text-text-primary border border-border-light shadow-block-md">
      <div className="px-5 py-4 border-b border-border-light flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-[15px] font-semibold text-text-primary">Security &amp; Password</h2>
          <p className="text-xs text-text-secondary">
            Update your password using Argon2id hashing and rotate your session credentials.
          </p>
        </div>
        <span className="h-6 inline-flex items-center bg-surface-subtle border border-border-light px-2 text-[11px] font-medium text-text-secondary">
          Last changed {formatRelativeTime(user.passwordChangedAt)}
        </span>
      </div>

      <div className="p-5 space-y-4">
        <div className="border border-teal-200 bg-teal-50/70 px-3.5 py-2.5 text-xs text-teal-900 flex items-start gap-2.5">
          <ShieldCheck className="h-4 w-4 text-teal-700 shrink-0 mt-0.5" />
          <p className="leading-relaxed">
            Changing your password keeps this browser signed in by rotating your current session
            token in place, while immediately signing out all other active devices.
          </p>
        </div>

        {error && (
          <div className="border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-700">
            {error}
          </div>
        )}

        {successMessage && (
          <div className="border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs text-emerald-800 flex items-center gap-2">
            <Check className="h-3.5 w-3.5 shrink-0" />
            <span>{successMessage}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label
              htmlFor="account-current-pw"
              className="block text-xs font-medium text-text-secondary mb-1"
            >
              Current password
            </label>
            <input
              id="account-current-pw"
              type="password"
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
              autoComplete="current-password"
              required
              className="w-full h-9 border border-border-light bg-surface-modal px-3 text-xs text-text-primary focus:border-brand-action focus:outline-none focus:ring-2 focus:ring-brand-action/20 shadow-block-xs"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label
                htmlFor="account-new-pw"
                className="block text-xs font-medium text-text-secondary mb-1"
              >
                New password
              </label>
              <input
                id="account-new-pw"
                type="password"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                autoComplete="new-password"
                minLength={12}
                required
                className="w-full h-9 border border-border-light bg-surface-modal px-3 text-xs text-text-primary focus:border-brand-action focus:outline-none focus:ring-2 focus:ring-brand-action/20 shadow-block-xs"
              />
              <p className="mt-1 text-[11px] text-text-muted">Minimum 12 characters.</p>
            </div>

            <div>
              <label
                htmlFor="account-confirm-pw"
                className="block text-xs font-medium text-text-secondary mb-1"
              >
                Confirm new password
              </label>
              <input
                id="account-confirm-pw"
                type="password"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                autoComplete="new-password"
                minLength={12}
                required
                className="w-full h-9 border border-border-light bg-surface-modal px-3 text-xs text-text-primary focus:border-brand-action focus:outline-none focus:ring-2 focus:ring-brand-action/20 shadow-block-xs"
              />
            </div>
          </div>

          <div className="flex items-center justify-between gap-3 pt-1">
            <span className="text-[11px] text-text-muted">
              Password timestamp: {formatDateTime(user.passwordChangedAt)}
            </span>
            <button
              type="submit"
              disabled={submitting || !currentPassword || !newPassword || !confirmPassword}
              className="h-9 inline-flex items-center justify-center bg-brand-primary border border-brand-primary-hover px-4 text-xs font-medium text-white hover:bg-brand-primary-hover disabled:opacity-50 cursor-pointer shrink-0 shadow-block-xs"
            >
              {submitting ? 'Updating password...' : 'Update password'}
            </button>
          </div>
        </form>
      </div>
    </section>
  );
}

function SessionsSection() {
  const [sessions, setSessions] = useState<UserSessionSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busySessionId, setBusySessionId] = useState<string | null>(null);
  const [revokingOthers, setRevokingOthers] = useState(false);

  const loadSessions = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const { sessions: list } = await defaultApiClient.listMySessions();
      setSessions(list);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load active sessions.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadSessions();
  }, [loadSessions]);

  const otherSessionsCount = sessions.filter((s) => !s.isCurrent).length;

  async function handleRevokeOne(session: UserSessionSummary) {
    setError(null);
    setNotice(null);
    setBusySessionId(session.id);
    try {
      await defaultApiClient.revokeMySession(session.id);
      setSessions((prev) => prev.filter((s) => s.id !== session.id));
      setNotice('Session revoked and disconnected.');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to revoke session.');
    } finally {
      setBusySessionId(null);
    }
  }

  async function handleRevokeOthers() {
    setError(null);
    setNotice(null);
    setRevokingOthers(true);
    try {
      const { revokedCount } = await defaultApiClient.revokeOtherSessions();
      setSessions((prev) => prev.filter((s) => s.isCurrent));
      setNotice(
        revokedCount > 0
          ? `Signed out ${revokedCount} other ${revokedCount === 1 ? 'session' : 'sessions'}.`
          : 'No other active sessions to sign out.',
      );
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to revoke other sessions.');
    } finally {
      setRevokingOthers(false);
    }
  }

  return (
    <section className="bg-surface-modal text-text-primary border border-border-light shadow-block-md overflow-hidden">
      <div className="px-5 py-4 border-b border-border-light flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <h2 className="text-[15px] font-semibold text-text-primary">Active Sessions</h2>
            <span className="h-6 inline-flex items-center bg-surface-subtle border border-border-light px-2 text-[11px] font-medium text-text-secondary">
              {sessions.length} active
            </span>
          </div>
          <p className="mt-0.5 text-xs text-text-secondary">
            Devices currently signed into your account. Revoking a session evicts its live WebSocket
            immediately.
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => void loadSessions()}
            disabled={loading}
            className="h-8 inline-flex items-center justify-center gap-1.5 border border-border-light bg-surface-subtle px-3 text-xs font-medium text-text-secondary hover:bg-surface-hover hover:text-text-primary disabled:opacity-50 cursor-pointer shadow-block-xs"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
          <button
            type="button"
            onClick={() => void handleRevokeOthers()}
            disabled={revokingOthers || otherSessionsCount === 0}
            className="h-8 inline-flex items-center justify-center gap-1.5 border border-red-300 bg-surface-modal px-3 text-xs font-medium text-status-danger hover:bg-red-50 disabled:opacity-50 cursor-pointer shadow-block-xs"
          >
            <LogOut className="h-3.5 w-3.5" />
            {revokingOthers ? 'Signing out...' : 'Sign out all other devices'}
          </button>
        </div>
      </div>

      {error && (
        <div className="mx-5 mt-4 border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-700">
          {error}
        </div>
      )}

      {notice && (
        <div className="mx-5 mt-4 border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs text-emerald-800 flex items-center gap-2">
          <Check className="h-3.5 w-3.5 shrink-0" />
          <span>{notice}</span>
        </div>
      )}

      {loading ? (
        <div className="p-6 text-xs text-text-secondary">Loading active sessions...</div>
      ) : sessions.length === 0 ? (
        <div className="p-6 text-xs text-text-secondary">No active sessions found.</div>
      ) : (
        <div className="divide-y divide-border-light mt-2">
          {sessions.map((session) => {
            const parsed = parseUserAgent(session.userAgent);
            const busy = busySessionId === session.id;
            return (
              <div
                key={session.id}
                className="px-5 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
              >
                <div className="flex items-start gap-3 min-w-0">
                  <div className="h-9 w-9 bg-surface-subtle border border-border-light flex items-center justify-center shrink-0 mt-0.5">
                    <DeviceIcon kind={parsed.kind} />
                  </div>
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <p
                        className="text-xs font-semibold text-text-primary truncate"
                        title={session.userAgent ?? undefined}
                      >
                        {parsed.summary}
                      </p>
                      {session.isCurrent && (
                        <span className="h-5 inline-flex items-center bg-emerald-100 border border-emerald-300 px-2 text-[10px] font-semibold text-emerald-900">
                          Current session
                        </span>
                      )}
                    </div>
                    <p className="mt-1 text-[11px] text-text-secondary">
                      Last active {formatRelativeTime(session.lastSeenAt)} · Signed in{' '}
                      {formatDateTime(session.createdAt)}
                    </p>
                    <p className="mt-0.5 text-[11px] text-text-muted">
                      Expires {formatDateTime(session.expiresAt)}
                    </p>
                  </div>
                </div>

                <div className="flex items-center justify-end shrink-0">
                  {session.isCurrent ? (
                    <span className="text-[11px] font-medium text-text-muted px-2">
                      Active on this device
                    </span>
                  ) : (
                    <button
                      type="button"
                      disabled={busy || revokingOthers}
                      onClick={() => void handleRevokeOne(session)}
                      className="h-8 inline-flex items-center justify-center gap-1.5 border border-red-200 bg-surface-modal px-3 text-xs font-medium text-status-danger hover:bg-red-50 disabled:opacity-50 cursor-pointer shadow-block-xs"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      {busy ? 'Revoking...' : 'Revoke'}
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

function PreferencesSection({
  preferences,
  onPreferencesUpdated,
  onSignOutAndWipe,
}: {
  preferences: UserPreferences | null;
  onPreferencesUpdated: (prefs: UserPreferences) => void;
  onSignOutAndWipe: () => Promise<void>;
}) {
  const { themeId, theme, setTheme, themes } = useTheme();
  const [subscribeOwn, setSubscribeOwn] = useState(preferences?.subscribeToOwnCards ?? true);
  const [subscribeCommenting, setSubscribeCommenting] = useState(
    preferences?.subscribeWhenCommenting ?? true,
  );
  const [locale, setLocale] = useState(preferences?.locale ?? 'en');
  const [saving, setSaving] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState(false);

  useEffect(() => {
    if (preferences) {
      setSubscribeOwn(preferences.subscribeToOwnCards);
      setSubscribeCommenting(preferences.subscribeWhenCommenting);
      setLocale(preferences.locale || 'en');
    }
  }, [preferences]);

  async function handleSave() {
    setSaving(true);
    setError(null);
    setSavedNotice(false);
    try {
      const { preferences: updated } = await defaultApiClient.updateMyPreferences({
        subscribeToOwnCards: subscribeOwn,
        subscribeWhenCommenting: subscribeCommenting,
        locale,
      });
      onPreferencesUpdated(updated);
      setSavedNotice(true);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to save preferences.');
    } finally {
      setSaving(false);
    }
  }

  async function handleSignOut() {
    setSigningOut(true);
    try {
      await onSignOutAndWipe();
    } finally {
      setSigningOut(false);
    }
  }

  return (
    <div className="space-y-6">
      <section className="bg-surface-modal text-text-primary border border-border-light shadow-block-md">
        <div className="px-5 py-4 border-b border-border-light flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <Palette className="h-4 w-4 text-brand-primary shrink-0" />
            <div>
              <h2 className="text-[15px] font-semibold text-text-primary">Appearance &amp; Theme</h2>
              <p className="text-xs text-text-secondary">
                Choose a workspace palette. Saved locally in this browser and applied instantly.
              </p>
            </div>
          </div>
          <span className="h-6 inline-flex items-center bg-surface-subtle border border-border-light px-2.5 text-[11px] font-semibold text-text-primary">
            {theme.name}
          </span>
        </div>

        <div className="p-5 space-y-5">
          {(['light', 'dark'] as const).map((groupMode) => {
            const groupThemes = themes.filter((t) => t.mode === groupMode);
            return (
              <div key={groupMode} className="space-y-2.5">
                <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-text-muted">
                  {groupMode === 'dark' ? (
                    <Moon className="h-3.5 w-3.5" />
                  ) : (
                    <Sun className="h-3.5 w-3.5" />
                  )}
                  <span>
                    {groupMode === 'dark' ? 'Dark Mode (2)' : 'Light & Professional (4)'}
                  </span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {groupThemes.map((t) => {
                    const active = t.id === themeId;
                    return (
                      <button
                        key={t.id}
                        type="button"
                        onClick={() => setTheme(t.id)}
                        aria-pressed={active}
                        className={`text-left border p-3 transition-all cursor-pointer shadow-block-xs ${
                          active
                            ? 'border-brand-primary bg-surface-subtle ring-1 ring-brand-primary'
                            : 'border-border-light bg-surface-modal hover:border-brand-primary/60 hover:bg-surface-hover'
                        }`}
                      >
                        {/* Mini Blocky Kanban Workspace Preview */}
                        <div
                          className="h-14 border border-border-light overflow-hidden flex flex-col mb-2.5"
                          aria-hidden="true"
                        >
                          <div
                            className="h-3.5 px-2 flex items-center justify-between"
                            style={{ backgroundColor: t.preview.topbar }}
                          >
                            <span
                              className="h-1.5 w-6"
                              style={{ backgroundColor: t.preview.accent }}
                            />
                            <span className="flex items-center gap-1">
                              <span className="h-1.5 w-1.5 bg-white/50" />
                              <span className="h-1.5 w-1.5 bg-white/50" />
                            </span>
                          </div>
                          <div
                            className="flex-1 p-1.5 grid grid-cols-3 gap-1.5"
                            style={{ backgroundColor: t.preview.canvas }}
                          >
                            <div
                              className="border border-black/15 p-1 space-y-1"
                              style={{ backgroundColor: t.preview.surface }}
                            >
                              <div
                                className="h-1.5 w-3/4"
                                style={{ backgroundColor: t.preview.accent }}
                              />
                              <div className="h-1 w-full bg-slate-400/40" />
                            </div>
                            <div
                              className="border border-black/15 p-1 space-y-1"
                              style={{ backgroundColor: t.preview.surface }}
                            >
                              <div className="h-1.5 w-2/3 bg-slate-400/50" />
                              <div className="h-1 w-4/5 bg-slate-400/35" />
                            </div>
                            <div
                              className="border border-black/15 p-1 space-y-1"
                              style={{ backgroundColor: t.preview.surface }}
                            >
                              <div className="h-1.5 w-1/2 bg-slate-400/45" />
                            </div>
                          </div>
                        </div>

                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-semibold text-text-primary">{t.name}</span>
                          {active && (
                            <span className="h-5 inline-flex items-center gap-1 bg-brand-primary px-1.5 text-[10px] font-semibold text-white">
                              <Check className="h-3 w-3" /> Active
                            </span>
                          )}
                        </div>
                        <p className="mt-1 text-[11px] leading-snug text-text-secondary">
                          {t.tagline}
                        </p>
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      </section>

      <section className="bg-surface-modal text-text-primary border border-border-light shadow-block-md">
        <div className="px-5 py-4 border-b border-border-light">
          <h2 className="text-[15px] font-semibold text-text-primary">Notification Preferences</h2>
          <p className="text-xs text-text-secondary">
            Control automatic card subscriptions and interface locale.
          </p>
        </div>

        <div className="p-5 space-y-4">
          {error && (
            <div className="border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-700">
              {error}
            </div>
          )}

          {savedNotice && (
            <div className="border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs text-emerald-800 flex items-center gap-2">
              <Check className="h-3.5 w-3.5 shrink-0" />
              Preferences saved.
            </div>
          )}

          <div className="divide-y divide-border-light border-y border-border-light">
            <label className="flex items-center justify-between gap-4 py-3 cursor-pointer">
              <div>
                <p className="text-sm font-medium text-text-primary">Subscribe to own cards</p>
                <p className="text-xs text-text-secondary">
                  Receive updates when teammates modify or comment on cards you created.
                </p>
              </div>
              <input
                type="checkbox"
                checked={subscribeOwn}
                onChange={(e) => {
                  setSubscribeOwn(e.target.checked);
                  if (savedNotice) setSavedNotice(false);
                }}
                className="h-4 w-4 accent-brand-primary cursor-pointer"
              />
            </label>

            <label className="flex items-center justify-between gap-4 py-3 cursor-pointer">
              <div>
                <p className="text-sm font-medium text-text-primary">Subscribe when commenting</p>
                <p className="text-xs text-text-secondary">
                  Automatically follow cards after posting a comment.
                </p>
              </div>
              <input
                type="checkbox"
                checked={subscribeCommenting}
                onChange={(e) => {
                  setSubscribeCommenting(e.target.checked);
                  if (savedNotice) setSavedNotice(false);
                }}
                className="h-4 w-4 accent-brand-primary cursor-pointer"
              />
            </label>

            <div className="flex items-center justify-between gap-4 py-3">
              <label htmlFor="pref-locale" className="text-sm font-medium text-text-primary">
                Language / Locale
              </label>
              <select
                id="pref-locale"
                value={locale}
                onChange={(e) => {
                  setLocale(e.target.value);
                  if (savedNotice) setSavedNotice(false);
                }}
                className="h-9 border border-border-light bg-surface-modal px-3 text-xs text-text-primary focus:border-brand-action focus:outline-none shadow-block-xs"
              >
                <option value="en">English (en)</option>
                <option value="id">Bahasa Indonesia (id)</option>
                <option value="de">Deutsch (de)</option>
                <option value="fr">Français (fr)</option>
                <option value="ja">日本語 (ja)</option>
              </select>
            </div>
          </div>

          <div className="flex items-center justify-end pt-1">
            <button
              type="button"
              disabled={saving}
              onClick={() => void handleSave()}
              className="h-9 inline-flex items-center justify-center bg-brand-primary border border-brand-primary-hover px-4 text-xs font-medium text-white hover:bg-brand-primary-hover disabled:opacity-60 cursor-pointer shadow-block-xs"
            >
              {saving ? 'Saving...' : 'Save preferences'}
            </button>
          </div>
        </div>
      </section>

      <section className="bg-surface-modal text-text-primary border border-red-200 shadow-block-md">
        <div className="px-5 py-4 border-b border-red-200 bg-red-50/60">
          <h2 className="text-[15px] font-semibold text-red-900">Session &amp; Local Cache</h2>
          <p className="text-xs text-red-800/90">
            Offline cache is stored per-user in IndexedDB (<code>kanban_sync_...</code>). Signing
            out revokes this session and wipes local offline data from this browser.
          </p>
        </div>
        <div className="p-5 flex items-center justify-between gap-4">
          <p className="text-xs text-text-secondary">
            Need to revoke another browser instead? Use{' '}
            <button
              type="button"
              onClick={() => navigate(buildAccountUrl('sessions'))}
              className="font-semibold text-brand-primary hover:underline cursor-pointer"
            >
              Active Sessions
            </button>
            .
          </p>
          <button
            type="button"
            disabled={signingOut}
            onClick={() => void handleSignOut()}
            className="h-9 inline-flex items-center justify-center gap-1.5 border border-red-300 bg-surface-modal px-4 text-xs font-medium text-status-danger hover:bg-red-50 disabled:opacity-60 cursor-pointer shrink-0 shadow-block-xs"
          >
            <LogOut className="h-3.5 w-3.5" />
            {signingOut ? 'Signing out...' : 'Sign out & clear local cache'}
          </button>
        </div>
      </section>
    </div>
  );
}
