import { useEffect, useMemo, useRef, useState } from 'react';
import { Clock, Command, Eye, Keyboard, Moon, ShieldAlert, Sun, X } from 'lucide-react';
import {
  useApprovalExecutionEnabled,
  useJournalAndAlertsEnabled,
  useTurboExecutionEnabled,
} from '../lib/feature-flags.js';
import { formatCompactProvenanceLabel } from '../lib/provenance.js';
import { getScreenBadgeLabel, getVisibleScreens } from '../lib/screens.js';
import { TIMEZONE_OPTIONS } from '../lib/timezone.js';
import { useAppState } from '../state/AppStateContext.js';
import { SCREEN_ICONS } from './NavRail.js';

interface PaletteAction {
  readonly id: string;
  readonly group: 'Symbols' | 'Timeframes' | 'Navigation' | 'Preferences' | 'Safety';
  readonly label: string;
  readonly keywords: string;
  readonly badge?: string;
  readonly run: () => void;
}

export function CommandPalette() {
  const {
    commandPaletteOpen,
    setCommandPaletteOpen,
    setScreen,
    openTurboControls,
    watchlist,
    activeSymbol,
    setActiveSymbol,
    activeTimeframe,
    setActiveTimeframe,
    toggleHideAllOverlays,
    overlayVisibility,
    uiSettings,
    updateUi,
    toggleZenMode,
    zenMode,
    emergencyStopEngaged,
    triggerEmergencyStop,
    setDisarmDialogOpen,
    setShortcutHelpOpen,
  } = useAppState();

  const [query, setQuery] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const journalAndAlertsEnabled = useJournalAndAlertsEnabled();
  const approvalExecutionEnabled = useApprovalExecutionEnabled();
  const turboExecutionEnabled = useTurboExecutionEnabled();

  useEffect(() => {
    if (commandPaletteOpen) {
      setQuery('');
      setSelectedIndex(0);
      inputRef.current?.focus();
    }
  }, [commandPaletteOpen]);

  const actions = useMemo<PaletteAction[]>(() => {
    const symbolList =
      watchlist.length > 0
        ? watchlist.map((w) => w.symbol)
        : ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'XAUUSD', 'EURUSD', 'NAS100'];

    const symbolActions: PaletteAction[] = symbolList.map((symbol) => {
      const prov = watchlist.find((w) => w.symbol === symbol)?.provenance;
      const sourceBadge = prov ? formatCompactProvenanceLabel(prov) : 'MOCK';
      return {
        id: `sym-${symbol}`,
        group: 'Symbols',
        label: `Switch Symbol: ${symbol}`,
        keywords: `symbol chart ${symbol} ${sourceBadge}`,
        badge: activeSymbol === symbol ? 'Active' : sourceBadge,
        run: () => {
          setActiveSymbol(symbol);
          setScreen('chart');
          setCommandPaletteOpen(false);
        },
      };
    });

    const tfActions: PaletteAction[] = (['15m', '1h', '4h', '1D'] as const).map((tf) => ({
      id: `tf-${tf}`,
      group: 'Timeframes',
      label: `Set Timeframe: ${tf}`,
      keywords: `timeframe tf ${tf}`,
      badge: activeTimeframe === tf ? 'Active' : tf,
      run: () => {
        setActiveTimeframe(tf);
        setScreen('chart');
        setCommandPaletteOpen(false);
      },
    }));

    const flagOptions = { journalAndAlertsEnabled, approvalExecutionEnabled };
    const navActions: PaletteAction[] = getVisibleScreens(journalAndAlertsEnabled).map((screen) => {
      const badgeLabel = getScreenBadgeLabel(screen, flagOptions);
      return {
        id: `nav-${screen.id}`,
        group: 'Navigation',
        label: `Go to ${screen.label}`,
        keywords: `${screen.id} ${screen.label} ${badgeLabel}`,
        badge: badgeLabel,
        run: () => {
          setScreen(screen.id);
          setCommandPaletteOpen(false);
        },
      };
    });
    if (approvalExecutionEnabled) {
      navActions.push({
        id: 'nav-turbo-execution',
        group: 'Navigation',
        label: 'Go to Turbo Execution Controls',
        keywords: 'turbo auto execution policy soak gate arm disarm phase 9',
        badge: turboExecutionEnabled ? 'Phase 9' : 'Planned — Phase 9',
        run: () => {
          openTurboControls();
          setCommandPaletteOpen(false);
        },
      });
    }

    const tzActions: PaletteAction[] = TIMEZONE_OPTIONS.map((tz) => ({
      id: `tz-${tz.value}`,
      group: 'Preferences',
      label: `Set Timezone: ${tz.label}`,
      keywords: `timezone tz ${tz.shortLabel} ${tz.value}`,
      badge: uiSettings.timezone === tz.value ? 'Active' : tz.shortLabel,
      run: () => {
        void updateUi({ timezone: tz.value });
        setCommandPaletteOpen(false);
      },
    }));

    const prefActions: PaletteAction[] = [
      {
        id: 'theme-toggle',
        group: 'Preferences',
        label: `Switch Theme to ${uiSettings.theme === 'dark' ? 'Light' : 'Dark'}`,
        keywords: 'theme dark light appearance',
        badge: uiSettings.theme,
        run: () => {
          void updateUi({ theme: uiSettings.theme === 'dark' ? 'light' : 'dark' });
          setCommandPaletteOpen(false);
        },
      },
      {
        id: 'color-blind-toggle',
        group: 'Preferences',
        label: `${uiSettings.colorBlindMode ? 'Disable' : 'Enable'} Color-Blind Safe Palette`,
        keywords: 'color blind palette accessibility blue orange',
        badge: uiSettings.colorBlindMode ? 'On' : 'Off',
        run: () => {
          void updateUi({ colorBlindMode: !uiSettings.colorBlindMode });
          setCommandPaletteOpen(false);
        },
      },
      {
        id: 'overlays-hide-all',
        group: 'Preferences',
        label: overlayVisibility.hideAll
          ? 'Show All SMC/ICT Overlays'
          : 'Hide All SMC/ICT Overlays',
        keywords: 'overlay layers smc ict hide show O',
        badge: 'O',
        run: () => {
          toggleHideAllOverlays();
          setCommandPaletteOpen(false);
        },
      },
      {
        id: 'zen-toggle',
        group: 'Preferences',
        label: zenMode ? 'Exit Zen Mode' : 'Enter Zen Mode',
        keywords: 'zen focus mode layout Z',
        badge: 'Z',
        run: () => {
          toggleZenMode();
          setCommandPaletteOpen(false);
        },
      },
      {
        id: 'shortcuts-help',
        group: 'Preferences',
        label: 'Show Keyboard Shortcuts',
        keywords: 'keyboard shortcuts help ?',
        badge: '?',
        run: () => {
          setCommandPaletteOpen(false);
          setShortcutHelpOpen(true);
        },
      },
    ];

    const safetyActions: PaletteAction[] = [
      emergencyStopEngaged
        ? {
            id: 'safety-disarm',
            group: 'Safety',
            label: 'Disarm Emergency Stop (Requires DISARM phrase)',
            keywords: 'emergency stop disarm safety e-stop',
            badge: 'DISARM',
            run: () => {
              setCommandPaletteOpen(false);
              setDisarmDialogOpen(true);
            },
          }
        : {
            id: 'safety-estop',
            group: 'Safety',
            label: 'Engage Emergency Stop Immediately',
            keywords: 'emergency stop halt e-stop safety',
            badge: '1-TAP',
            run: () => {
              setCommandPaletteOpen(false);
              void triggerEmergencyStop();
            },
          },
    ];

    return [
      ...symbolActions,
      ...tfActions,
      ...navActions,
      ...prefActions,
      ...tzActions,
      ...safetyActions,
    ];
  }, [
    activeSymbol,
    activeTimeframe,
    approvalExecutionEnabled,
    emergencyStopEngaged,
    openTurboControls,
    overlayVisibility.hideAll,
    setActiveSymbol,
    setActiveTimeframe,
    setCommandPaletteOpen,
    turboExecutionEnabled,
    setDisarmDialogOpen,
    setScreen,
    setShortcutHelpOpen,
    toggleHideAllOverlays,
    toggleZenMode,
    triggerEmergencyStop,
    uiSettings.colorBlindMode,
    uiSettings.theme,
    uiSettings.timezone,
    updateUi,
    watchlist,
    zenMode,
    journalAndAlertsEnabled,
  ]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) {
      return actions;
    }
    return actions.filter(
      (item) => item.label.toLowerCase().includes(q) || item.keywords.toLowerCase().includes(q),
    );
  }, [actions, query]);

  if (!commandPaletteOpen) {
    return null;
  }

  return (
    <div
      className="fixed inset-0 z-60 flex items-start justify-center bg-bg-base/80 p-4 pt-16 md:pt-24"
      role="dialog"
      aria-modal="true"
      aria-label="Command Palette"
      data-testid="command-palette"
    >
      <div className="w-full max-w-lg overflow-hidden rounded-[14px] border border-border-strong bg-bg-surface shadow-2xl">
        <div className="flex items-center gap-2.5 border-b border-border-subtle px-3.5 py-2.5">
          <Command className="h-4 w-4 shrink-0 text-accent" aria-hidden="true" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setSelectedIndex(0);
            }}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                setSelectedIndex((prev) =>
                  filtered.length === 0 ? 0 : (prev + 1) % filtered.length,
                );
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setSelectedIndex((prev) =>
                  filtered.length === 0 ? 0 : (prev - 1 + filtered.length) % filtered.length,
                );
              } else if (e.key === 'Enter' && filtered[selectedIndex]) {
                e.preventDefault();
                filtered[selectedIndex].run();
              }
            }}
            placeholder="Jump to screen, switch theme/timezone, or safety status…"
            aria-label="Command palette search"
            data-testid="command-palette-input"
            className="w-full bg-transparent text-sm text-text-primary placeholder:text-text-muted focus:outline-none"
          />
          <button
            type="button"
            onClick={() => setCommandPaletteOpen(false)}
            className="inline-flex min-h-[32px] min-w-[32px] items-center justify-center rounded-sm text-text-secondary hover:bg-bg-overlay hover:text-text-primary"
            aria-label="Close command palette"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <ul
          className="max-h-80 overflow-y-auto p-2"
          role="listbox"
          aria-label="Command palette results"
        >
          {filtered.length === 0 ? (
            <li className="px-3 py-6 text-center text-xs text-text-secondary">
              No matching commands found.
            </li>
          ) : (
            filtered.map((action, index) => {
              const isSelected = index === selectedIndex;
              const navId = action.id.startsWith('nav-')
                ? (action.id.slice(4) as keyof typeof SCREEN_ICONS)
                : null;
              const NavIcon = navId ? SCREEN_ICONS[navId] : null;
              return (
                <li key={action.id} role="option" aria-selected={isSelected}>
                  <button
                    type="button"
                    onClick={action.run}
                    data-testid={`palette-item-${action.id}`}
                    className={`flex min-h-[40px] w-full items-center justify-between gap-2 rounded-[8px] px-3 py-2 text-left text-sm ${
                      isSelected
                        ? 'bg-bg-overlay text-text-primary'
                        : 'text-text-primary hover:bg-bg-elevated'
                    }`}
                  >
                    <span className="flex items-center gap-2.5">
                      {NavIcon ? (
                        <NavIcon className="h-4 w-4 text-accent" aria-hidden="true" />
                      ) : action.group === 'Safety' ? (
                        <ShieldAlert className="h-4 w-4 text-danger" aria-hidden="true" />
                      ) : action.id.startsWith('tz-') ? (
                        <Clock className="h-4 w-4 text-accent" aria-hidden="true" />
                      ) : action.id === 'theme-toggle' ? (
                        uiSettings.theme === 'dark' ? (
                          <Sun className="h-4 w-4 text-accent" aria-hidden="true" />
                        ) : (
                          <Moon className="h-4 w-4 text-accent" aria-hidden="true" />
                        )
                      ) : action.id === 'color-blind-toggle' ? (
                        <Eye className="h-4 w-4 text-accent" aria-hidden="true" />
                      ) : (
                        <Keyboard className="h-4 w-4 text-accent" aria-hidden="true" />
                      )}
                      <span>{action.label}</span>
                    </span>
                    {action.badge && (
                      <span className="tabular-nums shrink-0 rounded border border-border-strong bg-bg-base px-2 py-0.5 text-[11px] font-medium text-text-secondary">
                        {action.badge}
                      </span>
                    )}
                  </button>
                </li>
              );
            })
          )}
        </ul>
      </div>
    </div>
  );
}
