import { useEffect, type ReactNode } from 'react';
import { X, WifiOff, RefreshCw, AlertTriangle, Info } from 'lucide-react';
import type { SyncEngineStatus } from '../../sync/SyncEngine';
import type { SyncNotice } from '../../types/sync';
import { getAvatarColor, getInitials } from '../../ui/presets';

export function BrandLogo({
  size = 'md',
  showWordmark = true,
  hideWordmarkOnNarrow = false,
}: {
  size?: 'sm' | 'md' | 'lg';
  showWordmark?: boolean;
  hideWordmarkOnNarrow?: boolean;
}) {
  const box = size === 'lg' ? 'h-11 w-11' : size === 'sm' ? 'h-7 w-7' : 'h-8 w-8';
  const textSize = size === 'lg' ? 'text-xl' : 'text-[15px]';
  return (
    <div className="inline-flex items-center gap-2.5 select-none">
      <div
        className={`${box} bg-brand-primary flex items-center justify-center shadow-block-xs border border-white/15 shrink-0`}
        aria-hidden="true"
      >
        <svg viewBox="0 0 24 24" className="w-5 h-5" fill="none">
          <rect x="4" y="5" width="3.5" height="14" fill="#FFFFFF" />
          <rect x="10.25" y="5" width="3.5" height="9.5" fill="var(--color-brand-accent)" />
          <rect x="16.5" y="5" width="3.5" height="12" fill="#FFFFFF" />
        </svg>
      </div>
      {showWordmark && (
        <span
          className={`${textSize} font-bold tracking-tight text-text-inverse ${
            hideWordmarkOnNarrow ? 'hidden min-[375px]:inline' : ''
          }`}
        >
          Donezo
        </span>
      )}
    </div>
  );
}

export function Avatar({
  name,
  seed,
  size = 'sm',
  ring = false,
  title,
}: {
  name: string;
  seed?: string;
  size?: 'xs' | 'sm' | 'md' | 'lg';
  ring?: boolean;
  title?: string;
}) {
  const dims =
    size === 'xs'
      ? 'h-5 w-5 text-[9px]'
      : size === 'sm'
        ? 'h-6 w-6 text-[10px]'
        : size === 'lg'
          ? 'h-12 w-12 text-base'
          : 'h-8 w-8 text-xs';
  const bg = getAvatarColor(seed || name);
  return (
    <span
      title={title ?? name}
      className={`${dims} inline-flex items-center justify-center font-semibold text-white shrink-0 select-none shadow-block-xs ${
        ring ? 'ring-2 ring-white' : ''
      }`}
      style={{ backgroundColor: bg }}
    >
      {getInitials(name)}
    </span>
  );
}

export function Modal({
  open,
  onClose,
  title,
  maxWidthClass = 'max-w-lg',
  children,
  hideHeader = false,
  disableBackdropClose = false,
}: {
  open: boolean;
  onClose: () => void;
  title?: string;
  maxWidthClass?: string;
  children: ReactNode;
  hideHeader?: boolean;
  disableBackdropClose?: boolean;
}) {
  useEffect(() => {
    if (!open || disableBackdropClose) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose, disableBackdropClose]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-3 sm:p-4 overflow-y-auto"
      onMouseDown={(e) => {
        if (!disableBackdropClose && e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className={`relative w-full ${maxWidthClass} bg-surface-modal text-text-primary shadow-block-lg border border-border-light my-auto`}
      >
        {!hideHeader && (
          <div className="flex items-center justify-between px-5 py-3.5 border-b border-border-light">
            <h2 className="text-[15px] font-semibold text-text-primary">{title}</h2>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close modal"
              className="h-8 w-8 inline-flex items-center justify-center border border-transparent text-text-secondary hover:border-border-light hover:bg-surface-hover hover:text-text-primary transition-colors cursor-pointer"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        )}
        {children}
      </div>
    </div>
  );
}

export function SyncStatusPill({
  status,
  compact = false,
}: {
  status: SyncEngineStatus | null;
  compact?: boolean;
}) {
  if (!status) return null;

  const isOffline = status.wsStatus === 'offline' || status.wsStatus === 'disconnected';
  const isAuthExpired = status.authState === 'reauth_required' || status.wsStatus === 'auth_expired';
  const isSyncing = status.wsStatus === 'connecting' || (status.totalPendingOps > 0 && !isOffline && !isAuthExpired);

  let dotColor = 'bg-status-synced';
  let pillStyle = 'bg-emerald-950/60 border-emerald-500/35 text-emerald-100';
  let label = 'Synced';

  if (isAuthExpired) {
    dotColor = 'bg-status-danger';
    pillStyle = 'bg-red-950/70 border-red-500/40 text-red-100';
    label = `Re-auth needed${status.totalPendingOps > 0 ? ` · ${status.totalPendingOps} pending` : ''}`;
  } else if (isOffline) {
    dotColor = 'bg-status-offline';
    pillStyle = 'bg-amber-950/70 border-amber-500/40 text-amber-100';
    label =
      status.totalPendingOps > 0
        ? `Offline · ${status.totalPendingOps} pending`
        : 'Offline';
  } else if (isSyncing) {
    dotColor = 'bg-status-syncing animate-pulse';
    pillStyle = 'bg-blue-950/70 border-blue-500/40 text-blue-100';
    label =
      status.totalPendingOps > 0
        ? `Syncing · ${status.totalPendingOps} pending`
        : 'Connecting...';
  }

  const roleHint = status.isLeader ? 'Leader Tab' : 'Follower Tab';

  if (compact) {
    return (
      <span
        title={`${label} · ${roleHint}`}
        className={`inline-flex items-center justify-center h-9 w-9 border shadow-block-xs ${pillStyle}`}
      >
        <span className={`h-2 w-2 ${dotColor}`} />
      </span>
    );
  }

  return (
    <span
      title={`${label} · ${roleHint}`}
      className={`inline-flex items-center gap-2 h-9 border px-3 text-xs font-medium shadow-block-xs ${pillStyle}`}
    >
      {isOffline ? (
        <WifiOff className="h-3.5 w-3.5 text-status-offline shrink-0" />
      ) : isSyncing ? (
        <RefreshCw className="h-3.5 w-3.5 text-status-syncing animate-spin shrink-0" />
      ) : (
        <span className={`h-2 w-2 shrink-0 ${dotColor}`} />
      )}
      <span className="leading-none whitespace-nowrap">{label}</span>
      {(isOffline || isSyncing) && (
        <span className="hidden lg:inline text-[11px] opacity-75 leading-none whitespace-nowrap">
          · {roleHint}
        </span>
      )}
    </span>
  );
}

export function SyncToastStack({
  notices,
  onDismiss,
}: {
  notices: SyncNotice[];
  onDismiss: (id: string) => void;
}) {
  if (notices.length === 0) return null;

  return (
    <div className="fixed bottom-4 left-4 z-50 flex flex-col gap-2 max-w-sm w-[calc(100vw-2rem)] pointer-events-none">
      {notices.slice(0, 3).map((n) => {
        const accent =
          n.level === 'error'
            ? 'border-l-status-danger'
            : n.level === 'warning'
              ? 'border-l-status-offline'
              : 'border-l-status-syncing';
        return (
          <div
            key={n.id}
            className={`pointer-events-auto flex items-start gap-2.5 bg-[#1E293B] text-slate-100 px-3.5 py-3 shadow-block-lg border border-slate-700 border-l-4 ${accent}`}
          >
            {n.level === 'error' || n.level === 'warning' ? (
              <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5 text-amber-400" />
            ) : (
              <Info className="h-4 w-4 shrink-0 mt-0.5 text-blue-400" />
            )}
            <div className="flex-1 min-w-0 text-xs leading-relaxed">
              <p className="font-medium text-white">{n.message}</p>
            </div>
            <button
              type="button"
              onClick={() => onDismiss(n.id)}
              aria-label="Dismiss notification"
              className="text-slate-400 hover:text-white p-0.5 cursor-pointer"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        );
      })}
    </div>
  );
}
