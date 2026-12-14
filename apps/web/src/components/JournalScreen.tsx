import { useMemo, useRef, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  BookOpen,
  Bot,
  Edit3,
  Image as ImageIcon,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  Upload,
  WifiOff,
  X,
} from 'lucide-react';
import {
  CreateJournalEntryRequestSchema,
  UpdateJournalEntryRequestSchema,
  type JournalEntry,
  type JournalEnvironment,
  type JournalOutcome,
  type SetupDirection,
  type SetupGrade,
  type Timeframe,
} from '@liqora/contracts';
import { getJournalAttachmentUrl } from '../lib/api.js';
import { formatTimestampInTimezone } from '../lib/timezone.js';
import { useAppState } from '../state/AppStateContext.js';
import { formatApiValidationError } from '../state/useJournalAlertsState.js';
import { CaveatFooter, formatAiProviderBadgeLabel } from './SignalPresentation.js';

const ENVIRONMENTS: readonly JournalEnvironment[] = ['MANUAL', 'PAPER', 'BACKTEST', 'LIVE'];
const TIMEFRAMES: readonly Timeframe[] = ['15m', '1h', '4h', '1D'];
const GRADES: readonly SetupGrade[] = ['A+', 'A', 'B', 'SKIP'];
const OUTCOMES: readonly JournalOutcome[] = ['WIN', 'LOSS', 'BREAKEVEN', 'OPEN'];
const SYMBOL_PRESETS = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'XAUUSD', 'EURUSD', 'NAS100'] as const;

function deriveOutcome(entry: JournalEntry): JournalOutcome {
  if (entry.closedUtcMs === null && entry.actual.pnl === null) {
    return 'OPEN';
  }
  const num = entry.actual.pnl !== null ? Number(entry.actual.pnl) : NaN;
  if (!Number.isFinite(num)) {
    return entry.closedUtcMs === null ? 'OPEN' : 'BREAKEVEN';
  }
  if (num > 0) {
    return 'WIN';
  }
  if (num < 0) {
    return 'LOSS';
  }
  return 'BREAKEVEN';
}

function formatPnlDisplay(pnl: string | null): string {
  if (pnl === null) {
    return 'Open';
  }
  const num = Number(pnl);
  if (!Number.isFinite(num)) {
    return pnl;
  }
  const sign = num > 0 ? '+' : num < 0 ? '-' : '';
  return `${sign}$${Math.abs(num).toFixed(2)}`;
}

function parseOptionalDecimal(raw: string): string | null {
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function parseOptionalNumber(raw: string): number | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return null;
  }
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : Number.NaN;
}

type JournalLinkType = 'NONE' | 'SIGNAL' | 'PAPER' | 'BACKTEST';

interface JournalFormState {
  environment: JournalEnvironment;
  symbol: string;
  tf: Timeframe;
  side: '' | SetupDirection;
  setupGrade: '' | SetupGrade;
  linkType: JournalLinkType;
  linkId: string;
  plannedEntry: string;
  plannedSl: string;
  plannedTp1: string;
  plannedRr: string;
  actualEntry: string;
  actualExit: string;
  actualQty: string;
  actualPnl: string;
  actualRr: string;
  closeReason: string;
  tags: string;
  emotionNotes: string;
  ownerNotes: string;
  markClosed: boolean;
}

function createEmptyFormState(defaultSymbol: string, defaultTf: Timeframe): JournalFormState {
  return {
    environment: 'MANUAL',
    symbol: defaultSymbol || 'BTCUSDT',
    tf: defaultTf || '15m',
    side: 'LONG',
    setupGrade: 'A',
    linkType: 'NONE',
    linkId: '',
    plannedEntry: '',
    plannedSl: '',
    plannedTp1: '',
    plannedRr: '',
    actualEntry: '',
    actualExit: '',
    actualQty: '',
    actualPnl: '',
    actualRr: '',
    closeReason: '',
    tags: '',
    emotionNotes: '',
    ownerNotes: '',
    markClosed: false,
  };
}

function formStateFromEntry(entry: JournalEntry): JournalFormState {
  const linkType: JournalLinkType = entry.paperPositionId
    ? 'PAPER'
    : entry.backtestTradeId
      ? 'BACKTEST'
      : entry.signalId
        ? 'SIGNAL'
        : 'NONE';
  const linkId = entry.paperPositionId ?? entry.backtestTradeId ?? entry.signalId ?? '';
  return {
    environment: entry.environment,
    symbol: entry.symbol,
    tf: entry.tf,
    side: entry.side ?? '',
    setupGrade: entry.setupGrade ?? '',
    linkType,
    linkId,
    plannedEntry: entry.planned.entryPrice ?? '',
    plannedSl: entry.planned.slPrice ?? '',
    plannedTp1: entry.planned.tp1Price ?? '',
    plannedRr: entry.planned.rrRatio !== null ? String(entry.planned.rrRatio) : '',
    actualEntry: entry.actual.entryPrice ?? '',
    actualExit: entry.actual.exitPrice ?? '',
    actualQty: entry.actual.qty ?? '',
    actualPnl: entry.actual.pnl ?? '',
    actualRr: entry.actual.realizedRr !== null ? String(entry.actual.realizedRr) : '',
    closeReason: entry.actual.closeReason ?? '',
    tags: entry.tags.join(', '),
    emotionNotes: entry.emotionNotes,
    ownerNotes: entry.ownerNotes,
    markClosed: entry.closedUtcMs !== null,
  };
}

export function JournalScreen() {
  const {
    activeSymbol,
    activeTimeframe,
    signals,
    paperPositions,
    uiSettings,
    isOffline,
    nowUtcMs,
    journalEntries,
    journalLoading,
    journalError,
    journalUsingCachedFallback,
    journalSubmitting,
    journalMutatingIds,
    refreshJournalEntries,
    createJournalEntryAction,
    updateJournalEntryAction,
    deleteJournalEntryAction,
    requestJournalAiReviewAction,
    uploadJournalAttachmentAction,
    deleteJournalAttachmentAction,
  } = useAppState();

  const [searchQuery, setSearchQuery] = useState<string>('');
  const [symbolFilter, setSymbolFilter] = useState<string>('ALL');
  const [envFilter, setEnvFilter] = useState<'ALL' | JournalEnvironment>('ALL');
  const [gradeFilter, setGradeFilter] = useState<'ALL' | SetupGrade>('ALL');
  const [outcomeFilter, setOutcomeFilter] = useState<'ALL' | JournalOutcome>('ALL');
  const [selectedEntryId, setSelectedEntryId] = useState<string | null>(null);

  const [drawerMode, setDrawerMode] = useState<'create' | 'edit' | null>(null);
  const [editingEntry, setEditingEntry] = useState<JournalEntry | null>(null);
  const [formState, setFormState] = useState<JournalFormState>(() =>
    createEmptyFormState(activeSymbol, activeTimeframe),
  );
  const [formError, setFormError] = useState<string | null>(null);
  const localSubmitLockRef = useRef(false);

  const [deleteTarget, setDeleteTarget] = useState<JournalEntry | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [attachmentCaption, setAttachmentCaption] = useState<string>('');

  const filteredEntries = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return journalEntries.filter((entry) => {
      if (symbolFilter !== 'ALL' && entry.symbol !== symbolFilter) {
        return false;
      }
      if (envFilter !== 'ALL' && entry.environment !== envFilter) {
        return false;
      }
      if (gradeFilter !== 'ALL' && entry.setupGrade !== gradeFilter) {
        return false;
      }
      if (outcomeFilter !== 'ALL' && deriveOutcome(entry) !== outcomeFilter) {
        return false;
      }
      if (q.length > 0) {
        const haystack = [
          entry.symbol,
          entry.tf,
          entry.environment,
          entry.ownerNotes,
          entry.emotionNotes,
          entry.actual.closeReason ?? '',
          entry.ruleContext.strategyName ?? '',
          ...entry.tags,
        ]
          .join(' ')
          .toLowerCase();
        if (!haystack.includes(q)) {
          return false;
        }
      }
      return true;
    });
  }, [envFilter, gradeFilter, journalEntries, outcomeFilter, searchQuery, symbolFilter]);

  const selectedEntry = useMemo(() => {
    if (selectedEntryId) {
      const match = filteredEntries.find((item) => item.id === selectedEntryId);
      if (match) {
        return match;
      }
    }
    return filteredEntries[0] ?? null;
  }, [filteredEntries, selectedEntryId]);

  const openCreateDrawer = () => {
    setEditingEntry(null);
    setFormState(createEmptyFormState(activeSymbol, activeTimeframe));
    setFormError(null);
    setDrawerMode('create');
  };

  const openEditDrawer = (entry: JournalEntry) => {
    setEditingEntry(entry);
    setFormState(formStateFromEntry(entry));
    setFormError(null);
    setDrawerMode('edit');
  };

  const closeDrawer = () => {
    setDrawerMode(null);
    setEditingEntry(null);
    setFormError(null);
  };

  const handleRefresh = () => {
    void refreshJournalEntries({
      ...(symbolFilter !== 'ALL' ? { symbol: symbolFilter } : {}),
      ...(envFilter !== 'ALL' ? { environment: envFilter } : {}),
      ...(gradeFilter !== 'ALL' ? { grade: gradeFilter } : {}),
      ...(outcomeFilter !== 'ALL' ? { outcome: outcomeFilter } : {}),
    });
  };

  const handleFormSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (localSubmitLockRef.current || journalSubmitting || isOffline) {
      return;
    }
    setFormError(null);

    const parsedTags = formState.tags
      .split(',')
      .map((t) => t.trim())
      .filter((t) => t.length > 0);

    const actualSnapshot = {
      entryPrice: parseOptionalDecimal(formState.actualEntry),
      exitPrice: parseOptionalDecimal(formState.actualExit),
      qty: parseOptionalDecimal(formState.actualQty),
      pnl: parseOptionalDecimal(formState.actualPnl),
      realizedRr: parseOptionalNumber(formState.actualRr),
      closeReason: parseOptionalDecimal(formState.closeReason),
    };

    if (drawerMode === 'create') {
      const trimmedLinkId = formState.linkId.trim();
      const candidate = {
        environment: formState.environment,
        signalId: formState.linkType === 'SIGNAL' && trimmedLinkId ? trimmedLinkId : null,
        paperPositionId: formState.linkType === 'PAPER' && trimmedLinkId ? trimmedLinkId : null,
        backtestTradeId: formState.linkType === 'BACKTEST' && trimmedLinkId ? trimmedLinkId : null,
        livePositionId: null,
        symbol: formState.symbol.trim().toUpperCase(),
        tf: formState.tf,
        side: formState.side === '' ? null : formState.side,
        setupGrade: formState.setupGrade === '' ? null : formState.setupGrade,
        planned: {
          entryPrice: parseOptionalDecimal(formState.plannedEntry),
          slPrice: parseOptionalDecimal(formState.plannedSl),
          tp1Price: parseOptionalDecimal(formState.plannedTp1),
          tp2Price: null,
          invalidationPrice: null,
          rrRatio: parseOptionalNumber(formState.plannedRr),
        },
        actual: actualSnapshot,
        tags: parsedTags,
        emotionNotes: formState.emotionNotes,
        ownerNotes: formState.ownerNotes,
        closedUtcMs: formState.markClosed ? nowUtcMs : null,
      };

      const parsed = CreateJournalEntryRequestSchema.safeParse(candidate);
      if (!parsed.success) {
        const firstIssue = parsed.error.issues[0];
        const path = firstIssue?.path.join('.') || 'field';
        setFormError(`${path}: ${firstIssue?.message ?? 'Invalid journal entry.'}`);
        return;
      }

      localSubmitLockRef.current = true;
      try {
        const created = await createJournalEntryAction(parsed.data);
        setSelectedEntryId(created.id);
        closeDrawer();
      } catch (err) {
        setFormError(formatApiValidationError(err, 'Failed to create journal entry.'));
      } finally {
        localSubmitLockRef.current = false;
      }
      return;
    }

    if (drawerMode === 'edit' && editingEntry) {
      const candidate = {
        side: formState.side === '' ? null : formState.side,
        setupGrade: formState.setupGrade === '' ? null : formState.setupGrade,
        actual: actualSnapshot,
        tags: parsedTags,
        emotionNotes: formState.emotionNotes,
        ownerNotes: formState.ownerNotes,
        closedUtcMs: formState.markClosed ? (editingEntry.closedUtcMs ?? nowUtcMs) : null,
      };

      const parsed = UpdateJournalEntryRequestSchema.safeParse(candidate);
      if (!parsed.success) {
        const firstIssue = parsed.error.issues[0];
        const path = firstIssue?.path.join('.') || 'field';
        setFormError(`${path}: ${firstIssue?.message ?? 'Invalid update payload.'}`);
        return;
      }

      localSubmitLockRef.current = true;
      try {
        const updated = await updateJournalEntryAction(editingEntry.id, parsed.data);
        setSelectedEntryId(updated.id);
        closeDrawer();
      } catch (err) {
        setFormError(formatApiValidationError(err, 'Failed to update journal entry.'));
      } finally {
        localSubmitLockRef.current = false;
      }
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget || isOffline || journalMutatingIds[deleteTarget.id]) {
      return;
    }
    setDeleteError(null);
    try {
      await deleteJournalEntryAction(deleteTarget.id);
      if (selectedEntryId === deleteTarget.id) {
        setSelectedEntryId(null);
      }
      setDeleteTarget(null);
    } catch (err) {
      setDeleteError(formatApiValidationError(err, 'Failed to delete journal entry.'));
    }
  };

  const handleAiReview = async (entry: JournalEntry, forceRefresh = false) => {
    if (isOffline || journalMutatingIds[entry.id]) {
      return;
    }
    setActionError(null);
    try {
      await requestJournalAiReviewAction(entry.id, forceRefresh);
    } catch (err) {
      setActionError(formatApiValidationError(err, 'AI post-trade review request failed.'));
    }
  };

  const handleFileUpload = async (entry: JournalEntry, file: File | null) => {
    if (!file || isOffline || journalMutatingIds[entry.id]) {
      return;
    }
    setActionError(null);
    try {
      await uploadJournalAttachmentAction(entry.id, file, attachmentCaption);
      setAttachmentCaption('');
    } catch (err) {
      setActionError(formatApiValidationError(err, 'Failed to upload screenshot attachment.'));
    }
  };

  const hasActiveFilters =
    searchQuery.trim().length > 0 ||
    symbolFilter !== 'ALL' ||
    envFilter !== 'ALL' ||
    gradeFilter !== 'ALL' ||
    outcomeFilter !== 'ALL';

  return (
    <section
      className="flex flex-1 flex-col overflow-y-auto bg-bg-base p-4 md:p-6"
      aria-labelledby="journal-heading"
      data-testid="journal-screen"
    >
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-4">
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2.5">
              <BookOpen className="h-5 w-5 text-accent" aria-hidden="true" />
              <h1 id="journal-heading" className="text-xl font-semibold text-text-primary">
                Trade Journal
              </h1>
              <span className="rounded-full border border-border-strong bg-bg-surface px-2.5 py-0.5 text-xs font-semibold text-accent-strong">
                Phase 7
              </span>
            </div>
            <p className="mt-1 text-xs text-text-secondary">
              Chronological trade log with planned-vs-actual execution notes, attachments, and AI
              post-trade reviews.
            </p>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleRefresh}
              disabled={journalLoading || isOffline}
              data-testid="journal-refresh-btn"
              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-[8px] border border-border-strong bg-bg-surface px-3 py-1.5 text-xs font-semibold text-text-primary hover:bg-bg-elevated disabled:opacity-50"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${journalLoading ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
              <span>Refresh</span>
            </button>

            <button
              type="button"
              onClick={openCreateDrawer}
              disabled={isOffline}
              data-testid="journal-new-entry-btn"
              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-[8px] bg-accent-strong px-3.5 py-1.5 text-xs font-semibold text-accent-on-fill hover:opacity-90 disabled:opacity-50"
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              <span>New Entry</span>
            </button>
          </div>
        </div>

        {/* Offline / PWA Read-Only Fallback Banner */}
        {(isOffline || journalUsingCachedFallback) && (
          <div
            role="status"
            data-testid="journal-offline-banner"
            className="warn-striped-subtle flex flex-wrap items-center justify-between gap-2 rounded-[10px] border px-3.5 py-2.5 text-xs font-medium"
          >
            <div className="flex items-center gap-2">
              <WifiOff className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>
                {isOffline
                  ? 'Offline / Read-Only Fallback — showing cached journal entries. Creating, editing, and deleting are disabled until connection returns.'
                  : 'Showing cached journal entries (read-only fallback while backend is unreachable).'}
              </span>
            </div>
          </div>
        )}

        {/* Filter & Search Bar */}
        <div className="grid gap-2 rounded-[12px] border border-border-subtle bg-bg-surface p-3 md:grid-cols-6">
          <div className="relative md:col-span-2">
            <Search
              className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-text-secondary"
              aria-hidden="true"
            />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search symbol, tag, notes..."
              aria-label="Search journal entries"
              data-testid="journal-search-input"
              className="min-h-[38px] w-full rounded-[8px] border border-border-strong bg-bg-base py-1.5 pr-3 pl-8 text-xs text-text-primary placeholder:text-text-muted"
            />
          </div>

          <select
            aria-label="Filter by symbol"
            value={symbolFilter}
            onChange={(e) => setSymbolFilter(e.target.value)}
            data-testid="journal-filter-symbol"
            className="min-h-[38px] rounded-[8px] border border-border-strong bg-bg-base px-2.5 text-xs text-text-primary"
          >
            <option value="ALL">All Symbols</option>
            {SYMBOL_PRESETS.map((sym) => (
              <option key={sym} value={sym}>
                {sym}
              </option>
            ))}
          </select>

          <select
            aria-label="Filter by environment"
            value={envFilter}
            onChange={(e) => setEnvFilter(e.target.value as 'ALL' | JournalEnvironment)}
            data-testid="journal-filter-env"
            className="min-h-[38px] rounded-[8px] border border-border-strong bg-bg-base px-2.5 text-xs text-text-primary"
          >
            <option value="ALL">All Environments</option>
            {ENVIRONMENTS.map((env) => (
              <option key={env} value={env}>
                {env === 'LIVE' ? 'Live (Phase 8+)' : env}
              </option>
            ))}
          </select>

          <select
            aria-label="Filter by grade"
            value={gradeFilter}
            onChange={(e) => setGradeFilter(e.target.value as 'ALL' | SetupGrade)}
            data-testid="journal-filter-grade"
            className="min-h-[38px] rounded-[8px] border border-border-strong bg-bg-base px-2.5 text-xs text-text-primary"
          >
            <option value="ALL">All Grades</option>
            {GRADES.map((g) => (
              <option key={g} value={g}>
                Grade {g}
              </option>
            ))}
          </select>

          <select
            aria-label="Filter by outcome"
            value={outcomeFilter}
            onChange={(e) => setOutcomeFilter(e.target.value as 'ALL' | JournalOutcome)}
            data-testid="journal-filter-outcome"
            className="min-h-[38px] rounded-[8px] border border-border-strong bg-bg-base px-2.5 text-xs text-text-primary"
          >
            <option value="ALL">All Outcomes</option>
            {OUTCOMES.map((o) => (
              <option key={o} value={o}>
                {o}
              </option>
            ))}
          </select>
        </div>

        {/* Network / 5xx Error Banner with Retry */}
        {journalError && (
          <div
            role="alert"
            data-testid="journal-error-banner"
            className="flex flex-wrap items-center justify-between gap-2 rounded-[10px] border border-danger bg-bg-surface px-3.5 py-2.5 text-xs text-bear-text"
          >
            <div className="flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{journalError}</span>
            </div>
            {!isOffline && (
              <button
                type="button"
                onClick={handleRefresh}
                data-testid="journal-retry-btn"
                className="rounded-[6px] border border-border-strong bg-bg-elevated px-2.5 py-1 text-xs font-semibold text-text-primary hover:bg-bg-overlay"
              >
                Retry
              </button>
            )}
          </div>
        )}

        {actionError && (
          <div
            role="alert"
            data-testid="journal-action-error"
            className="flex items-center justify-between gap-2 rounded-[10px] border border-danger bg-bg-surface px-3.5 py-2 text-xs text-bear-text"
          >
            <span>{actionError}</span>
            <button
              type="button"
              onClick={() => setActionError(null)}
              aria-label="Dismiss error"
              className="rounded p-1 hover:bg-bg-elevated"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
        )}

        {/* Loading State */}
        {journalLoading && journalEntries.length === 0 && (
          <div
            data-testid="journal-loading"
            className="rounded-[12px] border border-border-subtle bg-bg-surface p-8 text-center text-sm text-text-secondary"
          >
            Loading trade journal entries…
          </div>
        )}

        {/* Empty State */}
        {!journalLoading && filteredEntries.length === 0 && (
          <div
            data-testid="journal-empty-state"
            className="flex flex-col items-center justify-center rounded-[14px] border border-border-subtle bg-bg-surface p-8 text-center"
          >
            <BookOpen className="h-8 w-8 text-text-muted" aria-hidden="true" />
            <h2 className="mt-3 text-base font-semibold text-text-primary">
              {hasActiveFilters ? 'No matching journal entries' : 'No trade journal entries yet'}
            </h2>
            <p className="mt-1 max-w-md text-xs text-text-secondary">
              {hasActiveFilters
                ? 'Try clearing or adjusting your active search and filter criteria.'
                : 'Log your setups, planned vs. actual execution prices, emotions, and post-trade AI reviews.'}
            </p>
            <div className="mt-4 flex flex-wrap items-center gap-2">
              {hasActiveFilters ? (
                <button
                  type="button"
                  onClick={() => {
                    setSearchQuery('');
                    setSymbolFilter('ALL');
                    setEnvFilter('ALL');
                    setGradeFilter('ALL');
                    setOutcomeFilter('ALL');
                  }}
                  data-testid="journal-clear-filters-btn"
                  className="inline-flex min-h-[40px] items-center gap-1.5 rounded-[8px] border border-border-strong bg-bg-elevated px-3.5 py-1.5 text-xs font-semibold text-text-primary"
                >
                  Clear Filters
                </button>
              ) : (
                <button
                  type="button"
                  onClick={openCreateDrawer}
                  disabled={isOffline}
                  data-testid="journal-empty-cta"
                  className="inline-flex min-h-[40px] items-center gap-1.5 rounded-[8px] bg-accent-strong px-4 py-2 text-xs font-semibold text-accent-on-fill hover:opacity-90 disabled:opacity-50"
                >
                  <Plus className="h-4 w-4" aria-hidden="true" />
                  <span>Create First Journal Entry</span>
                </button>
              )}
            </div>
          </div>
        )}

        {/* Feed + Detail Split */}
        {filteredEntries.length > 0 && (
          <div className="grid gap-4 lg:grid-cols-12">
            {/* Chronological Feed */}
            <div className="space-y-2.5 lg:col-span-5" data-testid="journal-feed-list">
              {filteredEntries.map((entry) => {
                const isSelected = selectedEntry?.id === entry.id;
                const isMutating = Boolean(journalMutatingIds[entry.id]);
                const outcome = deriveOutcome(entry);
                return (
                  <article
                    key={entry.id}
                    data-testid={`journal-entry-card-${entry.id}`}
                    className={`rounded-[12px] border p-3.5 transition-colors ${
                      isSelected
                        ? 'border-accent bg-bg-overlay'
                        : 'border-border-subtle bg-bg-surface hover:bg-bg-elevated'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => setSelectedEntryId(entry.id)}
                        className="min-w-0 flex-1 text-left"
                        data-testid={`journal-select-btn-${entry.id}`}
                      >
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-sm font-semibold text-text-primary">
                            {entry.symbol}
                          </span>
                          <span className="rounded border border-border-subtle bg-bg-base px-1.5 py-0.5 text-[10px] font-semibold text-text-secondary">
                            {entry.tf}
                          </span>
                          <span className="rounded border border-border-subtle bg-bg-base px-1.5 py-0.5 text-[10px] font-medium text-neutral-text">
                            {entry.environment}
                          </span>
                          {entry.side && (
                            <span
                              className={`rounded border px-1.5 py-0.5 text-[10px] font-bold ${
                                entry.side === 'LONG'
                                  ? 'border-ok/50 bg-bg-base text-ok-text'
                                  : 'border-bear/50 bg-bg-base text-bear-text'
                              }`}
                            >
                              {entry.side}
                            </span>
                          )}
                          {entry.setupGrade && (
                            <span className="rounded border border-border-strong bg-bg-elevated px-1.5 py-0.5 text-[10px] font-bold text-accent-strong">
                              {entry.setupGrade}
                            </span>
                          )}
                        </div>

                        <div className="tabular-nums mt-1.5 flex flex-wrap items-center gap-3 text-xs">
                          <span
                            className={`font-semibold ${
                              outcome === 'WIN'
                                ? 'text-ok-text'
                                : outcome === 'LOSS'
                                  ? 'text-bear-text'
                                  : 'text-text-secondary'
                            }`}
                          >
                            {formatPnlDisplay(entry.actual.pnl)}
                          </span>
                          {entry.actual.realizedRr !== null && (
                            <span className="text-text-secondary">
                              {entry.actual.realizedRr.toFixed(2)}R
                            </span>
                          )}
                          <span className="text-[11px] text-text-muted">
                            {formatTimestampInTimezone(entry.openedUtcMs, uiSettings.timezone)}
                          </span>
                        </div>

                        {entry.ownerNotes && (
                          <p className="mt-1.5 line-clamp-2 text-xs text-text-secondary">
                            {entry.ownerNotes}
                          </p>
                        )}

                        {entry.tags.length > 0 && (
                          <div className="mt-2 flex flex-wrap gap-1">
                            {entry.tags.map((tag) => (
                              <span
                                key={tag}
                                className="rounded-full border border-border-subtle bg-bg-base px-2 py-0.5 text-[10px] text-text-secondary"
                              >
                                #{tag}
                              </span>
                            ))}
                          </div>
                        )}
                      </button>

                      <div className="flex shrink-0 items-center gap-1">
                        <button
                          type="button"
                          onClick={() => openEditDrawer(entry)}
                          disabled={isOffline || isMutating}
                          aria-label={`Edit ${entry.symbol} entry`}
                          data-testid={`journal-edit-btn-${entry.id}`}
                          className="inline-flex min-h-[36px] min-w-[36px] items-center justify-center rounded-[6px] border border-border-subtle bg-bg-base text-text-secondary hover:text-text-primary disabled:opacity-40"
                        >
                          <Edit3 className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setDeleteError(null);
                            setDeleteTarget(entry);
                          }}
                          disabled={isOffline || isMutating}
                          aria-label={`Delete ${entry.symbol} entry`}
                          data-testid={`journal-delete-btn-${entry.id}`}
                          className="inline-flex min-h-[36px] min-w-[36px] items-center justify-center rounded-[6px] border border-border-subtle bg-bg-base text-text-secondary hover:border-danger hover:text-bear-text disabled:opacity-40"
                        >
                          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>

            {/* Selected Entry Detail Pane */}
            {selectedEntry && (
              <div
                className="space-y-4 rounded-[14px] border border-border-subtle bg-bg-surface p-4 lg:col-span-7"
                data-testid="journal-detail-panel"
              >
                <div className="flex flex-wrap items-start justify-between gap-2 border-b border-border-subtle pb-3">
                  <div>
                    <div className="flex items-center gap-2">
                      <h2 className="text-lg font-semibold text-text-primary">
                        {selectedEntry.symbol} · {selectedEntry.tf}
                      </h2>
                      <span className="rounded border border-border-strong bg-bg-elevated px-2 py-0.5 text-xs font-semibold text-neutral-text">
                        {selectedEntry.environment}
                      </span>
                      {selectedEntry.setupGrade && (
                        <span className="rounded border border-accent/40 bg-bg-elevated px-2 py-0.5 text-xs font-bold text-accent-strong">
                          Grade {selectedEntry.setupGrade}
                        </span>
                      )}
                    </div>
                    {(selectedEntry.signalId ||
                      selectedEntry.paperPositionId ||
                      selectedEntry.backtestTradeId) && (
                      <div
                        data-testid="journal-linked-ref"
                        className="tabular-nums mt-1 flex flex-wrap gap-2 text-[11px] text-accent-strong"
                      >
                        {selectedEntry.signalId && (
                          <span>Linked Signal: {selectedEntry.signalId}</span>
                        )}
                        {selectedEntry.paperPositionId && (
                          <span>Linked Paper Position: {selectedEntry.paperPositionId}</span>
                        )}
                        {selectedEntry.backtestTradeId && (
                          <span>Linked Backtest Trade: {selectedEntry.backtestTradeId}</span>
                        )}
                      </div>
                    )}
                    <div className="tabular-nums mt-1 text-xs text-text-secondary">
                      Opened:{' '}
                      {formatTimestampInTimezone(selectedEntry.openedUtcMs, uiSettings.timezone)}
                      {selectedEntry.closedUtcMs !== null &&
                        ` · Closed: ${formatTimestampInTimezone(selectedEntry.closedUtcMs, uiSettings.timezone)}`}
                    </div>
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => openEditDrawer(selectedEntry)}
                      disabled={isOffline || Boolean(journalMutatingIds[selectedEntry.id])}
                      className="inline-flex min-h-[36px] items-center gap-1.5 rounded-[8px] border border-border-strong bg-bg-elevated px-3 py-1 text-xs font-semibold text-text-primary hover:bg-bg-overlay disabled:opacity-50"
                    >
                      <Edit3 className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Edit</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setDeleteError(null);
                        setDeleteTarget(selectedEntry);
                      }}
                      disabled={isOffline || Boolean(journalMutatingIds[selectedEntry.id])}
                      className="inline-flex min-h-[36px] items-center gap-1.5 rounded-[8px] border border-danger/60 bg-bg-elevated px-3 py-1 text-xs font-semibold text-bear-text hover:bg-danger hover:text-danger-on-fill disabled:opacity-50"
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Delete</span>
                    </button>
                  </div>
                </div>

                {/* Planned vs Actual */}
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="rounded-[10px] border border-border-subtle bg-bg-elevated p-3 text-xs">
                    <div className="font-semibold text-text-primary">Planned Setup</div>
                    <dl className="tabular-nums mt-2 space-y-1 text-text-secondary">
                      <div className="flex justify-between">
                        <dt>Entry</dt>
                        <dd className="text-text-primary">
                          {selectedEntry.planned.entryPrice ?? '—'}
                        </dd>
                      </div>
                      <div className="flex justify-between">
                        <dt>Stop Loss</dt>
                        <dd className="text-text-primary">
                          {selectedEntry.planned.slPrice ?? '—'}
                        </dd>
                      </div>
                      <div className="flex justify-between">
                        <dt>Target 1</dt>
                        <dd className="text-text-primary">
                          {selectedEntry.planned.tp1Price ?? '—'}
                        </dd>
                      </div>
                      <div className="flex justify-between">
                        <dt>Planned R:R</dt>
                        <dd className="text-text-primary">
                          {selectedEntry.planned.rrRatio !== null
                            ? `${selectedEntry.planned.rrRatio.toFixed(2)}R`
                            : '—'}
                        </dd>
                      </div>
                    </dl>
                  </div>

                  <div className="rounded-[10px] border border-border-subtle bg-bg-elevated p-3 text-xs">
                    <div className="font-semibold text-text-primary">Actual Outcome</div>
                    <dl className="tabular-nums mt-2 space-y-1 text-text-secondary">
                      <div className="flex justify-between">
                        <dt>Entry / Exit</dt>
                        <dd className="text-text-primary">
                          {selectedEntry.actual.entryPrice ?? '—'} →{' '}
                          {selectedEntry.actual.exitPrice ?? '—'}
                        </dd>
                      </div>
                      <div className="flex justify-between">
                        <dt>Quantity</dt>
                        <dd className="text-text-primary">{selectedEntry.actual.qty ?? '—'}</dd>
                      </div>
                      <div className="flex justify-between">
                        <dt>Realized PnL</dt>
                        <dd className="font-semibold text-text-primary">
                          {formatPnlDisplay(selectedEntry.actual.pnl)}
                        </dd>
                      </div>
                      <div className="flex justify-between">
                        <dt>Close Reason</dt>
                        <dd className="text-text-primary">
                          {selectedEntry.actual.closeReason ?? '—'}
                        </dd>
                      </div>
                    </dl>
                  </div>
                </div>

                {/* Notes */}
                <div className="space-y-2 text-xs">
                  <div className="rounded-[10px] border border-border-subtle bg-bg-elevated p-3">
                    <div className="font-semibold text-text-primary">Owner Notes</div>
                    <p className="mt-1 whitespace-pre-wrap text-text-secondary">
                      {selectedEntry.ownerNotes || 'No owner notes recorded.'}
                    </p>
                  </div>
                  <div className="rounded-[10px] border border-border-subtle bg-bg-elevated p-3">
                    <div className="font-semibold text-text-primary">
                      Psychology / Emotion Notes
                    </div>
                    <p className="mt-1 whitespace-pre-wrap text-text-secondary">
                      {selectedEntry.emotionNotes || 'No psychology notes recorded.'}
                    </p>
                  </div>
                </div>

                {/* Screenshot Attachments */}
                <div className="rounded-[10px] border border-border-subtle bg-bg-elevated p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 text-xs font-semibold text-text-primary">
                      <ImageIcon className="h-4 w-4 text-accent" aria-hidden="true" />
                      <span>Chart Attachments ({selectedEntry.attachments.length})</span>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <input
                        type="text"
                        value={attachmentCaption}
                        onChange={(e) => setAttachmentCaption(e.target.value)}
                        placeholder="Optional caption"
                        disabled={isOffline}
                        aria-label="Attachment caption"
                        data-testid="journal-attachment-caption-input"
                        className="min-h-[36px] rounded-[6px] border border-border-strong bg-bg-base px-2 text-xs text-text-primary"
                      />
                      <label
                        className={`inline-flex min-h-[36px] cursor-pointer items-center gap-1.5 rounded-[6px] border border-border-strong bg-bg-surface px-2.5 py-1 text-xs font-semibold text-text-primary hover:bg-bg-overlay ${
                          isOffline ? 'pointer-events-none opacity-50' : ''
                        }`}
                      >
                        <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Upload PNG/WebP</span>
                        <input
                          type="file"
                          accept="image/png,image/webp"
                          aria-label="Upload PNG or WebP screenshot attachment"
                          data-testid="journal-attachment-input"
                          disabled={isOffline || Boolean(journalMutatingIds[selectedEntry.id])}
                          className="sr-only"
                          onChange={(e) => {
                            const file = e.target.files?.[0] ?? null;
                            void handleFileUpload(selectedEntry, file);
                            e.target.value = '';
                          }}
                        />
                      </label>
                    </div>
                  </div>

                  {selectedEntry.attachments.length > 0 && (
                    <div className="mt-3 grid gap-2 sm:grid-cols-2">
                      {selectedEntry.attachments.map((att) => (
                        <div
                          key={att.id}
                          data-testid={`journal-attachment-card-${att.id}`}
                          className="overflow-hidden rounded-[8px] border border-border-subtle bg-bg-base p-2 text-xs"
                        >
                          <img
                            src={getJournalAttachmentUrl(att.id)}
                            alt={att.caption || `${selectedEntry.symbol} chart attachment`}
                            data-testid={`journal-attachment-img-${att.id}`}
                            className="h-32 w-full rounded object-cover"
                          />
                          <div className="mt-1.5 flex items-center justify-between gap-2">
                            <span className="truncate text-text-secondary">
                              {att.caption || att.mimeType}
                            </span>
                            <button
                              type="button"
                              disabled={isOffline || Boolean(journalMutatingIds[selectedEntry.id])}
                              onClick={() => {
                                void deleteJournalAttachmentAction(att.id, selectedEntry.id);
                              }}
                              data-testid={`journal-attachment-delete-${att.id}`}
                              className="min-h-[32px] px-1.5 font-semibold text-bear-text hover:underline disabled:opacity-50"
                            >
                              Remove
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* AI Post-Trade Review */}
                <div
                  data-testid="journal-ai-review-panel"
                  className="overflow-hidden rounded-[10px] border border-border-subtle bg-bg-elevated text-xs"
                >
                  <div className="space-y-2.5 p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 font-semibold text-text-primary">
                        <Bot className="h-4 w-4 text-accent-strong" aria-hidden="true" />
                        <span>AI Post-Trade Review</span>
                      </div>
                      <button
                        type="button"
                        disabled={isOffline || Boolean(journalMutatingIds[selectedEntry.id])}
                        onClick={() => {
                          void handleAiReview(selectedEntry, Boolean(selectedEntry.aiReview));
                        }}
                        data-testid="journal-ai-review-btn"
                        className="inline-flex min-h-[36px] items-center gap-1.5 rounded-[6px] border border-border-strong bg-bg-surface px-2.5 py-1 font-semibold text-text-primary hover:bg-bg-overlay disabled:opacity-50"
                      >
                        <span>
                          {selectedEntry.aiReview ? 'Refresh AI Review' : 'Request AI Review'}
                        </span>
                      </button>
                    </div>

                    {selectedEntry.aiReview ? (
                      <div className="space-y-2">
                        <div className="flex flex-wrap items-center gap-2 text-[11px] text-text-secondary">
                          <span
                            data-testid="journal-ai-provider-badge"
                            className="rounded border border-border-strong bg-bg-base px-2 py-0.5 font-semibold text-accent-strong"
                          >
                            {formatAiProviderBadgeLabel(selectedEntry.aiReview.provider)}
                          </span>
                          {selectedEntry.aiReview.cached && (
                            <span className="rounded border border-border-subtle bg-bg-base px-2 py-0.5 font-semibold text-text-secondary">
                              CACHED
                            </span>
                          )}
                          <span>Adherence: {selectedEntry.aiReview.review.executionAdherence}</span>
                          <span>Confidence: {selectedEntry.aiReview.review.confidence}</span>
                        </div>
                        <p className="text-text-primary">{selectedEntry.aiReview.review.summary}</p>
                        {selectedEntry.aiReview.review.strengths.length > 0 && (
                          <div>
                            <div className="font-semibold text-ok-text">Strengths</div>
                            <ul className="mt-0.5 list-disc space-y-0.5 pl-4 text-text-secondary">
                              {selectedEntry.aiReview.review.strengths.map((s) => (
                                <li key={s}>{s}</li>
                              ))}
                            </ul>
                          </div>
                        )}
                        {selectedEntry.aiReview.review.actionableTakeaways.length > 0 && (
                          <div>
                            <div className="font-semibold text-text-primary">
                              Actionable Takeaways
                            </div>
                            <ul className="mt-0.5 list-disc space-y-0.5 pl-4 text-text-secondary">
                              {selectedEntry.aiReview.review.actionableTakeaways.map((t) => (
                                <li key={t}>{t}</li>
                              ))}
                            </ul>
                          </div>
                        )}
                      </div>
                    ) : (
                      <p className="text-text-secondary">
                        No AI post-trade review generated yet. Reviews degrade cleanly to{' '}
                        <span className="font-semibold text-text-primary">DETERMINISTIC ONLY</span>{' '}
                        fallback when providers are unavailable.
                      </p>
                    )}
                  </div>
                  <CaveatFooter testId="journal-ai-caveat-footer" />
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Create / Edit Drawer */}
      {drawerMode !== null && (
        <div
          className="fixed inset-0 z-60 flex justify-end bg-bg-base/80"
          role="dialog"
          aria-modal="true"
          aria-label={drawerMode === 'create' ? 'Create Journal Entry' : 'Edit Journal Entry'}
          data-testid="journal-form-drawer"
        >
          <div className="flex h-full w-full max-w-lg flex-col border-l border-border-strong bg-bg-surface">
            <div className="flex items-center justify-between border-b border-border-subtle px-5 py-3.5">
              <h2 className="text-base font-semibold text-text-primary">
                {drawerMode === 'create'
                  ? 'New Journal Entry'
                  : `Edit ${editingEntry?.symbol} Entry`}
              </h2>
              <button
                type="button"
                onClick={closeDrawer}
                aria-label="Close journal form"
                className="inline-flex min-h-[36px] min-w-[36px] items-center justify-center rounded-[6px] text-text-secondary hover:bg-bg-elevated"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            <form
              onSubmit={(e) => {
                void handleFormSubmit(e);
              }}
              className="flex flex-1 flex-col gap-3.5 overflow-y-auto p-5 text-xs"
              noValidate
            >
              {formError && (
                <div
                  role="alert"
                  data-testid="journal-form-error"
                  className="rounded-[8px] border border-danger bg-bg-elevated p-2.5 text-xs font-medium text-bear-text"
                >
                  {formError}
                </div>
              )}

              <div className="grid grid-cols-3 gap-2.5">
                <div>
                  <label htmlFor="jf-env" className="mb-1 block font-semibold text-text-secondary">
                    Environment
                  </label>
                  <select
                    id="jf-env"
                    disabled={drawerMode === 'edit'}
                    value={formState.environment}
                    onChange={(e) =>
                      setFormState((prev) => ({
                        ...prev,
                        environment: e.target.value as JournalEnvironment,
                      }))
                    }
                    className="min-h-[38px] w-full rounded-[8px] border border-border-strong bg-bg-base px-2.5 text-text-primary disabled:opacity-60"
                  >
                    {ENVIRONMENTS.map((env) => (
                      <option key={env} value={env}>
                        {env === 'LIVE' ? 'Live (Phase 8+)' : env}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label
                    htmlFor="jf-symbol"
                    className="mb-1 block font-semibold text-text-secondary"
                  >
                    Symbol
                  </label>
                  <input
                    id="jf-symbol"
                    type="text"
                    disabled={drawerMode === 'edit'}
                    value={formState.symbol}
                    onChange={(e) =>
                      setFormState((prev) => ({ ...prev, symbol: e.target.value.toUpperCase() }))
                    }
                    placeholder="BTCUSDT"
                    className="min-h-[38px] w-full rounded-[8px] border border-border-strong bg-bg-base px-2.5 text-text-primary disabled:opacity-60"
                  />
                </div>

                <div>
                  <label htmlFor="jf-tf" className="mb-1 block font-semibold text-text-secondary">
                    Timeframe
                  </label>
                  <select
                    id="jf-tf"
                    disabled={drawerMode === 'edit'}
                    value={formState.tf}
                    onChange={(e) =>
                      setFormState((prev) => ({ ...prev, tf: e.target.value as Timeframe }))
                    }
                    className="min-h-[38px] w-full rounded-[8px] border border-border-strong bg-bg-base px-2.5 text-text-primary disabled:opacity-60"
                  >
                    {TIMEFRAMES.map((tf) => (
                      <option key={tf} value={tf}>
                        {tf}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label htmlFor="jf-side" className="mb-1 block font-semibold text-text-secondary">
                    Side
                  </label>
                  <select
                    id="jf-side"
                    value={formState.side}
                    onChange={(e) =>
                      setFormState((prev) => ({
                        ...prev,
                        side: e.target.value as '' | SetupDirection,
                      }))
                    }
                    className="min-h-[38px] w-full rounded-[8px] border border-border-strong bg-bg-base px-2.5 text-text-primary"
                  >
                    <option value="">Unspecified</option>
                    <option value="LONG">LONG</option>
                    <option value="SHORT">SHORT</option>
                  </select>
                </div>

                <div>
                  <label
                    htmlFor="jf-grade"
                    className="mb-1 block font-semibold text-text-secondary"
                  >
                    Setup Grade
                  </label>
                  <select
                    id="jf-grade"
                    value={formState.setupGrade}
                    onChange={(e) =>
                      setFormState((prev) => ({
                        ...prev,
                        setupGrade: e.target.value as '' | SetupGrade,
                      }))
                    }
                    className="min-h-[38px] w-full rounded-[8px] border border-border-strong bg-bg-base px-2.5 text-text-primary"
                  >
                    <option value="">Ungraded</option>
                    {GRADES.map((g) => (
                      <option key={g} value={g}>
                        {g}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {drawerMode === 'create' && (
                <>
                  <div className="grid grid-cols-2 gap-2.5">
                    <div>
                      <label
                        htmlFor="jf-link-type"
                        className="mb-1 block font-semibold text-text-secondary"
                      >
                        Linked Record Type
                      </label>
                      <select
                        id="jf-link-type"
                        value={formState.linkType}
                        onChange={(e) =>
                          setFormState((prev) => ({
                            ...prev,
                            linkType: e.target.value as JournalLinkType,
                            linkId: e.target.value === 'NONE' ? '' : prev.linkId,
                          }))
                        }
                        data-testid="journal-link-type-select"
                        className="min-h-[36px] w-full rounded-[8px] border border-border-strong bg-bg-base px-2.5 text-text-primary"
                      >
                        <option value="NONE">None (Standalone)</option>
                        <option value="SIGNAL">Signal ID</option>
                        <option value="PAPER">Paper Position ID</option>
                        <option value="BACKTEST">Backtest Trade ID</option>
                      </select>
                    </div>
                    <div>
                      <label
                        htmlFor="jf-link-id"
                        className="mb-1 block font-semibold text-text-secondary"
                      >
                        Linked Record ULID
                      </label>
                      <input
                        id="jf-link-id"
                        type="text"
                        list="jf-link-suggestions"
                        disabled={formState.linkType === 'NONE'}
                        value={formState.linkId}
                        onChange={(e) =>
                          setFormState((prev) => ({ ...prev, linkId: e.target.value }))
                        }
                        placeholder="Optional 26-char ULID"
                        data-testid="journal-link-id-input"
                        className="min-h-[36px] w-full rounded-[8px] border border-border-strong bg-bg-base px-2.5 text-text-primary disabled:opacity-50"
                      />
                      <datalist id="jf-link-suggestions">
                        {formState.linkType === 'SIGNAL' &&
                          signals.slice(0, 10).map((s) => (
                            <option key={s.id} value={s.id}>
                              {s.symbol} {s.tf} ({s.grade})
                            </option>
                          ))}
                        {formState.linkType === 'PAPER' &&
                          paperPositions.slice(0, 10).map((p) => (
                            <option key={p.id} value={p.id}>
                              {p.symbol} {p.side} ({p.status})
                            </option>
                          ))}
                      </datalist>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-2.5">
                    <div>
                      <label
                        htmlFor="jf-planned-entry"
                        className="mb-1 block font-semibold text-text-secondary"
                      >
                        Planned Entry
                      </label>
                      <input
                        id="jf-planned-entry"
                        type="text"
                        value={formState.plannedEntry}
                        onChange={(e) =>
                          setFormState((prev) => ({ ...prev, plannedEntry: e.target.value }))
                        }
                        placeholder="94200.00"
                        className="min-h-[36px] w-full rounded-[8px] border border-border-strong bg-bg-base px-2.5 text-text-primary"
                      />
                    </div>
                    <div>
                      <label
                        htmlFor="jf-planned-sl"
                        className="mb-1 block font-semibold text-text-secondary"
                      >
                        Planned Stop Loss
                      </label>
                      <input
                        id="jf-planned-sl"
                        type="text"
                        value={formState.plannedSl}
                        onChange={(e) =>
                          setFormState((prev) => ({ ...prev, plannedSl: e.target.value }))
                        }
                        placeholder="93950.00"
                        className="min-h-[36px] w-full rounded-[8px] border border-border-strong bg-bg-base px-2.5 text-text-primary"
                      />
                    </div>
                  </div>
                </>
              )}

              <div className="grid grid-cols-3 gap-2.5">
                <div>
                  <label
                    htmlFor="jf-actual-entry"
                    className="mb-1 block font-semibold text-text-secondary"
                  >
                    Actual Entry
                  </label>
                  <input
                    id="jf-actual-entry"
                    type="text"
                    value={formState.actualEntry}
                    onChange={(e) =>
                      setFormState((prev) => ({ ...prev, actualEntry: e.target.value }))
                    }
                    placeholder="94205.00"
                    className="min-h-[36px] w-full rounded-[8px] border border-border-strong bg-bg-base px-2.5 text-text-primary"
                  />
                </div>
                <div>
                  <label
                    htmlFor="jf-actual-exit"
                    className="mb-1 block font-semibold text-text-secondary"
                  >
                    Actual Exit
                  </label>
                  <input
                    id="jf-actual-exit"
                    type="text"
                    value={formState.actualExit}
                    onChange={(e) =>
                      setFormState((prev) => ({ ...prev, actualExit: e.target.value }))
                    }
                    placeholder="94825.00"
                    className="min-h-[36px] w-full rounded-[8px] border border-border-strong bg-bg-base px-2.5 text-text-primary"
                  />
                </div>
                <div>
                  <label
                    htmlFor="jf-actual-pnl"
                    className="mb-1 block font-semibold text-text-secondary"
                  >
                    Realized PnL
                  </label>
                  <input
                    id="jf-actual-pnl"
                    type="text"
                    value={formState.actualPnl}
                    onChange={(e) =>
                      setFormState((prev) => ({ ...prev, actualPnl: e.target.value }))
                    }
                    placeholder="124.00"
                    className="min-h-[36px] w-full rounded-[8px] border border-border-strong bg-bg-base px-2.5 text-text-primary"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label
                    htmlFor="jf-actual-rr"
                    className="mb-1 block font-semibold text-text-secondary"
                  >
                    Realized R:R
                  </label>
                  <input
                    id="jf-actual-rr"
                    type="text"
                    value={formState.actualRr}
                    onChange={(e) =>
                      setFormState((prev) => ({ ...prev, actualRr: e.target.value }))
                    }
                    placeholder="2.48"
                    className="min-h-[36px] w-full rounded-[8px] border border-border-strong bg-bg-base px-2.5 text-text-primary"
                  />
                </div>
                <div>
                  <label
                    htmlFor="jf-close-reason"
                    className="mb-1 block font-semibold text-text-secondary"
                  >
                    Close Reason
                  </label>
                  <input
                    id="jf-close-reason"
                    type="text"
                    value={formState.closeReason}
                    onChange={(e) =>
                      setFormState((prev) => ({ ...prev, closeReason: e.target.value }))
                    }
                    placeholder="TP / SL / MANUAL"
                    className="min-h-[36px] w-full rounded-[8px] border border-border-strong bg-bg-base px-2.5 text-text-primary"
                  />
                </div>
              </div>

              <div>
                <label htmlFor="jf-tags" className="mb-1 block font-semibold text-text-secondary">
                  Tags (comma-separated)
                </label>
                <input
                  id="jf-tags"
                  type="text"
                  value={formState.tags}
                  onChange={(e) => setFormState((prev) => ({ ...prev, tags: e.target.value }))}
                  placeholder="ny-am, liquidity-sweep"
                  className="min-h-[36px] w-full rounded-[8px] border border-border-strong bg-bg-base px-2.5 text-text-primary"
                />
              </div>

              <div>
                <label
                  htmlFor="jf-emotion"
                  className="mb-1 block font-semibold text-text-secondary"
                >
                  Emotion / Execution Notes
                </label>
                <textarea
                  id="jf-emotion"
                  rows={2}
                  value={formState.emotionNotes}
                  onChange={(e) =>
                    setFormState((prev) => ({ ...prev, emotionNotes: e.target.value }))
                  }
                  placeholder="Disciplined entry after candle close confirmation"
                  className="w-full rounded-[8px] border border-border-strong bg-bg-base p-2.5 text-text-primary"
                />
              </div>

              <div>
                <label htmlFor="jf-owner" className="mb-1 block font-semibold text-text-secondary">
                  Owner Notes
                </label>
                <textarea
                  id="jf-owner"
                  rows={3}
                  value={formState.ownerNotes}
                  onChange={(e) =>
                    setFormState((prev) => ({ ...prev, ownerNotes: e.target.value }))
                  }
                  placeholder="Followed 6/6 SMC checklist cleanly"
                  className="w-full rounded-[8px] border border-border-strong bg-bg-base p-2.5 text-text-primary"
                />
              </div>

              <label className="flex items-center gap-2 text-text-primary">
                <input
                  type="checkbox"
                  checked={formState.markClosed}
                  onChange={(e) =>
                    setFormState((prev) => ({ ...prev, markClosed: e.target.checked }))
                  }
                />
                <span>Mark trade closed</span>
              </label>

              <div className="mt-auto flex items-center justify-end gap-2 border-t border-border-subtle pt-3">
                <button
                  type="button"
                  onClick={closeDrawer}
                  className="min-h-[40px] rounded-[8px] border border-border-strong bg-bg-elevated px-4 py-1.5 font-semibold text-text-primary"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={journalSubmitting || isOffline}
                  aria-busy={journalSubmitting}
                  data-testid="journal-form-submit"
                  className="min-h-[40px] rounded-[8px] bg-accent-strong px-4 py-1.5 font-semibold text-accent-on-fill hover:opacity-90 disabled:opacity-50"
                >
                  {journalSubmitting
                    ? 'Saving…'
                    : drawerMode === 'create'
                      ? 'Save Entry'
                      : 'Update Entry'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Delete Confirmation Modal */}
      {deleteTarget && (
        <div
          className="fixed inset-0 z-60 flex items-center justify-center bg-bg-base/80 p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Confirm journal entry deletion"
          data-testid="journal-delete-confirm"
        >
          <div className="w-full max-w-md rounded-[14px] border border-border-strong bg-bg-surface p-5">
            <h2 className="text-base font-semibold text-text-primary">Delete Journal Entry?</h2>
            <p className="mt-2 text-xs text-text-secondary">
              This removes the {deleteTarget.symbol} ({deleteTarget.tf}) entry and any attached
              screenshots. Immutable audit events remain intact.
            </p>
            {deleteError && (
              <div
                role="alert"
                className="mt-3 rounded-[8px] border border-danger bg-bg-elevated p-2 text-xs text-bear-text"
              >
                {deleteError}
              </div>
            )}
            <div className="mt-4 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setDeleteTarget(null)}
                data-testid="journal-delete-cancel"
                className="min-h-[40px] rounded-[8px] border border-border-strong bg-bg-elevated px-4 py-1.5 text-xs font-semibold text-text-primary"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={isOffline || Boolean(journalMutatingIds[deleteTarget.id])}
                onClick={() => {
                  void handleConfirmDelete();
                }}
                data-testid="journal-delete-confirm-btn"
                className="min-h-[40px] rounded-[8px] bg-danger px-4 py-1.5 text-xs font-semibold text-danger-on-fill hover:opacity-90 disabled:opacity-50"
              >
                {journalMutatingIds[deleteTarget.id] ? 'Deleting…' : 'Confirm Delete'}
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
