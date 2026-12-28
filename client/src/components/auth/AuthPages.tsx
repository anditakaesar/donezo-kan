import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { ArrowRight, CheckCircle2, KeyRound, LogIn, ShieldCheck } from 'lucide-react';
import { ApiError, defaultApiClient } from '../../api/client';
import type { SSOStatus, User } from '../../types/auth';
import { navigate, sanitizeNextPath } from '../../ui/router';
import { BrandLogo } from '../ui/Primitives';

const SSO_ERROR_MESSAGES: Record<string, string> = {
  access_denied: 'Single Sign-On was cancelled or denied by the identity provider.',
  state_invalid: 'Your Single Sign-On session expired or was invalid. Please try again.',
  email_unverified: 'Your identity provider did not verify your email address.',
  account_link_disabled:
    'An account with this email already exists, and automatic SSO email linking is disabled.',
  signup_disabled:
    'No Donezo account or invite exists for your SSO email. Contact your workspace administrator.',
  group_forbidden: 'Your SSO account is not a member of an authorized group for this instance.',
  user_deactivated: 'Your account has been deactivated. Contact your workspace administrator.',
  not_initialized: 'This Donezo instance must be initialized before signing in with SSO.',
  invalid_email: 'Your identity provider did not supply a valid email address.',
  rate_limited:
    'Too many Single Sign-On attempts from your network. Please wait a minute and try again.',
  provider_error: 'Unable to complete Single Sign-On with the identity provider. Please try again.',
};

export function formatSSOError(code: string): string | null {
  const trimmed = code.trim();
  if (!trimmed) return null;
  return SSO_ERROR_MESSAGES[trimmed] ?? SSO_ERROR_MESSAGES.provider_error;
}

export function buildSSOLoginHref(
  sso: SSOStatus,
  options?: { next?: string; loginHint?: string },
): string {
  const base = sso.loginUrl || '/api/auth/sso/login';
  const params = new URLSearchParams();
  const next = sanitizeNextPath(options?.next);
  if (next !== '/') {
    params.set('next', next);
  }
  const hint = options?.loginHint?.trim();
  if (hint) {
    params.set('login_hint', hint);
  }
  const qs = params.toString();
  return qs ? `${base}?${qs}` : base;
}

function AuthBackdrop({ children }: { children: ReactNode }) {
  return (
    <div className="relative min-h-screen w-full overflow-hidden bg-bg-auth flex flex-col items-center justify-center p-4">
      {/* Subtle blocky Kanban columns silhouette */}
      <div
        className="pointer-events-none absolute inset-0 flex items-center justify-center gap-6 opacity-20 px-8"
        aria-hidden="true"
      >
        <div className="hidden lg:flex flex-col gap-3 w-56 h-[560px] bg-white/10 border border-white/10 p-4 mt-4">
          <div className="h-20 bg-white/15" />
          <div className="h-28 bg-white/15" />
          <div className="h-16 bg-white/15" />
        </div>
        <div className="hidden md:flex flex-col gap-3 w-56 h-[480px] bg-white/10 border border-white/10 p-4 mt-14">
          <div className="h-24 bg-white/15" />
          <div className="h-20 bg-white/15" />
        </div>
        <div className="hidden md:flex flex-col gap-3 w-56 h-[520px] bg-white/10 border border-white/10 p-4 -mt-8">
          <div className="h-24 bg-white/15" />
          <div className="h-28 bg-white/15" />
        </div>
        <div className="hidden lg:flex flex-col gap-3 w-56 h-[440px] bg-white/10 border border-white/10 p-4 mt-16">
          <div className="h-20 bg-white/15" />
        </div>
      </div>

      <div className="relative z-10 w-full max-w-[420px]">
        <div className="bg-surface-modal text-text-primary shadow-block-lg border border-border-light px-7 py-8">
          {children}
        </div>
        <p className="mt-5 text-center text-xs text-slate-400">
          Donezo Kanban · Self-hosted &amp; Offline-First
        </p>
      </div>
    </div>
  );
}

function PasswordInput({
  id,
  label,
  value,
  onChange,
  placeholder,
  autoComplete,
  minLength,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  autoComplete?: string;
  minLength?: number;
}) {
  return (
    <div>
      <label htmlFor={id} className="block text-xs font-medium text-text-secondary mb-1.5">
        {label}
      </label>
      <input
        id={id}
        type="password"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        autoComplete={autoComplete}
        minLength={minLength}
        required
        className="w-full h-10 border border-border-light bg-surface-modal px-3 text-sm text-text-primary placeholder:text-text-muted focus:border-brand-action focus:outline-none focus:ring-2 focus:ring-brand-action/20 shadow-block-xs"
      />
    </div>
  );
}

export function FirstRunSetupPage({ onAuthenticated }: { onAuthenticated: (user: User) => void }) {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (password.length < 12) {
      setError('Password must be at least 12 characters long.');
      return;
    }
    if (password !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }

    setSubmitting(true);
    try {
      const { user } = await defaultApiClient.setupAdmin({ email, name, password });
      onAuthenticated(user);
      navigate('/', { replace: true });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to initialize administrator account.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <AuthBackdrop>
      <div className="flex flex-col items-center text-center mb-6">
        <BrandLogo size="lg" showWordmark={false} />
        <span className="mt-2.5 inline-flex items-center gap-1 bg-teal-50 border border-teal-200 px-2.5 py-0.5 text-[11px] font-semibold text-teal-800">
          <ShieldCheck className="h-3 w-3" /> First-Run Setup
        </span>
        <h1 className="mt-2.5 text-2xl font-bold text-text-primary">Create admin account</h1>
        <p className="mt-1 text-xs text-text-secondary">
          Initialize this Donezo instance with its first administrator account.
        </p>
      </div>

      {error && (
        <div className="mb-4 border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
          {error}
        </div>
      )}

      <form onSubmit={handleSubmit} className="space-y-3.5">
        <div>
          <label htmlFor="setup-name" className="block text-xs font-medium text-text-secondary mb-1.5">
            Full Name
          </label>
          <input
            id="setup-name"
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Andita Fahmi"
            autoComplete="name"
            required
            className="w-full h-10 border border-border-light bg-surface-modal px-3 text-sm text-text-primary placeholder:text-text-muted focus:border-brand-action focus:outline-none focus:ring-2 focus:ring-brand-action/20 shadow-block-xs"
          />
        </div>

        <div>
          <label htmlFor="setup-email" className="block text-xs font-medium text-text-secondary mb-1.5">
            Email
          </label>
          <input
            id="setup-email"
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="admin@example.com"
            autoComplete="email"
            required
            className="w-full h-10 border border-border-light bg-surface-modal px-3 text-sm text-text-primary placeholder:text-text-muted focus:border-brand-action focus:outline-none focus:ring-2 focus:ring-brand-action/20 shadow-block-xs"
          />
        </div>

        <PasswordInput
          id="setup-password"
          label="Password (min 12 characters)"
          value={password}
          onChange={setPassword}
          placeholder="••••••••••••"
          autoComplete="new-password"
          minLength={12}
        />

        <PasswordInput
          id="setup-confirm"
          label="Confirm Password"
          value={confirmPassword}
          onChange={setConfirmPassword}
          placeholder="••••••••••••"
          autoComplete="new-password"
          minLength={12}
        />

        <button
          type="submit"
          disabled={submitting}
          className="mt-2 w-full h-10 inline-flex items-center justify-center gap-2 bg-brand-primary border border-brand-primary-hover px-4 text-sm font-medium text-white hover:bg-brand-primary-hover disabled:opacity-60 transition-colors cursor-pointer shadow-block-sm"
        >
          {submitting ? 'Initializing...' : 'Initialize workspace'}
          <ArrowRight className="h-4 w-4" />
        </button>
      </form>
    </AuthBackdrop>
  );
}

export function LoginPage({
  allowOpenSignup,
  localLoginEnabled,
  sso,
  ssoError,
  nextPath,
  onAuthenticated,
}: {
  allowOpenSignup: boolean;
  localLoginEnabled: boolean;
  sso: SSOStatus;
  ssoError: string;
  nextPath: string;
  onAuthenticated: (user: User) => void;
}) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(() => formatSSOError(ssoError));
  const [submitting, setSubmitting] = useState(false);

  // Latch sso_error into component state and strip it from the address bar cleanly.
  useEffect(() => {
    const mapped = formatSSOError(ssoError);
    if (mapped) {
      setError(mapped);
    }
    if (typeof window !== 'undefined' && window.location.search.includes('sso_error=')) {
      const params = new URLSearchParams(window.location.search);
      params.delete('sso_error');
      const qs = params.toString();
      window.history.replaceState(null, '', qs ? `${window.location.pathname}?${qs}` : window.location.pathname);
    }
  }, [ssoError]);

  const ssoEnabled = sso.enabled;
  const ssoLabel = sso.displayName?.trim() || 'SSO';
  const showLocalForm = localLoginEnabled || !ssoEnabled;
  const safeNext = sanitizeNextPath(nextPath);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const { user } = await defaultApiClient.login({ email, password });
      onAuthenticated(user);
      navigate(safeNext, { replace: true });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to sign in. Please try again.');
    } finally {
      setSubmitting(false);
    }
  }

  function handleSSOLogin() {
    window.location.assign(buildSSOLoginHref(sso, { next: safeNext }));
  }

  return (
    <AuthBackdrop>
      <div className="flex flex-col items-center text-center mb-6">
        <BrandLogo size="lg" showWordmark={false} />
        <span className="mt-2 text-sm font-bold text-text-primary">Donezo</span>
        <h1 className="mt-1.5 text-2xl font-bold text-text-primary">Sign in to Donezo</h1>
        <p className="mt-1 text-xs text-text-secondary">
          {showLocalForm
            ? 'Enter your credentials or use Single Sign-On to access your workspaces.'
            : `Use ${ssoLabel} to access your workspaces.`}
        </p>
      </div>

      {error && (
        <div className="mb-4 border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
          {error}
        </div>
      )}

      {ssoEnabled && (
        <button
          type="button"
          onClick={handleSSOLogin}
          className={`w-full h-10 inline-flex items-center justify-center gap-2 px-4 text-sm font-medium transition-colors cursor-pointer shadow-block-sm ${
            showLocalForm
              ? 'bg-surface-modal border border-border-medium text-text-primary hover:bg-surface-hover'
              : 'bg-brand-primary border border-brand-primary-hover text-white hover:bg-brand-primary-hover'
          }`}
        >
          <LogIn className="h-4 w-4" />
          Continue with {ssoLabel}
        </button>
      )}

      {ssoEnabled && showLocalForm && (
        <div className="my-5 flex items-center gap-3" aria-hidden="true">
          <div className="h-px flex-1 bg-border-light" />
          <span className="text-[11px] font-medium uppercase tracking-wider text-text-muted">
            or continue with email
          </span>
          <div className="h-px flex-1 bg-border-light" />
        </div>
      )}

      {showLocalForm && (
        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label htmlFor="login-email" className="block text-xs font-medium text-text-secondary mb-1.5">
              Email
            </label>
            <input
              id="login-email"
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@example.com"
              autoComplete="email"
              required
              className="w-full h-10 border border-border-light bg-surface-modal px-3 text-sm text-text-primary placeholder:text-text-muted focus:border-brand-action focus:outline-none focus:ring-2 focus:ring-brand-action/20 shadow-block-xs"
            />
          </div>

          <PasswordInput
            id="login-password"
            label="Password"
            value={password}
            onChange={setPassword}
            placeholder="••••••••••••"
            autoComplete="current-password"
          />

          <button
            type="submit"
            disabled={submitting}
            className="w-full h-10 inline-flex items-center justify-center gap-2 bg-brand-primary border border-brand-primary-hover px-4 text-sm font-medium text-white hover:bg-brand-primary-hover disabled:opacity-60 transition-colors cursor-pointer shadow-block-sm"
          >
            {submitting ? 'Signing in...' : 'Sign in'}
            <ArrowRight className="h-4 w-4" />
          </button>
        </form>
      )}

      <div className="mt-5 text-center text-xs text-text-secondary">
        {showLocalForm && allowOpenSignup ? (
          <span>
            New here?{' '}
            <button
              type="button"
              onClick={() => navigate('/register')}
              className="font-medium text-brand-primary hover:underline cursor-pointer"
            >
              Create an account
            </button>
          </span>
        ) : (
          <span>Need access or help signing in? Contact your workspace admin.</span>
        )}
      </div>
    </AuthBackdrop>
  );
}

export function RegisterPage({
  token,
  allowOpenSignup,
  localLoginEnabled,
  sso,
  onAuthenticated,
}: {
  token: string;
  allowOpenSignup: boolean;
  localLoginEnabled: boolean;
  sso: SSOStatus;
  onAuthenticated: (user: User) => void;
}) {
  const [activeToken, setActiveToken] = useState(() => token.trim());
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // Latch single-use token into state and immediately strip ?token=... from browser URL bar.
  useEffect(() => {
    const trimmed = token.trim();
    if (trimmed) {
      setActiveToken(trimmed);
    }
    if (typeof window !== 'undefined' && window.location.search.includes('token=')) {
      window.history.replaceState(null, '', window.location.pathname);
    }
  }, [token]);

  const hasInvite = activeToken.length > 0;
  const localDisabled = !localLoginEnabled && sso.enabled;
  const blocked = localDisabled || (!hasInvite && !allowOpenSignup);
  const ssoLabel = sso.displayName?.trim() || 'SSO';

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (password.length < 12) {
      setError('Password must be at least 12 characters long.');
      return;
    }
    if (password !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }

    setSubmitting(true);
    try {
      const { user } = await defaultApiClient.register({
        token: hasInvite ? activeToken : undefined,
        email,
        name,
        password,
      });
      onAuthenticated(user);
      navigate('/', { replace: true });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Registration failed.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <AuthBackdrop>
      <div className="flex flex-col items-center text-center mb-6">
        <BrandLogo size="lg" showWordmark={false} />
        <h1 className="mt-3 text-2xl font-bold text-text-primary">
          {hasInvite ? 'Accept your invite' : 'Create your account'}
        </h1>
        <p className="mt-1 text-xs text-text-secondary">
          {hasInvite
            ? 'Enter the invited email address and choose a strong password.'
            : 'Register an email and password to join Donezo.'}
        </p>
      </div>

      {blocked ? (
        <div className="border border-amber-200 bg-amber-50 p-4 text-center text-xs text-amber-900">
          <p className="font-semibold">
            {localDisabled ? `Sign in with ${ssoLabel}` : 'Invite link required'}
          </p>
          <p className="mt-1">
            {localDisabled
              ? `Local password registration is disabled on this instance. Continue with ${ssoLabel} to activate your invited account.`
              : 'Open signup is disabled on this instance. Ask your workspace admin for a single-use invite link.'}
          </p>
          <button
            type="button"
            onClick={() =>
              localDisabled
                ? window.location.assign(buildSSOLoginHref(sso))
                : navigate('/login')
            }
            className="mt-3 h-9 inline-flex items-center justify-center gap-1 bg-brand-primary border border-brand-primary-hover px-4 text-xs font-medium text-white hover:bg-brand-primary-hover cursor-pointer shadow-block-xs"
          >
            {localDisabled ? `Continue with ${ssoLabel}` : 'Back to Sign in'}
          </button>
        </div>
      ) : (
        <>
          {error && (
            <div className="mb-4 border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
              {error}
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-3.5">
            <div>
              <label htmlFor="reg-name" className="block text-xs font-medium text-text-secondary mb-1.5">
                Full Name
              </label>
              <input
                id="reg-name"
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Maya Pratama"
                autoComplete="name"
                required
                className="w-full h-10 border border-border-light bg-surface-modal px-3 text-sm text-text-primary focus:border-brand-action focus:outline-none focus:ring-2 focus:ring-brand-action/20 shadow-block-xs"
              />
            </div>

            <div>
              <label htmlFor="reg-email" className="block text-xs font-medium text-text-secondary mb-1.5">
                {hasInvite ? 'Invited Email' : 'Email'}
              </label>
              <input
                id="reg-email"
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="teammate@company.com"
                autoComplete="email"
                required
                className="w-full h-10 border border-border-light bg-surface-modal px-3 text-sm text-text-primary focus:border-brand-action focus:outline-none focus:ring-2 focus:ring-brand-action/20 shadow-block-xs"
              />
            </div>

            <PasswordInput
              id="reg-password"
              label="Password (min 12 characters)"
              value={password}
              onChange={setPassword}
              placeholder="••••••••••••"
              autoComplete="new-password"
              minLength={12}
            />

            <PasswordInput
              id="reg-confirm"
              label="Confirm Password"
              value={confirmPassword}
              onChange={setConfirmPassword}
              placeholder="••••••••••••"
              autoComplete="new-password"
              minLength={12}
            />

            <button
              type="submit"
              disabled={submitting}
              className="mt-2 w-full h-10 inline-flex items-center justify-center gap-2 bg-brand-primary border border-brand-primary-hover px-4 text-sm font-medium text-white hover:bg-brand-primary-hover disabled:opacity-60 transition-colors cursor-pointer shadow-block-sm"
            >
              {submitting ? 'Creating account...' : 'Create account'}
              <ArrowRight className="h-4 w-4" />
            </button>
          </form>

          <p className="mt-5 text-center text-xs text-text-secondary">
            Already have an account?{' '}
            <button
              type="button"
              onClick={() => navigate('/login')}
              className="font-medium text-brand-primary hover:underline cursor-pointer"
            >
              Sign in
            </button>
          </p>
        </>
      )}
    </AuthBackdrop>
  );
}

export function PasswordResetPage({ token }: { token: string }) {
  const [activeToken, setActiveToken] = useState(() => token.trim());
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  // Latch single-use reset token into state and strip ?token=... from the browser URL bar.
  useEffect(() => {
    const trimmed = token.trim();
    if (trimmed) {
      setActiveToken(trimmed);
    }
    if (typeof window !== 'undefined' && window.location.search.includes('token=')) {
      window.history.replaceState(null, '', window.location.pathname);
    }
  }, [token]);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (!activeToken) {
      setError('Missing password reset token.');
      return;
    }
    if (newPassword.length < 12) {
      setError('Password must be at least 12 characters long.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }

    setSubmitting(true);
    try {
      await defaultApiClient.confirmPasswordReset({ token: activeToken, newPassword });
      setDone(true);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Password reset failed.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <AuthBackdrop>
      <div className="flex flex-col items-center text-center mb-6">
        <div className="h-11 w-11 bg-teal-50 border border-teal-200 text-brand-primary flex items-center justify-center shadow-block-xs">
          <KeyRound className="h-5 w-5" />
        </div>
        <h1 className="mt-3 text-2xl font-bold text-text-primary">Set a new password</h1>
        <p className="mt-1 text-xs text-text-secondary">
          All existing sessions will be revoked when your password changes.
        </p>
      </div>

      {done ? (
        <div className="border border-emerald-200 bg-emerald-50 p-4 text-center">
          <CheckCircle2 className="h-8 w-8 text-emerald-600 mx-auto" />
          <p className="mt-2 text-sm font-semibold text-emerald-900">Password updated</p>
          <p className="mt-1 text-xs text-emerald-800">
            You can now sign in with your new password.
          </p>
          <button
            type="button"
            onClick={() => navigate('/login', { replace: true })}
            className="mt-4 w-full h-10 inline-flex items-center justify-center bg-brand-primary border border-brand-primary-hover px-4 text-sm font-medium text-white hover:bg-brand-primary-hover cursor-pointer shadow-block-sm"
          >
            Continue to Sign in
          </button>
        </div>
      ) : (
        <>
          {error && (
            <div className="mb-4 border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
              {error}
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-3.5">
            <PasswordInput
              id="reset-new-password"
              label="New Password (min 12 characters)"
              value={newPassword}
              onChange={setNewPassword}
              placeholder="••••••••••••"
              autoComplete="new-password"
              minLength={12}
            />
            <PasswordInput
              id="reset-confirm-password"
              label="Confirm New Password"
              value={confirmPassword}
              onChange={setConfirmPassword}
              placeholder="••••••••••••"
              autoComplete="new-password"
              minLength={12}
            />
            <button
              type="submit"
              disabled={submitting || !activeToken}
              className="mt-2 w-full h-10 inline-flex items-center justify-center bg-brand-primary border border-brand-primary-hover px-4 text-sm font-medium text-white hover:bg-brand-primary-hover disabled:opacity-60 transition-colors cursor-pointer shadow-block-sm"
            >
              {submitting ? 'Updating password...' : 'Update password'}
            </button>
          </form>
        </>
      )}
    </AuthBackdrop>
  );
}
