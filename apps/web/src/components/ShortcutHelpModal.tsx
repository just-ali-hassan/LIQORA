import { Keyboard, X } from 'lucide-react';
import { useAppState } from '../state/AppStateContext.js';

const SHORTCUT_ROWS = [
  {
    keys: 'Ctrl+K / Cmd+K',
    description: 'Open Command Palette (screens, theme, timezone, safety)',
  },
  { keys: '1 / 2 / 3 / 4', description: 'Switch timeframe (15m / 1h / 4h / 1D)' },
  { keys: 'O', description: 'Hide or restore all SMC/ICT deterministic overlays' },
  { keys: 'T', description: 'Cycle display timezone (NY -> KHI -> UTC)' },
  { keys: 'Z', description: 'Toggle Zen / Focus Mode (Safety Status Bar stays visible)' },
  { keys: '?', description: 'Toggle Keyboard Shortcuts help sheet' },
  { keys: 'Esc', description: 'Close active palette, dialog, or mobile sheet' },
] as const;

export function ShortcutHelpModal() {
  const { shortcutHelpOpen, setShortcutHelpOpen } = useAppState();

  if (!shortcutHelpOpen) {
    return null;
  }

  return (
    <div
      className="fixed inset-0 z-60 flex items-center justify-center bg-bg-base/80 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="shortcuts-help-title"
      data-testid="shortcut-help-modal"
    >
      <div className="w-full max-w-md rounded-[14px] border border-border-strong bg-bg-surface p-5 shadow-xl">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Keyboard className="h-5 w-5 text-accent" aria-hidden="true" />
            <h2 id="shortcuts-help-title" className="text-base font-semibold text-text-primary">
              Keyboard Shortcuts
            </h2>
          </div>
          <button
            type="button"
            onClick={() => setShortcutHelpOpen(false)}
            className="inline-flex min-h-[36px] min-w-[36px] items-center justify-center rounded-sm text-text-secondary hover:bg-bg-overlay hover:text-text-primary"
            aria-label="Close keyboard shortcuts"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <dl className="mt-4 space-y-2.5 text-xs">
          {SHORTCUT_ROWS.map((row) => (
            <div
              key={row.keys}
              className="flex items-center justify-between gap-3 rounded-[8px] border border-border-subtle bg-bg-elevated px-3 py-2"
            >
              <dt className="text-text-secondary">{row.description}</dt>
              <dd className="tabular-nums shrink-0 rounded border border-border-strong bg-bg-base px-2 py-0.5 font-semibold text-text-primary">
                {row.keys}
              </dd>
            </div>
          ))}
        </dl>

        <p className="mt-3 text-[11px] text-text-secondary">
          Note: Single-key shortcuts pause automatically while typing inside input fields. Emergency
          Stop has no single-key hotkey to prevent accidental triggers.
        </p>
      </div>
    </div>
  );
}
