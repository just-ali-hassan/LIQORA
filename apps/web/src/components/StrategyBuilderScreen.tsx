import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Archive,
  Bot,
  CheckCircle2,
  Copy,
  Edit3,
  History,
  Layers,
  Plus,
  Power,
  PowerOff,
  RefreshCw,
  Save,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Wand2,
} from 'lucide-react';
import {
  FEATURE_FLAGS,
  StrategyDslDocumentSchema,
  type AstValidationIssue,
  type SetupDirection,
  type StrategyDetailResponse,
  type StrategyDslDocument,
  type StrategyMechanicalParams,
  type StrategySummary,
  type StrategyVersionRecord,
  type Timeframe,
  type TranslateStrategyResult,
} from '@liqora/contracts';
import {
  ApiClientError,
  archiveStrategy,
  cloneStrategy,
  createStrategy,
  createStrategyVersion,
  fetchStrategies,
  fetchStrategyDetail,
  translateStrategyNl,
  updateStrategy,
  validateStrategyDraft,
} from '../lib/api.js';
import {
  DEFAULT_DRAFT_RULE_AST,
  DEFAULT_MECHANICAL_PARAMS,
  deriveSlugSuggestion,
  extractValidationIssuesFromError,
  formatShortHash,
  formatStrategyLabel,
  resolveAstDraft,
  resolveParamsDraft,
} from '../lib/strategy-ast.js';
import { formatTimestampInTimezone } from '../lib/timezone.js';
import { useAppState } from '../state/AppStateContext.js';
import { formatAiProviderBadgeLabel } from './SignalPresentation.js';
import { StrategyAstEditor } from './StrategyAstEditor.js';

const ALL_TIMEFRAMES: readonly Timeframe[] = ['15m', '1h', '4h', '1D'];
const ALL_DIRECTIONS: readonly SetupDirection[] = ['LONG', 'SHORT'];

function tryParseRawAst(
  editMode: 'visual' | 'json',
  astDoc: StrategyDslDocument,
  rawAstJson: string,
):
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly issue: AstValidationIssue } {
  if (editMode === 'visual') {
    return { ok: true, value: astDoc };
  }
  try {
    return { ok: true, value: JSON.parse(rawAstJson) as unknown };
  } catch (err) {
    return {
      ok: false,
      issue: {
        path: '$',
        code: 'JSON_PARSE_ERROR',
        message: err instanceof Error ? err.message : 'Invalid JSON syntax in Rule AST.',
      },
    };
  }
}

export function StrategyBuilderScreen() {
  const {
    strategies: contextStrategies,
    strategiesLoading,
    strategiesError,
    activeStrategy,
    refreshStrategies,
    activateStrategyById,
    deactivateStrategyById,
    uiSettings,
    pushToast,
    isOffline,
  } = useAppState();

  const [includeArchived, setIncludeArchived] = useState(false);
  const [archivedInclusiveList, setArchivedInclusiveList] = useState<
    readonly StrategySummary[] | null
  >(null);
  const [selectedStrategyId, setSelectedStrategyId] = useState<string | null>(null);
  const [selectedDetail, setSelectedDetail] = useState<StrategyDetailResponse | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);

  // Draft Editor state
  const [editingTargetId, setEditingTargetId] = useState<string | null>(null);
  const [draftName, setDraftName] = useState('Custom SMC Strategy');
  const [draftSlug, setDraftSlug] = useState('');
  const [draftDescription, setDraftDescription] = useState(
    'Custom deterministic SMC/ICT rule set (disabled by default until reviewed).',
  );
  const [draftParams, setDraftParams] = useState<StrategyMechanicalParams>(() => ({
    ...DEFAULT_MECHANICAL_PARAMS,
  }));
  const [draftAstDoc, setDraftAstDoc] = useState<StrategyDslDocument>(() =>
    structuredClone(DEFAULT_DRAFT_RULE_AST),
  );
  const [astEditMode, setAstEditMode] = useState<'visual' | 'json'>('visual');
  const [rawAstJson, setRawAstJson] = useState<string>(() =>
    JSON.stringify(DEFAULT_DRAFT_RULE_AST, null, 2),
  );

  const [validationIssues, setValidationIssues] = useState<readonly AstValidationIssue[]>([]);
  const [validationSummary, setValidationSummary] = useState<{
    readonly valid: boolean;
    readonly nodeCount: number;
    readonly maxDepth: number;
    readonly strategyHash: string | null;
    readonly reverseTranslationPlainEnglish: string | null;
  } | null>(null);
  const [isValidating, setIsValidating] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [mutatingStrategyId, setMutatingStrategyId] = useState<string | null>(null);

  // NL-to-AST Translator state
  const [nlDescription, setNlDescription] = useState('');
  const [nlPreferredTfs, setNlPreferredTfs] = useState<Timeframe[]>(['15m', '1h']);
  const [nlPreferredDirs, setNlPreferredDirs] = useState<SetupDirection[]>(['LONG', 'SHORT']);
  const [isTranslating, setIsTranslating] = useState(false);
  const [translateResult, setTranslateResult] = useState<TranslateStrategyResult | null>(null);
  const [translateError, setTranslateError] = useState<{
    readonly code: string;
    readonly message: string;
    readonly retryAfterSec?: number | undefined;
    readonly issues: readonly AstValidationIssue[];
  } | null>(null);

  const displayedStrategies = useMemo(() => {
    if (includeArchived && archivedInclusiveList) {
      return archivedInclusiveList;
    }
    return contextStrategies;
  }, [archivedInclusiveList, contextStrategies, includeArchived]);

  const anyCustomEnabled = useMemo(
    () => displayedStrategies.some((s) => s.isEnabled && !s.isDefault && !s.isArchived),
    [displayedStrategies],
  );

  const editingTargetStrategy = useMemo(
    () => displayedStrategies.find((s) => s.id === editingTargetId) ?? null,
    [displayedStrategies, editingTargetId],
  );

  const reloadLibrary = useCallback(
    async (withArchived = includeArchived) => {
      await refreshStrategies(false);
      if (withArchived) {
        try {
          const all = await fetchStrategies(true);
          setArchivedInclusiveList(all);
        } catch {
          // Retain current context list on transient failure
        }
      } else {
        setArchivedInclusiveList(null);
      }
    },
    [includeArchived, refreshStrategies],
  );

  // Auto-select active or first strategy when library loads
  useEffect(() => {
    if (!selectedStrategyId && displayedStrategies.length > 0) {
      const preferred =
        displayedStrategies.find((s) => s.isEnabled) ?? displayedStrategies[0] ?? null;
      if (preferred) {
        setSelectedStrategyId(preferred.id);
      }
    }
  }, [displayedStrategies, selectedStrategyId]);

  // Fetch selected strategy detail + immutable versions
  const loadStrategyDetail = useCallback(async (id: string) => {
    setDetailLoading(true);
    try {
      const detail = await fetchStrategyDetail(id);
      setSelectedDetail(detail);
    } catch {
      setSelectedDetail(null);
    } finally {
      setDetailLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!selectedStrategyId) {
      setSelectedDetail(null);
      return;
    }
    void loadStrategyDetail(selectedStrategyId);
  }, [loadStrategyDetail, selectedStrategyId]);

  const handleAstDocChange = (next: StrategyDslDocument) => {
    setDraftAstDoc(next);
    setRawAstJson(JSON.stringify(next, null, 2));
    setValidationIssues([]);
    setValidationSummary(null);
  };

  const handleEditModeChange = (nextMode: 'visual' | 'json') => {
    if (nextMode === 'json') {
      setRawAstJson(JSON.stringify(draftAstDoc, null, 2));
      setAstEditMode('json');
      return;
    }
    try {
      const parsedJson = JSON.parse(rawAstJson) as unknown;
      const docParsed = StrategyDslDocumentSchema.safeParse(parsedJson);
      if (docParsed.success) {
        setDraftAstDoc(docParsed.data);
        setValidationIssues([]);
        setAstEditMode('visual');
      } else {
        setValidationIssues(
          docParsed.error.issues.map((issue) => ({
            path: issue.path.map((p) => String(p)).join('.') || '$',
            code: issue.code,
            message: issue.message,
          })),
        );
        pushToast('warn', 'Fix AST JSON errors before switching back to Visual Builder.');
      }
    } catch (err) {
      setValidationIssues([
        {
          path: '$',
          code: 'JSON_PARSE_ERROR',
          message: err instanceof Error ? err.message : 'Invalid JSON syntax.',
        },
      ]);
      pushToast('warn', 'Invalid JSON syntax in Rule AST.');
    }
  };

  const loadVersionIntoDraft = (
    strategy: StrategySummary,
    version: StrategyVersionRecord | null,
    asNewStrategy: boolean,
  ) => {
    const resolvedParams = resolveParamsDraft(version?.params);
    const resolvedAst = resolveAstDraft(version?.ruleAst);
    setEditingTargetId(
      asNewStrategy || strategy.isDefault || strategy.isArchived ? null : strategy.id,
    );
    setDraftName(asNewStrategy ? `${strategy.name} Fork` : strategy.name);
    setDraftSlug('');
    setDraftDescription(strategy.description);
    setDraftParams(resolvedParams);
    setDraftAstDoc(resolvedAst);
    setRawAstJson(JSON.stringify(resolvedAst, null, 2));
    setAstEditMode('visual');
    setValidationIssues([]);
    setValidationSummary(null);
  };

  const resetToBlankDraft = () => {
    setEditingTargetId(null);
    setDraftName('Custom SMC Strategy');
    setDraftSlug('');
    setDraftDescription(
      'Custom deterministic SMC/ICT rule set (disabled by default until reviewed).',
    );
    setDraftParams({ ...DEFAULT_MECHANICAL_PARAMS });
    const freshAst = structuredClone(DEFAULT_DRAFT_RULE_AST);
    setDraftAstDoc(freshAst);
    setRawAstJson(JSON.stringify(freshAst, null, 2));
    setAstEditMode('visual');
    setValidationIssues([]);
    setValidationSummary(null);
  };

  const handleDryRunValidate = async () => {
    const astInput = tryParseRawAst(astEditMode, draftAstDoc, rawAstJson);
    if (!astInput.ok) {
      setValidationIssues([astInput.issue]);
      setValidationSummary(null);
      return;
    }

    setIsValidating(true);
    setValidationIssues([]);
    try {
      const res = await validateStrategyDraft({
        params: draftParams as unknown as Record<string, unknown>,
        ruleAst: astInput.value,
      });
      if (!res.valid) {
        setValidationIssues(res.issues);
        setValidationSummary(null);
        return;
      }
      setValidationIssues([]);
      setValidationSummary({
        valid: true,
        nodeCount: res.nodeCount,
        maxDepth: res.maxDepth,
        strategyHash: res.strategyHash,
        reverseTranslationPlainEnglish: res.reverseTranslationPlainEnglish,
      });
      if (res.document) {
        setDraftAstDoc(res.document);
        setRawAstJson(JSON.stringify(res.document, null, 2));
      }
    } catch (error) {
      if (error instanceof ApiClientError) {
        const issues = extractValidationIssuesFromError(error.details);
        setValidationIssues(
          issues.length > 0 ? issues : [{ path: '$', code: error.code, message: error.message }],
        );
      } else {
        setValidationIssues([
          {
            path: '$',
            code: 'VALIDATION_ERROR',
            message: error instanceof Error ? error.message : 'Validation request failed.',
          },
        ]);
      }
      setValidationSummary(null);
    } finally {
      setIsValidating(false);
    }
  };

  const handleSaveNewStrategy = async () => {
    const astInput = tryParseRawAst(astEditMode, draftAstDoc, rawAstJson);
    if (!astInput.ok) {
      setValidationIssues([astInput.issue]);
      setValidationSummary(null);
      return;
    }

    setIsSaving(true);
    setValidationIssues([]);
    try {
      const created = await createStrategy({
        name: draftName.trim(),
        ...(draftSlug.trim().length > 0 ? { slug: draftSlug.trim() } : {}),
        description: draftDescription.trim(),
        params: draftParams as unknown as Record<string, unknown>,
        ruleAst: astInput.value,
      });
      await reloadLibrary();
      setSelectedStrategyId(created.id);
      setEditingTargetId(created.id);
      await loadStrategyDetail(created.id);
      pushToast(
        'info',
        `Saved '${created.name}' v1 (disabled by default — inspect and activate manually).`,
      );
    } catch (error) {
      if (error instanceof ApiClientError) {
        const issues = extractValidationIssuesFromError(error.details);
        setValidationIssues(
          issues.length > 0 ? issues : [{ path: '$', code: error.code, message: error.message }],
        );
        pushToast('warn', error.message);
      } else {
        const msg = error instanceof Error ? error.message : 'Failed to create strategy.';
        setValidationIssues([{ path: '$', code: 'SAVE_ERROR', message: msg }]);
        pushToast('warn', msg);
      }
    } finally {
      setIsSaving(false);
    }
  };

  const handleSaveNewVersion = async () => {
    if (!editingTargetStrategy) {
      return;
    }
    const astInput = tryParseRawAst(astEditMode, draftAstDoc, rawAstJson);
    if (!astInput.ok) {
      setValidationIssues([astInput.issue]);
      setValidationSummary(null);
      return;
    }

    setIsSaving(true);
    setValidationIssues([]);
    try {
      const updated = await createStrategyVersion(editingTargetStrategy.id, {
        params: draftParams as unknown as Record<string, unknown>,
        ruleAst: astInput.value,
      });
      await reloadLibrary();
      setSelectedStrategyId(updated.id);
      await loadStrategyDetail(updated.id);
      pushToast(
        'info',
        `Saved immutable ${updated.name} v${updated.activeVersion?.versionNumber ?? '?'} (reset to disabled until activated).`,
      );
    } catch (error) {
      if (error instanceof ApiClientError) {
        const issues = extractValidationIssuesFromError(error.details);
        setValidationIssues(
          issues.length > 0 ? issues : [{ path: '$', code: error.code, message: error.message }],
        );
        pushToast('warn', error.message);
      } else {
        const msg = error instanceof Error ? error.message : 'Failed to save strategy version.';
        setValidationIssues([{ path: '$', code: 'SAVE_ERROR', message: msg }]);
        pushToast('warn', msg);
      }
    } finally {
      setIsSaving(false);
    }
  };

  const handleUpdateMetadata = async () => {
    if (!editingTargetStrategy) {
      return;
    }
    setIsSaving(true);
    try {
      const updated = await updateStrategy(editingTargetStrategy.id, {
        name: draftName.trim(),
        description: draftDescription.trim(),
      });
      await reloadLibrary();
      await loadStrategyDetail(updated.id);
      pushToast('info', `Updated metadata for '${updated.name}'.`);
    } catch (error) {
      pushToast(
        'warn',
        error instanceof Error ? error.message : 'Failed to update strategy metadata.',
      );
    } finally {
      setIsSaving(false);
    }
  };

  const handleCloneStrategy = async (strategy: StrategySummary) => {
    setMutatingStrategyId(strategy.id);
    try {
      const cloned = await cloneStrategy(strategy.id);
      await reloadLibrary();
      setSelectedStrategyId(cloned.id);
      loadVersionIntoDraft(cloned, cloned.activeVersion, false);
      pushToast('info', `Cloned '${strategy.name}' -> '${cloned.name}' (disabled by default).`);
    } catch (error) {
      pushToast('warn', error instanceof Error ? error.message : 'Clone failed.');
    } finally {
      setMutatingStrategyId(null);
    }
  };

  const handleToggleActivate = async (strategy: StrategySummary) => {
    setMutatingStrategyId(strategy.id);
    try {
      if (strategy.isEnabled) {
        await deactivateStrategyById(strategy.id);
        await reloadLibrary();
        await loadStrategyDetail(strategy.id);
        pushToast(
          'info',
          `Deactivated '${strategy.name}'. Analysis defaults cleanly to smc-ict-baseline v1.`,
        );
      } else {
        await activateStrategyById(strategy.id);
        await reloadLibrary();
        await loadStrategyDetail(strategy.id);
        pushToast(
          'info',
          `Activated '${strategy.name}' v${strategy.activeVersion?.versionNumber ?? 1}.`,
        );
      }
    } catch (error) {
      pushToast('warn', error instanceof Error ? error.message : 'Activation change failed.');
    } finally {
      setMutatingStrategyId(null);
    }
  };

  const handleArchiveStrategy = async (strategy: StrategySummary) => {
    setMutatingStrategyId(strategy.id);
    try {
      await archiveStrategy(strategy.id);
      if (editingTargetId === strategy.id) {
        resetToBlankDraft();
      }
      await reloadLibrary();
      pushToast('info', `Archived '${strategy.name}'.`);
    } catch (error) {
      pushToast('warn', error instanceof Error ? error.message : 'Archive failed.');
    } finally {
      setMutatingStrategyId(null);
    }
  };

  const handleTranslateNl = async () => {
    const trimmed = nlDescription.trim();
    if (trimmed.length < 10) {
      setTranslateError({
        code: 'VALIDATION_ERROR',
        message: 'Describe your rule in at least 10 characters before translating.',
        issues: [],
      });
      return;
    }

    setIsTranslating(true);
    setTranslateError(null);
    try {
      const res = await translateStrategyNl({
        description: trimmed,
        ...(nlPreferredTfs.length > 0 ? { preferredTimeframes: nlPreferredTfs } : {}),
        ...(nlPreferredDirs.length > 0 ? { preferredDirections: nlPreferredDirs } : {}),
        baseParams: draftParams as unknown as Record<string, unknown>,
      });
      setTranslateResult(res);
    } catch (error) {
      setTranslateResult(null);
      if (error instanceof ApiClientError) {
        const issues = extractValidationIssuesFromError(error.details);
        setTranslateError({
          code: error.code,
          message: error.message,
          retryAfterSec: error.retryAfterSec,
          issues,
        });
      } else {
        setTranslateError({
          code: 'AI_UNAVAILABLE',
          message:
            error instanceof Error
              ? error.message
              : 'AI translation unavailable — manual Rule AST editor remains operational.',
          issues: [],
        });
      }
    } finally {
      setIsTranslating(false);
    }
  };

  const handleApplyTranslatedDraft = () => {
    if (!translateResult || !translateResult.draftRuleAst) {
      return;
    }
    const nextName = translateResult.draftName ?? 'AI Translated Strategy';
    const nextParams = resolveParamsDraft(
      (translateResult.draftParams ?? undefined) as Record<string, unknown> | undefined,
    );
    setEditingTargetId(null);
    setDraftName(nextName);
    setDraftSlug(deriveSlugSuggestion(nextName));
    setDraftDescription(
      translateResult.draftDescription ??
        'Translated from plain-English rule prompt. Reviewed before saving.',
    );
    setDraftParams(nextParams);
    setDraftAstDoc(translateResult.draftRuleAst);
    setRawAstJson(JSON.stringify(translateResult.draftRuleAst, null, 2));
    setAstEditMode('visual');
    setValidationIssues([]);
    setValidationSummary({
      valid: true,
      nodeCount: 0,
      maxDepth: 0,
      strategyHash: translateResult.strategyHash,
      reverseTranslationPlainEnglish: translateResult.reverseTranslationPlainEnglish,
    });
    pushToast(
      'info',
      'Applied translated AST to Draft Editor. Review rules and click Save when ready.',
    );
  };

  return (
    <section
      className="flex min-h-0 flex-1 flex-col overflow-hidden bg-bg-base"
      aria-labelledby="strategy-builder-heading"
      data-testid="strategy-builder-screen"
    >
      <div className="flex-1 overflow-y-auto p-4 md:p-6">
        <div className="mx-auto max-w-7xl space-y-5">
          {/* Header */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <Layers className="h-5 w-5 text-accent" aria-hidden="true" />
                <h1
                  id="strategy-builder-heading"
                  className="text-xl font-semibold text-text-primary"
                >
                  Strategy Builder
                </h1>
                <span
                  data-testid="strategy-phase-badge"
                  className="rounded-full border border-border-strong bg-bg-surface px-2.5 py-0.5 text-[11px] font-semibold text-accent-strong"
                >
                  {FEATURE_FLAGS.CUSTOM_STRATEGY_BUILDER.plannedLabel}
                </span>
                <span
                  data-testid="strategy-active-summary-badge"
                  className="rounded border border-ok/40 bg-bg-surface px-2 py-0.5 text-[11px] font-semibold text-ok-text"
                >
                  Active:{' '}
                  {formatStrategyLabel(
                    activeStrategy?.name ?? 'SMC-ICT Baseline',
                    activeStrategy?.activeVersion?.versionNumber ?? 1,
                  )}
                </span>
              </div>
              <p className="mt-1 text-xs text-text-secondary">
                Closed-world Rule AST DSL, immutable version history, and owner-reviewed NL-to-AST
                draft translation. Custom strategies save disabled by default.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <label className="inline-flex min-h-[44px] cursor-pointer items-center gap-2 rounded-[8px] border border-border-subtle bg-bg-surface px-3 text-xs text-text-primary md:min-h-[36px]">
                <input
                  type="checkbox"
                  checked={includeArchived}
                  onChange={(e) => {
                    const next = e.target.checked;
                    setIncludeArchived(next);
                    void reloadLibrary(next);
                  }}
                  data-testid="strategy-show-archived-toggle"
                  className="h-4 w-4 accent-accent"
                />
                <span>Show Archived</span>
              </label>

              <button
                type="button"
                onClick={resetToBlankDraft}
                data-testid="strategy-new-blank-btn"
                className="inline-flex min-h-[44px] items-center gap-1.5 rounded-[8px] border border-border-strong bg-bg-elevated px-3 text-xs font-semibold text-text-primary hover:bg-bg-overlay md:min-h-[36px]"
              >
                <Plus className="h-3.5 w-3.5 text-accent-strong" aria-hidden="true" />
                <span>New Draft</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  void reloadLibrary(includeArchived);
                }}
                disabled={strategiesLoading}
                data-testid="strategy-refresh-btn"
                className="inline-flex min-h-[44px] items-center gap-1.5 rounded-[8px] border border-border-strong bg-bg-elevated px-3 text-xs font-semibold text-text-primary hover:bg-bg-overlay disabled:opacity-60 md:min-h-[36px]"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${strategiesLoading ? 'animate-spin' : ''}`}
                  aria-hidden="true"
                />
                <span>Refresh</span>
              </button>
            </div>
          </div>

          {strategiesError && (
            <div
              role="alert"
              className="rounded-[8px] border border-bear bg-bg-surface px-3 py-2 text-xs text-bear-text"
            >
              {strategiesError}
            </div>
          )}

          {/* Main 2-column Workspace */}
          <div className="grid gap-5 lg:grid-cols-[380px_minmax(0,1fr)]">
            {/* Left Column: Strategy Library & Immutable Version History */}
            <div className="space-y-4">
              <section
                data-testid="strategy-library-panel"
                className="rounded-[12px] border border-border-subtle bg-bg-surface p-3.5"
              >
                <div className="flex items-center justify-between gap-2 pb-2">
                  <h2 className="text-xs font-semibold tracking-wider text-text-secondary uppercase">
                    Strategy Library ({displayedStrategies.length})
                  </h2>
                </div>

                <ul className="space-y-2.5">
                  {displayedStrategies.map((strategy) => {
                    const isSelected = selectedStrategyId === strategy.id;
                    const versionNum = strategy.activeVersion?.versionNumber ?? 1;
                    const hashShort = formatShortHash(strategy.activeVersion?.strategyHash);
                    const isBusy = mutatingStrategyId === strategy.id;
                    const isEffectiveFallback =
                      strategy.isDefault && !strategy.isEnabled && !anyCustomEnabled;

                    return (
                      <li
                        key={strategy.id}
                        data-testid={`strategy-card-${strategy.slug}`}
                        className={`rounded-[10px] border p-3 ${
                          isSelected
                            ? 'border-accent bg-bg-overlay/70'
                            : 'border-border-subtle bg-bg-elevated'
                        }`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <button
                            type="button"
                            onClick={() => setSelectedStrategyId(strategy.id)}
                            aria-pressed={isSelected}
                            data-testid={`strategy-select-${strategy.slug}`}
                            className="min-w-0 flex-1 text-left"
                          >
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="truncate text-sm font-bold text-text-primary">
                                {strategy.name}
                              </span>
                              <span className="tabular-nums rounded border border-border-strong bg-bg-base px-1.5 py-0.5 text-[10px] font-semibold text-text-primary">
                                v{versionNum}
                              </span>
                              {strategy.isDefault && (
                                <span
                                  data-testid={`strategy-protected-badge-${strategy.slug}`}
                                  className="inline-flex items-center gap-1 rounded border border-border-strong bg-bg-base px-1.5 py-0.5 text-[10px] font-semibold text-accent-strong"
                                >
                                  <ShieldCheck className="h-3 w-3" aria-hidden="true" />
                                  <span>Protected</span>
                                </span>
                              )}
                            </div>
                            <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] text-text-secondary">
                              <span className="tabular-nums">{strategy.slug}</span>
                              <span>·</span>
                              <span className="tabular-nums">hash {hashShort}</span>
                            </div>
                          </button>

                          <span
                            data-testid={`strategy-status-badge-${strategy.slug}`}
                            className={`shrink-0 rounded border px-2 py-0.5 text-[10px] font-bold ${
                              strategy.isArchived
                                ? 'border-border-subtle bg-bg-base text-neutral-text'
                                : strategy.isEnabled
                                  ? 'border-ok/50 bg-bg-base text-ok-text'
                                  : isEffectiveFallback
                                    ? 'border-accent/50 bg-bg-base text-accent-strong'
                                    : 'border-border-strong bg-bg-base text-neutral-text'
                            }`}
                          >
                            {strategy.isArchived
                              ? 'ARCHIVED'
                              : strategy.isEnabled
                                ? 'ACTIVE'
                                : isEffectiveFallback
                                  ? 'FALLBACK'
                                  : 'DISABLED'}
                          </span>
                        </div>

                        {strategy.description && (
                          <p className="mt-2 line-clamp-2 text-xs text-text-secondary">
                            {strategy.description}
                          </p>
                        )}

                        <div className="mt-3 flex flex-wrap items-center gap-1.5">
                          {!strategy.isArchived && (
                            <button
                              type="button"
                              disabled={isBusy || isOffline}
                              onClick={() => {
                                void handleToggleActivate(strategy);
                              }}
                              data-testid={`strategy-toggle-active-${strategy.slug}`}
                              className={`inline-flex min-h-[44px] items-center gap-1 rounded-[6px] border px-2.5 text-[11px] font-semibold disabled:opacity-50 md:min-h-[32px] ${
                                strategy.isEnabled
                                  ? 'border-border-strong bg-bg-base text-text-primary hover:bg-bg-surface'
                                  : 'border-ok/50 bg-bg-base text-ok-text hover:bg-bg-surface'
                              }`}
                            >
                              {strategy.isEnabled ? (
                                <>
                                  <PowerOff className="h-3 w-3" aria-hidden="true" />
                                  <span>Deactivate</span>
                                </>
                              ) : (
                                <>
                                  <Power className="h-3 w-3" aria-hidden="true" />
                                  <span>Activate</span>
                                </>
                              )}
                            </button>
                          )}

                          {!strategy.isArchived && (
                            <button
                              type="button"
                              disabled={isBusy || isOffline}
                              onClick={() => {
                                void handleCloneStrategy(strategy);
                              }}
                              data-testid={`strategy-clone-${strategy.slug}`}
                              className="inline-flex min-h-[44px] items-center gap-1 rounded-[6px] border border-border-strong bg-bg-base px-2.5 text-[11px] font-semibold text-text-primary hover:bg-bg-surface disabled:opacity-50 md:min-h-[32px]"
                            >
                              <Copy className="h-3 w-3 text-accent-strong" aria-hidden="true" />
                              <span>Clone / Fork</span>
                            </button>
                          )}

                          {!strategy.isDefault && !strategy.isArchived && (
                            <>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() =>
                                  loadVersionIntoDraft(strategy, strategy.activeVersion, false)
                                }
                                data-testid={`strategy-edit-${strategy.slug}`}
                                className="inline-flex min-h-[44px] items-center gap-1 rounded-[6px] border border-border-strong bg-bg-base px-2.5 text-[11px] font-semibold text-text-primary hover:bg-bg-surface disabled:opacity-50 md:min-h-[32px]"
                              >
                                <Edit3 className="h-3 w-3 text-accent-strong" aria-hidden="true" />
                                <span>Edit</span>
                              </button>

                              <button
                                type="button"
                                disabled={isBusy || isOffline}
                                onClick={() => {
                                  void handleArchiveStrategy(strategy);
                                }}
                                data-testid={`strategy-archive-${strategy.slug}`}
                                className="inline-flex min-h-[44px] items-center gap-1 rounded-[6px] border border-bear/40 bg-bg-base px-2.5 text-[11px] font-semibold text-bear-text hover:bg-bg-surface disabled:opacity-50 md:min-h-[32px]"
                              >
                                <Archive className="h-3 w-3" aria-hidden="true" />
                                <span>Archive</span>
                              </button>
                            </>
                          )}
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </section>

              {/* Selected Strategy Version History & Reverse-Translation */}
              <section
                data-testid="strategy-version-history-panel"
                className="rounded-[12px] border border-border-subtle bg-bg-surface p-3.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    <History className="h-4 w-4 text-accent-strong" aria-hidden="true" />
                    <h2 className="text-xs font-semibold tracking-wider text-text-secondary uppercase">
                      Immutable Version History
                    </h2>
                  </div>
                  {selectedDetail && (
                    <span className="tabular-nums text-[11px] text-text-secondary">
                      {selectedDetail.versions.length} version
                      {selectedDetail.versions.length === 1 ? '' : 's'}
                    </span>
                  )}
                </div>

                {detailLoading ? (
                  <p className="mt-3 text-xs text-text-secondary">Loading version history…</p>
                ) : selectedDetail ? (
                  <div className="mt-3 space-y-3">
                    {selectedDetail.reverseTranslationPlainEnglish && (
                      <div className="rounded-[8px] border border-border-subtle bg-bg-elevated p-2.5">
                        <div className="text-[10px] font-semibold text-text-secondary uppercase">
                          Deterministic Rule Summary ({selectedDetail.strategy.name})
                        </div>
                        <p
                          data-testid="selected-strategy-reverse-translation"
                          className="mt-1 text-xs leading-relaxed text-text-primary"
                        >
                          {selectedDetail.reverseTranslationPlainEnglish}
                        </p>
                      </div>
                    )}

                    <ul className="space-y-2">
                      {selectedDetail.versions.map((ver) => (
                        <li
                          key={ver.id}
                          data-testid={`version-item-v${ver.versionNumber}`}
                          className="rounded-[8px] border border-border-subtle bg-bg-elevated p-2.5 text-xs"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="tabular-nums font-bold text-text-primary">
                              v{ver.versionNumber}
                            </span>
                            <span className="tabular-nums text-[11px] text-text-secondary">
                              {formatTimestampInTimezone(ver.createdUtcMs, uiSettings.timezone)}
                            </span>
                          </div>
                          <div className="tabular-nums mt-1 text-[11px] text-text-secondary">
                            strategyHash: {formatShortHash(ver.strategyHash ?? ver.paramsHash, 16)}
                          </div>
                          <div className="mt-2 flex flex-wrap gap-1.5">
                            <button
                              type="button"
                              onClick={() =>
                                loadVersionIntoDraft(
                                  selectedDetail.strategy,
                                  ver,
                                  selectedDetail.strategy.isDefault,
                                )
                              }
                              data-testid={`load-version-v${ver.versionNumber}-btn`}
                              className="inline-flex min-h-[36px] items-center gap-1 rounded-[6px] border border-border-strong bg-bg-base px-2.5 text-[11px] font-semibold text-text-primary hover:bg-bg-overlay"
                            >
                              <span>
                                {selectedDetail.strategy.isDefault
                                  ? 'Fork into Draft'
                                  : 'Load into Draft'}
                              </span>
                            </button>
                          </div>
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : (
                  <p className="mt-3 text-xs text-text-secondary">
                    Select a strategy from the library to inspect its immutable versions.
                  </p>
                )}
              </section>
            </div>

            {/* Right Column: NL-to-AST Translator + Structured Draft Editor */}
            <div className="space-y-5">
              {/* NL-to-AST Translator Panel (Review Before Apply) */}
              <section
                data-testid="nl-translator-panel"
                className="rounded-[12px] border border-border-subtle bg-bg-surface p-4"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Wand2 className="h-4 w-4 text-accent-strong" aria-hidden="true" />
                    <h2 className="text-sm font-semibold text-text-primary">
                      Natural-Language to Rule AST Translator
                    </h2>
                  </div>
                  <span className="rounded border border-border-strong bg-bg-elevated px-2 py-0.5 text-[10px] font-semibold text-text-secondary">
                    Review Required Before Apply
                  </span>
                </div>

                <p className="mt-1 text-xs text-text-secondary">
                  Describe entry, liquidity, killzone, and R:R rules in plain English. AI output is
                  checked by the backend Hard Validation Gate and never auto-saves or
                  auto-activates.
                </p>

                <div className="mt-3 space-y-3">
                  <label htmlFor="nl-rule-textarea" className="sr-only">
                    Plain-English strategy rule description
                  </label>
                  <textarea
                    id="nl-rule-textarea"
                    rows={3}
                    value={nlDescription}
                    onChange={(e) => setNlDescription(e.target.value)}
                    placeholder="Example: Take LONG trades on 15m when 4h bias is aligned, PDL or Asian Low is swept within 12 bars, price overlaps an unmitigated FVG inside NY AM killzone, and R:R >= 2.5."
                    data-testid="nl-translate-input"
                    className="w-full rounded-[8px] border border-border-strong bg-bg-base p-3 text-xs text-text-primary placeholder:text-text-muted"
                  />

                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex flex-wrap items-center gap-3">
                      <div className="flex flex-wrap items-center gap-1">
                        <span className="text-[11px] font-medium text-text-secondary">TFs:</span>
                        {ALL_TIMEFRAMES.map((tf) => {
                          const active = nlPreferredTfs.includes(tf);
                          return (
                            <button
                              key={tf}
                              type="button"
                              aria-pressed={active}
                              onClick={() =>
                                setNlPreferredTfs((prev) =>
                                  prev.includes(tf)
                                    ? prev.length > 1
                                      ? prev.filter((item) => item !== tf)
                                      : prev
                                    : [...prev, tf],
                                )
                              }
                              className={`tabular-nums min-h-[34px] rounded-[6px] border px-2 text-[11px] font-semibold ${
                                active
                                  ? 'border-accent bg-accent-strong text-accent-on-fill'
                                  : 'border-border-subtle bg-bg-base text-text-secondary'
                              }`}
                            >
                              {tf}
                            </button>
                          );
                        })}
                      </div>

                      <div className="flex flex-wrap items-center gap-1">
                        <span className="text-[11px] font-medium text-text-secondary">Dir:</span>
                        {ALL_DIRECTIONS.map((dir) => {
                          const active = nlPreferredDirs.includes(dir);
                          return (
                            <button
                              key={dir}
                              type="button"
                              aria-pressed={active}
                              onClick={() =>
                                setNlPreferredDirs((prev) =>
                                  prev.includes(dir)
                                    ? prev.length > 1
                                      ? prev.filter((item) => item !== dir)
                                      : prev
                                    : [...prev, dir],
                                )
                              }
                              className={`min-h-[34px] rounded-[6px] border px-2 text-[11px] font-semibold ${
                                active
                                  ? 'border-accent bg-accent-strong text-accent-on-fill'
                                  : 'border-border-subtle bg-bg-base text-text-secondary'
                              }`}
                            >
                              {dir}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    <button
                      type="button"
                      disabled={isTranslating}
                      onClick={() => {
                        void handleTranslateNl();
                      }}
                      data-testid="nl-translate-btn"
                      className="inline-flex min-h-[44px] items-center gap-1.5 rounded-[8px] bg-accent-strong px-4 text-xs font-semibold text-accent-on-fill hover:opacity-90 disabled:opacity-60 md:min-h-[36px]"
                    >
                      <Bot className="h-4 w-4" aria-hidden="true" />
                      <span>{isTranslating ? 'Translating…' : 'Translate to AST Draft'}</span>
                    </button>
                  </div>
                </div>

                {/* NL Error / Rate-Limit / Degraded Mode */}
                {translateError && (
                  <div
                    role="alert"
                    data-testid="nl-translate-error"
                    className="mt-3 space-y-2 rounded-[10px] border border-warn bg-bg-elevated p-3"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-bold text-warn-text">
                      <span className="inline-flex items-center gap-1.5">
                        <ShieldAlert className="h-4 w-4 shrink-0" aria-hidden="true" />
                        <span>
                          {translateError.code === 'RATE_LIMITED'
                            ? `Rate limit reached${translateError.retryAfterSec ? ` — retry in ${translateError.retryAfterSec}s` : ''}`
                            : translateError.code === 'VALIDATION_ERROR'
                              ? 'Translated Draft Rejected by Hard Validation Gate'
                              : 'AI Translation Unavailable — Manual AST Editor Remains Operational'}
                        </span>
                      </span>
                      <span className="rounded border border-warn px-1.5 py-0.5 text-[10px]">
                        {translateError.code}
                      </span>
                    </div>
                    <p className="text-xs text-text-primary">{translateError.message}</p>
                    {translateError.issues.length > 0 && (
                      <ul className="space-y-1 text-xs">
                        {translateError.issues.map((issue, idx) => (
                          <li
                            key={`${issue.path}-${idx}`}
                            className="rounded bg-bg-base px-2 py-1 text-text-secondary"
                          >
                            <span className="tabular-nums font-semibold text-bear-text">
                              {issue.path}
                            </span>
                            : {issue.message}
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                )}

                {/* NL Review-Before-Apply Preview */}
                {translateResult && translateResult.draftRuleAst && (
                  <div
                    data-testid="nl-translate-preview"
                    className="mt-3 space-y-3 rounded-[10px] border border-accent/60 bg-bg-elevated p-3.5"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          data-testid="nl-provider-badge"
                          className={`inline-flex items-center gap-1 rounded border px-2 py-0.5 text-[10px] font-bold ${
                            translateResult.provider === 'gemini'
                              ? 'border-ok/40 bg-bg-base text-ok-text'
                              : translateResult.provider === 'ollama'
                                ? 'border-accent bg-bg-base text-accent-strong'
                                : 'border-border-strong bg-bg-base text-text-primary'
                          }`}
                        >
                          <Sparkles className="h-3 w-3" aria-hidden="true" />
                          <span>{formatAiProviderBadgeLabel(translateResult.provider)}</span>
                        </span>
                        <span className="tabular-nums text-[11px] text-text-secondary">
                          {translateResult.model} · {translateResult.latencyMs}ms
                        </span>
                        {translateResult.strategyHash && (
                          <span className="tabular-nums text-[11px] text-text-secondary">
                            hash {formatShortHash(translateResult.strategyHash)}
                          </span>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => setTranslateResult(null)}
                          data-testid="nl-discard-preview-btn"
                          className="inline-flex min-h-[40px] items-center rounded-[6px] border border-border-strong bg-bg-base px-3 text-xs font-semibold text-text-secondary hover:text-text-primary md:min-h-[34px]"
                        >
                          Discard
                        </button>
                        <button
                          type="button"
                          onClick={handleApplyTranslatedDraft}
                          data-testid="nl-apply-draft-btn"
                          className="inline-flex min-h-[40px] items-center gap-1.5 rounded-[6px] bg-accent-strong px-3 text-xs font-semibold text-accent-on-fill hover:opacity-90 md:min-h-[34px]"
                        >
                          <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Apply to Draft</span>
                        </button>
                      </div>
                    </div>

                    {translateResult.draftName && (
                      <div className="text-xs font-bold text-text-primary">
                        Suggested Name: {translateResult.draftName}
                      </div>
                    )}

                    {translateResult.reverseTranslationPlainEnglish && (
                      <div className="rounded-[8px] border border-border-subtle bg-bg-base p-2.5">
                        <div className="text-[10px] font-semibold text-text-secondary uppercase">
                          Deterministic Reverse-Translation (Verify Machine Logic)
                        </div>
                        <p
                          data-testid="nl-reverse-translation"
                          className="mt-1 text-xs leading-relaxed text-text-primary"
                        >
                          {translateResult.reverseTranslationPlainEnglish}
                        </p>
                      </div>
                    )}

                    {translateResult.assumptions.length > 0 && (
                      <div className="text-xs">
                        <div className="text-[10px] font-semibold text-text-secondary uppercase">
                          Translator Assumptions
                        </div>
                        <ul className="mt-1 list-disc space-y-0.5 pl-4 text-text-secondary">
                          {translateResult.assumptions.map((assumption, idx) => (
                            <li key={idx}>{assumption}</li>
                          ))}
                        </ul>
                      </div>
                    )}

                    <details className="text-xs">
                      <summary className="cursor-pointer font-semibold text-accent-strong">
                        Inspect Translated Rule AST JSON
                      </summary>
                      <pre className="tabular-nums mt-2 max-h-48 overflow-auto rounded-[6px] border border-border-subtle bg-bg-base p-2.5 text-[11px] text-text-primary">
                        {JSON.stringify(translateResult.draftRuleAst, null, 2)}
                      </pre>
                    </details>

                    <p className="text-[11px] text-text-secondary">{translateResult.caveat}</p>
                  </div>
                )}
              </section>

              {/* Draft Metadata + Structured AST Editor + Save Controls */}
              <section
                data-testid="strategy-draft-editor-panel"
                className="space-y-4 rounded-[12px] border border-border-subtle bg-bg-surface p-4"
              >
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border-subtle pb-3">
                  <div>
                    <h2 className="text-sm font-semibold text-text-primary">
                      {editingTargetStrategy
                        ? `Editing Custom Strategy: ${editingTargetStrategy.name}`
                        : 'New Custom Strategy Draft'}
                    </h2>
                    <p className="mt-0.5 text-xs text-text-secondary">
                      {editingTargetStrategy
                        ? `Saving creates immutable v${(editingTargetStrategy.activeVersion?.versionNumber ?? 1) + 1} and resets isEnabled to false until activated.`
                        : 'New strategies are created disabled by default (`isEnabled = false`).'}
                    </p>
                  </div>

                  {editingTargetStrategy && (
                    <button
                      type="button"
                      onClick={resetToBlankDraft}
                      className="inline-flex min-h-[36px] items-center rounded-[6px] border border-border-strong bg-bg-elevated px-2.5 text-xs font-semibold text-text-primary hover:bg-bg-overlay"
                    >
                      Switch to New Strategy
                    </button>
                  )}
                </div>

                {/* Metadata Inputs */}
                <div className="grid gap-3 sm:grid-cols-2">
                  <label className="space-y-1 text-xs text-text-secondary">
                    <span className="font-medium text-text-primary">Strategy Name</span>
                    <input
                      type="text"
                      value={draftName}
                      onChange={(e) => setDraftName(e.target.value)}
                      data-testid="draft-name-input"
                      className="min-h-[40px] w-full rounded-[8px] border border-border-strong bg-bg-base px-3 text-xs text-text-primary"
                    />
                  </label>

                  <label className="space-y-1 text-xs text-text-secondary">
                    <span className="font-medium text-text-primary">
                      Slug (optional kebab-case, new strategy only)
                    </span>
                    <input
                      type="text"
                      disabled={Boolean(editingTargetStrategy)}
                      value={editingTargetStrategy ? editingTargetStrategy.slug : draftSlug}
                      onChange={(e) => setDraftSlug(e.target.value)}
                      placeholder="auto-generated-from-name"
                      data-testid="draft-slug-input"
                      className="tabular-nums min-h-[40px] w-full rounded-[8px] border border-border-strong bg-bg-base px-3 text-xs text-text-primary disabled:opacity-60"
                    />
                  </label>

                  <label className="space-y-1 text-xs text-text-secondary sm:col-span-2">
                    <span className="font-medium text-text-primary">Description</span>
                    <input
                      type="text"
                      value={draftDescription}
                      onChange={(e) => setDraftDescription(e.target.value)}
                      data-testid="draft-description-input"
                      className="min-h-[40px] w-full rounded-[8px] border border-border-strong bg-bg-base px-3 text-xs text-text-primary"
                    />
                  </label>
                </div>

                <StrategyAstEditor
                  params={draftParams}
                  onChangeParams={(next) => {
                    setDraftParams(next);
                    setValidationIssues([]);
                    setValidationSummary(null);
                  }}
                  astDoc={draftAstDoc}
                  onChangeAstDoc={handleAstDocChange}
                  editMode={astEditMode}
                  onChangeEditMode={handleEditModeChange}
                  rawAstJson={rawAstJson}
                  onChangeRawAstJson={(raw) => {
                    setRawAstJson(raw);
                    setValidationIssues([]);
                    setValidationSummary(null);
                  }}
                  validationIssues={validationIssues}
                  validationSummary={validationSummary}
                />

                {/* Action Footer */}
                <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border-subtle pt-3">
                  <button
                    type="button"
                    disabled={isValidating || isSaving}
                    onClick={() => {
                      void handleDryRunValidate();
                    }}
                    data-testid="validate-draft-btn"
                    className="inline-flex min-h-[44px] items-center gap-1.5 rounded-[8px] border border-border-strong bg-bg-elevated px-4 text-xs font-semibold text-text-primary hover:bg-bg-overlay disabled:opacity-60 md:min-h-[38px]"
                  >
                    <ShieldCheck className="h-4 w-4 text-accent-strong" aria-hidden="true" />
                    <span>{isValidating ? 'Validating…' : 'Validate Draft'}</span>
                  </button>

                  {editingTargetStrategy && (
                    <>
                      <button
                        type="button"
                        disabled={isSaving || isValidating || isOffline}
                        onClick={() => {
                          void handleUpdateMetadata();
                        }}
                        data-testid="update-metadata-btn"
                        className="inline-flex min-h-[44px] items-center gap-1.5 rounded-[8px] border border-border-strong bg-bg-elevated px-4 text-xs font-semibold text-text-primary hover:bg-bg-overlay disabled:opacity-60 md:min-h-[38px]"
                      >
                        <Edit3 className="h-3.5 w-3.5 text-accent-strong" aria-hidden="true" />
                        <span>Update Metadata</span>
                      </button>

                      <button
                        type="button"
                        disabled={isSaving || isValidating || isOffline}
                        onClick={() => {
                          void handleSaveNewVersion();
                        }}
                        data-testid="save-new-version-btn"
                        className="inline-flex min-h-[44px] items-center gap-1.5 rounded-[8px] bg-accent-strong px-4 text-xs font-semibold text-accent-on-fill hover:opacity-90 disabled:opacity-60 md:min-h-[38px]"
                      >
                        <Save className="h-4 w-4" aria-hidden="true" />
                        <span>
                          {isSaving
                            ? 'Saving…'
                            : `Save New Version (v${(editingTargetStrategy.activeVersion?.versionNumber ?? 1) + 1})`}
                        </span>
                      </button>
                    </>
                  )}

                  {!editingTargetStrategy && (
                    <button
                      type="button"
                      disabled={isSaving || isValidating || isOffline}
                      onClick={() => {
                        void handleSaveNewStrategy();
                      }}
                      data-testid="save-new-strategy-btn"
                      className="inline-flex min-h-[44px] items-center gap-1.5 rounded-[8px] bg-accent-strong px-4 text-xs font-semibold text-accent-on-fill hover:opacity-90 disabled:opacity-60 md:min-h-[38px]"
                    >
                      <Save className="h-4 w-4" aria-hidden="true" />
                      <span>{isSaving ? 'Saving…' : 'Save Strategy (Disabled)'}</span>
                    </button>
                  )}
                </div>
              </section>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
