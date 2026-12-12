import { ArrowLeft, Layers } from 'lucide-react';
import type { ScreenDefinition } from '../lib/screens.js';
import { useAppState } from '../state/AppStateContext.js';
import { SCREEN_ICONS } from './NavRail.js';

export interface PlaceholderScreenProps {
  readonly screen: ScreenDefinition;
}

export function PlaceholderScreen({ screen }: PlaceholderScreenProps) {
  const { setScreen } = useAppState();
  const Icon = SCREEN_ICONS[screen.id];

  return (
    <section
      className="flex flex-1 items-center justify-center p-4 md:p-8"
      aria-labelledby={`placeholder-title-${screen.id}`}
      data-testid={`placeholder-screen-${screen.id}`}
    >
      <div className="w-full max-w-xl rounded-[14px] border border-border-subtle bg-bg-surface p-6 md:p-8">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="flex h-11 w-11 items-center justify-center rounded-[10px] border border-border-strong bg-bg-elevated text-accent">
              <Icon className="h-5 w-5" aria-hidden="true" />
            </div>
            <div>
              <h1
                id={`placeholder-title-${screen.id}`}
                className="text-xl font-semibold text-text-primary"
              >
                {screen.label}
              </h1>
            </div>
          </div>

          <span
            className="inline-flex items-center gap-1.5 rounded-full border border-border-strong bg-bg-elevated px-3 py-1 text-xs font-semibold text-neutral-text"
            data-testid={`planned-badge-${screen.id}`}
          >
            <Layers className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{screen.plannedBadge}</span>
          </span>
        </div>

        <p className="mt-4 text-sm leading-relaxed text-text-secondary">{screen.summary}</p>

        <div className="mt-5 rounded-[10px] border border-border-subtle bg-bg-elevated p-4">
          <h2 className="text-xs font-semibold tracking-wider text-text-secondary uppercase">
            Scheduled Capabilities
          </h2>
          <ul className="mt-2.5 space-y-2 text-sm text-text-primary">
            {screen.capabilities.map((item) => (
              <li key={item} className="flex items-start gap-2">
                <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-neutral-state" />
                <span>{item}</span>
              </li>
            ))}
          </ul>
        </div>

        <div className="mt-6 flex items-center justify-end">
          <button
            type="button"
            onClick={() => setScreen('chart')}
            className="inline-flex min-h-[44px] items-center gap-2 rounded-[8px] bg-accent-strong px-4 py-2 text-sm font-semibold text-accent-on-fill hover:opacity-90"
            data-testid="back-to-chart-btn"
          >
            <ArrowLeft className="h-4 w-4" aria-hidden="true" />
            <span>Back to Chart</span>
          </button>
        </div>
      </div>
    </section>
  );
}
