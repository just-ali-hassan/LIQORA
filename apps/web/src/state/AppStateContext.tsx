import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  DEFAULT_SETTINGS,
  DataProvenanceSchema,
  SafetyStateResponseSchema,
  UiSettingsSchema,
  WatchdogStatusSchema,
  z,
  type DataProvenance,
  type DisplayTimezone,
  type SafetyStateResponse,
  type SettingsBundleResponse,
  type SystemStatus,
  type UiSettings,
  type WatchlistItem,
  type WsServerFrame,
} from '@liqora/contracts';
import {
  ApiClientError,
  disarmEmergencyStop,
  engageEmergencyStop,
  fetchSafetyState,
  fetchSettings,
  fetchSystemStatus,
  fetchWatchlist,
  updateUiSettings,
} from '../lib/api.js';
import { DEFAULT_SCREEN_ID, parseScreenFromHash, type ScreenId } from '../lib/screens.js';
import { cycleTimezone } from '../lib/timezone.js';
import { connectLiqoraWs } from '../lib/ws-client.js';
import { applyThemeToDocument } from '../theme/tokens.js';

export interface ToastItem {
  readonly id: string;
  readonly severity: 'info' | 'warn' | 'critical';
  readonly message: string;
}

export interface AppStateContextValue {
  readonly activeScreen: ScreenId;
  readonly setScreen: (screen: ScreenId) => void;
  readonly uiSettings: UiSettings;
  readonly updateUi: (patch: Partial<UiSettings>) => Promise<void>;
  readonly cycleDisplayTimezone: () => Promise<void>;
  readonly zenMode: boolean;
  readonly toggleZenMode: () => void;
  readonly systemStatus: SystemStatus | null;
  readonly safetyState: SafetyStateResponse | null;
  readonly settingsBundle: SettingsBundleResponse | null;
  readonly watchlist: readonly WatchlistItem[];
  readonly activeSymbol: string;
  readonly setActiveSymbol: (symbol: string) => void;
  readonly wsConnected: boolean;
  readonly backendError: string | null;
  readonly isBootstrapping: boolean;
  readonly nowUtcMs: number;
  readonly emergencyStopEngaged: boolean;
  readonly activeFeedProvenance: DataProvenance;
  readonly triggerEmergencyStop: () => Promise<void>;
  readonly submitDisarm: (confirmationPhrase: string, reason: string) => Promise<void>;
  readonly refreshBootstrap: () => Promise<void>;
  readonly commandPaletteOpen: boolean;
  readonly setCommandPaletteOpen: (open: boolean) => void;
  readonly shortcutHelpOpen: boolean;
  readonly setShortcutHelpOpen: (open: boolean) => void;
  readonly disarmDialogOpen: boolean;
  readonly setDisarmDialogOpen: (open: boolean) => void;
  readonly mobileStatusSheetOpen: boolean;
  readonly setMobileStatusSheetOpen: (open: boolean) => void;
  readonly moreSheetOpen: boolean;
  readonly setMoreSheetOpen: (open: boolean) => void;
  readonly toasts: readonly ToastItem[];
  readonly dismissToast: (id: string) => void;
  readonly pushToast: (severity: ToastItem['severity'], message: string) => void;
}

const UI_STORAGE_KEY = 'liqora.ui.settings.v1';
const ZEN_STORAGE_KEY = 'liqora.ui.zen.v1';

const SystemHealthDeltaSchema = z.object({
  status: WatchdogStatusSchema.optional(),
  feeds: z.record(z.string(), DataProvenanceSchema).optional(),
});

const FALLBACK_MOCK_PROVENANCE: DataProvenance = {
  source: 'mock-seeded',
  isMock: true,
  feedState: 'HEALTHY',
  asOfUtcMs: 0,
};

function readStoredUiSettings(): UiSettings {
  if (typeof window === 'undefined') {
    return DEFAULT_SETTINGS.ui;
  }
  try {
    const raw = window.localStorage.getItem(UI_STORAGE_KEY);
    if (!raw) {
      return DEFAULT_SETTINGS.ui;
    }
    const parsed = UiSettingsSchema.safeParse(JSON.parse(raw) as unknown);
    return parsed.success ? parsed.data : DEFAULT_SETTINGS.ui;
  } catch {
    return DEFAULT_SETTINGS.ui;
  }
}

function writeStoredUiSettings(ui: UiSettings): void {
  if (typeof window === 'undefined') {
    return;
  }
  try {
    window.localStorage.setItem(UI_STORAGE_KEY, JSON.stringify(ui));
  } catch {
    // Ignore storage quota errors in restricted contexts
  }
}

function readStoredZenMode(fallback: boolean): boolean {
  if (typeof window === 'undefined') {
    return fallback;
  }
  try {
    const raw = window.localStorage.getItem(ZEN_STORAGE_KEY);
    if (raw === 'true') {
      return true;
    }
    if (raw === 'false') {
      return false;
    }
    return fallback;
  } catch {
    return fallback;
  }
}

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false;
  }
  const tag = target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
    return true;
  }
  return target.isContentEditable || target.closest('[contenteditable="true"]') !== null;
}

const AppStateContext = createContext<AppStateContextValue | null>(null);

export interface AppStateProviderProps {
  readonly children: ReactNode;
  readonly disableNetworkBootstrap?: boolean;
  readonly initialScreen?: ScreenId;
  readonly initialSystemStatus?: SystemStatus | null;
  readonly initialSafetyState?: SafetyStateResponse | null;
}

export function AppStateProvider({
  children,
  disableNetworkBootstrap = false,
  initialScreen,
  initialSystemStatus = null,
  initialSafetyState = null,
}: AppStateProviderProps) {
  const [activeScreen, setActiveScreen] = useState<ScreenId>(() => {
    if (initialScreen) {
      return initialScreen;
    }
    if (typeof window !== 'undefined' && window.location.hash.length > 0) {
      return parseScreenFromHash(window.location.hash);
    }
    return DEFAULT_SCREEN_ID;
  });

  const [uiSettings, setUiSettings] = useState<UiSettings>(() => readStoredUiSettings());
  const [zenMode, setZenMode] = useState<boolean>(() =>
    readStoredZenMode(readStoredUiSettings().zenModeDefault),
  );
  const [systemStatus, setSystemStatus] = useState<SystemStatus | null>(initialSystemStatus);
  const [safetyState, setSafetyState] = useState<SafetyStateResponse | null>(initialSafetyState);
  const [settingsBundle, setSettingsBundle] = useState<SettingsBundleResponse | null>(null);
  const [watchlist, setWatchlist] = useState<readonly WatchlistItem[]>([]);
  const [activeSymbol, setActiveSymbol] = useState<string>('BTCUSDT');
  const [wsConnected, setWsConnected] = useState<boolean>(false);
  const [backendError, setBackendError] = useState<string | null>(null);
  const [isBootstrapping, setIsBootstrapping] = useState<boolean>(!disableNetworkBootstrap);
  const [nowUtcMs, setNowUtcMs] = useState<number>(() => Date.now());

  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
  const [shortcutHelpOpen, setShortcutHelpOpen] = useState(false);
  const [disarmDialogOpen, setDisarmDialogOpen] = useState(false);
  const [mobileStatusSheetOpen, setMobileStatusSheetOpen] = useState(false);
  const [moreSheetOpen, setMoreSheetOpen] = useState(false);
  const [toasts, setToasts] = useState<readonly ToastItem[]>([]);

  const toastCounterRef = useRef(0);

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const pushToast = useCallback(
    (severity: ToastItem['severity'], message: string) => {
      toastCounterRef.current += 1;
      const id = `toast-${toastCounterRef.current}`;
      setToasts((prev) => [...prev.slice(-3), { id, severity, message }]);
      if (severity === 'info') {
        setTimeout(() => {
          dismissToast(id);
        }, 4_000);
      }
    },
    [dismissToast],
  );

  // Sync theme tokens & data-theme attribute on document
  useEffect(() => {
    applyThemeToDocument(uiSettings.theme, uiSettings.colorBlindMode);
    writeStoredUiSettings(uiSettings);
  }, [uiSettings]);

  // Persist zen mode per device
  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }
    try {
      window.localStorage.setItem(ZEN_STORAGE_KEY, zenMode ? 'true' : 'false');
    } catch {
      // Ignore storage failures
    }
  }, [zenMode]);

  // Display clock ticker (every 1s for SafetyStatusBar)
  useEffect(() => {
    const timer = setInterval(() => {
      setNowUtcMs(Date.now());
    }, 1_000);
    return () => clearInterval(timer);
  }, []);

  // Hash navigation sync
  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }
    const onHashChange = () => {
      setActiveScreen(parseScreenFromHash(window.location.hash));
    };
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  const setScreen = useCallback((screen: ScreenId) => {
    setActiveScreen(screen);
    setMoreSheetOpen(false);
    if (typeof window !== 'undefined') {
      const targetHash = `#/${screen}`;
      if (window.location.hash !== targetHash) {
        window.history.pushState(null, '', targetHash);
      }
    }
  }, []);

  const toggleZenMode = useCallback(() => {
    setZenMode((prev) => !prev);
  }, []);

  const refreshBootstrap = useCallback(async () => {
    if (disableNetworkBootstrap) {
      return;
    }
    try {
      const [status, safety, settings, wl] = await Promise.all([
        fetchSystemStatus(),
        fetchSafetyState(),
        fetchSettings(),
        fetchWatchlist(),
      ]);
      setSystemStatus(status);
      setSafetyState(safety);
      setSettingsBundle(settings);
      setWatchlist(wl);
      setUiSettings(settings.settings.ui);
      setBackendError(null);
    } catch (error) {
      const message =
        error instanceof Error ? error.message : 'Unable to reach local LIQORA backend.';
      setBackendError(message);
    } finally {
      setIsBootstrapping(false);
    }
  }, [disableNetworkBootstrap]);

  // Initial REST bootstrap + /ws subscription
  useEffect(() => {
    if (disableNetworkBootstrap) {
      return;
    }
    void refreshBootstrap();

    const handleFrame = (frame: WsServerFrame) => {
      if (frame.kind !== 'delta') {
        return;
      }
      if (frame.topic === 'risk_state') {
        const parsed = SafetyStateResponseSchema.safeParse(frame.data);
        if (parsed.success) {
          setSafetyState(parsed.data);
          setSystemStatus((prev) =>
            prev
              ? {
                  ...prev,
                  mode: parsed.data.mode,
                  liveTradingEnabled: parsed.data.liveTradingEnabled,
                  autoTradingGate: parsed.data.autoTradingGate,
                  emergencyStop: {
                    engaged:
                      parsed.data.paper.emergencyStopEngaged ||
                      parsed.data.live.emergencyStopEngaged,
                    closeOpenPositionsOnStop:
                      parsed.data.paper.closeOpenPositionsOnStop ||
                      parsed.data.live.closeOpenPositionsOnStop,
                  },
                }
              : prev,
          );
        }
      } else if (frame.topic === 'system_health') {
        const parsed = SystemHealthDeltaSchema.safeParse(frame.data);
        if (parsed.success) {
          setSystemStatus((prev) => {
            if (!prev) {
              return prev;
            }
            return {
              ...prev,
              watchdog: {
                ...prev.watchdog,
                ...(parsed.data.status ? { status: parsed.data.status } : {}),
              },
              ...(parsed.data.feeds ? { feeds: parsed.data.feeds } : {}),
            };
          });
        }
      }
    };

    const disconnect = connectLiqoraWs({
      onConnectionChange: setWsConnected,
      onFrame: handleFrame,
      onResyncNeeded: () => {
        void refreshBootstrap();
      },
    });

    return () => {
      disconnect();
    };
  }, [disableNetworkBootstrap, refreshBootstrap]);

  const updateUi = useCallback(
    async (patch: Partial<UiSettings>) => {
      const next: UiSettings = { ...uiSettings, ...patch };
      setUiSettings(next);
      if (disableNetworkBootstrap) {
        return;
      }
      try {
        await updateUiSettings(next);
        setBackendError(null);
      } catch (error) {
        const msg =
          error instanceof ApiClientError
            ? error.message
            : 'Saved locally; failed to sync UI preference to backend.';
        pushToast('warn', msg);
      }
    },
    [disableNetworkBootstrap, pushToast, uiSettings],
  );

  const cycleDisplayTimezone = useCallback(async () => {
    const nextTz: DisplayTimezone = cycleTimezone(uiSettings.timezone);
    await updateUi({ timezone: nextTz });
    pushToast('info', `Display timezone switched to ${nextTz}`);
  }, [pushToast, uiSettings.timezone, updateUi]);

  const triggerEmergencyStop = useCallback(async () => {
    if (disableNetworkBootstrap) {
      setSystemStatus((prev) =>
        prev ? { ...prev, emergencyStop: { ...prev.emergencyStop, engaged: true } } : prev,
      );
      pushToast('critical', 'EMERGENCY STOP ACTIVE — new orders blocked');
      return;
    }
    try {
      const updated = await engageEmergencyStop('Owner triggered 1-click Emergency Stop');
      setSafetyState(updated);
      setSystemStatus((prev) =>
        prev
          ? {
              ...prev,
              emergencyStop: {
                engaged: updated.paper.emergencyStopEngaged || updated.live.emergencyStopEngaged,
                closeOpenPositionsOnStop:
                  updated.paper.closeOpenPositionsOnStop || updated.live.closeOpenPositionsOnStop,
              },
            }
          : prev,
      );
      pushToast('critical', 'EMERGENCY STOP ACTIVE — new orders blocked');
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Emergency Stop request failed.';
      pushToast('critical', msg);
    }
  }, [disableNetworkBootstrap, pushToast]);

  const submitDisarm = useCallback(
    async (confirmationPhrase: string, reason: string) => {
      if (disableNetworkBootstrap) {
        if (confirmationPhrase !== 'DISARM') {
          throw new ApiClientError(
            'CONFIRMATION_REQUIRED',
            "Disarming Emergency Stop requires exact confirmationPhrase 'DISARM'.",
            400,
          );
        }
        setSystemStatus((prev) =>
          prev ? { ...prev, emergencyStop: { ...prev.emergencyStop, engaged: false } } : prev,
        );
        setDisarmDialogOpen(false);
        pushToast('info', 'Emergency Stop disarmed.');
        return;
      }
      const updated = await disarmEmergencyStop(confirmationPhrase, reason);
      setSafetyState(updated);
      setSystemStatus((prev) =>
        prev
          ? {
              ...prev,
              emergencyStop: {
                engaged: updated.paper.emergencyStopEngaged || updated.live.emergencyStopEngaged,
                closeOpenPositionsOnStop:
                  updated.paper.closeOpenPositionsOnStop || updated.live.closeOpenPositionsOnStop,
              },
            }
          : prev,
      );
      setDisarmDialogOpen(false);
      pushToast('info', 'Emergency Stop disarmed.');
    },
    [disableNetworkBootstrap, pushToast],
  );

  // Global Keyboard Shortcuts (`DESIGN.md §11`)
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const key = event.key.toLowerCase();

      if ((event.ctrlKey || event.metaKey) && key === 'k') {
        event.preventDefault();
        setCommandPaletteOpen((prev) => !prev);
        return;
      }

      if (event.key === 'Escape') {
        if (commandPaletteOpen) {
          event.preventDefault();
          setCommandPaletteOpen(false);
          return;
        }
        if (shortcutHelpOpen) {
          event.preventDefault();
          setShortcutHelpOpen(false);
          return;
        }
        if (disarmDialogOpen) {
          event.preventDefault();
          setDisarmDialogOpen(false);
          return;
        }
        if (mobileStatusSheetOpen) {
          event.preventDefault();
          setMobileStatusSheetOpen(false);
          return;
        }
        if (moreSheetOpen) {
          event.preventDefault();
          setMoreSheetOpen(false);
          return;
        }
      }

      if (isEditableElement(event.target) || event.ctrlKey || event.metaKey || event.altKey) {
        return;
      }

      if (key === 'z') {
        event.preventDefault();
        toggleZenMode();
      } else if (key === 't') {
        event.preventDefault();
        void cycleDisplayTimezone();
      } else if (event.key === '?') {
        event.preventDefault();
        setShortcutHelpOpen((prev) => !prev);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    commandPaletteOpen,
    cycleDisplayTimezone,
    disarmDialogOpen,
    mobileStatusSheetOpen,
    moreSheetOpen,
    shortcutHelpOpen,
    toggleZenMode,
  ]);

  const emergencyStopEngaged = useMemo(() => {
    if (safetyState) {
      return safetyState.paper.emergencyStopEngaged || safetyState.live.emergencyStopEngaged;
    }
    return systemStatus?.emergencyStop.engaged ?? false;
  }, [safetyState, systemStatus]);

  const activeFeedProvenance = useMemo<DataProvenance>(() => {
    const fromFeeds = systemStatus?.feeds[activeSymbol];
    if (fromFeeds) {
      return fromFeeds;
    }
    const firstFeed = systemStatus ? Object.values(systemStatus.feeds)[0] : undefined;
    return firstFeed ?? FALLBACK_MOCK_PROVENANCE;
  }, [activeSymbol, systemStatus]);

  const value = useMemo<AppStateContextValue>(
    () => ({
      activeScreen,
      setScreen,
      uiSettings,
      updateUi,
      cycleDisplayTimezone,
      zenMode,
      toggleZenMode,
      systemStatus,
      safetyState,
      settingsBundle,
      watchlist,
      activeSymbol,
      setActiveSymbol,
      wsConnected,
      backendError,
      isBootstrapping,
      nowUtcMs,
      emergencyStopEngaged,
      activeFeedProvenance,
      triggerEmergencyStop,
      submitDisarm,
      refreshBootstrap,
      commandPaletteOpen,
      setCommandPaletteOpen,
      shortcutHelpOpen,
      setShortcutHelpOpen,
      disarmDialogOpen,
      setDisarmDialogOpen,
      mobileStatusSheetOpen,
      setMobileStatusSheetOpen,
      moreSheetOpen,
      setMoreSheetOpen,
      toasts,
      dismissToast,
      pushToast,
    }),
    [
      activeFeedProvenance,
      activeScreen,
      activeSymbol,
      backendError,
      commandPaletteOpen,
      cycleDisplayTimezone,
      disarmDialogOpen,
      dismissToast,
      emergencyStopEngaged,
      isBootstrapping,
      mobileStatusSheetOpen,
      moreSheetOpen,
      nowUtcMs,
      pushToast,
      refreshBootstrap,
      safetyState,
      setScreen,
      settingsBundle,
      shortcutHelpOpen,
      submitDisarm,
      systemStatus,
      toasts,
      toggleZenMode,
      triggerEmergencyStop,
      uiSettings,
      updateUi,
      watchlist,
      wsConnected,
      zenMode,
    ],
  );

  return <AppStateContext.Provider value={value}>{children}</AppStateContext.Provider>;
}

export function useAppState(): AppStateContextValue {
  const ctx = useContext(AppStateContext);
  if (!ctx) {
    throw new Error('useAppState must be used inside AppStateProvider');
  }
  return ctx;
}
