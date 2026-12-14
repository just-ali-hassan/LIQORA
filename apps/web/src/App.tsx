import { AlertsScreen } from './components/AlertsScreen.js';
import { BacktestingScreen } from './components/BacktestingScreen.js';
import { BottomTabBar } from './components/BottomTabBar.js';
import { ChartWorkspaceSlot } from './components/ChartWorkspaceSlot.js';
import { CommandPalette } from './components/CommandPalette.js';
import { ExecutionControlsScreen } from './components/ExecutionControlsScreen.js';
import { JournalScreen } from './components/JournalScreen.js';
import { NavRail } from './components/NavRail.js';
import { OverviewScreen } from './components/OverviewScreen.js';
import { PaperTradingScreen } from './components/PaperTradingScreen.js';
import { PlaceholderScreen } from './components/PlaceholderScreen.js';
import { SafetyStatusBar } from './components/SafetyStatusBar.js';
import { SettingsScreen } from './components/SettingsScreen.js';
import { ShortcutHelpModal } from './components/ShortcutHelpModal.js';
import { SignalDetailsScreen } from './components/SignalDetailsScreen.js';
import { StrategyBuilderScreen } from './components/StrategyBuilderScreen.js';
import { ToastContainer } from './components/ToastContainer.js';
import { TypedConfirmDialog } from './components/TypedConfirmDialog.js';
import { useApprovalExecutionEnabled, useJournalAndAlertsEnabled } from './lib/feature-flags.js';
import { getScreenBadgeLabel, SCREEN_MAP } from './lib/screens.js';
import {
  AppStateProvider,
  useAppState,
  type AppStateProviderProps,
} from './state/AppStateContext.js';

function AppShell() {
  const { activeScreen } = useAppState();
  const journalAndAlertsEnabled = useJournalAndAlertsEnabled();
  const approvalExecutionEnabled = useApprovalExecutionEnabled();
  const screenDef = SCREEN_MAP[activeScreen];
  const resolvedBadge = getScreenBadgeLabel(screenDef, {
    journalAndAlertsEnabled,
    approvalExecutionEnabled,
  });

  return (
    <div className="flex h-full w-full flex-col overflow-hidden bg-bg-base text-text-primary">
      {/* Persistent Safety Status Bar — always visible on desktop, mobile, and Zen Mode */}
      <SafetyStatusBar />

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
