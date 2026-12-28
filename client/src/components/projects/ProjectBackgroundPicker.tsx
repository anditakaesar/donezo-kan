import { Check, RotateCcw } from 'lucide-react';
import {
  PROJECT_BACKGROUND_PRESETS,
  isLightHex,
  isValidHexColor,
} from '../../ui/presets';

/**
 * Reusable blocky mini-Kanban cover artwork reflecting a project's background color
 * (or the active theme's default board canvas when `backgroundColor` is null/empty).
 */
export function ProjectCoverArtwork({
  backgroundColor,
  heightClass = 'h-16',
}: {
  backgroundColor?: string | null;
  heightClass?: string;
}) {
  const hasCustom = isValidHexColor(backgroundColor);
  const normalized = hasCustom ? backgroundColor!.trim().toUpperCase() : null;
  const isLightCustom = normalized ? isLightHex(normalized, 0.56) : false;

  const colClass = normalized
    ? isLightCustom
      ? 'bg-slate-900/12 border-slate-900/15'
      : 'bg-white/14 border-white/18'
    : 'bg-text-board/12 border-text-board/15';
  const cardClass = normalized
    ? isLightCustom
      ? 'bg-white/90'
      : 'bg-white/24'
    : 'bg-surface-modal/75';

  return (
    <div
      className={`${heightClass} w-full relative overflow-hidden border-b border-bg-tile-border p-2.5 flex items-start gap-2 select-none`}
      style={{ backgroundColor: normalized ?? 'var(--color-bg-board)' }}
      aria-hidden="true"
    >
      {/* Subtle blocky 3-column mini Kanban board silhouette */}
      <div className={`w-16 border p-1 space-y-1 shrink-0 ${colClass}`}>
        <div className={`h-2.5 w-full ${cardClass}`} />
        <div className={`h-2 w-4/5 ${cardClass}`} />
      </div>
      <div className={`w-16 border p-1 space-y-1 shrink-0 ${colClass}`}>
        <div className={`h-2 w-full ${cardClass}`} />
        <div className={`h-3 w-full ${cardClass}`} />
      </div>
      <div className={`w-14 border p-1 space-y-1 shrink-0 ${colClass}`}>
        <div className={`h-2 w-3/4 ${cardClass}`} />
      </div>
    </div>
  );
}

/**
 * Blocky Project Background selector with "Theme Default", 10 curated presets,
 * custom hex color input, and live mini-Kanban preview.
 */
export function ProjectBackgroundPicker({
  value,
  onChange,
}: {
  value: string | null;
  onChange: (next: string | null) => void;
}) {
  const normalized = isValidHexColor(value) ? value.trim().toUpperCase() : null;
  const matchedPreset = normalized
    ? PROJECT_BACKGROUND_PRESETS.find((p) => p.hex.toUpperCase() === normalized)
    : null;
  const isCustomHex = Boolean(normalized && !matchedPreset);

  return (
    <div className="space-y-2.5">
      <div className="flex items-center justify-between gap-2">
        <span className="block text-xs font-medium text-text-secondary">
          Project background
        </span>
        <span className="text-[11px] font-mono text-text-muted">
          {matchedPreset ? matchedPreset.name : normalized ? `Custom (${normalized})` : 'Theme default'}
        </span>
      </div>

      {/* Live Preview */}
      <div className="border border-border-light overflow-hidden shadow-block-xs">
        <ProjectCoverArtwork backgroundColor={normalized} heightClass="h-14" />
      </div>

      {/* Theme Default + Custom Color row */}
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={() => onChange(null)}
          className={`flex-1 h-8 inline-flex items-center justify-center gap-1.5 border px-2.5 text-xs font-medium transition-colors cursor-pointer ${
            normalized === null
              ? 'border-brand-primary bg-surface-subtle text-text-primary ring-1 ring-brand-primary'
              : 'border-border-light bg-surface-modal text-text-secondary hover:bg-surface-hover hover:text-text-primary'
          }`}
        >
          <RotateCcw className="h-3.5 w-3.5 shrink-0" />
          <span>Theme default</span>
          {normalized === null && <Check className="h-3.5 w-3.5 text-brand-primary shrink-0" />}
        </button>

        <label
          className={`h-8 inline-flex items-center gap-2 border px-2.5 text-xs font-medium cursor-pointer transition-colors ${
            isCustomHex
              ? 'border-brand-primary bg-surface-subtle text-text-primary ring-1 ring-brand-primary'
              : 'border-border-light bg-surface-modal text-text-secondary hover:bg-surface-hover hover:text-text-primary'
          }`}
        >
          <input
            type="color"
            aria-label="Pick custom background color"
            value={normalized ?? '#1E293B'}
            onChange={(e) => onChange(e.target.value.toUpperCase())}
            className="h-4 w-5 border border-border-light p-0 bg-transparent cursor-pointer"
          />
          <span>Custom</span>
        </label>
      </div>

      {/* Curated Swatches */}
      <div className="grid grid-cols-5 gap-2">
        {PROJECT_BACKGROUND_PRESETS.map((preset) => {
          const active = normalized === preset.hex.toUpperCase();
          const light = isLightHex(preset.hex, 0.56);
          return (
            <button
              key={preset.hex}
              type="button"
              title={`${preset.name} (${preset.hex})`}
              aria-label={`Select ${preset.name} background`}
              aria-pressed={active}
              onClick={() => onChange(preset.hex.toUpperCase())}
              className={`h-8 border flex items-center justify-center transition-transform hover:scale-[1.03] cursor-pointer shadow-block-xs ${
                active
                  ? 'border-brand-primary ring-2 ring-brand-primary ring-offset-1'
                  : 'border-border-light'
              }`}
              style={{ backgroundColor: preset.hex }}
            >
              {active && (
                <Check
                  className={`h-3.5 w-3.5 ${light ? 'text-slate-900' : 'text-white'}`}
                />
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
}
