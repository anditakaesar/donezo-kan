import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { Trash2, UserPlus } from 'lucide-react';
import { ApiError, defaultApiClient } from '../../api/client';
import type {
  BoardMemberDetail,
  BoardRole,
  ProjectMemberDetail,
  ProjectRole,
} from '../../types/auth';
import { Avatar, Modal } from '../ui/Primitives';

/**
 * Members & Access RBAC modal.
 * Privacy-preserving: Board Members autocompletes existing Project Members + exact email add;
 * Project Members adds by exact email without exposing a global user directory to non-admins.
 */
export function MembersAccessModal({
  open,
  onClose,
  projectId,
  projectName,
  boardId,
  boardName,
  initialTab = 'board',
  canManageBoard,
  canManageProject,
  onMembersChanged,
}: {
  open: boolean;
  onClose: () => void;
  projectId: string;
  projectName: string;
  boardId?: string;
  boardName?: string;
  initialTab?: 'board' | 'project';
  canManageBoard: boolean;
  canManageProject: boolean;
  onMembersChanged?: () => void;
}) {
  const [tab, setTab] = useState<'board' | 'project'>(boardId ? initialTab : 'project');
  const [boardMembers, setBoardMembers] = useState<BoardMemberDetail[]>([]);
  const [projectMembers, setProjectMembers] = useState<ProjectMemberDetail[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Add form state
  const [emailInput, setEmailInput] = useState('');
  const [newBoardRole, setNewBoardRole] = useState<BoardRole>('editor');
  const [newProjectRole, setNewProjectRole] = useState<ProjectRole>('member');
  const [submitting, setSubmitting] = useState(false);
  const [busyUserId, setBusyUserId] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setTab(boardId ? initialTab : 'project');
    setError(null);
    setEmailInput('');
    void loadAll();
  }, [open, projectId, boardId, initialTab]);

  async function loadAll() {
    setLoading(true);
    setError(null);
    try {
      const promises: Promise<void>[] = [];
      if (boardId) {
        promises.push(
          defaultApiClient.listBoardMembers(boardId).then((r) => setBoardMembers(r.members)),
        );
      }
      promises.push(
        defaultApiClient
          .listProjectMembers(projectId)
          .then((r) => setProjectMembers(r.members))
          .catch(() => {
            setProjectMembers([]);
          }),
      );
      await Promise.all(promises);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load members.');
    } finally {
      setLoading(false);
    }
  }

  const inheritedBoardMembers = useMemo(
    () => boardMembers.filter((m) => m.inherited),
    [boardMembers],
  );
  const explicitBoardMembers = useMemo(
    () => boardMembers.filter((m) => !m.inherited),
    [boardMembers],
  );

  const addableProjectMembers = useMemo(() => {
    const existing = new Set(boardMembers.map((m) => m.userId));
    return projectMembers.filter((pm) => !existing.has(pm.userId));
  }, [boardMembers, projectMembers]);

  async function handleAddMember(e: FormEvent) {
    e.preventDefault();
    const email = emailInput.trim();
    if (!email) return;
    setSubmitting(true);
    setError(null);
    try {
      if (tab === 'board' && boardId) {
        await defaultApiClient.addBoardMember(boardId, {
          email,
          role: newBoardRole,
          canComment: true,
        });
      } else {
        await defaultApiClient.addProjectMember(projectId, {
          email,
          role: newProjectRole,
        });
      }
      setEmailInput('');
      await loadAll();
      onMembersChanged?.();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to add member.');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleUpdateBoardMember(
    member: BoardMemberDetail,
    role: BoardRole,
    canComment: boolean,
  ) {
    if (!boardId) return;
    setBusyUserId(member.userId);
    setError(null);
    try {
      await defaultApiClient.updateBoardMember(boardId, member.userId, { role, canComment });
      await loadAll();
      onMembersChanged?.();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to update board member.');
    } finally {
      setBusyUserId(null);
    }
  }

  async function handleRemoveBoardMember(userId: string) {
    if (!boardId) return;
    setBusyUserId(userId);
    setError(null);
    try {
      await defaultApiClient.removeBoardMember(boardId, userId);
      await loadAll();
      onMembersChanged?.();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to remove board member.');
    } finally {
      setBusyUserId(null);
    }
  }

  async function handleUpdateProjectMember(userId: string, role: ProjectRole) {
    setBusyUserId(userId);
    setError(null);
    try {
      await defaultApiClient.updateProjectMember(projectId, userId, role);
      await loadAll();
      onMembersChanged?.();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to update project role.');
    } finally {
      setBusyUserId(null);
    }
  }

  async function handleRemoveProjectMember(userId: string) {
    setBusyUserId(userId);
    setError(null);
    try {
      await defaultApiClient.removeProjectMember(projectId, userId);
      await loadAll();
      onMembersChanged?.();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to remove project member.');
    } finally {
      setBusyUserId(null);
    }
  }

  const title = boardName ? `Members & Access — ${boardName}` : `Project Members — ${projectName}`;

  return (
    <Modal open={open} onClose={onClose} title={title} maxWidthClass="max-w-[660px]">
      <div className="px-5 pt-3 pb-5 space-y-4">
        {/* Tabs */}
        <div className="flex items-center gap-6 border-b border-border-light">
          {boardId && (
            <button
              type="button"
              onClick={() => setTab('board')}
              className={`pb-2.5 text-xs font-semibold border-b-2 transition-colors cursor-pointer ${
                tab === 'board'
                  ? 'border-brand-primary text-text-primary'
                  : 'border-transparent text-text-secondary hover:text-text-primary'
              }`}
            >
              Board Members ({boardMembers.length})
            </button>
          )}
          <button
            type="button"
            onClick={() => setTab('project')}
            className={`pb-2.5 text-xs font-semibold border-b-2 transition-colors cursor-pointer ${
              tab === 'project'
                ? 'border-brand-primary text-text-primary'
                : 'border-transparent text-text-secondary hover:text-text-primary'
            }`}
          >
            Project Members ({projectMembers.length})
          </button>
        </div>

        {error && (
          <div className="border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
            {error}
          </div>
        )}

        {/* Add Member Row — uniform h-9 */}
        {((tab === 'board' && canManageBoard) || (tab === 'project' && canManageProject)) && (
          <form onSubmit={handleAddMember} className="flex flex-col sm:flex-row gap-2">
            <input
              type="email"
              list={tab === 'board' ? 'project-member-emails' : undefined}
              value={emailInput}
              onChange={(e) => setEmailInput(e.target.value)}
              placeholder={
                tab === 'board'
                  ? 'Enter user email (or pick a project member)...'
                  : 'Enter registered user email...'
              }
              required
              className="flex-1 h-9 border border-border-light bg-surface-modal px-3 text-xs text-text-primary placeholder:text-text-muted focus:border-brand-action focus:outline-none focus:ring-2 focus:ring-brand-action/20 shadow-block-xs"
            />
            {tab === 'board' && addableProjectMembers.length > 0 && (
              <datalist id="project-member-emails">
                {addableProjectMembers.map((pm) => (
                  <option key={pm.userId} value={pm.email}>
                    {pm.name} ({pm.role})
                  </option>
                ))}
              </datalist>
            )}

            {tab === 'board' ? (
              <select
                value={newBoardRole}
                onChange={(e) => setNewBoardRole(e.target.value as BoardRole)}
                className="h-9 border border-border-light bg-surface-modal px-3 text-xs text-text-primary cursor-pointer shadow-block-xs"
              >
                <option value="owner">Owner</option>
                <option value="editor">Editor</option>
                <option value="viewer">Viewer</option>
              </select>
            ) : (
              <select
                value={newProjectRole}
                onChange={(e) => setNewProjectRole(e.target.value as ProjectRole)}
                className="h-9 border border-border-light bg-surface-modal px-3 text-xs text-text-primary cursor-pointer shadow-block-xs"
              >
                <option value="owner">Owner</option>
                <option value="admin">Admin</option>
                <option value="member">Member</option>
              </select>
            )}

            <button
              type="submit"
              disabled={submitting}
              className="h-9 inline-flex items-center justify-center gap-1.5 bg-brand-primary border border-brand-primary-hover px-4 text-xs font-medium text-white hover:bg-brand-primary-hover disabled:opacity-60 cursor-pointer shrink-0 shadow-block-xs"
            >
              <UserPlus className="h-3.5 w-3.5" />
              {submitting ? 'Adding...' : 'Add'}
            </button>
          </form>
        )}

        {loading ? (
          <p className="py-6 text-center text-xs text-text-secondary">Loading members...</p>
        ) : tab === 'board' && boardId ? (
          <div className="space-y-4 max-h-[420px] overflow-y-auto pr-1">
            {/* Inherited from Project */}
            {inheritedBoardMembers.length > 0 && (
              <div className="bg-surface-subtle border border-border-light p-3.5 space-y-2.5">
                <p className="text-[10px] font-semibold uppercase tracking-wider text-text-muted">
                  Inherited from Project (Owner / Admin)
                </p>
                {inheritedBoardMembers.map((m) => (
                  <div
                    key={m.userId}
                    className="flex flex-wrap items-center justify-between gap-2 py-1"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <Avatar name={m.name} seed={m.userId} size="md" />
                      <div className="min-w-0">
                        <p className="text-xs font-semibold text-text-primary truncate">{m.name}</p>
                        <p className="text-[11px] text-text-secondary truncate">{m.email}</p>
                      </div>
                    </div>
                    <span className="h-6 inline-flex items-center bg-teal-50 border border-teal-200 px-2 text-[11px] font-medium text-teal-800">
                      Project Owner/Admin → Board Owner
                    </span>
                  </div>
                ))}
              </div>
            )}

            {/* Explicit Board Access */}
            <div className="space-y-2">
              <p className="text-[10px] font-semibold uppercase tracking-wider text-text-muted">
                Explicit Board Access
              </p>
              {explicitBoardMembers.length === 0 ? (
                <p className="text-xs text-text-secondary py-2">
                  No explicit board members yet. Project owners and admins inherit full board
                  access automatically.
                </p>
              ) : (
                <div className="divide-y divide-border-light">
                  {explicitBoardMembers.map((m) => {
                    const busy = busyUserId === m.userId;
                    return (
                      <div
                        key={m.userId}
                        className="flex flex-wrap items-center justify-between gap-2 py-2.5"
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <Avatar name={m.name} seed={m.userId} size="md" />
                          <div className="min-w-0">
                            <p className="text-xs font-semibold text-text-primary truncate">
                              {m.name}
                            </p>
                            <p className="text-[11px] text-text-secondary truncate">{m.email}</p>
                          </div>
                        </div>

                        <div className="flex items-center gap-2">
                          {m.role === 'viewer' && canManageBoard && (
                            <label className="inline-flex items-center gap-1.5 text-xs text-text-secondary cursor-pointer">
                              <span>Can comment</span>
                              <input
                                type="checkbox"
                                checked={m.canComment}
                                disabled={busy}
                                onChange={(e) =>
                                  void handleUpdateBoardMember(m, m.role, e.target.checked)
                                }
                                className="h-4 w-4 accent-brand-primary cursor-pointer"
                              />
                            </label>
                          )}

                          {canManageBoard ? (
                            <>
                              <select
                                value={m.role}
                                disabled={busy}
                                onChange={(e) =>
                                  void handleUpdateBoardMember(
                                    m,
                                    e.target.value as BoardRole,
                                    m.canComment,
                                  )
                                }
                                className="h-8 border border-border-light bg-surface-modal px-2.5 text-xs text-text-primary cursor-pointer shadow-block-xs"
                              >
                                <option value="owner">Owner</option>
                                <option value="editor">Editor</option>
                                <option value="viewer">Viewer</option>
                              </select>
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => void handleRemoveBoardMember(m.userId)}
                                className="h-8 inline-flex items-center justify-center border border-border-light bg-surface-modal px-3 text-xs text-text-secondary hover:border-red-300 hover:bg-red-50 hover:text-status-danger cursor-pointer shadow-block-xs"
                              >
                                Remove
                              </button>
                            </>
                          ) : (
                            <span className="h-6 inline-flex items-center bg-surface-subtle border border-border-light px-2 text-[11px] font-medium text-text-secondary capitalize">
                              {m.role}
                            </span>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        ) : (
          <div className="divide-y divide-border-light max-h-[420px] overflow-y-auto pr-1">
            {projectMembers.length === 0 ? (
              <p className="py-4 text-xs text-text-secondary">
                Project membership list is visible to project members.
              </p>
            ) : (
              projectMembers.map((pm) => {
                const busy = busyUserId === pm.userId;
                return (
                  <div
                    key={pm.userId}
                    className="flex flex-wrap items-center justify-between gap-2 py-2.5"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <Avatar name={pm.name} seed={pm.userId} size="md" />
                      <div className="min-w-0">
                        <p className="text-xs font-semibold text-text-primary truncate">
                          {pm.name}
                        </p>
                        <p className="text-[11px] text-text-secondary truncate">{pm.email}</p>
                      </div>
                    </div>

                    <div className="flex items-center gap-2">
                      {canManageProject ? (
                        <>
                          <select
                            value={pm.role}
                            disabled={busy}
                            onChange={(e) =>
                              void handleUpdateProjectMember(pm.userId, e.target.value as ProjectRole)
                            }
                            className="h-8 border border-border-light bg-surface-modal px-2.5 text-xs text-text-primary cursor-pointer shadow-block-xs"
                          >
                            <option value="owner">Owner</option>
                            <option value="admin">Admin</option>
                            <option value="member">Member</option>
                          </select>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleRemoveProjectMember(pm.userId)}
                            aria-label={`Remove ${pm.name}`}
                            className="h-8 w-8 inline-flex items-center justify-center border border-border-light bg-surface-modal text-text-secondary hover:border-red-300 hover:bg-red-50 hover:text-status-danger cursor-pointer shadow-block-xs"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </>
                      ) : (
                        <span className="h-6 inline-flex items-center bg-surface-subtle border border-border-light px-2 text-[11px] font-medium text-text-secondary capitalize">
                          {pm.role}
                        </span>
                      )}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        )}

        <p className="pt-2 border-t border-border-light text-[11px] text-text-muted">
          Removing a member or downgrading a role immediately updates active WebSocket sessions.
        </p>
      </div>
    </Modal>
  );
}
