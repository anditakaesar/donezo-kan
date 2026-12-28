import { useEffect, useState } from 'react';
import { Bell, CheckCheck, Clock, MessageSquare, UserPlus, AtSign, X } from 'lucide-react';
import { defaultApiClient } from '../../api/client';
import type { Notification } from '../../types/auth';
import { formatRelativeTime } from '../../ui/presets';

function renderNotificationText(n: Notification): { headline: string; detail?: string } {
  const p = n.payload ?? {};
  const cardTitle = typeof p.cardTitle === 'string' ? p.cardTitle : 'a card';
  const boardName = typeof p.boardName === 'string' ? p.boardName : 'a board';
  const role = typeof p.role === 'string' ? p.role : 'member';
  const preview = typeof p.preview === 'string' ? p.preview : undefined;

  switch (n.type) {
    case 'card_assigned':
      return { headline: `You were assigned to "${cardTitle}"` };
    case 'card_mentioned':
      return { headline: `You were mentioned in "${cardTitle}"`, detail: preview };
    case 'card_commented':
      return { headline: `New comment on "${cardTitle}"`, detail: preview };
    case 'card_due_soon':
      return { headline: `"${cardTitle}" is due soon` };
    case 'board_invited':
      return { headline: `You were added as ${role} to "${boardName}"` };
    default:
      return { headline: 'Board activity update' };
  }
}

function NotificationIcon({ type }: { type: Notification['type'] }) {
  switch (type) {
    case 'card_assigned':
      return (
        <span className="h-8 w-8 bg-blue-100 border border-blue-200 text-blue-700 flex items-center justify-center shrink-0">
          <UserPlus className="h-4 w-4" />
        </span>
      );
    case 'card_mentioned':
      return (
        <span className="h-8 w-8 bg-violet-100 border border-violet-200 text-violet-700 flex items-center justify-center shrink-0">
          <AtSign className="h-4 w-4" />
        </span>
      );
    case 'card_commented':
      return (
        <span className="h-8 w-8 bg-teal-100 border border-teal-200 text-teal-700 flex items-center justify-center shrink-0">
          <MessageSquare className="h-4 w-4" />
        </span>
      );
    case 'card_due_soon':
      return (
        <span className="h-8 w-8 bg-amber-100 border border-amber-200 text-amber-700 flex items-center justify-center shrink-0">
          <Clock className="h-4 w-4" />
        </span>
      );
    default:
      return (
        <span className="h-8 w-8 bg-emerald-100 border border-emerald-200 text-emerald-700 flex items-center justify-center shrink-0">
          <Bell className="h-4 w-4" />
        </span>
      );
  }
}

/**
 * Notifications Inbox slide-over drawer.
 */
export function NotificationsDrawer({
  open,
  onClose,
  liveNotifications,
  unreadCount,
  onUnreadCountChange,
  onNavigateToBoard,
}: {
  open: boolean;
  onClose: () => void;
  liveNotifications: Notification[];
  unreadCount: number;
  onUnreadCountChange: (count: number) => void;
  onNavigateToBoard: (boardId: string, cardId?: string | null) => Promise<void>;
}) {
  const [items, setItems] = useState<Notification[]>([]);
  const [nextCursor, setNextCursor] = useState<string | undefined>(undefined);
  const [filter, setFilter] = useState<'all' | 'unread'>('all');
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);

  async function loadFirstPage() {
    setLoading(true);
    try {
      const page = await defaultApiClient.listNotifications({ limit: 25 });
      setItems(page.notifications);
      setNextCursor(page.nextCursor);
      onUnreadCountChange(page.unreadCount);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (open) {
      void loadFirstPage();
    }
  }, [open]);

  // Prepend live WebSocket notifications while drawer is open
  useEffect(() => {
    if (liveNotifications.length === 0) return;
    setItems((prev) => {
      const existing = new Set(prev.map((n) => n.id));
      const fresh = liveNotifications.filter((n) => !existing.has(n.id));
      if (fresh.length === 0) return prev;
      return [...fresh, ...prev];
    });
  }, [liveNotifications]);

  async function handleLoadMore() {
    if (!nextCursor || loadingMore) return;
    setLoadingMore(true);
    try {
      const page = await defaultApiClient.listNotifications({ cursor: nextCursor, limit: 25 });
      setItems((prev) => {
        const seen = new Set(prev.map((n) => n.id));
        return [...prev, ...page.notifications.filter((n) => !seen.has(n.id))];
      });
      setNextCursor(page.nextCursor);
      onUnreadCountChange(page.unreadCount);
    } finally {
      setLoadingMore(false);
    }
  }

  async function handleMarkAllRead() {
    await defaultApiClient.markNotificationsRead({ markAll: true });
    setItems((prev) => prev.map((n) => ({ ...n, isRead: true })));
    onUnreadCountChange(0);
  }

  async function handleClickNotification(n: Notification) {
    if (!n.isRead) {
      void defaultApiClient.markNotificationsRead({ id: n.id });
      setItems((prev) => prev.map((item) => (item.id === n.id ? { ...item, isRead: true } : item)));
      onUnreadCountChange(Math.max(0, unreadCount - 1));
    }
    onClose();
    await onNavigateToBoard(n.boardId, n.cardId);
  }

  if (!open) return null;

  const visible = filter === 'unread' ? items.filter((n) => !n.isRead) : items;

  return (
    <div className="fixed inset-0 z-40 flex justify-end">
      <div className="fixed inset-0 bg-black/35" onClick={onClose} />
      <aside
        role="dialog"
        aria-label="Notifications"
        className="relative z-10 mt-[52px] h-[calc(100vh-52px)] w-full max-w-[400px] bg-surface-modal text-text-primary shadow-block-lg border-l border-border-light flex flex-col"
      >
        <div className="px-4 py-3 border-b border-border-light flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <h2 className="text-base font-bold text-text-primary">Notifications</h2>
            {unreadCount > 0 && (
              <span className="h-6 inline-flex items-center bg-teal-50 border border-teal-200 px-2 text-[11px] font-semibold text-teal-800">
                {unreadCount} unread
              </span>
            )}
          </div>
          <div className="flex items-center gap-2">
            {unreadCount > 0 && (
              <button
                type="button"
                onClick={() => void handleMarkAllRead()}
                className="h-8 inline-flex items-center gap-1 border border-border-light bg-surface-subtle px-2.5 text-xs font-medium text-brand-primary hover:bg-surface-hover cursor-pointer"
              >
                <CheckCheck className="h-3.5 w-3.5" /> Mark all read
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="Close notifications"
              className="h-8 w-8 inline-flex items-center justify-center border border-transparent text-text-secondary hover:border-border-light hover:bg-surface-hover cursor-pointer"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Filter tabs */}
        <div className="px-4 py-2.5 border-b border-border-light flex items-center gap-2">
          <button
            type="button"
            onClick={() => setFilter('all')}
            className={`h-8 inline-flex items-center px-3 text-xs font-medium border cursor-pointer transition-colors ${
              filter === 'all'
                ? 'bg-brand-primary border-brand-primary-hover text-white shadow-block-xs'
                : 'bg-surface-subtle border-border-light text-text-secondary hover:bg-surface-hover'
            }`}
          >
            All
          </button>
          <button
            type="button"
            onClick={() => setFilter('unread')}
            className={`h-8 inline-flex items-center px-3 text-xs font-medium border cursor-pointer transition-colors ${
              filter === 'unread'
                ? 'bg-brand-primary border-brand-primary-hover text-white shadow-block-xs'
                : 'bg-surface-subtle border-border-light text-text-secondary hover:bg-surface-hover'
            }`}
          >
            Unread
          </button>
        </div>

        {/* Notification list */}
        <div className="flex-1 overflow-y-auto divide-y divide-border-light">
          {loading ? (
            <p className="py-10 text-center text-xs text-text-secondary">Loading notifications...</p>
          ) : visible.length === 0 ? (
            <div className="py-12 px-6 text-center text-xs text-text-secondary">
              <Bell className="h-7 w-7 mx-auto text-text-muted mb-2" />
              <p className="font-medium text-text-primary">All caught up</p>
              <p className="mt-1">
                {filter === 'unread' ? 'No unread notifications.' : 'No notifications yet.'}
              </p>
            </div>
          ) : (
            visible.map((n) => {
              const { headline, detail } = renderNotificationText(n);
              return (
                <button
                  key={n.id}
                  type="button"
                  onClick={() => void handleClickNotification(n)}
                  className={`w-full text-left px-4 py-3.5 flex items-start gap-3 hover:bg-surface-hover transition-colors cursor-pointer ${
                    n.isRead ? 'bg-surface-modal' : 'bg-teal-50'
                  }`}
                >
                  <div className="relative">
                    {!n.isRead && (
                      <span className="absolute -left-2 top-3 h-1.5 w-1.5 bg-brand-primary" />
                    )}
                    <NotificationIcon type={n.type} />
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="text-xs font-medium text-text-primary leading-snug">{headline}</p>
                    {detail && (
                      <p className="mt-1 text-[11px] text-text-secondary line-clamp-2">{detail}</p>
                    )}
                    <div className="mt-1.5 flex items-center gap-2 text-[11px] text-text-muted">
                      <span>{formatRelativeTime(n.createdAt)}</span>
                      <span className="bg-surface-subtle border border-border-light px-1.5 py-0.5 font-mono text-[10px]">
                        {n.type}
                      </span>
                    </div>
                  </div>
                </button>
              );
            })
          )}
        </div>

        {nextCursor && (
          <div className="p-3 border-t border-border-light">
            <button
              type="button"
              disabled={loadingMore}
              onClick={() => void handleLoadMore()}
              className="w-full h-9 inline-flex items-center justify-center border border-border-light bg-surface-modal text-xs font-medium text-text-primary hover:bg-surface-hover disabled:opacity-60 cursor-pointer shadow-block-xs"
            >
              {loadingMore ? 'Loading...' : 'Load older notifications'}
            </button>
          </div>
        )}
      </aside>
    </div>
  );
}
