import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { Check, Copy, Link2, Search, UserCheck, UserX } from 'lucide-react';
import { ApiError, defaultApiClient } from '../../api/client';
import type { IssuedToken, User } from '../../types/auth';
import { formatRelativeTime } from '../../ui/presets';
import { Avatar } from '../ui/Primitives';

/**
 * Instance Administration Console.
 * Visible only when currentUser.isAdmin === true.
 */
export function AdminConsolePage({ currentUser }: { currentUser: User }) {
  const [users, setUsers] = useState<User[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');

  // Invite link issuance
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviting, setInviting] = useState(false);
  const [issuedInvite, setIssuedInvite] = useState<IssuedToken | null>(null);
  const [copiedInvite, setCopiedInvite] = useState(false);

  // Per-user reset link / status action tracking
  const [resetCopiedFor, setResetCopiedFor] = useState<string | null>(null);
  const [issuedResetFallback, setIssuedResetFallback] = useState<IssuedToken | null>(null);
  const [busyUserId, setBusyUserId] = useState<string | null>(null);

  async function loadUsers() {
    setLoading(true);
    setError(null);
    try {
      const { users: list } = await defaultApiClient.listUsers();
      setUsers(list);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load users.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadUsers();
  }, []);

  async function handleCreateInvite(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setInviting(true);
    setCopiedInvite(false);
    try {
      const issued = await defaultApiClient.createInvite(inviteEmail);
      setIssuedInvite(issued);
      setInviteEmail('');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to generate invite link.');
    } finally {
      setInviting(false);
    }
  }

  async function copyText(text: string): Promise<boolean> {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      return false;
    }
  }

  async function handleCopyInvite() {
    if (!issuedInvite) return;
    const ok = await copyText(issuedInvite.url);
    if (ok) {
      setCopiedInvite(true);
      setTimeout(() => setCopiedInvite(false), 2500);
    }
  }

  async function handleResetLink(targetUser: User) {
    setError(null);
    setBusyUserId(targetUser.id);
    try {
      const issued = await defaultApiClient.createPasswordResetLink(targetUser.id);
      const copied = await copyText(issued.url);
      if (copied) {
        setResetCopiedFor(targetUser.id);
        setTimeout(() => setResetCopiedFor((cur) => (cur === targetUser.id ? null : cur)), 4000);
      }
      setIssuedResetFallback(issued);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to generate password reset link.');
    } finally {
      setBusyUserId(null);
    }
  }

  async function handleToggleDeactivated(targetUser: User) {
    setError(null);
    setBusyUserId(targetUser.id);
    try {
      const { user: updated } = await defaultApiClient.setUserDeactivated(
        targetUser.id,
        !targetUser.isDeactivated,
      );
      setUsers((prev) => prev.map((u) => (u.id === updated.id ? updated : u)));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to update user status.');
    } finally {
      setBusyUserId(null);
    }
  }

  const filteredUsers = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return users;
    return users.filter(
      (u) => u.name.toLowerCase().includes(q) || u.email.toLowerCase().includes(q),
    );
  }, [users, search]);

  const activeCount = users.filter((u) => !u.isDeactivated).length;

  return (
    <div className="min-h-[calc(100vh-52px)] bg-bg-projects px-4 sm:px-8 py-8">
      <div className="max-w-5xl mx-auto space-y-6">
        <div>
          <h1 className="text-2xl font-bold text-text-projects">Instance Administration</h1>
          <p className="mt-1 text-xs text-text-projects-muted">
            Provision invite-only accounts, issue single-use password reset links, and manage user
            status. Instance admins do not bypass private board RBAC.
          </p>
        </div>

        {error && (
          <div className="border border-red-300 bg-red-50 px-4 py-3 text-xs text-red-800 shadow-block-xs">
            {error}
          </div>
        )}

        {/* Invite New User Card */}
        <section className="bg-surface-modal text-text-primary p-5 shadow-block-md border border-border-light">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="text-[15px] font-semibold text-text-primary">Invite New User</h2>
            <span className="text-xs text-text-muted">Single-use registration token</span>
          </div>

          <form onSubmit={handleCreateInvite} className="mt-3.5 flex flex-col sm:flex-row gap-2.5">
            <input
              type="email"
              value={inviteEmail}
              onChange={(e) => setInviteEmail(e.target.value)}
              placeholder="new.teammate@company.com"
              required
              className="flex-1 h-9 border border-border-light bg-surface-modal px-3 text-xs text-text-primary placeholder:text-text-muted focus:border-brand-action focus:outline-none focus:ring-2 focus:ring-brand-action/20 shadow-block-xs"
            />
            <button
              type="submit"
              disabled={inviting}
              className="h-9 inline-flex items-center justify-center gap-1.5 bg-brand-primary border border-brand-primary-hover px-4 text-xs font-medium text-white hover:bg-brand-primary-hover disabled:opacity-60 cursor-pointer shrink-0 shadow-block-xs"
            >
              <Link2 className="h-3.5 w-3.5" />
              {inviting ? 'Generating...' : 'Generate invite link'}
            </button>
          </form>

          {issuedInvite && (
            <div className="mt-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 border border-teal-200 bg-teal-50/70 px-3.5 py-2.5">
              <div className="min-w-0">
                <p className="font-mono text-xs text-teal-900 truncate" title={issuedInvite.url}>
                  {issuedInvite.url}
                </p>
                <p className="mt-0.5 text-[11px] text-teal-700">
                  For {issuedInvite.email} · Single-use · Expires in 7 days
                </p>
              </div>
              <button
                type="button"
                onClick={handleCopyInvite}
                className="h-8 inline-flex items-center justify-center gap-1.5 border border-teal-300 bg-surface-modal px-3 text-xs font-medium text-teal-900 hover:bg-teal-50 cursor-pointer shrink-0 shadow-block-xs"
              >
                {copiedInvite ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5" />}
                {copiedInvite ? 'Copied' : 'Copy link'}
              </button>
            </div>
          )}
        </section>

        {issuedResetFallback && (
          <div className="border border-blue-200 bg-blue-50 px-4 py-3 text-xs text-blue-950 flex flex-col sm:flex-row sm:items-center justify-between gap-2 shadow-block-xs">
            <div className="min-w-0">
              <span className="font-semibold">Password reset link for {issuedResetFallback.email} (expires in 1h): </span>
              <code className="font-mono break-all">{issuedResetFallback.url}</code>
            </div>
            <button
              type="button"
              onClick={() => void copyText(issuedResetFallback.url)}
              className="h-8 inline-flex items-center justify-center border border-blue-300 bg-surface-modal px-3 text-xs font-medium text-blue-900 hover:bg-blue-100 cursor-pointer shrink-0 shadow-block-xs"
            >
              Copy
            </button>
          </div>
        )}

        {/* Users Directory */}
        <section className="bg-surface-modal text-text-primary shadow-block-md border border-border-light overflow-hidden">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-5 py-4 border-b border-border-light">
            <div className="flex items-center gap-2.5">
              <h2 className="text-[15px] font-semibold text-text-primary">Users Directory</h2>
              <span className="h-6 inline-flex items-center bg-surface-subtle border border-border-light px-2 text-[11px] font-medium text-text-secondary">
                {users.length} {users.length === 1 ? 'user' : 'users'} · {activeCount} active
              </span>
            </div>
            <div className="relative w-full sm:w-64">
              <Search className="h-3.5 w-3.5 text-text-muted absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Filter users by name or email..."
                className="w-full h-9 border border-border-light bg-surface-modal pl-8 pr-3 text-xs text-text-primary placeholder:text-text-muted focus:border-brand-action focus:outline-none shadow-block-xs"
              />
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-surface-subtle border-b border-border-light text-[11px] font-semibold uppercase tracking-wider text-text-muted">
                  <th className="py-2.5 px-5">User</th>
                  <th className="py-2.5 px-4">Role</th>
                  <th className="py-2.5 px-4">Status</th>
                  <th className="py-2.5 px-4">Password Updated</th>
                  <th className="py-2.5 px-5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border-light text-xs">
                {loading ? (
                  <tr>
                    <td colSpan={5} className="py-8 text-center text-text-secondary">
                      Loading users...
                    </td>
                  </tr>
                ) : filteredUsers.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="py-8 text-center text-text-secondary">
                      No matching users.
                    </td>
                  </tr>
                ) : (
                  filteredUsers.map((u) => {
                    const isSelf = u.id === currentUser.id;
                    const busy = busyUserId === u.id;
                    const copiedReset = resetCopiedFor === u.id;
                    return (
                      <tr key={u.id} className="hover:bg-surface-subtle/50">
                        <td className="py-3.5 px-5">
                          <div className="flex items-center gap-3">
                            <Avatar name={u.name} seed={u.id} size="md" />
                            <div>
                              <div className="flex items-center gap-2">
                                <p className="font-semibold text-text-primary">{u.name}</p>
                                {u.ssoLinked && (
                                  <span className="h-5 inline-flex items-center bg-teal-50 border border-teal-200 px-1.5 text-[10px] font-semibold text-teal-800">
                                    SSO
                                  </span>
                                )}
                              </div>
                              <p className="text-text-secondary">{u.email}</p>
                            </div>
                          </div>
                        </td>
                        <td className="py-3.5 px-4">
                          {u.isAdmin ? (
                            <span className="h-6 inline-flex items-center bg-violet-100 border border-violet-200 px-2 text-[11px] font-semibold text-violet-800">
                              Instance Admin
                            </span>
                          ) : (
                            <span className="h-6 inline-flex items-center bg-surface-subtle border border-border-light px-2 text-[11px] font-medium text-text-secondary">
                              User
                            </span>
                          )}
                        </td>
                        <td className="py-3.5 px-4">
                          {u.isDeactivated ? (
                            <span className="h-6 inline-flex items-center bg-red-50 border border-red-200 px-2 text-[11px] font-semibold text-red-700">
                              Deactivated
                            </span>
                          ) : (
                            <span className="h-6 inline-flex items-center bg-emerald-50 border border-emerald-200 px-2 text-[11px] font-semibold text-emerald-700">
                              Active
                            </span>
                          )}
                        </td>
                        <td className="py-3.5 px-4 text-text-secondary">
                          {u.hasPassword ? formatRelativeTime(u.passwordChangedAt) : 'SSO-managed'}
                        </td>
                        <td className="py-3.5 px-5 text-right">
                          {isSelf ? (
                            <span className="h-8 inline-flex items-center bg-teal-50 border border-teal-200 px-2.5 text-[11px] font-medium text-teal-800">
                              You (Current Session)
                            </span>
                          ) : (
                            <div className="inline-flex items-center justify-end gap-2">
                              {!u.isDeactivated && u.hasPassword && (
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() => void handleResetLink(u)}
                                  className={`h-8 inline-flex items-center justify-center border px-3 text-xs font-medium cursor-pointer disabled:opacity-50 shadow-block-xs ${
                                    copiedReset
                                      ? 'border-emerald-300 bg-emerald-50 text-emerald-800'
                                      : 'border-border-light bg-surface-modal text-text-primary hover:bg-surface-hover'
                                  }`}
                                >
                                  {copiedReset ? '✓ Reset link copied (1h)' : 'Copy reset link'}
                                </button>
                              )}
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => void handleToggleDeactivated(u)}
                                className={`h-8 inline-flex items-center justify-center gap-1.5 border px-3 text-xs font-medium cursor-pointer disabled:opacity-50 shadow-block-xs ${
                                  u.isDeactivated
                                    ? 'bg-brand-primary border-brand-primary-hover text-white hover:bg-brand-primary-hover'
                                    : 'border-border-light bg-surface-modal text-text-primary hover:border-red-300 hover:bg-red-50 hover:text-red-700'
                                }`}
                              >
                                {u.isDeactivated ? (
                                  <>
                                    <UserCheck className="h-3.5 w-3.5" /> Reactivate
                                  </>
                                ) : (
                                  <>
                                    <UserX className="h-3.5 w-3.5" /> Deactivate
                                  </>
                                )}
                              </button>
                            </div>
                          )}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </section>
      </div>
    </div>
  );
}
