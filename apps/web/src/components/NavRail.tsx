import {
  Activity,
  Bell,
  BookOpen,
  CandlestickChart,
  FlaskConical,
  LayoutDashboard,
  Settings,
  ShieldCheck,
  SlidersHorizontal,
  Wallet,
  type LucideIcon,
} from 'lucide-react';
import {
  useApprovalExecutionEnabled,
  useJournalAndAlertsEnabled,
  useMobileVpsHardeningEnabled,
  useTurboExecutionEnabled,
} from '../lib/feature-flags.js';
import {
  getScreenBadgeLabel,
  getVisibleScreens,
  isScreenActive,
  type ScreenId,
} from '../lib/screens.js';
import { useAppState } from '../state/AppStateContext.js';

export const SCREEN_ICONS: Record<ScreenId, LucideIcon> = {
  overview: LayoutDashboard,
  chart: CandlestickChart,
  signals: Activity,
  strategy: SlidersHorizontal,
  backtest: FlaskConical,
  paper: Wallet,
  journal: BookOpen,
  alerts: Bell,
  execution: ShieldCheck,
  settings: Settings,
};

export function NavRail() {
  const { activeScreen, setScreen, zenMode, unreadAlertsCount, pendingApprovalsCount } =
    useAppState();
  const journalAndAlertsEnabled = useJournalAndAlertsEnabled();
  const approvalExecutionEnabled = useApprovalExecutionEnabled();
  const turboExecutionEnabled = useTurboExecutionEnabled();
  const mobileVpsHardeningEnabled = useMobileVpsHardeningEnabled();

  if (zenMode) {
    return null;
  }

  const visibleScreens = getVisibleScreens(journalAndAlertsEnabled);
  const flagOptions = {
    journalAndAlertsEnabled,
    approvalExecutionEnabled,
    mobileVpsHardeningEnabled,
  };

  return (
    <nav
      aria-label="Primary workspace navigation"
      className="z-40 hidden w-14 shrink-0 flex-col items-center justify-between border-r border-border-subtle bg-bg-surface py-3 md:flex"
      data-testid="desktop-nav-rail"
    >
      <div className="flex w-full flex-col items-center gap-1.5 px-1.5">
        {visibleScreens.map((screen) => {
          const Icon = SCREEN_ICONS[screen.id];
          const isActive = activeScreen === screen.id;
          const badgeLabel = getScreenBadgeLabel(screen, flagOptions);
          const screenReady = isScreenActive(screen, flagOptions);
          return (
            <div key={screen.id} className="relative">
              <button
                type="button"
                onClick={() => setScreen(screen.id)}
                aria-current={isActive ? 'page' : undefined}
                aria-label={`${screen.label} (${badgeLabel})`}
                title={`${screen.label} — ${badgeLabel}`}
                data-testid={`nav-rail-${screen.id}`}
                className={`flex h-11 w-11 items-center justify-center rounded-[10px] border transition-colors ${
                  isActive
                    ? 'border-accent bg-bg-overlay text-accent'
                    : 'border-transparent text-text-secondary hover:bg-bg-elevated hover:text-text-primary'
                }`}
              >
                <Icon className="h-5 w-5" aria-hidden="true" />
              </button>
              {screen.id === 'alerts' && journalAndAlertsEnabled && unreadAlertsCount > 0 && (
                <span
                  aria-hidden="true"
                  className="tabular-nums pointer-events-none absolute top-1 right-1 rounded-full bg-danger px-1 text-[9px] font-bold text-danger-on-fill"
                >
                  {unreadAlertsCount > 99 ? '99+' : unreadAlertsCount}
                </span>
              )}
              {screen.id === 'execution' &&
                approvalExecutionEnabled &&
                pendingApprovalsCount > 0 && (
                  <span
                    aria-hidden="true"
                    data-testid="nav-rail-execution-pending-badge"
                    className="tabular-nums pointer-events-none absolute top-1 right-1 rounded-full bg-warn px-1 text-[9px] font-bold text-warn-on-fill"
                  >
                    {pendingApprovalsCount > 99 ? '99+' : pendingApprovalsCount}
                  </span>
                )}
              {!screenReady && (
                <span
                  aria-hidden="true"
                  className="tabular-nums pointer-events-none absolute right-0.5 bottom-0.5 rounded bg-bg-base px-1 text-[9px] font-semibold text-neutral-text"
                >
                  P{screen.phase}
                </span>
              )}
            </div>
          );
        })}
      </div>

      <div className="px-1 text-center">
        <span className="tabular-nums text-[10px] font-semibold tracking-wider text-text-muted">
          {mobileVpsHardeningEnabled
            ? 'P10'
            : turboExecutionEnabled
              ? 'P9'
              : approvalExecutionEnabled
                ? 'P8'
                : journalAndAlertsEnabled
                  ? 'P7'
                  : 'P6'}
        </span>
      </div>
    </nav>
  );
}
