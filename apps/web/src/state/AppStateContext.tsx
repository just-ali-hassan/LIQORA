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
  AiServiceStatusSchema,
  AiStatusSchema,
  CandleSchema,
  DEFAULT_SETTINGS,
  DataProvenanceSchema,
  PaperLedgerWsDeltaSchema,
  SafetyStateResponseSchema,
  UiSettingsSchema,
  WatchdogStatusSchema,
  WsOverlaysDeltaSchema,
  WsSignalsDeltaSchema,
  z,
  type AiExplanationResult,
  type AlertEvent,
  type AlertRule,
  type AnalysisSnapshotPayload,
  type ApprovalTicket,
  type AuthSessionResponse,
  type Candle,
  type DataProvenance,
  type DisplayTimezone,
  type ExecutionAccount,
  type ExecutionBrokerStatus,
  type ExecutionFill,
  type ExecutionOrder,
  type ExecutionPosition,
  type JournalEntry,
  type MarketProviderInfo,
  type PaperAccountResetRequest,
  type PaperFill,
  type PaperOrder,
  type PaperPosition,
  type PlacePaperOrderRequest,
  type RiskState,
  type SafetyStateResponse,
  type SettingsBundleResponse,
  type SetupGrade,
  type SignalRecord,
  type StrategySummary,
  type SystemBackupsListResponse,
  type SystemHealth,
  type SystemIntegrityResponse,
  type SystemStatus,
  type Timeframe,
  type TriggerBackupResponse,
  type TurboEvaluationRecord,
  type TurboStatusResponse,
  type UiSettings,
  type WatchlistItem,
  type WsServerFrame,
} from '@liqora/contracts';
import {
  DEFAULT_OVERLAY_VISIBILITY,
  type OverlayLayerKey,
  type OverlayVisibilityState,
} from '../charting/types.js';
import {
  ApiClientError,
  activateStrategy,
  authenticateOwnerPin,
  cancelPaperOrder,
  closePaperPosition,
  deactivateStrategy,
  disarmEmergencyStop,
  engageEmergencyStop,
  explainSignal,
  fetchAnalysisLatest,
  fetchAuthSession,
  fetchMarketCandles,
  fetchMarketProviders,
  fetchMarketSnapshot,
  fetchPaperAccount,
  fetchPaperFills,
  fetchPaperOrders,
  fetchPaperPositions,
  fetchSafetyState,
  fetchSettings,
  fetchSignalsList,
  fetchStrategies,
  fetchSystemBackups,
  fetchSystemHealth,
  fetchSystemIntegrity,
  fetchSystemStatus,
  fetchWatchlist,
  logoutOwnerSession,
  overridePaperTilt,
  placePaperOrder,
  resetPaperAccount,
  revokeAllOwnerSessions,
  triggerSystemBackup,
  updateUiSettings,
  type CancelPaperOrderResponse,
  type ClosePaperPositionResponse,
  type PaperAccountWithRisk,
  type PlacePaperOrderResponse,
} from '../lib/api.js';
import {
  ApprovalExecutionFlagContext,
  FeatureFlagsContext,
  MobileVpsHardeningFlagContext,
  TurboExecutionFlagContext,
  selectApprovalExecutionEnabled,
  selectJournalAndAlertsEnabled,
  selectMobileVpsHardeningEnabled,
  selectTurboExecutionEnabled,
} from '../lib/feature-flags.js';
import {
  DEFAULT_SCREEN_ID,
  guardScreenRoute,
  parseScreenFromHash,
  type ScreenId,
} from '../lib/screens.js';
import { cycleTimezone } from '../lib/timezone.js';
import { connectLiqoraWs, type WsClientHandle } from '../lib/ws-client.js';
import { applyThemeToDocument } from '../theme/tokens.js';
import { useExecutionState, type ExecutionStateSlice } from './useExecutionState.js';
import { useJournalAlertsState, type JournalAlertsSlice } from './useJournalAlertsState.js';
import { useTurboState, type TurboStateSlice } from './useTurboState.js';

export interface ToastItem {
  readonly id: string;
  readonly severity: 'info' | 'warn' | 'critical';
  readonly message: string;
}

export interface StrategyDisplayInfo {
  readonly name: string;
  readonly slug: string;
  readonly versionNumber: number;
  readonly isDefault: boolean;
}

export type ExecutionWorkspaceTab = 'approval' | 'turbo';

export interface AppStateContextValue
  extends JournalAlertsSlice, ExecutionStateSlice, TurboStateSlice {
  readonly journalAndAlertsEnabled: boolean;
  readonly approvalExecutionEnabled: boolean;
  readonly turboExecutionEnabled: boolean;
  readonly mobileVpsHardeningEnabled: boolean;
  readonly executionSubTab: ExecutionWorkspaceTab;
  readonly setExecutionSubTab: (tab: ExecutionWorkspaceTab) => void;
  readonly openTurboControls: () => void;
  readonly isOffline: boolean;
  readonly authSession: AuthSessionResponse | null;
  readonly authGateRequired: boolean;
  readonly authSubmitting: boolean;
  readonly authError: string | null;
  readonly signInOwner: (passphraseOrPin: string) => Promise<boolean>;
  readonly signOutOwner: () => Promise<void>;
  readonly revokeAllSessionsAction: () => Promise<void>;
  readonly systemIntegrity: SystemIntegrityResponse | null;
  readonly systemBackups: SystemBackupsListResponse | null;
  readonly systemOpsLoading: boolean;
  readonly backupCreating: boolean;
  readonly backupError: string | null;
  readonly refreshSystemOps: () => Promise<void>;
  readonly createVerifiedBackupAction: () => Promise<TriggerBackupResponse | null>;
  readonly activeScreen: ScreenId;
  readonly setScreen: (screen: ScreenId) => void;
  readonly uiSettings: UiSettings;
  readonly updateUi: (patch: Partial<UiSettings>) => Promise<void>;
  readonly cycleDisplayTimezone: () => Promise<void>;
  readonly zenMode: boolean;
  readonly toggleZenMode: () => void;
  readonly systemStatus: SystemStatus | null;
  readonly systemHealth: SystemHealth | null;
  readonly marketProviders: readonly MarketProviderInfo[];
  readonly safetyState: SafetyStateResponse | null;
  readonly settingsBundle: SettingsBundleResponse | null;
  readonly watchlist: readonly WatchlistItem[];
  readonly activeSymbol: string;
  readonly setActiveSymbol: (symbol: string) => void;
  readonly activeTimeframe: Timeframe;
  readonly setActiveTimeframe: (tf: Timeframe) => void;
  readonly candles: readonly Candle[];
  readonly candlesLoading: boolean;
  readonly candlesError: string | null;
  readonly analysisSnapshot: AnalysisSnapshotPayload | null;
  readonly analysisLoading: boolean;
  readonly analysisError: string | null;
  readonly signals: readonly SignalRecord[];
  readonly signalsProvenance: DataProvenance | null;
  readonly signalsLoading: boolean;
  readonly signalsError: string | null;
  readonly strategies: readonly StrategySummary[];
  readonly strategiesLoading: boolean;
  readonly strategiesError: string | null;
  readonly activeStrategy: StrategySummary | null;
  readonly resolveStrategyDisplay: (strategyVersionId?: string | null) => StrategyDisplayInfo;
  readonly refreshStrategies: (includeArchived?: boolean) => Promise<void>;
  readonly activateStrategyById: (id: string) => Promise<StrategySummary>;
  readonly deactivateStrategyById: (id: string) => Promise<StrategySummary>;
  readonly paperAccount: PaperAccountWithRisk | null;
  readonly paperOrders: readonly PaperOrder[];
  readonly paperPositions: readonly PaperPosition[];
  readonly paperFills: readonly PaperFill[];
  readonly paperLoading: boolean;
  readonly paperError: string | null;
  readonly refreshPaperState: () => Promise<void>;
  readonly submitPaperOrder: (payload: PlacePaperOrderRequest) => Promise<PlacePaperOrderResponse>;
  readonly cancelPaperOrderById: (orderId: string) => Promise<CancelPaperOrderResponse>;
  readonly closePaperPositionById: (
    positionId: string,
    exitPrice?: string,
  ) => Promise<ClosePaperPositionResponse>;
  readonly resetPaperAccountByRequest: (
    payload?: PaperAccountResetRequest,
  ) => Promise<PaperAccountWithRisk>;
  readonly overridePaperTiltByReason: (reason: string) => Promise<SafetyStateResponse>;
  readonly selectedSignalId: string | null;
  readonly setSelectedSignalId: (id: string | null) => void;
  readonly aiExplanationsBySignalId: Readonly<Record<string, AiExplanationResult>>;
  readonly aiExplanationLoadingIds: Readonly<Record<string, boolean>>;
  readonly aiExplanationErrors: Readonly<Record<string, string>>;
  readonly requestSignalExplanation: (
    signalId: string,
    opts?: { readonly forceRefresh?: boolean; readonly silent?: boolean },
  ) => Promise<AiExplanationResult | null>;
  readonly refreshSignals: (opts?: {
    symbol?: string;
    tf?: Timeframe;
    grade?: SetupGrade;
    includeSkip?: boolean;
  }) => Promise<void>;
  readonly analyzeSymbolTimeframe: (symbol?: string, tf?: Timeframe) => Promise<void>;
  readonly openSignalOnChart: (signal: Pick<SignalRecord, 'id' | 'symbol' | 'tf'>) => void;
  readonly isResyncing: boolean;
  readonly refreshChartData: () => Promise<void>;
  readonly overlayVisibility: OverlayVisibilityState;
  readonly toggleOverlayLayer: (layer: OverlayLayerKey) => void;
  readonly toggleHideAllOverlays: () => void;
  readonly toggleActiveOnlyOverlays: () => void;
  readonly toggleVolumeSeries: () => void;
  readonly wsConnected: boolean;
  readonly backendError: string | null;
  readonly isBootstrapping: boolean;
  readonly nowUtcMs: number;
  readonly emergencyStopEngaged: boolean;
  readonly activeFeedProvenance: DataProvenance;
  readonly triggerEmergencyStop: () => Promise<void>;
  readonly submitDisarm: (confirmationPhrase: string, reason: string) => Promise<void>;
  readonly refreshBootstrap: () => Promise<void>;
  readonly refreshDiagnostics: () => Promise<void>;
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
const OVERLAY_STORAGE_KEY = 'liqora.ui.overlays.v1';

const SystemHealthDeltaSchema = z.object({
  status: WatchdogStatusSchema.optional(),
  feeds: z.record(z.string(), DataProvenanceSchema).optional(),
  aiStatus: AiStatusSchema.optional(),
  ai: AiServiceStatusSchema.optional(),
});

const MarketCandleDeltaSchema = z.object({
  provenance: DataProvenanceSchema,
  candle: CandleSchema,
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

function readStoredOverlayVisibility(): OverlayVisibilityState {
  if (typeof window === 'undefined') {
    return DEFAULT_OVERLAY_VISIBILITY;
  }
  try {
    const raw = window.localStorage.getItem(OVERLAY_STORAGE_KEY);
    if (!raw) {
      return DEFAULT_OVERLAY_VISIBILITY;
    }
    const parsed = JSON.parse(raw) as Partial<OverlayVisibilityState>;
    return {
      layers: {
        ...DEFAULT_OVERLAY_VISIBILITY.layers,
        ...(parsed.layers ?? {}),
      },
      hideAll: Boolean(parsed.hideAll),
      activeOnly: Boolean(parsed.activeOnly),
      showVolume: parsed.showVolume === undefined ? true : Boolean(parsed.showVolume),
    };
  } catch {
    return DEFAULT_OVERLAY_VISIBILITY;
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

function upsertCandleSeries(existing: readonly Candle[], incoming: Candle): Candle[] {
  const last = existing.at(-1);
  if (!last) {
    return [incoming];
  }
  if (incoming.openTimeUtcMs === last.openTimeUtcMs) {
    return [...existing.slice(0, -1), incoming];
  }
  if (incoming.openTimeUtcMs > last.openTimeUtcMs) {
    return [...existing, incoming];
  }
  const idx = existing.findIndex((c) => c.openTimeUtcMs === incoming.openTimeUtcMs);
  if (idx >= 0) {
    const copy = [...existing];
    copy[idx] = incoming;
    return copy;
  }
  return [...existing, incoming].sort((a, b) => a.openTimeUtcMs - b.openTimeUtcMs);
}

function upsertSignalList(
  existing: readonly SignalRecord[],
  incoming: SignalRecord,
): SignalRecord[] {
  const without = existing.filter((item) => item.id !== incoming.id);
  return [incoming, ...without].slice(0, 100);
}

const AppStateContext = createContext<AppStateContextValue | null>(null);

export interface AppStateProviderProps {
  readonly children: ReactNode;
  readonly disableNetworkBootstrap?: boolean;
  readonly journalAndAlertsEnabled?: boolean;
  readonly approvalExecutionEnabled?: boolean;
  readonly turboExecutionEnabled?: boolean;
  readonly mobileVpsHardeningEnabled?: boolean;
  readonly initialOffline?: boolean;
  readonly initialAuthSession?: AuthSessionResponse | null;
  readonly initialSystemIntegrity?: SystemIntegrityResponse | null;
  readonly initialSystemBackups?: SystemBackupsListResponse | null;
  readonly initialScreen?: ScreenId;
  readonly initialExecutionSubTab?: ExecutionWorkspaceTab;
  readonly initialSystemStatus?: SystemStatus | null;
  readonly initialSystemHealth?: SystemHealth | null;
  readonly initialMarketProviders?: readonly MarketProviderInfo[];
  readonly initialWatchlist?: readonly WatchlistItem[];
  readonly initialSafetyState?: SafetyStateResponse | null;
  readonly initialAnalysisSnapshot?: AnalysisSnapshotPayload | null;
  readonly initialSignals?: readonly SignalRecord[];
  readonly initialStrategies?: readonly StrategySummary[];
  readonly initialPaperAccount?: PaperAccountWithRisk | null;
  readonly initialPaperOrders?: readonly PaperOrder[];
  readonly initialPaperPositions?: readonly PaperPosition[];
  readonly initialPaperFills?: readonly PaperFill[];
  readonly initialJournalEntries?: readonly JournalEntry[];
  readonly initialAlerts?: readonly AlertEvent[];
  readonly initialAlertRules?: readonly AlertRule[];
  readonly initialExecutionStatus?: ExecutionBrokerStatus | null;
  readonly initialExecutionAccount?: ExecutionAccount | null;
  readonly initialExecutionRiskState?: RiskState | null;
  readonly initialApprovalTickets?: readonly ApprovalTicket[];
  readonly initialExecutionOrders?: readonly ExecutionOrder[];
  readonly initialExecutionFills?: readonly ExecutionFill[];
  readonly initialExecutionPositions?: readonly ExecutionPosition[];
  readonly initialTurboStatus?: TurboStatusResponse | null;
  readonly initialTurboEvaluations?: readonly TurboEvaluationRecord[];
}

export function AppStateProvider({
  children,
  disableNetworkBootstrap = false,
  journalAndAlertsEnabled: journalAndAlertsOverride,
  approvalExecutionEnabled: approvalExecutionOverride,
  turboExecutionEnabled: turboExecutionOverride,
  mobileVpsHardeningEnabled: mobileVpsHardeningOverride,
  initialOffline,
  initialAuthSession = null,
  initialSystemIntegrity = null,
  initialSystemBackups = null,
  initialScreen,
  initialExecutionSubTab = 'approval',
  initialSystemStatus = null,
  initialSystemHealth = null,
  initialMarketProviders = [],
  initialWatchlist = [],
  initialSafetyState = null,
  initialAnalysisSnapshot = null,
  initialSignals = [],
  initialStrategies = [],
  initialPaperAccount = null,
  initialPaperOrders = [],
  initialPaperPositions = [],
  initialPaperFills = [],
  initialJournalEntries = [],
  initialAlerts = [],
  initialAlertRules = [],
  initialExecutionStatus = null,
  initialExecutionAccount = null,
  initialExecutionRiskState = null,
  initialApprovalTickets = [],
  initialExecutionOrders = [],
  initialExecutionFills = [],
  initialExecutionPositions = [],
  initialTurboStatus = null,
  initialTurboEvaluations = [],
}: AppStateProviderProps) {
  const journalAndAlertsEnabled = selectJournalAndAlertsEnabled(journalAndAlertsOverride);
  const approvalExecutionEnabled = selectApprovalExecutionEnabled(approvalExecutionOverride);
  const turboExecutionEnabled = selectTurboExecutionEnabled(turboExecutionOverride);
  const mobileVpsHardeningEnabled = selectMobileVpsHardeningEnabled(mobileVpsHardeningOverride);

  const [browserOffline, setBrowserOffline] = useState<boolean>(() =>
    initialOffline !== undefined
      ? initialOffline
      : typeof navigator !== 'undefined'
        ? navigator.onLine === false
        : false,
  );
  const [backendUnreachable, setBackendUnreachable] = useState<boolean>(false);
  const isOffline = browserOffline || backendUnreachable;

  const [authSession, setAuthSession] = useState<AuthSessionResponse | null>(initialAuthSession);
  const [authSubmitting, setAuthSubmitting] = useState<boolean>(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const authGateRequired = Boolean(authSession?.authRequired && !authSession.authenticated);

  const [systemIntegrity, setSystemIntegrity] = useState<SystemIntegrityResponse | null>(
    initialSystemIntegrity,
  );
  const [systemBackups, setSystemBackups] = useState<SystemBackupsListResponse | null>(
    initialSystemBackups,
  );
  const [systemOpsLoading, setSystemOpsLoading] = useState<boolean>(false);
  const [backupCreating, setBackupCreating] = useState<boolean>(false);
  const [backupError, setBackupError] = useState<string | null>(null);
  const backupCreateLockRef = useRef<boolean>(false);

  const [activeScreen, setActiveScreen] = useState<ScreenId>(() => {
    if (initialScreen) {
      return guardScreenRoute(initialScreen, journalAndAlertsEnabled);
    }
    if (typeof window !== 'undefined') {
      const parsed = parseScreenFromHash(window.location.hash, window.location.pathname);
      return guardScreenRoute(parsed, journalAndAlertsEnabled);
    }
    return DEFAULT_SCREEN_ID;
  });
  const [executionSubTab, setExecutionSubTab] =
    useState<ExecutionWorkspaceTab>(initialExecutionSubTab);

  const [uiSettings, setUiSettings] = useState<UiSettings>(() => readStoredUiSettings());
  const [zenMode, setZenMode] = useState<boolean>(() =>
    readStoredZenMode(readStoredUiSettings().zenModeDefault),
  );
  const [overlayVisibility, setOverlayVisibility] = useState<OverlayVisibilityState>(() =>
    readStoredOverlayVisibility(),
  );
  const [systemStatus, setSystemStatus] = useState<SystemStatus | null>(initialSystemStatus);
  const [systemHealth, setSystemHealth] = useState<SystemHealth | null>(initialSystemHealth);
  const [marketProviders, setMarketProviders] =
    useState<readonly MarketProviderInfo[]>(initialMarketProviders);
  const [safetyState, setSafetyState] = useState<SafetyStateResponse | null>(initialSafetyState);
  const [settingsBundle, setSettingsBundle] = useState<SettingsBundleResponse | null>(null);
  const [watchlist, setWatchlist] = useState<readonly WatchlistItem[]>(initialWatchlist);
  const [activeSymbol, setActiveSymbolState] = useState<string>('BTCUSDT');
  const [activeTimeframe, setActiveTimeframe] = useState<Timeframe>('15m');
  const [candles, setCandles] = useState<readonly Candle[]>([]);
  const [candlesLoading, setCandlesLoading] = useState<boolean>(!disableNetworkBootstrap);
  const [candlesError, setCandlesError] = useState<string | null>(null);
  const [analysisSnapshot, setAnalysisSnapshot] = useState<AnalysisSnapshotPayload | null>(
    initialAnalysisSnapshot,
  );
  const [analysisLoading, setAnalysisLoading] = useState<boolean>(!disableNetworkBootstrap);
  const [analysisError, setAnalysisError] = useState<string | null>(null);
  const [signals, setSignals] = useState<readonly SignalRecord[]>(initialSignals);
  const [signalsProvenance, setSignalsProvenance] = useState<DataProvenance | null>(
    initialSignals[0]?.provenance ?? null,
  );
  const [signalsLoading, setSignalsLoading] = useState<boolean>(false);
  const [signalsError, setSignalsError] = useState<string | null>(null);
  const [strategies, setStrategies] = useState<readonly StrategySummary[]>(initialStrategies);
  const [strategiesLoading, setStrategiesLoading] = useState<boolean>(false);
  const [strategiesError, setStrategiesError] = useState<string | null>(null);
  const [paperAccount, setPaperAccount] = useState<PaperAccountWithRisk | null>(
    initialPaperAccount,
  );
  const [paperOrders, setPaperOrders] = useState<readonly PaperOrder[]>(initialPaperOrders);
  const [paperPositions, setPaperPositions] =
    useState<readonly PaperPosition[]>(initialPaperPositions);
  const [paperFills, setPaperFills] = useState<readonly PaperFill[]>(initialPaperFills);
  const [paperLoading, setPaperLoading] = useState<boolean>(false);
  const [paperError, setPaperError] = useState<string | null>(null);
  const [selectedSignalId, setSelectedSignalId] = useState<string | null>(
    initialSignals[0]?.id ?? null,
  );
  const [aiExplanationsBySignalId, setAiExplanationsBySignalId] = useState<
    Readonly<Record<string, AiExplanationResult>>
  >({});
  const [aiExplanationLoadingIds, setAiExplanationLoadingIds] = useState<
    Readonly<Record<string, boolean>>
  >({});
  const [aiExplanationErrors, setAiExplanationErrors] = useState<Readonly<Record<string, string>>>(
    {},
  );
  const [isResyncing, setIsResyncing] = useState<boolean>(false);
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
  const wsClientRef = useRef<WsClientHandle | null>(null);
  const activeViewRef = useRef<{ symbol: string; tf: Timeframe }>({
    symbol: activeSymbol,
    tf: activeTimeframe,
  });
  const activeScreenRef = useRef<ScreenId>(activeScreen);
  const chartFetchSeqRef = useRef(0);
  const loadedChartKeyRef = useRef<string>('');
  const inFlightExplainRef = useRef<Map<string, Promise<AiExplanationResult | null>>>(new Map());
  const autoExplainedSignalIdsRef = useRef<Set<string>>(new Set());
  const aiExplanationsRef =
    useRef<Readonly<Record<string, AiExplanationResult>>>(aiExplanationsBySignalId);

  useEffect(() => {
    aiExplanationsRef.current = aiExplanationsBySignalId;
  }, [aiExplanationsBySignalId]);

  useEffect(() => {
    activeViewRef.current = { symbol: activeSymbol, tf: activeTimeframe };
  }, [activeSymbol, activeTimeframe]);

  useEffect(() => {
    activeScreenRef.current = activeScreen;
  }, [activeScreen]);

  const setActiveSymbol = useCallback((symbol: string) => {
    setActiveSymbolState(symbol.toUpperCase());
  }, []);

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

  const journalAlertsSlice = useJournalAlertsState({
    enabled: journalAndAlertsEnabled,
    disableNetworkBootstrap,
    isOffline,
    initialJournalEntries,
    initialAlerts,
    initialAlertRules,
    pushToast,
  });

  const executionSlice = useExecutionState({
    enabled: approvalExecutionEnabled,
    disableNetworkBootstrap,
    initialExecutionStatus,
    initialExecutionAccount,
    initialExecutionRiskState,
    initialApprovalTickets,
    initialExecutionOrders,
    initialExecutionFills,
    initialExecutionPositions,
    pushToast,
  });

  const turboSlice = useTurboState({
    enabled: turboExecutionEnabled,
    disableNetworkBootstrap,
    initialTurboStatus,
    initialTurboEvaluations,
    pushToast,
  });

  // Browser online / offline state tracked below after refreshBootstrap is defined

  // Sync theme tokens & data-theme attribute on document
  useEffect(() => {
    applyThemeToDocument(uiSettings.theme, uiSettings.colorBlindMode);
    writeStoredUiSettings(uiSettings);
  }, [uiSettings]);

  // Persist overlay visibility locally
  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }
    try {
      window.localStorage.setItem(OVERLAY_STORAGE_KEY, JSON.stringify(overlayVisibility));
    } catch {
      // Ignore storage failures
    }
  }, [overlayVisibility]);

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

  // Hash navigation sync + guarded route enforcement
  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }
    const parsedInitial = parseScreenFromHash(window.location.hash, window.location.pathname);
    const guardedInitial = guardScreenRoute(parsedInitial, journalAndAlertsEnabled);
    if (parsedInitial !== guardedInitial) {
      window.history.replaceState(null, '', `#/${guardedInitial}`);
    }

    const onHashChange = () => {
      const next = parseScreenFromHash(window.location.hash, window.location.pathname);
      const guarded = guardScreenRoute(next, journalAndAlertsEnabled);
      if (next !== guarded) {
        window.history.replaceState(null, '', `#/${guarded}`);
      }
      setActiveScreen(guarded);
    };
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, [journalAndAlertsEnabled]);

  useEffect(() => {
    setActiveScreen((prev) => guardScreenRoute(prev, journalAndAlertsEnabled));
  }, [journalAndAlertsEnabled]);

  const setScreen = useCallback(
    (screen: ScreenId) => {
      const guarded = guardScreenRoute(screen, journalAndAlertsEnabled);
      setActiveScreen(guarded);
      setMoreSheetOpen(false);
      if (typeof window !== 'undefined') {
        const targetHash = `#/${guarded}`;
        if (window.location.hash !== targetHash) {
          window.history.pushState(null, '', targetHash);
        }
      }
    },
    [journalAndAlertsEnabled],
  );

  const openTurboControls = useCallback(() => {
    setExecutionSubTab('turbo');
    setScreen('execution');
  }, [setScreen]);

  const toggleZenMode = useCallback(() => {
    setZenMode((prev) => !prev);
  }, []);

  const toggleOverlayLayer = useCallback((layer: OverlayLayerKey) => {
    setOverlayVisibility((prev) => ({
      ...prev,
      hideAll: false,
      layers: {
        ...prev.layers,
        [layer]: !prev.layers[layer],
      },
    }));
  }, []);

  const toggleHideAllOverlays = useCallback(() => {
    setOverlayVisibility((prev) => ({
      ...prev,
      hideAll: !prev.hideAll,
    }));
  }, []);

  const toggleActiveOnlyOverlays = useCallback(() => {
    setOverlayVisibility((prev) => ({
      ...prev,
      activeOnly: !prev.activeOnly,
    }));
  }, []);

  const toggleVolumeSeries = useCallback(() => {
    setOverlayVisibility((prev) => ({
      ...prev,
      showVolume: !prev.showVolume,
    }));
  }, []);

  const loadChartCandles = useCallback(
    async (symbol: string, tf: Timeframe, useSnapshot = false) => {
      if (disableNetworkBootstrap) {
        return;
      }
      const fetchId = ++chartFetchSeqRef.current;
      const targetKey = `${symbol.toUpperCase()}:${tf}`;
      if (useSnapshot) {
        setIsResyncing(true);
      } else {
        if (loadedChartKeyRef.current !== targetKey) {
          setCandles([]);
          setAnalysisSnapshot(null);
        }
        setCandlesLoading(true);
        setCandlesError(null);
      }
      setAnalysisLoading(true);
      setAnalysisError(null);

      try {
        if (useSnapshot) {
          const [snap, analysis] = await Promise.all([
            fetchMarketSnapshot(symbol, tf),
            fetchAnalysisLatest(symbol, tf).catch(() => null),
          ]);
          if (fetchId !== chartFetchSeqRef.current) {
            return;
          }
          loadedChartKeyRef.current = targetKey;
          setCandles(snap.candles);
          setCandlesError(null);
          if (analysis) {
            setAnalysisSnapshot(analysis);
            setAnalysisError(null);
          }
          setSystemStatus((prev) =>
            prev
              ? {
                  ...prev,
                  feeds: {
                    ...prev.feeds,
                    [snap.symbol]: snap.provenance,
                  },
                }
              : prev,
          );
        } else {
          const [res, analysisResult] = await Promise.allSettled([
            fetchMarketCandles(symbol, tf, 500),
            fetchAnalysisLatest(symbol, tf),
          ]);
          if (fetchId !== chartFetchSeqRef.current) {
            return;
          }
          if (res.status === 'fulfilled') {
            loadedChartKeyRef.current = targetKey;
            setCandles(res.value.candles);
            setCandlesError(null);
            setSystemStatus((prev) =>
              prev
                ? {
                    ...prev,
                    feeds: {
                      ...prev.feeds,
                      [res.value.symbol]: res.value.provenance,
                    },
                  }
                : prev,
            );
          } else {
            const message =
              res.reason instanceof Error
                ? res.reason.message
                : `Failed to load ${symbol} (${tf}) candles.`;
            setCandlesError(message);
          }

          if (analysisResult.status === 'fulfilled') {
            setAnalysisSnapshot(analysisResult.value);
            setAnalysisError(null);
            if (analysisResult.value.activeSignal) {
              setSignals((prev) => upsertSignalList(prev, analysisResult.value.activeSignal!));
            }
          } else {
            const msg =
              analysisResult.reason instanceof Error
                ? analysisResult.reason.message
                : `Failed to load deterministic analysis for ${symbol} (${tf}).`;
            setAnalysisError(msg);
          }
        }
      } catch (error) {
        if (fetchId !== chartFetchSeqRef.current) {
          return;
        }
        const message =
          error instanceof Error ? error.message : `Failed to load ${symbol} (${tf}) candles.`;
        setCandlesError(message);
      } finally {
        if (fetchId === chartFetchSeqRef.current) {
          setCandlesLoading(false);
          setAnalysisLoading(false);
          setIsResyncing(false);
        }
      }
    },
    [disableNetworkBootstrap],
  );

  const refreshSignals = useCallback(
    async (opts?: {
      symbol?: string;
      tf?: Timeframe;
      grade?: SetupGrade;
      includeSkip?: boolean;
    }) => {
      if (disableNetworkBootstrap) {
        return;
      }
      setSignalsLoading(true);
      setSignalsError(null);
      try {
        const res = await fetchSignalsList({
          limit: 50,
          includeSkip: opts?.includeSkip ?? true,
          ...(opts?.symbol ? { symbol: opts.symbol } : {}),
          ...(opts?.tf ? { tf: opts.tf } : {}),
          ...(opts?.grade ? { grade: opts.grade } : {}),
        });
        setSignals(res.items);
        setSignalsProvenance(res.provenance);
        setSelectedSignalId((prev) => {
          if (prev && res.items.some((item) => item.id === prev)) {
            return prev;
          }
          return res.items[0]?.id ?? null;
        });
      } catch (error) {
        setSignalsError(
          error instanceof Error ? error.message : 'Failed to load deterministic signals.',
        );
      } finally {
        setSignalsLoading(false);
      }
    },
    [disableNetworkBootstrap],
  );

  const requestSignalExplanation = useCallback(
    async (
      signalId: string,
      opts?: { readonly forceRefresh?: boolean; readonly silent?: boolean },
    ): Promise<AiExplanationResult | null> => {
      if (disableNetworkBootstrap) {
        return null;
      }

      const forceRefresh = opts?.forceRefresh ?? false;
      const silent = opts?.silent ?? false;

      if (!forceRefresh) {
        const existing = aiExplanationsRef.current[signalId];
        if (existing) {
          return existing;
        }
        if (silent && autoExplainedSignalIdsRef.current.has(signalId)) {
          return null;
        }
      }

      const inflight = inFlightExplainRef.current.get(signalId);
      if (inflight && !forceRefresh) {
        return inflight;
      }

      autoExplainedSignalIdsRef.current.add(signalId);
      setAiExplanationLoadingIds((prev) => ({ ...prev, [signalId]: true }));
      setAiExplanationErrors((prev) => {
        if (!(signalId in prev)) {
          return prev;
        }
        const copy = { ...prev };
        delete copy[signalId];
        return copy;
      });

      const task = explainSignal(signalId, { forceRefresh })
        .then((res) => {
          setAiExplanationsBySignalId((prev) => ({ ...prev, [signalId]: res }));
          const aiProvider =
            res.provider === 'gemini' || res.provider === 'ollama' ? res.provider : null;
          setSignals((prev) =>
            prev.map((sig) =>
              sig.id === signalId
                ? {
                    ...sig,
                    explanationMode: res.explanationMode,
                    aiRationale: aiProvider ? res.explanation : null,
                    aiProvider,
                    aiGeneratedUtcMs: aiProvider ? res.generatedUtcMs : null,
                  }
                : sig,
            ),
          );
          setAnalysisSnapshot((prev) =>
            prev?.activeSignal?.id === signalId
              ? {
                  ...prev,
                  activeSignal: {
                    ...prev.activeSignal,
                    explanationMode: res.explanationMode,
                    aiRationale: aiProvider ? res.explanation : null,
                    aiProvider,
                    aiGeneratedUtcMs: aiProvider ? res.generatedUtcMs : null,
                  },
                }
              : prev,
          );
          return res;
        })
        .catch((error) => {
          const message =
            error instanceof Error ? error.message : 'Unable to generate AI explanation.';
          setAiExplanationErrors((prev) => ({ ...prev, [signalId]: message }));
          return null;
        })
        .finally(() => {
          inFlightExplainRef.current.delete(signalId);
          setAiExplanationLoadingIds((prev) => {
            if (!prev[signalId]) {
              return prev;
            }
            const copy = { ...prev };
            delete copy[signalId];
            return copy;
          });
        });

      inFlightExplainRef.current.set(signalId, task);
      return task;
    },
    [disableNetworkBootstrap],
  );

  const analyzeSymbolTimeframe = useCallback(
    async (symbol = activeSymbol, tf = activeTimeframe) => {
      if (disableNetworkBootstrap) {
        return;
      }
      setAnalysisLoading(true);
      setAnalysisError(null);
      try {
        const snap = await fetchAnalysisLatest(symbol, tf);
        if (
          symbol.toUpperCase() === activeViewRef.current.symbol &&
          tf === activeViewRef.current.tf
        ) {
          setAnalysisSnapshot(snap);
        }
        await refreshSignals();
      } catch (error) {
        setAnalysisError(
          error instanceof Error ? error.message : `Analysis unavailable for ${symbol} (${tf}).`,
        );
      } finally {
        setAnalysisLoading(false);
      }
    },
    [activeSymbol, activeTimeframe, disableNetworkBootstrap, refreshSignals],
  );

  const openSignalOnChart = useCallback(
    (signal: Pick<SignalRecord, 'id' | 'symbol' | 'tf'>) => {
      setSelectedSignalId(signal.id);
      setActiveSymbolState(signal.symbol.toUpperCase());
      setActiveTimeframe(signal.tf);
      setScreen('chart');
    },
    [setScreen],
  );

  const refreshChartData = useCallback(async () => {
    await loadChartCandles(activeSymbol, activeTimeframe, false);
  }, [activeSymbol, activeTimeframe, loadChartCandles]);

  // Fetch candles whenever active symbol or timeframe changes & update WS subscriptions
  useEffect(() => {
    if (disableNetworkBootstrap || authGateRequired) {
      return;
    }
    void loadChartCandles(activeSymbol, activeTimeframe, false);
    wsClientRef.current?.setViewTopics(activeSymbol, activeTimeframe);
  }, [activeSymbol, activeTimeframe, authGateRequired, disableNetworkBootstrap, loadChartCandles]);

  const refreshDiagnostics = useCallback(async () => {
    if (disableNetworkBootstrap) {
      return;
    }
    const [health, providers, wl] = await Promise.all([
      fetchSystemHealth().catch(() => null),
      fetchMarketProviders().catch(() => null),
      fetchWatchlist().catch(() => null),
    ]);
    if (health) {
      setSystemHealth(health);
    }
    if (providers) {
      setMarketProviders(providers);
    }
    if (wl) {
      setWatchlist(wl);
    }
  }, [disableNetworkBootstrap]);

  const refreshStrategies = useCallback(
    async (includeArchived = false) => {
      if (disableNetworkBootstrap) {
        return;
      }
      setStrategiesLoading(true);
      setStrategiesError(null);
      try {
        const list = await fetchStrategies(includeArchived);
        if (Array.isArray(list)) {
          setStrategies(list);
        }
      } catch (error) {
        setStrategiesError(error instanceof Error ? error.message : 'Failed to load strategies.');
      } finally {
        setStrategiesLoading(false);
      }
    },
    [disableNetworkBootstrap],
  );

  const activateStrategyById = useCallback(
    async (id: string): Promise<StrategySummary> => {
      const updated = await activateStrategy(id);
      if (!disableNetworkBootstrap) {
        await refreshStrategies();
        await loadChartCandles(activeViewRef.current.symbol, activeViewRef.current.tf, false);
        await refreshSignals();
      } else {
        setStrategies((prev) =>
          prev.map((s) => ({
            ...s,
            isEnabled: s.id === updated.id,
          })),
        );
      }
      return updated;
    },
    [disableNetworkBootstrap, loadChartCandles, refreshSignals, refreshStrategies],
  );

  const deactivateStrategyById = useCallback(
    async (id: string): Promise<StrategySummary> => {
      const updated = await deactivateStrategy(id);
      if (!disableNetworkBootstrap) {
        await refreshStrategies();
        await loadChartCandles(activeViewRef.current.symbol, activeViewRef.current.tf, false);
        await refreshSignals();
      } else {
        setStrategies((prev) =>
          prev.map((s) => (s.id === updated.id ? { ...s, isEnabled: false } : s)),
        );
      }
      return updated;
    },
    [disableNetworkBootstrap, loadChartCandles, refreshSignals, refreshStrategies],
  );

  const refreshPaperState = useCallback(async () => {
    if (disableNetworkBootstrap) {
      return;
    }
    setPaperLoading(true);
    setPaperError(null);
    try {
      const [account, ordersPage, positions, fillsPage] = await Promise.all([
        fetchPaperAccount(),
        fetchPaperOrders({ limit: 100 }),
        fetchPaperPositions(),
        fetchPaperFills({ limit: 100 }),
      ]);
      setPaperAccount(account);
      setPaperOrders(ordersPage.items);
      setPaperPositions(positions);
      setPaperFills(fillsPage.items);
    } catch (error) {
      setPaperError(
        error instanceof Error ? error.message : 'Failed to load paper trading ledger.',
      );
    } finally {
      setPaperLoading(false);
    }
  }, [disableNetworkBootstrap]);

  const submitPaperOrder = useCallback(
    async (payload: PlacePaperOrderRequest): Promise<PlacePaperOrderResponse> => {
      const res = await placePaperOrder(payload);
      if (!disableNetworkBootstrap) {
        await refreshPaperState();
      }
      return res;
    },
    [disableNetworkBootstrap, refreshPaperState],
  );

  const cancelPaperOrderById = useCallback(
    async (orderId: string): Promise<CancelPaperOrderResponse> => {
      const res = await cancelPaperOrder(orderId);
      if (!disableNetworkBootstrap) {
        await refreshPaperState();
      }
      return res;
    },
    [disableNetworkBootstrap, refreshPaperState],
  );

  const closePaperPositionById = useCallback(
    async (positionId: string, exitPrice?: string): Promise<ClosePaperPositionResponse> => {
      const res = await closePaperPosition(positionId, {
        ...(exitPrice !== undefined ? { exitPrice } : {}),
        reason: 'MANUAL',
      });
      if (!disableNetworkBootstrap) {
        await refreshPaperState();
      }
      return res;
    },
    [disableNetworkBootstrap, refreshPaperState],
  );

  const resetPaperAccountByRequest = useCallback(
    async (payload: PaperAccountResetRequest = { initialBalance: '10000.00' }) => {
      const res = await resetPaperAccount(payload);
      setPaperAccount(res);
      if (!disableNetworkBootstrap) {
        await refreshPaperState();
      }
      return res;
    },
    [disableNetworkBootstrap, refreshPaperState],
  );

  const overridePaperTiltByReason = useCallback(
    async (reason: string): Promise<SafetyStateResponse> => {
      const res = await overridePaperTilt(reason);
      setSafetyState(res);
      if (!disableNetworkBootstrap) {
        await refreshPaperState();
      }
      return res;
    },
    [disableNetworkBootstrap, refreshPaperState],
  );

  const { refreshAlertsState, refreshJournalEntries, handleAlertWsDelta } = journalAlertsSlice;
  const {
    refreshExecutionState,
    handleExecutionWsDelta,
    handleModeStateWsDelta,
    handleEStopPreemption,
  } = executionSlice;
  const { refreshTurboState, handleTurboWsDelta, handleTurboEStopPreemption } = turboSlice;

  const refreshSystemOps = useCallback(async () => {
    if (disableNetworkBootstrap || !mobileVpsHardeningEnabled || authGateRequired) {
      return;
    }
    setSystemOpsLoading(true);
    setBackupError(null);
    try {
      const [integrity, backups] = await Promise.all([
        fetchSystemIntegrity(),
        fetchSystemBackups(),
      ]);
      setSystemIntegrity(integrity);
      setSystemBackups(backups);
      setBackendUnreachable(false);
    } catch (error) {
      if (error instanceof ApiClientError && error.status === 401) {
        setAuthSession((prev) => ({
          authenticated: false,
          authRequired: true,
          lanModeEnabled: prev?.lanModeEnabled ?? true,
          trustProxyTls: prev?.trustProxyTls ?? true,
          allowInsecureLanHttp: prev?.allowInsecureLanHttp ?? false,
          pinConfigured: prev?.pinConfigured ?? true,
          bindingAddress: prev?.bindingAddress ?? '127.0.0.1:8787',
          sessionId: null,
          expiresUtcMs: null,
        }));
        return;
      }
      if (error instanceof ApiClientError && error.code === 'NETWORK_ERROR') {
        setBackendUnreachable(true);
      }
      setBackupError(
        error instanceof Error ? error.message : 'Unable to load system integrity and backups.',
      );
    } finally {
      setSystemOpsLoading(false);
    }
  }, [authGateRequired, disableNetworkBootstrap, mobileVpsHardeningEnabled]);

  const createVerifiedBackupAction =
    useCallback(async (): Promise<TriggerBackupResponse | null> => {
      if (backupCreateLockRef.current || backupCreating || isOffline) {
        return null;
      }
      backupCreateLockRef.current = true;
      setBackupCreating(true);
      setBackupError(null);
      try {
        const result = await triggerSystemBackup({ kind: 'manual' });
        setSystemBackups((prev) => {
          const existing = prev?.backups ?? [];
          const prunedSet = new Set(result.prunedBackupIds);
          const filtered = existing.filter(
            (item) => item.backupId !== result.backup.backupId && !prunedSet.has(item.backupId),
          );
          return {
            backups: [result.backup, ...filtered],
            retentionLimit: prev?.retentionLimit ?? 14,
          };
        });
        if (!disableNetworkBootstrap) {
          const [integrity, backups] = await Promise.all([
            fetchSystemIntegrity().catch(() => null),
            fetchSystemBackups().catch(() => null),
          ]);
          if (integrity) {
            setSystemIntegrity(integrity);
          }
          if (backups) {
            setSystemBackups(backups);
          }
        }
        pushToast('info', `Verified backup created: ${result.backup.backupId}`);
        return result;
      } catch (error) {
        if (error instanceof ApiClientError && error.status === 401) {
          setAuthSession((prev) => ({
            authenticated: false,
            authRequired: true,
            lanModeEnabled: prev?.lanModeEnabled ?? true,
            trustProxyTls: prev?.trustProxyTls ?? true,
            allowInsecureLanHttp: prev?.allowInsecureLanHttp ?? false,
            pinConfigured: prev?.pinConfigured ?? true,
            bindingAddress: prev?.bindingAddress ?? '127.0.0.1:8787',
            sessionId: null,
            expiresUtcMs: null,
          }));
          return null;
        }
        if (error instanceof ApiClientError && error.code === 'NETWORK_ERROR') {
          setBackendUnreachable(true);
        }
        const message =
          error instanceof ApiClientError &&
          error.status === 429 &&
          error.retryAfterSec !== undefined
            ? `Rate limited (${error.code}) — retry after ${error.retryAfterSec}s.`
            : error instanceof Error
              ? error.message
              : 'Verified backup creation failed.';
        setBackupError(message);
        pushToast('warn', message);
        return null;
      } finally {
        backupCreateLockRef.current = false;
        setBackupCreating(false);
      }
    }, [backupCreating, disableNetworkBootstrap, isOffline, pushToast]);

  const refreshBootstrap = useCallback(async () => {
    if (disableNetworkBootstrap) {
      return;
    }
    try {
      const sessionRes = await fetchAuthSession().catch(() => null);
      if (sessionRes) {
        setAuthSession(sessionRes);
        if (sessionRes.authRequired && !sessionRes.authenticated) {
          setBackendUnreachable(false);
          setBackendError(null);
          return;
        }
      }

      const [status, safety, settings, wl, health, providers, strategyList] = await Promise.all([
        fetchSystemStatus(),
        fetchSafetyState(),
        fetchSettings(),
        fetchWatchlist(),
        fetchSystemHealth().catch(() => null),
        fetchMarketProviders().catch(() => null),
        fetchStrategies().catch(() => null),
      ]);
      setSystemStatus(status);
      setSafetyState(safety);
      setSettingsBundle(settings);
      setWatchlist(wl);
      if (health) {
        setSystemHealth(health);
      }
      if (providers) {
        setMarketProviders(providers);
      }
      if (Array.isArray(strategyList)) {
        setStrategies(strategyList);
      }
      setUiSettings(settings.settings.ui);
      setBackendError(null);
      setBackendUnreachable(false);
      if (journalAndAlertsEnabled) {
        void refreshAlertsState();
      }
      if (approvalExecutionEnabled) {
        void refreshExecutionState();
      }
      if (turboExecutionEnabled) {
        void refreshTurboState();
      }
    } catch (error) {
      if (error instanceof ApiClientError && error.status === 401) {
        setAuthSession((prev) => ({
          authenticated: false,
          authRequired: true,
          lanModeEnabled: prev?.lanModeEnabled ?? true,
          trustProxyTls: prev?.trustProxyTls ?? true,
          allowInsecureLanHttp: prev?.allowInsecureLanHttp ?? false,
          pinConfigured: prev?.pinConfigured ?? true,
          bindingAddress: prev?.bindingAddress ?? '127.0.0.1:8787',
          sessionId: null,
          expiresUtcMs: null,
        }));
        setBackendUnreachable(false);
        setBackendError(null);
        return;
      }
      if (error instanceof ApiClientError && error.code === 'NETWORK_ERROR') {
        setBackendUnreachable(true);
      }
      const message =
        error instanceof Error ? error.message : 'Unable to reach local LIQORA backend.';
      setBackendError(message);
    } finally {
      setIsBootstrapping(false);
    }
  }, [
    approvalExecutionEnabled,
    disableNetworkBootstrap,
    journalAndAlertsEnabled,
    refreshAlertsState,
    refreshExecutionState,
    refreshTurboState,
    turboExecutionEnabled,
  ]);

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }
    const handleOnline = () => {
      setBrowserOffline(false);
      setBackendUnreachable(false);
      if (!disableNetworkBootstrap) {
        void refreshBootstrap();
      }
    };
    const handleOffline = () => setBrowserOffline(true);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, [disableNetworkBootstrap, refreshBootstrap]);

  const signInOwner = useCallback(
    async (passphraseOrPin: string): Promise<boolean> => {
      if (authSubmitting || isOffline) {
        return false;
      }
      setAuthSubmitting(true);
      setAuthError(null);
      try {
        const res = await authenticateOwnerPin(passphraseOrPin);
        setAuthSession((prev) => ({
          authenticated: res.authenticated,
          authRequired: prev?.authRequired ?? true,
          lanModeEnabled: prev?.lanModeEnabled ?? true,
          trustProxyTls: prev?.trustProxyTls ?? true,
          allowInsecureLanHttp: prev?.allowInsecureLanHttp ?? false,
          pinConfigured: true,
          bindingAddress: prev?.bindingAddress ?? '127.0.0.1:8787',
          sessionId: res.sessionId,
          expiresUtcMs: res.expiresUtcMs,
        }));
        setBackendUnreachable(false);
        setBackendError(null);
        await refreshBootstrap();
        if (activeScreenRef.current === 'settings' && mobileVpsHardeningEnabled) {
          void refreshSystemOps();
        }
        pushToast('info', 'Owner session authenticated.');
        return true;
      } catch (error) {
        if (error instanceof ApiClientError && error.code === 'NETWORK_ERROR') {
          setBackendUnreachable(true);
        }
        const message =
          error instanceof ApiClientError &&
          error.status === 429 &&
          error.retryAfterSec !== undefined
            ? `Authentication temporarily locked — retry after ${error.retryAfterSec}s.`
            : error instanceof Error
              ? error.message
              : 'Authentication failed.';
        setAuthError(message);
        return false;
      } finally {
        setAuthSubmitting(false);
      }
    },
    [
      authSubmitting,
      isOffline,
      mobileVpsHardeningEnabled,
      pushToast,
      refreshBootstrap,
      refreshSystemOps,
    ],
  );

  const signOutOwner = useCallback(async () => {
    if (isOffline) {
      return;
    }
    try {
      await logoutOwnerSession();
    } catch {
      // Clear local session state even if session already expired
    }
    setAuthSession((prev) =>
      prev
        ? {
            ...prev,
            authenticated: prev.authRequired ? false : true,
            sessionId: null,
            expiresUtcMs: null,
          }
        : null,
    );
    pushToast('info', 'Signed out of owner session.');
  }, [isOffline, pushToast]);

  const revokeAllSessionsAction = useCallback(async () => {
    if (isOffline) {
      return;
    }
    const res = await revokeAllOwnerSessions();
    setAuthSession((prev) =>
      prev
        ? {
            ...prev,
            authenticated: prev.authRequired ? false : true,
            sessionId: null,
            expiresUtcMs: null,
          }
        : null,
    );
    pushToast('warn', `Revoked ${res.revokedCount} active session(s).`);
  }, [isOffline, pushToast]);

  // Initial REST bootstrap + multiplexed /ws subscription
  useEffect(() => {
    if (disableNetworkBootstrap) {
      return;
    }
    void refreshBootstrap();
  }, [disableNetworkBootstrap, refreshBootstrap]);

  useEffect(() => {
    if (disableNetworkBootstrap || authGateRequired) {
      setWsConnected(false);
      return;
    }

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
        return;
      }

      if (frame.topic === 'system_health') {
        const parsed = SystemHealthDeltaSchema.safeParse(frame.data);
        if (parsed.success) {
          const feeds = parsed.data.feeds;
          const aiStatus = parsed.data.aiStatus ?? parsed.data.ai?.status;
          setSystemStatus((prev) => {
            if (!prev) {
              return prev;
            }
            return {
              ...prev,
              watchdog: {
                ...prev.watchdog,
                ...(parsed.data.status ? { status: parsed.data.status } : {}),
                ...(aiStatus ? { aiStatus } : {}),
              },
              ...(feeds ? { feeds } : {}),
            };
          });
          if (parsed.data.ai) {
            setSystemHealth((prev) => (prev ? { ...prev, ai: parsed.data.ai! } : prev));
          }
          if (feeds) {
            setWatchlist((prev) =>
              prev.map((item) => {
                const updatedProv = feeds[item.symbol];
                return updatedProv ? { ...item, provenance: updatedProv } : item;
              }),
            );
            const activeProv = feeds[activeViewRef.current.symbol];
            if (activeProv) {
              setAnalysisSnapshot((prev) =>
                prev && prev.symbol === activeViewRef.current.symbol
                  ? {
                      ...prev,
                      provenance: activeProv,
                      ...(activeProv.feedState !== 'HEALTHY' ? { activeSignal: null } : {}),
                    }
                  : prev,
              );
              setSignals((prev) =>
                prev.map((sig) => {
                  const sigProv = feeds[sig.symbol];
                  return sigProv ? { ...sig, provenance: sigProv } : sig;
                }),
              );
            }
          }
          if (parsed.data.status) {
            setSystemHealth((prev) => (prev ? { ...prev, status: parsed.data.status! } : prev));
          }
          if (activeScreenRef.current === 'overview') {
            void refreshDiagnostics();
          }
        }
        return;
      }

      if (frame.topic === 'paper_ledger') {
        const parsed = PaperLedgerWsDeltaSchema.safeParse(frame.data);
        if (!parsed.success) {
          return;
        }
        const delta = parsed.data;
        setPaperAccount((prev) =>
          prev
            ? {
                ...prev,
                ...delta.account,
              }
            : null,
        );
        setPaperOrders((prev) => {
          const closedOrFilled = prev.filter((o) => o.status !== 'PENDING');
          const openIds = new Set(delta.openOrders.map((o) => o.id));
          return [...delta.openOrders, ...closedOrFilled.filter((o) => !openIds.has(o.id))].slice(
            0,
            100,
          );
        });
        setPaperPositions((prev) => {
          const openIds = new Set(delta.openPositions.map((p) => p.id));
          const closed = prev.filter((p) => p.status === 'CLOSED' && !openIds.has(p.id));
          return [...delta.openPositions, ...closed].slice(0, 100);
        });
        if (delta.recentFills && delta.recentFills.length > 0) {
          setPaperFills((prev) => {
            const incomingIds = new Set(delta.recentFills!.map((f) => f.id));
            return [...delta.recentFills!, ...prev.filter((f) => !incomingIds.has(f.id))].slice(
              0,
              100,
            );
          });
        }
        return;
      }

      if (frame.topic.startsWith('overlays:')) {
        const [, topicSymbol, topicTf] = frame.topic.split(':');
        const current = activeViewRef.current;
        if (topicSymbol !== current.symbol || topicTf !== current.tf) {
          return;
        }
        const parsed = WsOverlaysDeltaSchema.safeParse(frame.data);
        if (!parsed.success) {
          return;
        }
        const delta = parsed.data;
        setAnalysisSnapshot((prev) => ({
          ...(prev?.id ? { id: prev.id } : {}),
          symbol: delta.symbol,
          tf: delta.tf,
          provenance: delta.provenance,
          strategyVersionId:
            prev?.strategyVersionId ??
            delta.activeSignal?.strategyVersionId ??
            '01J00000000000000000000001',
          evaluationNowUtc: delta.evaluationNowUtc,
          inputHash: delta.inputHash,
          explanationMode: delta.explanationMode,
          atrLatest: prev?.atrLatest ?? null,
          ltfBias: delta.ltfBias,
          mtfConfluence: delta.mtfConfluence,
          overlays: delta.overlays,
          activeSignal: delta.activeSignal,
          grades: delta.activeSignal ? [delta.activeSignal.grade] : (prev?.grades ?? []),
          referenceLevels: prev?.referenceLevels ?? [],
        }));
        setAnalysisError(null);
        return;
      }

      if (frame.topic === 'signals') {
        const parsed = WsSignalsDeltaSchema.safeParse(frame.data);
        if (!parsed.success) {
          return;
        }
        const incoming = parsed.data.signal;
        setSignals((prev) => upsertSignalList(prev, incoming));
        setSignalsProvenance(parsed.data.provenance);
        const current = activeViewRef.current;
        if (
          incoming.symbol === current.symbol &&
          incoming.tf === current.tf &&
          incoming.grade !== 'SKIP' &&
          (incoming.evidence.status === 'PENDING_ENTRY' || incoming.evidence.status === 'ACTIVE')
        ) {
          setAnalysisSnapshot((prev) =>
            prev && prev.symbol === current.symbol && prev.tf === current.tf
              ? { ...prev, activeSignal: incoming }
              : prev,
          );
        }
        return;
      }

      if (frame.topic === 'alerts') {
        handleAlertWsDelta(frame.data);
        return;
      }

      if (frame.topic === 'execution') {
        handleExecutionWsDelta(frame.data);
        return;
      }

      if (frame.topic === 'mode_state') {
        handleModeStateWsDelta(frame.data);
        return;
      }

      if (frame.topic === 'turbo') {
        handleTurboWsDelta(frame.data);
        return;
      }

      if (frame.topic.startsWith('market:')) {
        const [, topicSymbol, topicTf] = frame.topic.split(':');
        const current = activeViewRef.current;
        if (topicSymbol !== current.symbol || topicTf !== current.tf) {
          return;
        }
        const parsed = MarketCandleDeltaSchema.safeParse(frame.data);
        if (!parsed.success) {
          return;
        }
        const { candle, provenance } = parsed.data;
        setCandles((prev) => upsertCandleSeries(prev, candle));
        setWatchlist((prev) =>
          prev.map((item) =>
            item.symbol === topicSymbol ? { ...item, lastPrice: candle.close, provenance } : item,
          ),
        );
        setSystemStatus((prev) =>
          prev
            ? {
                ...prev,
                feeds: {
                  ...prev.feeds,
                  [topicSymbol]: provenance,
                },
              }
            : prev,
        );
      }
    };

    const excludedTopics: WsServerFrame['kind'] extends never
      ? never
      : Array<'alerts' | 'execution' | 'turbo'> = [];
    if (!journalAndAlertsEnabled) {
      excludedTopics.push('alerts');
    }
    if (!approvalExecutionEnabled) {
      excludedTopics.push('execution');
    }
    if (!turboExecutionEnabled) {
      excludedTopics.push('turbo');
    }

    const wsClient = connectLiqoraWs({
      initialView: activeViewRef.current,
      excludeTopics: excludedTopics,
      onConnectionChange: setWsConnected,
      onFrame: handleFrame,
      onResyncNeeded: (topic) => {
        void refreshBootstrap();
        const current = activeViewRef.current;
        if (topic === 'reconnect' || topic.startsWith('market:') || topic.startsWith('overlays:')) {
          void loadChartCandles(current.symbol, current.tf, true);
        }
      },
    });
    wsClientRef.current = wsClient;

    return () => {
      wsClient.disconnect();
      wsClientRef.current = null;
    };
  }, [
    approvalExecutionEnabled,
    authGateRequired,
    disableNetworkBootstrap,
    handleAlertWsDelta,
    handleExecutionWsDelta,
    handleModeStateWsDelta,
    handleTurboWsDelta,
    journalAndAlertsEnabled,
    loadChartCandles,
    refreshBootstrap,
    refreshDiagnostics,
    turboExecutionEnabled,
  ]);

  useEffect(() => {
    if (disableNetworkBootstrap || authGateRequired) {
      return;
    }
    if (activeScreen === 'overview') {
      void refreshDiagnostics();
    } else if (activeScreen === 'signals') {
      void refreshSignals();
    } else if (activeScreen === 'strategy') {
      void refreshStrategies();
    } else if (activeScreen === 'backtest') {
      void refreshStrategies();
    } else if (activeScreen === 'paper') {
      void refreshStrategies();
      void refreshPaperState();
    } else if (activeScreen === 'journal' && journalAndAlertsEnabled) {
      void refreshJournalEntries();
    } else if (activeScreen === 'alerts' && journalAndAlertsEnabled) {
      void refreshAlertsState();
    } else if (activeScreen === 'execution' && approvalExecutionEnabled) {
      void refreshStrategies();
      void refreshExecutionState();
      if (turboExecutionEnabled) {
        void refreshTurboState();
      }
    } else if (activeScreen === 'settings' && mobileVpsHardeningEnabled) {
      void refreshSystemOps();
    }
  }, [
    activeScreen,
    approvalExecutionEnabled,
    authGateRequired,
    disableNetworkBootstrap,
    journalAndAlertsEnabled,
    mobileVpsHardeningEnabled,
    refreshAlertsState,
    refreshDiagnostics,
    refreshExecutionState,
    refreshJournalEntries,
    refreshPaperState,
    refreshSignals,
    refreshStrategies,
    refreshSystemOps,
    refreshTurboState,
    turboExecutionEnabled,
  ]);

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
      handleEStopPreemption();
      handleTurboEStopPreemption();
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
      handleEStopPreemption();
      handleTurboEStopPreemption();
      pushToast('critical', 'EMERGENCY STOP ACTIVE — new orders blocked');
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Emergency Stop request failed.';
      pushToast('critical', msg);
    }
  }, [disableNetworkBootstrap, handleEStopPreemption, handleTurboEStopPreemption, pushToast]);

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

      if (key === '1') {
        event.preventDefault();
        setActiveTimeframe('15m');
      } else if (key === '2') {
        event.preventDefault();
        setActiveTimeframe('1h');
      } else if (key === '3') {
        event.preventDefault();
        setActiveTimeframe('4h');
      } else if (key === '4') {
        event.preventDefault();
        setActiveTimeframe('1D');
      } else if (key === 'o') {
        event.preventDefault();
        toggleHideAllOverlays();
      } else if (key === 'z') {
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
    toggleHideAllOverlays,
    toggleZenMode,
  ]);

  const emergencyStopEngaged = useMemo(() => {
    if (safetyState) {
      return safetyState.paper.emergencyStopEngaged || safetyState.live.emergencyStopEngaged;
    }
    return systemStatus?.emergencyStop.engaged ?? false;
  }, [safetyState, systemStatus]);

  const activeStrategy = useMemo<StrategySummary | null>(() => {
    return (
      strategies.find((s) => s.isEnabled && !s.isArchived) ??
      strategies.find((s) => s.isDefault) ??
      null
    );
  }, [strategies]);

  const resolveStrategyDisplay = useCallback(
    (strategyVersionId?: string | null): StrategyDisplayInfo => {
      if (strategyVersionId) {
        const matched = strategies.find(
          (s) =>
            s.activeVersionId === strategyVersionId || s.activeVersion?.id === strategyVersionId,
        );
        if (matched) {
          return {
            name: matched.name,
            slug: matched.slug,
            versionNumber: matched.activeVersion?.versionNumber ?? 1,
            isDefault: matched.isDefault,
          };
        }
        if (strategyVersionId === '01J00000000000000000000001') {
          return {
            name: 'SMC-ICT Baseline',
            slug: 'smc-ict-baseline',
            versionNumber: 1,
            isDefault: true,
          };
        }
      }
      if (activeStrategy) {
        return {
          name: activeStrategy.name,
          slug: activeStrategy.slug,
          versionNumber: activeStrategy.activeVersion?.versionNumber ?? 1,
          isDefault: activeStrategy.isDefault,
        };
      }
      return {
        name: 'SMC-ICT Baseline',
        slug: 'smc-ict-baseline',
        versionNumber: 1,
        isDefault: true,
      };
    },
    [activeStrategy, strategies],
  );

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
      journalAndAlertsEnabled,
      approvalExecutionEnabled,
      turboExecutionEnabled,
      mobileVpsHardeningEnabled,
      executionSubTab,
      setExecutionSubTab,
      openTurboControls,
      isOffline,
      authSession,
      authGateRequired,
      authSubmitting,
      authError,
      signInOwner,
      signOutOwner,
      revokeAllSessionsAction,
      systemIntegrity,
      systemBackups,
      systemOpsLoading,
      backupCreating,
      backupError,
      refreshSystemOps,
      createVerifiedBackupAction,
      ...journalAlertsSlice,
      ...executionSlice,
      ...turboSlice,
      activeScreen,
      setScreen,
      uiSettings,
      updateUi,
      cycleDisplayTimezone,
      zenMode,
      toggleZenMode,
      systemStatus,
      systemHealth,
      marketProviders,
      safetyState,
      settingsBundle,
      watchlist,
      activeSymbol,
      setActiveSymbol,
      activeTimeframe,
      setActiveTimeframe,
      candles,
      candlesLoading,
      candlesError,
      analysisSnapshot,
      analysisLoading,
      analysisError,
      signals,
      signalsProvenance,
      signalsLoading,
      signalsError,
      strategies,
      strategiesLoading,
      strategiesError,
      activeStrategy,
      resolveStrategyDisplay,
      refreshStrategies,
      activateStrategyById,
      deactivateStrategyById,
      paperAccount,
      paperOrders,
      paperPositions,
      paperFills,
      paperLoading,
      paperError,
      refreshPaperState,
      submitPaperOrder,
      cancelPaperOrderById,
      closePaperPositionById,
      resetPaperAccountByRequest,
      overridePaperTiltByReason,
      selectedSignalId,
      setSelectedSignalId,
      aiExplanationsBySignalId,
      aiExplanationLoadingIds,
      aiExplanationErrors,
      requestSignalExplanation,
      refreshSignals,
      analyzeSymbolTimeframe,
      openSignalOnChart,
      isResyncing,
      refreshChartData,
      overlayVisibility,
      toggleOverlayLayer,
      toggleHideAllOverlays,
      toggleActiveOnlyOverlays,
      toggleVolumeSeries,
      wsConnected,
      backendError,
      isBootstrapping,
      nowUtcMs,
      emergencyStopEngaged,
      activeFeedProvenance,
      triggerEmergencyStop,
      submitDisarm,
      refreshBootstrap,
      refreshDiagnostics,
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
      activeStrategy,
      activeSymbol,
      activeTimeframe,
      activateStrategyById,
      aiExplanationErrors,
      aiExplanationLoadingIds,
      aiExplanationsBySignalId,
      analysisError,
      analysisLoading,
      analysisSnapshot,
      analyzeSymbolTimeframe,
      backendError,
      candles,
      candlesError,
      candlesLoading,
      commandPaletteOpen,
      cycleDisplayTimezone,
      deactivateStrategyById,
      disarmDialogOpen,
      dismissToast,
      emergencyStopEngaged,
      isBootstrapping,
      isResyncing,
      mobileStatusSheetOpen,
      moreSheetOpen,
      nowUtcMs,
      openSignalOnChart,
      overlayVisibility,
      overridePaperTiltByReason,
      paperAccount,
      paperError,
      paperFills,
      paperLoading,
      paperOrders,
      paperPositions,
      pushToast,
      refreshBootstrap,
      refreshChartData,
      refreshDiagnostics,
      refreshPaperState,
      refreshSignals,
      refreshStrategies,
      requestSignalExplanation,
      resetPaperAccountByRequest,
      resolveStrategyDisplay,
      safetyState,
      selectedSignalId,
      setActiveSymbol,
      setScreen,
      settingsBundle,
      shortcutHelpOpen,
      signals,
      signalsError,
      signalsLoading,
      signalsProvenance,
      strategies,
      strategiesError,
      strategiesLoading,
      submitDisarm,
      submitPaperOrder,
      cancelPaperOrderById,
      closePaperPositionById,
      systemHealth,
      systemStatus,
      marketProviders,
      toasts,
      toggleActiveOnlyOverlays,
      toggleHideAllOverlays,
      toggleOverlayLayer,
      toggleVolumeSeries,
      toggleZenMode,
      triggerEmergencyStop,
      uiSettings,
      updateUi,
      watchlist,
      wsConnected,
      zenMode,
      journalAndAlertsEnabled,
      approvalExecutionEnabled,
      turboExecutionEnabled,
      mobileVpsHardeningEnabled,
      executionSubTab,
      openTurboControls,
      isOffline,
      authSession,
      authGateRequired,
      authSubmitting,
      authError,
      signInOwner,
      signOutOwner,
      revokeAllSessionsAction,
      systemIntegrity,
      systemBackups,
      systemOpsLoading,
      backupCreating,
      backupError,
      refreshSystemOps,
      createVerifiedBackupAction,
      journalAlertsSlice,
      executionSlice,
      turboSlice,
    ],
  );

  return (
    <FeatureFlagsContext.Provider value={journalAndAlertsEnabled}>
      <ApprovalExecutionFlagContext.Provider value={approvalExecutionEnabled}>
        <TurboExecutionFlagContext.Provider value={turboExecutionEnabled}>
          <MobileVpsHardeningFlagContext.Provider value={mobileVpsHardeningEnabled}>
            <AppStateContext.Provider value={value}>{children}</AppStateContext.Provider>
          </MobileVpsHardeningFlagContext.Provider>
        </TurboExecutionFlagContext.Provider>
      </ApprovalExecutionFlagContext.Provider>
    </FeatureFlagsContext.Provider>
  );
}

export function useAppState(): AppStateContextValue {
  const ctx = useContext(AppStateContext);
  if (!ctx) {
    throw new Error('useAppState must be used inside AppStateProvider');
  }
  return ctx;
}
