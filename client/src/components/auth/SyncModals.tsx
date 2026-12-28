import { useEffect, useState, type FormEvent } from 'react';
import { LogIn, ShieldAlert } from 'lucide-react';
import { ApiError, defaultApiClient } from '../../api/client';
import type { SSOStatus, User } from '../../types/auth';
import { Modal } from '../ui/Primitives';
import { buildSSOLoginHref } from './AuthPages';

/**
 * Non-destructive inline 401 re-authentication modal.
 * Preserves kanban_sync_{userId} while paused until same user re-authenticates
 * or explicitly discards unsynced changes & signs out.
 */
export function ReauthModal({
  open,
  user,
  pendingCount,
  sso,
  localLoginEnabled,
  onReauthenticated,
  onDiscardAndSignOut,
}: {
  open: boolean;
  user: User;
  pendingCount: number;
  sso: SSOStatus;
  localLoginEnabled: boolean;
  onReauthenticated: (authenticatedUser: User) => Promise<void>;
  onDiscardAndSignOut: () => Promise<void>;
}) {
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [discarding, setDiscarding] = useState(false);

  useEffect(() => {
    if (open) {
      setPassword('');
      setError(null);
    }
  }, [open]);

  const showSSO = sso.enabled;
  const ssoLabel = sso.displayName?.trim() || 'SSO';
  const showLocalForm = localLoginEnabled && user.hasPassword;

  function handleSSOReauth() {
    const currentPath =
      typeof window !== 'undefined' ? `${window.location.pathname}${window.location.search}` : '/';
    // Full-page redirect preserves kanban_sync_{userId} on disk in IndexedDB.
    // On return, SyncEngine restarts for the authenticated user and flushes the queued outbox.
    window.location.assign(buildSSOLoginHref(sso, { next: currentPath, loginHint: user.email }));
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const { user: signedIn } = await defaultApiClient.login({
        email: user.email,
        password,
      });
      await onReauthenticated(signedIn);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Re-authentication failed.');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleDiscard() {
    setDiscarding(true);
    try {
      await onDiscardAndSignOut();
    } finally {
      setDiscarding(false);
    }
  }

  return (
    <Modal
      open={open}
      onClose={() => {}}
      hideHeader
      disableBackdropClose
      maxWidthClass="max-w-[440px]"
    >
      <div className="p-6">
        <span className="inline-flex items-center border border-amber-300 bg-amber-50 px-3 py-1 text-xs font-semibold text-amber-800">
          Session Expired · {pendingCount} Unsynced {pendingCount === 1 ? 'Change' : 'Changes'} Protected
        </span>

        <h2 className="mt-3.5 text-xl font-bold text-text-primary">Re-authenticate to sync</h2>
        <p className="mt-1.5 text-xs leading-relaxed text-text-secondary">
          Your session expired while offline. Sign in again to flush {pendingCount} queued{' '}
          {pendingCount === 1 ? 'change' : 'changes'} without losing your work.
        </p>

        {error && (
          <div className="mt-3 border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
            {error}
          </div>
        )}

        <div className="mt-4">
          <label className="block text-xs font-medium text-text-secondary mb-1">Email</label>
          <div className="h-10 flex items-center justify-between border border-border-light bg-surface-subtle px-3 text-sm text-text-primary">
            <span className="truncate">{user.email}</span>
            <span className="text-[11px] font-medium text-text-muted ml-2">Locked</span>
          </div>
        </div>

        {showSSO && (
          <div className="mt-4">
            <button
              type="button"
              disabled={submitting || discarding}
              onClick={handleSSOReauth}
              className="w-full h-10 inline-flex items-center justify-center gap-2 bg-brand-primary border border-brand-primary-hover px-4 text-sm font-medium text-white hover:bg-brand-primary-hover disabled:opacity-60 cursor-pointer shadow-block-sm"
            >
              <LogIn className="h-4 w-4" />
              Continue with {ssoLabel} &amp; resume sync
            </button>
          </div>
        )}

        {showSSO && showLocalForm && (
          <div className="my-4 flex items-center gap-3" aria-hidden="true">
            <div className="h-px flex-1 bg-border-light" />
            <span className="text-[11px] font-medium uppercase tracking-wider text-text-muted">
              or use password
            </span>
            <div className="h-px flex-1 bg-border-light" />
          </div>
        )}

        {showLocalForm && (
          <form onSubmit={handleSubmit} className="mt-3.5 space-y-3.5">
            <div>
              <label htmlFor="reauth-pw" className="block text-xs font-medium text-text-secondary mb-1">
                Password
              </label>
              <input
                id="reauth-pw"
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoComplete="current-password"
                required
                autoFocus={!showSSO}
                className="w-full h-10 border border-border-light bg-surface-modal px-3 text-sm text-text-primary focus:border-brand-action focus:outline-none focus:ring-2 focus:ring-brand-action/20 shadow-block-xs"
              />
            </div>

            <button
              type="submit"
              disabled={submitting || discarding}
              className={`w-full h-10 inline-flex items-center justify-center border px-4 text-sm font-medium disabled:opacity-60 cursor-pointer shadow-block-sm ${
                showSSO
                  ? 'bg-surface-modal border-border-medium text-text-primary hover:bg-surface-hover'
                  : 'bg-brand-primary border-brand-primary-hover text-white hover:bg-brand-primary-hover'
              }`}
            >
              {submitting ? 'Signing in...' : 'Sign in & resume sync'}
            </button>
          </form>
        )}

        <div className="mt-4 text-center">
          <button
            type="button"
            disabled={submitting || discarding}
            onClick={handleDiscard}
            className="text-xs font-medium text-status-danger hover:underline cursor-pointer disabled:opacity-50"
          >
            {discarding
              ? 'Clearing local cache...'
              : `Discard ${pendingCount} unsynced ${pendingCount === 1 ? 'change' : 'changes'} & sign out`}
          </button>
        </div>
      </div>
    </Modal>
  );
}

/**
 * Live BOARD_ACCESS_REVOKED dialog.
 */
export function BoardAccessRevokedModal({
  open,
  boardName,
  onReturnToProjects,
}: {
  open: boolean;
  boardName?: string;
  onReturnToProjects: () => void;
}) {
  return (
    <Modal
      open={open}
      onClose={onReturnToProjects}
      hideHeader
      disableBackdropClose
      maxWidthClass="max-w-[390px]"
    >
      <div className="h-1.5 w-full bg-status-danger" />
      <div className="p-6">
        <div className="flex items-center gap-3">
          <div className="h-9 w-9 bg-red-50 border border-red-200 text-status-danger flex items-center justify-center shrink-0">
            <ShieldAlert className="h-5 w-5" />
          </div>
          <h2 className="text-lg font-bold text-text-primary">Board access revoked</h2>
        </div>

        <p className="mt-3 text-xs leading-relaxed text-text-secondary">
          Your permissions for {boardName ? `'${boardName}'` : 'this board'} were removed by a
          project or board owner. Any unsynced local edits to this board were discarded.
        </p>

        <button
          type="button"
          onClick={onReturnToProjects}
          className="mt-5 w-full h-10 inline-flex items-center justify-center bg-brand-primary border border-brand-primary-hover px-4 text-sm font-medium text-white hover:bg-brand-primary-hover cursor-pointer shadow-block-sm"
        >
          Return to Projects
        </button>
      </div>
    </Modal>
  );
}
