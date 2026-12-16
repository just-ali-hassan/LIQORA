import { RefreshCw, WifiOff } from 'lucide-react';
import { AlertsScreen } from './components/AlertsScreen.js';
import { BacktestingScreen } from './components/BacktestingScreen.js';
import { BottomTabBar } from './components/BottomTabBar.js';
import { ChartWorkspaceSlot } from './components/ChartWorkspaceSlot.js';
import { CommandPalette } from './components/CommandPalette.js';
import { ExecutionControlsScreen } from './components/ExecutionControlsScreen.js';
import { JournalScreen } from './components/JournalScreen.js';
import { NavRail } from './components/NavRail.js';
import { OverviewScreen } from './components/OverviewScreen.js';
import { OwnerAuthGate } from './components/OwnerAuthGate.js';
import { PaperTradingScreen } from './components/PaperTradingScreen.js';
import { PlaceholderScreen } from './components/PlaceholderScreen.js';
import { SafetyStatusBar } from './components/SafetyStatusBar.js';
import { SettingsScreen } from './components/SettingsScreen.js';
import { ShortcutHelpModal } from './components/ShortcutHelpModal.js';
import { SignalDetailsScreen } from './components/SignalDetailsScreen.js';
import { StrategyBuilderScreen } from './components/StrategyBuilderScreen.js';
import { ToastContainer } from './components/ToastContainer.js';
import { TypedConfirmDialog } from './components/TypedConfirmDialog.js';
import {
  useApprovalExecutionEnabled,
  useJournalAndAlertsEnabled,
  useMobileVpsHardeningEnabled,
} from './lib/feature-flags.js';
import { getScreenBadgeLabel, SCREEN_MAP } from './lib/screens.js';
import {
  AppStateProvider,
  useAppState,
  type AppStateProviderProps,
} from './state/AppStateContext.js';

function AppShell() {
  const { activeScreen, isOffline, authGateRequired, refreshBootstrap } = useAppState();
  const journalAndAlertsEnabled = useJournalAndAlertsEnabled();
  const approvalExecutionEnabled = useApprovalExecutionEnabled();
  const mobileVpsHardeningEnabled = useMobileVpsHardeningEnabled();
  const screenDef = SCREEN_MAP[activeScreen];
  const resolvedBadge = getScreenBadgeLabel(screenDef, {
    journalAndAlertsEnabled,
    approvalExecutionEnabled,
    mobileVpsHardeningEnabled,
  });

  return (
    <div className="flex h-full w-full flex-col overflow-hidden bg-bg-base text-text-primary">
      {/* Persistent Safety Status Bar — always visible on desktop, mobile, and Zen Mode */}
      <SafetyStatusBar />

      {/* Global Offline Read-Only Banner */}
      {isOffline && (
        <div
          role="status"
          aria-live="polite"
          data-testid="offline-readonly-banner"
          className="warn-striped-subtle flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-warn px-3 py-1.5 text-xs"
        >
          <div className="flex min-w-0 items-center gap-2">
            <WifiOff className="h-4 w-4 shrink-0 text-warn-text" aria-hidden="true" />
            <span className="font-semibold text-text-primary">
              Offline Read-Only Mode — Cached views remain accessible; mutating actions (orders,
              approvals, Turbo arming, backups, journal writes) are safely disabled.
            </span>
          </div>
          <button
            type="button"
            onClick={() => {
              void refreshBootstrap();
            }}
            data-testid="offline-retry-btn"
            className="inline-flex min-h-[44px] items-center gap-1.5 rounded-[6px] border border-border-strong bg-bg-surface px-3 py-1 text-xs font-semibold text-text-primary hover:bg-bg-overlay md:min-h-[32px]"
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Retry</span>
          </button>
        </div>
      )}

      {authGateRequired ? (
        <main className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
          <OwnerAuthGate />
        </main>
      ) : (
        <>
          <div className="flex min-h-0 flex-1 overflow-hidden">
            <NavRail />

            <main className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
              {activeScreen === 'overview' ? (
                <OverviewScreen />
              ) : activeScreen === 'chart' ? (
                <ChartWorkspaceSlot />
              ) : activeScreen === 'signals' ? (
                <SignalDetailsScreen />
              ) : activeScreen === 'strategy' ? (
                <StrategyBuilderScreen />
              ) : activeScreen === 'backtest' ? (
                <BacktestingScreen />
              ) : activeScreen === 'paper' ? (
                <PaperTradingScreen />
              ) : activeScreen === 'journal' && journalAndAlertsEnabled ? (
                <JournalScreen />
              ) : activeScreen === 'alerts' && journalAndAlertsEnabled ? (
                <AlertsScreen />
              ) : activeScreen === 'execution' && approvalExecutionEnabled ? (
                <ExecutionControlsScreen />
              ) : activeScreen === 'settings' ? (
                <SettingsScreen />
              ) : (
                <PlaceholderScreen screen={{ ...screenDef, plannedBadge: resolvedBadge }} />
              )}
            </main>
          </div>

          <BottomTabBar />
        </>
      )}

      <ToastContainer />
      <CommandPalette />
      <ShortcutHelpModal />
      <TypedConfirmDialog />
    </div>
  );
}

export type AppProps = Omit<AppStateProviderProps, 'children'>;

export function App(props: AppProps) {
  return (
    <AppStateProvider {...props}>
      <AppShell />
    </AppStateProvider>
  );
}
