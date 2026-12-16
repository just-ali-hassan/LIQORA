import { MoreHorizontal, X } from 'lucide-react';
import {
  useApprovalExecutionEnabled,
  useJournalAndAlertsEnabled,
  useMobileVpsHardeningEnabled,
} from '../lib/feature-flags.js';
import {
  SCREEN_MAP,
  getScreenBadgeLabel,
  getVisibleMobileMoreScreenIds,
  getVisibleMobilePrimaryTabIds,
} from '../lib/screens.js';
import { useAppState } from '../state/AppStateContext.js';
import { SCREEN_ICONS } from './NavRail.js';

export function BottomTabBar() {
  const { activeScreen, setScreen, zenMode, moreSheetOpen, setMoreSheetOpen } = useAppState();
  const journalAndAlertsEnabled = useJournalAndAlertsEnabled();
  const approvalExecutionEnabled = useApprovalExecutionEnabled();
  const mobileVpsHardeningEnabled = useMobileVpsHardeningEnabled();
  const flagOptions = {
    journalAndAlertsEnabled,
    approvalExecutionEnabled,
    mobileVpsHardeningEnabled,
  };

  if (zenMode) {
    return null;
  }

  const primaryTabIds = getVisibleMobilePrimaryTabIds(journalAndAlertsEnabled);
  const moreScreenIds = getVisibleMobileMoreScreenIds(journalAndAlertsEnabled);
  const isMoreActive = moreScreenIds.includes(activeScreen);

  return (
    <>
      <nav
        aria-label="Mobile bottom navigation"
        className="z-40 flex shrink-0 items-center justify-around border-t border-border-subtle bg-bg-surface px-1 pb-[env(safe-area-inset-bottom)] md:hidden"
        data-testid="mobile-bottom-tab-bar"
      >
        {primaryTabIds.map((screenId) => {
          const screen = SCREEN_MAP[screenId];
          const Icon = SCREEN_ICONS[screenId];
          const isActive = activeScreen === screenId;
          return (
            <button
              key={screenId}
              type="button"
              onClick={() => setScreen(screenId)}
              aria-current={isActive ? 'page' : undefined}
              data-testid={`mobile-tab-${screenId}`}
              className={`flex min-h-[56px] min-w-[44px] flex-1 flex-col items-center justify-center gap-0.5 rounded-[6px] px-1 text-[11px] font-medium ${
                isActive ? 'text-accent-strong' : 'text-text-secondary'
              }`}
            >
              <Icon className="h-5 w-5" aria-hidden="true" />
              <span>{screen.mobileLabel}</span>
            </button>
          );
        })}

        <button
          type="button"
          onClick={() => setMoreSheetOpen(true)}
          aria-expanded={moreSheetOpen}
          data-testid="mobile-tab-more"
          className={`flex min-h-[56px] min-w-[44px] flex-1 flex-col items-center justify-center gap-0.5 rounded-[6px] px-1 text-[11px] font-medium ${
            isMoreActive ? 'text-accent-strong' : 'text-text-secondary'
          }`}
        >
          <MoreHorizontal className="h-5 w-5" aria-hidden="true" />
          <span>More</span>
        </button>
      </nav>

      {/* Mobile More Sheet */}
      {moreSheetOpen && (
        <div
          className="fixed inset-0 z-60 flex items-end bg-bg-base/80 md:hidden"
          role="dialog"
          aria-modal="true"
          aria-label="Additional screens"
          data-testid="mobile-more-sheet"
        >
          <div className="w-full rounded-t-[14px] border-t border-border-strong bg-bg-surface p-4 pb-[calc(1rem+env(safe-area-inset-bottom))]">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-base font-semibold text-text-primary">Workspace Screens</h2>
              <button
                type="button"
                onClick={() => setMoreSheetOpen(false)}
                className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-sm border border-border-subtle text-text-secondary"
                aria-label="Close workspace screens menu"
              >
                <X className="h-5 w-5" aria-hidden="true" />
              </button>
            </div>
            <div className="space-y-2">
              {moreScreenIds.map((screenId) => {
                const screen = SCREEN_MAP[screenId];
                const Icon = SCREEN_ICONS[screenId];
                const isActive = activeScreen === screenId;
                return (
                  <button
                    key={screenId}
                    type="button"
                    onClick={() => setScreen(screenId)}
                    data-testid={`mobile-more-${screenId}`}
                    className={`flex min-h-[48px] w-full items-center justify-between rounded-[10px] border px-3 py-2 text-left ${
                      isActive
                        ? 'border-accent bg-bg-overlay text-text-primary'
                        : 'border-border-subtle bg-bg-elevated text-text-primary'
                    }`}
                  >
                    <span className="flex items-center gap-3 text-sm font-medium">
                      <Icon className="h-4 w-4 text-accent" aria-hidden="true" />
                      <span>{screen.label}</span>
                    </span>
                    <span className="rounded-full border border-border-strong bg-bg-base px-2.5 py-0.5 text-[11px] font-medium text-neutral-text">
                      {getScreenBadgeLabel(screen, flagOptions)}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
