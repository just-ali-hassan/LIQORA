import { useId } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Plus,
  ShieldAlert,
  SlidersHorizontal,
  Trash2,
} from 'lucide-react';
import {
  STRATEGY_DSL_MAX_CHILDREN,
  STRATEGY_DSL_MAX_CONFLUENCE_RULES,
  STRATEGY_DSL_MAX_DEPTH,
  type AstBreakMode,
  type AstDirectionMatch,
  type AstHtfBiasEquals,
  type AstHtfBiasTarget,
  type AstInvalidationMode,
  type AstKillzone,
  type AstLiquidityTarget,
  type AstPredicateName,
  type AstSessionLevel,
  type AstStructureTimeframe,
  type AstValidationIssue,
  type RuleAstNode,
  type RulePredicateNode,
  type SetupDirection,
  type StrategyConfluenceRule,
  type StrategyDslDocument,
  type StrategyMechanicalParams,
  type Timeframe,
} from '@liqora/contracts';
import {
  BREAK_MODE_OPTIONS,
  DIRECTION_MATCH_OPTIONS,
  HTF_BIAS_EQUALS_OPTIONS,
  HTF_BIAS_TARGET_OPTIONS,
  INVALIDATION_MODE_OPTIONS,
  KILLZONE_OPTIONS,
  LIQUIDITY_TARGET_OPTIONS,
  PREDICATE_OPTIONS,
  SESSION_LEVEL_OPTIONS,
  STRUCTURE_TF_OPTIONS,
  createDefaultAstNode,
  createDefaultPredicate,
} from '../lib/strategy-ast.js';

const ALL_TIMEFRAMES: readonly Timeframe[] = ['15m', '1h', '4h', '1D'];
const ALL_DIRECTIONS: readonly SetupDirection[] = ['LONG', 'SHORT'];

type NodeKindValue = 'ALL' | 'ANY' | 'NOT' | AstPredicateName;

function getNodeKind(node: RuleAstNode): NodeKindValue {
  if ('op' in node) {
    return node.op;
  }
  return node.predicate;
}

function toggleStringInList<T extends string>(
  list: readonly T[],
  value: T,
  keepMinimumOne = true,
): T[] {
  if (list.includes(value)) {
    if (keepMinimumOne && list.length <= 1) {
      return [...list];
    }
    return list.filter((item) => item !== value);
  }
  return [...list, value];
}

interface RuleAstNodeEditorProps {
  readonly node: RuleAstNode;
  readonly path: string;
  readonly depth: number;
  readonly onChange: (next: RuleAstNode) => void;
  readonly onRemove?: (() => void) | undefined;
}

export function RuleAstNodeEditor({
  node,
  path,
  depth,
  onChange,
  onRemove,
}: RuleAstNodeEditorProps) {
  const selectId = useId();
  const kind = getNodeKind(node);
  const isCombinator = 'op' in node;

  const handleKindChange = (nextKind: NodeKindValue) => {
    if (nextKind === kind) {
      return;
    }
    onChange(createDefaultAstNode(nextKind));
  };

  const renderPredicateFields = (pred: RulePredicateNode) => {
    switch (pred.predicate) {
      case 'htf_bias':
        return (
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
            <label className="space-y-1 text-[11px] text-text-secondary">
              <span>Target TF</span>
              <select
                value={pred.tf}
                onChange={(e) => onChange({ ...pred, tf: e.target.value as AstHtfBiasTarget })}
                aria-label="HTF bias timeframe"
                className="min-h-[36px] w-full rounded-[6px] border border-border-strong bg-bg-base px-2 text-xs text-text-primary"
              >
                {HTF_BIAS_TARGET_OPTIONS.map((tf) => (
                  <option key={tf} value={tf}>
                    {tf}
                  </option>
                ))}
              </select>
            </label>

            <label className="space-y-1 text-[11px] text-text-secondary">
              <span>Equals</span>
              <select
                value={pred.equals}
                onChange={(e) => onChange({ ...pred, equals: e.target.value as AstHtfBiasEquals })}
                aria-label="HTF bias direction match"
                className="min-h-[36px] w-full rounded-[6px] border border-border-strong bg-bg-base px-2 text-xs text-text-primary"
              >
                {HTF_BIAS_EQUALS_OPTIONS.map((eq) => (
                  <option key={eq} value={eq}>
                    {eq}
                  </option>
                ))}
              </select>
            </label>

            <label className="flex min-h-[36px] cursor-pointer items-center gap-2 self-end rounded-[6px] border border-border-subtle bg-bg-base px-2.5 text-xs text-text-primary">
              <input
                type="checkbox"
                checked={Boolean(pred.allowChochOverride)}
                onChange={(e) => onChange({ ...pred, allowChochOverride: e.target.checked })}
                className="h-4 w-4 accent-accent"
              />
              <span>CHoCH Override</span>
            </label>

            {pred.allowChochOverride && (
              <label className="space-y-1 text-[11px] text-text-secondary">
                <span>CHoCH Lookback (bars)</span>
                <input
                  type="number"
                  min={1}
                  max={100}
                  value={pred.chochLookbackBars ?? 12}
                  onChange={(e) =>
                    onChange({
                      ...pred,
                      chochLookbackBars: Number(e.target.value) || 12,
                    })
                  }
                  className="tabular-nums min-h-[36px] w-full rounded-[6px] border border-border-strong bg-bg-base px-2 text-xs text-text-primary"
                />
              </label>
            )}
          </div>
        );

      case 'liquidity_swept':
        return (
          <div className="space-y-2">
            <div className="grid gap-2 sm:grid-cols-2">
              <label className="space-y-1 text-[11px] text-text-secondary">
                <span>Within Bars (1..200)</span>
                <input
                  type="number"
                  min={1}
                  max={200}
                  value={pred.withinBars}
                  onChange={(e) => onChange({ ...pred, withinBars: Number(e.target.value) || 1 })}
                  className="tabular-nums min-h-[36px] w-full rounded-[6px] border border-border-strong bg-bg-base px-2 text-xs text-text-primary"
                />
              </label>

              <label className="space-y-1 text-[11px] text-text-secondary">
                <span>Direction</span>
                <select
                  value={pred.direction ?? 'ALIGNED'}
                  onChange={(e) =>
                    onChange({ ...pred, direction: e.target.value as AstDirectionMatch })
                  }
                  className="min-h-[36px] w-full rounded-[6px] border border-border-strong bg-bg-base px-2 text-xs text-text-primary"
                >
                  {DIRECTION_MATCH_OPTIONS.map((dir) => (
                    <option key={dir} value={dir}>
                      {dir}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <div className="space-y-1">
              <div className="text-[11px] text-text-secondary">Sweep Targets</div>
              <div className="flex flex-wrap gap-1.5">
                {LIQUIDITY_TARGET_OPTIONS.map((target: AstLiquidityTarget) => {
                  const selected = pred.targets.includes(target);
                  return (
                    <button
                      key={target}
                      type="button"
                      aria-pressed={selected}
                      onClick={() =>
                        onChange({
                          ...pred,
                          targets: toggleStringInList(pred.targets, target, true),
                        })
                      }
                      className={`min-h-[32px] rounded-[6px] border px-2 text-[11px] font-medium ${
                        selected
                          ? 'border-accent bg-accent-strong text-accent-on-fill'
                          : 'border-border-subtle bg-bg-base text-text-secondary hover:text-text-primary'
                      }`}
                    >
                      {target}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        );

      case 'session_level_swept':
        return (
          <div className="space-y-2">
            <div className="grid gap-2 sm:grid-cols-2">
              <label className="space-y-1 text-[11px] text-text-secondary">
                <span>Within Bars (1..200)</span>
                <input
                  type="number"
                  min={1}
                  max={200}
                  value={pred.withinBars}
                  onChange={(e) => onChange({ ...pred, withinBars: Number(e.target.value) || 1 })}
                  className="tabular-nums min-h-[36px] w-full rounded-[6px] border border-border-strong bg-bg-base px-2 text-xs text-text-primary"
                />
              </label>

              <label className="flex min-h-[36px] cursor-pointer items-center gap-2 self-end rounded-[6px] border border-border-subtle bg-bg-base px-2.5 text-xs text-text-primary">
                <input
                  type="checkbox"
                  checked={pred.closeBackInside !== false}
                  onChange={(e) => onChange({ ...pred, closeBackInside: e.target.checked })}
                  className="h-4 w-4 accent-accent"
                />
                <span>Require close back inside</span>
              </label>
            </div>

            <div className="flex flex-wrap gap-1.5">
              {SESSION_LEVEL_OPTIONS.map((level: AstSessionLevel) => {
                const selected = pred.levels.includes(level);
                return (
                  <button
                    key={level}
                    type="button"
                    aria-pressed={selected}
                    onClick={() =>
                      onChange({
                        ...pred,
                        levels: toggleStringInList(pred.levels, level, true),
                      })
                    }
                    className={`min-h-[32px] rounded-[6px] border px-2 text-[11px] font-medium ${
                      selected
                        ? 'border-accent bg-accent-strong text-accent-on-fill'
                        : 'border-border-subtle bg-bg-base text-text-secondary hover:text-text-primary'
                    }`}
                  >
                    {level}
                  </button>
                );
              })}
            </div>
          </div>
        );

      case 'bos_confirmed':
      case 'choch_confirmed':
        return (
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
            <label className="space-y-1 text-[11px] text-text-secondary">
              <span>Timeframe</span>
              <select
                value={pred.tf}
                onChange={(e) => onChange({ ...pred, tf: e.target.value as AstStructureTimeframe })}
                className="min-h-[36px] w-full rounded-[6px] border border-border-strong bg-bg-base px-2 text-xs text-text-primary"
              >
                {STRUCTURE_TF_OPTIONS.map((tf) => (
                  <option key={tf} value={tf}>
                    {tf}
                  </option>
                ))}
              </select>
            </label>

            <label className="space-y-1 text-[11px] text-text-secondary">
              <span>Direction</span>
              <select
                value={pred.direction}
                onChange={(e) =>
                  onChange({ ...pred, direction: e.target.value as AstDirectionMatch })
                }
                className="min-h-[36px] w-full rounded-[6px] border border-border-strong bg-bg-base px-2 text-xs text-text-primary"
              >
                {DIRECTION_MATCH_OPTIONS.map((dir) => (
                  <option key={dir} value={dir}>
                    {dir}
                  </option>
                ))}
              </select>
            </label>

            <label className="space-y-1 text-[11px] text-text-secondary">
              <span>Break Mode</span>
              <select
                value={pred.breakMode ?? 'body_close'}
                onChange={(e) => onChange({ ...pred, breakMode: e.target.value as AstBreakMode })}
                className="min-h-[36px] w-full rounded-[6px] border border-border-strong bg-bg-base px-2 text-xs text-text-primary"
              >
                {BREAK_MODE_OPTIONS.map((mode) => (
                  <option key={mode} value={mode}>
                    {mode}
                  </option>
                ))}
              </select>
            </label>

            <label className="space-y-1 text-[11px] text-text-secondary">
              <span>Within Bars</span>
              <input
                type="number"
                min={1}
                max={200}
                value={pred.withinBars ?? 16}
                onChange={(e) => onChange({ ...pred, withinBars: Number(e.target.value) || 16 })}
                className="tabular-nums min-h-[36px] w-full rounded-[6px] border border-border-strong bg-bg-base px-2 text-xs text-text-primary"
              />
            </label>
          </div>
        );

      case 'displacement_present':
        return (
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
            <label className="space-y-1 text-[11px] text-text-secondary">
              <span>Direction</span>
              <select
                value={pred.direction}
                onChange={(e) =>
                  onChange({ ...pred, direction: e.target.value as AstDirectionMatch })
                }
                className="min-h-[36px] w-full rounded-[6px] border border-border-strong bg-bg-base px-2 text-xs text-text-primary"
              >
                {DIRECTION_MATCH_OPTIONS.map((dir) => (
                  <option key={dir} value={dir}>
                    {dir}
                  </option>
                ))}
              </select>
            </label>

            <label className="space-y-1 text-[11px] text-text-secondary">
              <span>Min Body ATR</span>
              <input
                type="number"
                step="0.1"
                min={0.5}
                max={5}
                value={pred.minBodyAtr ?? 1.5}
                onChange={(e) => onChange({ ...pred, minBodyAtr: Number(e.target.value) || 1.5 })}
                className="tabular-nums min-h-[36px] w-full rounded-[6px] border border-border-strong bg-bg-base px-2 text-xs text-text-primary"
              />
            </label>

            <label className="space-y-1 text-[11px] text-text-secondary">
              <span>Min Body Ratio</span>
              <input
                type="number"
                step="0.05"
                min={0.4}
                max={0.99}
                value={pred.minBodyRatio ?? 0.65}
                onChange={(e) =>
                  onChange({ ...pred, minBodyRatio: Number(e.target.value) || 0.65 })
                }
                className="tabular-nums min-h-[36px] w-full rounded-[6px] border border-border-strong bg-bg-base px-2 text-xs text-text-primary"
              />
            </label>

            <label className="space-y-1 text-[11px] text-text-secondary">
              <span>Within Bars</span>
              <input
                type="number"
                min={1}
                max={200}
                value={pred.withinBars ?? 4}
                onChange={(e) => onChange({ ...pred, withinBars: Number(e.target.value) || 4 })}
                className="tabular-nums min-h-[36px] w-full rounded-[6px] border border-border-strong bg-bg-base px-2 text-xs text-text-primary"
              />
            </label>
          </div>
        );

      case 'fvg_overlap':
        return (
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
            <label className="space-y-1 text-[11px] text-text-secondary">
              <span>Timeframe</span>
              <select
                value={pred.tf}
                onChange={(e) => onChange({ ...pred, tf: e.target.value as AstStructureTimeframe })}
                className="min-h-[36px] w-full rounded-[6px] border border-border-strong bg-bg-base px-2 text-xs text-text-primary"
              >
                {STRUCTURE_TF_OPTIONS.map((tf) => (
                  <option key={tf} value={tf}>
                    {tf}
                  </option>
                ))}
              </select>
            </label>

            <label className="space-y-1 text-[11px] text-text-secondary">
              <span>Direction</span>
              <select
                value={pred.direction ?? 'ALIGNED'}
                onChange={(e) =>
                  onChange({ ...pred, direction: e.target.value as AstDirectionMatch })
                }
                className="min-h-[36px] w-full rounded-[6px] border border-border-strong bg-bg-base px-2 text-xs text-text-primary"
              >
                {DIRECTION_MATCH_OPTIONS.map((dir) => (
                  <option key={dir} value={dir}>
                    {dir}
                  </option>
                ))}
              </select>
            </label>

            <label className="space-y-1 text-[11px] text-text-secondary">
              <span>Min Gap (ATR)</span>
              <input
                type="number"
                step="0.05"
                min={0.05}
                max={5}
                value={pred.minAtrMultiple ?? 0.25}
                onChange={(e) =>
                  onChange({ ...pred, minAtrMultiple: Number(e.target.value) || 0.25 })
                }
                className="tabular-nums min-h-[36px] w-full rounded-[6px] border border-border-strong bg-bg-base px-2 text-xs text-text-primary"
              />
            </label>

            <label className="flex min-h-[36px] cursor-pointer items-center gap-2 self-end rounded-[6px] border border-border-subtle bg-bg-base px-2.5 text-xs text-text-primary">
              <input
                type="checkbox"
                checked={pred.unmitigatedOnly}
                onChange={(e) => onChange({ ...pred, unmitigatedOnly: e.target.checked })}
                className="h-4 w-4 accent-accent"
              />
              <span>Unmitigated Only</span>
            </label>
          </div>
        );

      case 'ob_overlap':
        return (
          <div className="grid gap-2 sm:grid-cols-3">
            <label className="space-y-1 text-[11px] text-text-secondary">
              <span>Timeframe</span>
              <select
                value={pred.tf}
                onChange={(e) => onChange({ ...pred, tf: e.target.value as AstStructureTimeframe })}
                className="min-h-[36px] w-full rounded-[6px] border border-border-strong bg-bg-base px-2 text-xs text-text-primary"
              >
                {STRUCTURE_TF_OPTIONS.map((tf) => (
                  <option key={tf} value={tf}>
                    {tf}
                  </option>
                ))}
              </select>
            </label>

            <label className="space-y-1 text-[11px] text-text-secondary">
              <span>Direction</span>
              <select
                value={pred.direction ?? 'ALIGNED'}
                onChange={(e) =>
                  onChange({ ...pred, direction: e.target.value as AstDirectionMatch })
                }
                className="min-h-[36px] w-full rounded-[6px] border border-border-strong bg-bg-base px-2 text-xs text-text-primary"
              >
                {DIRECTION_MATCH_OPTIONS.map((dir) => (
                  <option key={dir} value={dir}>
                    {dir}
                  </option>
                ))}
              </select>
            </label>

            <label className="flex min-h-[36px] cursor-pointer items-center gap-2 self-end rounded-[6px] border border-border-subtle bg-bg-base px-2.5 text-xs text-text-primary">
              <input
                type="checkbox"
                checked={pred.unmitigatedOnly}
                onChange={(e) => onChange({ ...pred, unmitigatedOnly: e.target.checked })}
                className="h-4 w-4 accent-accent"
              />
              <span>Unmitigated Only</span>
            </label>
          </div>
        );

      case 'in_killzone':
        return (
          <div className="space-y-1">
            <div className="text-[11px] text-text-secondary">Allowed Killzones</div>
            <div className="flex flex-wrap gap-1.5">
              {KILLZONE_OPTIONS.map((kz: AstKillzone) => {
                const selected = pred.killzones.includes(kz);
                return (
                  <button
                    key={kz}
                    type="button"
                    aria-pressed={selected}
                    onClick={() =>
                      onChange({
                        ...pred,
                        killzones: toggleStringInList(pred.killzones, kz, true),
                      })
                    }
                    className={`min-h-[32px] rounded-[6px] border px-2 text-[11px] font-medium ${
                      selected
                        ? 'border-accent bg-accent-strong text-accent-on-fill'
                        : 'border-border-subtle bg-bg-base text-text-secondary hover:text-text-primary'
                    }`}
                  >
                    {kz}
                  </button>
                );
              })}
            </div>
          </div>
        );

      case 'rr_ratio':
        return (
          <div className="grid gap-2 sm:grid-cols-3">
            <label className="space-y-1 text-[11px] text-text-secondary">
              <span>Operator</span>
              <select
                value={pred.operator}
                onChange={(e) => {
                  const nextOp = e.target.value as '>=' | '<=' | 'between';
                  if (nextOp === 'between') {
                    onChange({ predicate: 'rr_ratio', operator: 'between', min: 2.0, max: 5.0 });
                  } else {
                    const currentVal = pred.operator === 'between' ? pred.min : pred.value;
                    onChange({ predicate: 'rr_ratio', operator: nextOp, value: currentVal });
                  }
                }}
                className="min-h-[36px] w-full rounded-[6px] border border-border-strong bg-bg-base px-2 text-xs text-text-primary"
              >
                <option value=">=">&gt;= (Min R:R)</option>
                <option value="<=">&lt;= (Max R:R)</option>
                <option value="between">between (Min..Max)</option>
              </select>
            </label>

            {pred.operator === 'between' ? (
              <>
                <label className="space-y-1 text-[11px] text-text-secondary">
                  <span>Min R:R</span>
                  <input
                    type="number"
                    step="0.1"
                    min={0.5}
                    max={20}
                    value={pred.min}
                    onChange={(e) => onChange({ ...pred, min: Number(e.target.value) || 0.5 })}
                    className="tabular-nums min-h-[36px] w-full rounded-[6px] border border-border-strong bg-bg-base px-2 text-xs text-text-primary"
                  />
                </label>
                <label className="space-y-1 text-[11px] text-text-secondary">
                  <span>Max R:R</span>
                  <input
                    type="number"
                    step="0.1"
                    min={0.5}
                    max={20}
                    value={pred.max}
                    onChange={(e) => onChange({ ...pred, max: Number(e.target.value) || 2.0 })}
                    className="tabular-nums min-h-[36px] w-full rounded-[6px] border border-border-strong bg-bg-base px-2 text-xs text-text-primary"
                  />
                </label>
              </>
            ) : (
              <label className="space-y-1 text-[11px] text-text-secondary">
                <span>R:R Value</span>
                <input
                  type="number"
                  step="0.1"
                  min={0.5}
                  max={20}
                  value={pred.value}
                  onChange={(e) => onChange({ ...pred, value: Number(e.target.value) || 2.0 })}
                  className="tabular-nums min-h-[36px] w-full rounded-[6px] border border-border-strong bg-bg-base px-2 text-xs text-text-primary"
                />
              </label>
            )}
          </div>
        );
    }
  };

  return (
    <div
      data-testid={`ast-node-${path}`}
      className={`rounded-[8px] border p-2.5 ${
        isCombinator
          ? 'border-border-strong bg-bg-elevated/80'
          : 'border-border-subtle bg-bg-surface'
      }`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <label htmlFor={selectId} className="sr-only">
            Node type at {path}
          </label>
          <select
            id={selectId}
            value={kind}
            onChange={(e) => handleKindChange(e.target.value as NodeKindValue)}
            data-testid={`ast-node-type-${path}`}
            className="min-h-[36px] rounded-[6px] border border-border-strong bg-bg-base px-2 text-xs font-semibold text-text-primary"
          >
            <optgroup label="Logical Combinators">
              <option value="ALL">ALL (AND group)</option>
              <option value="ANY">ANY (OR group)</option>
              <option value="NOT">NOT (Invert)</option>
            </optgroup>
            <optgroup label="SMC / ICT Predicates">
              {PREDICATE_OPTIONS.map((predName) => (
                <option key={predName} value={predName}>
                  {predName}
                </option>
              ))}
            </optgroup>
          </select>

          <span className="tabular-nums rounded border border-border-subtle bg-bg-base px-1.5 py-0.5 text-[10px] text-text-secondary">
            depth {depth}/{STRATEGY_DSL_MAX_DEPTH}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {isCombinator && (node.op === 'ALL' || node.op === 'ANY') && (
            <>
              <button
                type="button"
                disabled={
                  depth >= STRATEGY_DSL_MAX_DEPTH || node.rules.length >= STRATEGY_DSL_MAX_CHILDREN
                }
                onClick={() =>
                  onChange({
                    ...node,
                    rules: [...node.rules, createDefaultPredicate('rr_ratio')],
                  })
                }
                data-testid={`ast-add-rule-${path}`}
                className="inline-flex min-h-[34px] items-center gap-1 rounded-[6px] border border-border-strong bg-bg-base px-2 text-[11px] font-semibold text-text-primary hover:bg-bg-overlay disabled:opacity-50"
              >
                <Plus className="h-3 w-3 text-accent-strong" aria-hidden="true" />
                <span>Rule</span>
              </button>
              <button
                type="button"
                disabled={
                  depth >= STRATEGY_DSL_MAX_DEPTH || node.rules.length >= STRATEGY_DSL_MAX_CHILDREN
                }
                onClick={() =>
                  onChange({
                    ...node,
                    rules: [...node.rules, createDefaultAstNode('ANY')],
                  })
                }
                data-testid={`ast-add-group-${path}`}
                className="inline-flex min-h-[34px] items-center gap-1 rounded-[6px] border border-border-strong bg-bg-base px-2 text-[11px] font-semibold text-text-primary hover:bg-bg-overlay disabled:opacity-50"
              >
                <Plus className="h-3 w-3 text-accent-strong" aria-hidden="true" />
                <span>Group</span>
              </button>
            </>
          )}

          {onRemove && (
            <button
              type="button"
              onClick={onRemove}
              aria-label={`Remove rule node ${path}`}
              data-testid={`ast-remove-${path}`}
              className="inline-flex min-h-[34px] items-center gap-1 rounded-[6px] border border-bear/40 bg-bg-base px-2 text-[11px] font-semibold text-bear-text hover:bg-bg-overlay"
            >
              <Trash2 className="h-3 w-3" aria-hidden="true" />
              <span>Remove</span>
            </button>
          )}
        </div>
      </div>

      <div className="mt-2.5">
        {isCombinator ? (
          node.op === 'NOT' ? (
            <div className="border-l-2 border-border-strong pl-3">
              <RuleAstNodeEditor
                node={node.rule}
                path={`${path}.rule`}
                depth={depth + 1}
                onChange={(nextRule) => onChange({ op: 'NOT', rule: nextRule })}
              />
            </div>
          ) : (
            <div className="space-y-2 border-l-2 border-border-strong pl-3">
              {node.rules.map((child, idx) => (
                <RuleAstNodeEditor
                  key={`${path}-${idx}`}
                  node={child}
                  path={`${path}.${idx}`}
                  depth={depth + 1}
                  onChange={(nextChild) => {
                    const updated = [...node.rules];
                    updated[idx] = nextChild;
                    onChange({ ...node, rules: updated });
                  }}
                  onRemove={
                    node.rules.length > 1
                      ? () => {
                          const updated = node.rules.filter((_, i) => i !== idx);
                          onChange({ ...node, rules: updated });
                        }
                      : undefined
                  }
                />
              ))}
            </div>
          )
        ) : (
          renderPredicateFields(node)
        )}
      </div>
    </div>
  );
}

export interface StrategyAstEditorProps {
  readonly params: StrategyMechanicalParams;
  readonly onChangeParams: (next: StrategyMechanicalParams) => void;
  readonly astDoc: StrategyDslDocument;
  readonly onChangeAstDoc: (next: StrategyDslDocument) => void;
  readonly editMode: 'visual' | 'json';
  readonly onChangeEditMode: (mode: 'visual' | 'json') => void;
  readonly rawAstJson: string;
  readonly onChangeRawAstJson: (raw: string) => void;
  readonly validationIssues: readonly AstValidationIssue[];
  readonly validationSummary: {
    readonly valid: boolean;
    readonly nodeCount: number;
    readonly maxDepth: number;
    readonly strategyHash: string | null;
    readonly reverseTranslationPlainEnglish: string | null;
  } | null;
}

export function StrategyAstEditor({
  params,
  onChangeParams,
  astDoc,
  onChangeAstDoc,
  editMode,
  onChangeEditMode,
  rawAstJson,
  onChangeRawAstJson,
  validationIssues,
  validationSummary,
}: StrategyAstEditorProps) {
  const handleAddConfluenceRule = () => {
    if (astDoc.confluenceRules.length >= STRATEGY_DSL_MAX_CONFLUENCE_RULES) {
      return;
    }
    const idx = astDoc.confluenceRules.length + 1;
    const nextRule: StrategyConfluenceRule = {
      key: `CUSTOM_CONFLUENCE_${idx}`,
      label: `Custom confluence gate ${idx}`,
      rule: createDefaultPredicate('in_killzone'),
    };
    onChangeAstDoc({
      ...astDoc,
      confluenceRules: [...astDoc.confluenceRules, nextRule],
    });
  };

  return (
    <div className="space-y-4">
      {/* Validation Banner & Reverse Translation Preview */}
      {validationIssues.length > 0 && (
        <div
          role="alert"
          data-testid="strategy-validation-errors"
          className="rounded-[10px] border border-bear bg-bg-elevated p-3"
        >
          <div className="flex items-center gap-2 text-xs font-bold text-bear-text">
            <ShieldAlert className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>
              Closed-World AST Validation Failed ({validationIssues.length} issue
              {validationIssues.length === 1 ? '' : 's'})
            </span>
          </div>
          <ul className="mt-2 space-y-1 text-xs">
            {validationIssues.map((issue, idx) => (
              <li
                key={`${issue.path}-${idx}`}
                data-testid={`validation-issue-${idx}`}
                className="rounded bg-bg-base px-2.5 py-1.5 text-text-primary"
              >
                <span className="tabular-nums font-semibold text-bear-text">{issue.path}</span>
                <span className="mx-1.5 text-text-secondary">[{issue.code}]</span>
                <span>{issue.message}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {validationSummary && validationSummary.valid && (
        <div
          data-testid="strategy-validation-ok"
          className="rounded-[10px] border border-ok/50 bg-bg-elevated p-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-2 font-bold text-ok-text">
              <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>Closed-World AST Validated</span>
            </div>
            <div className="tabular-nums flex flex-wrap items-center gap-2 text-[11px] text-text-secondary">
              <span>Nodes: {validationSummary.nodeCount}/128</span>
              <span>Depth: {validationSummary.maxDepth}/6</span>
              {validationSummary.strategyHash && (
                <span>Hash: {validationSummary.strategyHash.slice(0, 12)}</span>
              )}
            </div>
          </div>
          {validationSummary.reverseTranslationPlainEnglish && (
            <p
              data-testid="validation-reverse-translation"
              className="mt-2 rounded bg-bg-base px-2.5 py-2 text-xs leading-relaxed text-text-primary"
            >
              {validationSummary.reverseTranslationPlainEnglish}
            </p>
          )}
        </div>
      )}

      {/* Mechanical SMC/ICT Parameters */}
      <section className="rounded-[10px] border border-border-subtle bg-bg-elevated p-3.5">
        <div className="flex items-center gap-2">
          <SlidersHorizontal className="h-4 w-4 text-accent-strong" aria-hidden="true" />
          <h3 className="text-xs font-semibold tracking-wider text-text-secondary uppercase">
            Mechanical SMC / ICT Parameters
          </h3>
        </div>
        <div className="mt-3 grid gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
          <label className="space-y-1 text-[11px] text-text-secondary">
            <span>Swing Lookback (3..10)</span>
            <input
              type="number"
              min={3}
              max={10}
              value={params.swingLookback}
              onChange={(e) => onChangeParams({ ...params, swingLookback: Number(e.target.value) })}
              data-testid="param-swing-lookback"
              className="tabular-nums min-h-[38px] w-full rounded-[6px] border border-border-strong bg-bg-base px-2.5 text-xs text-text-primary"
            />
          </label>

          <label className="space-y-1 text-[11px] text-text-secondary">
            <span>ATR Period (7..30)</span>
            <input
              type="number"
              min={7}
              max={30}
              value={params.atrPeriod}
              onChange={(e) => onChangeParams({ ...params, atrPeriod: Number(e.target.value) })}
              data-testid="param-atr-period"
              className="tabular-nums min-h-[38px] w-full rounded-[6px] border border-border-strong bg-bg-base px-2.5 text-xs text-text-primary"
            />
          </label>

          <label className="space-y-1 text-[11px] text-text-secondary">
            <span>BOS Break</span>
            <select
              value={params.bosBreak}
              onChange={(e) =>
                onChangeParams({ ...params, bosBreak: e.target.value as AstBreakMode })
              }
              className="min-h-[38px] w-full rounded-[6px] border border-border-strong bg-bg-base px-2 text-xs text-text-primary"
            >
              {BREAK_MODE_OPTIONS.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>
          </label>

          <label className="space-y-1 text-[11px] text-text-secondary">
            <span>CHoCH Break</span>
            <select
              value={params.chochBreak}
              onChange={(e) =>
                onChangeParams({ ...params, chochBreak: e.target.value as AstBreakMode })
              }
              className="min-h-[38px] w-full rounded-[6px] border border-border-strong bg-bg-base px-2 text-xs text-text-primary"
            >
              {BREAK_MODE_OPTIONS.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>
          </label>

          <label className="space-y-1 text-[11px] text-text-secondary">
            <span>Min Displacement ATR (0.8..3.0)</span>
            <input
              type="number"
              step="0.1"
              min={0.8}
              max={3.0}
              value={params.minDisplacementBodyAtr}
              onChange={(e) =>
                onChangeParams({
                  ...params,
                  minDisplacementBodyAtr: Number(e.target.value),
                })
              }
              className="tabular-nums min-h-[38px] w-full rounded-[6px] border border-border-strong bg-bg-base px-2.5 text-xs text-text-primary"
            />
          </label>

          <label className="space-y-1 text-[11px] text-text-secondary">
            <span>Min Body Ratio (0.50..0.90)</span>
            <input
              type="number"
              step="0.05"
              min={0.5}
              max={0.9}
              value={params.minDisplacementBodyRatio}
              onChange={(e) =>
                onChangeParams({
                  ...params,
                  minDisplacementBodyRatio: Number(e.target.value),
                })
              }
              className="tabular-nums min-h-[38px] w-full rounded-[6px] border border-border-strong bg-bg-base px-2.5 text-xs text-text-primary"
            />
          </label>

          <label className="space-y-1 text-[11px] text-text-secondary">
            <span>FVG Mitigation</span>
            <select
              value={params.fvgMitigation}
              onChange={(e) =>
                onChangeParams({
                  ...params,
                  fvgMitigation: e.target.value as '50_pct_ce' | 'full_fill',
                })
              }
              className="min-h-[38px] w-full rounded-[6px] border border-border-strong bg-bg-base px-2 text-xs text-text-primary"
            >
              <option value="50_pct_ce">50_pct_ce</option>
              <option value="full_fill">full_fill</option>
            </select>
          </label>

          <label className="space-y-1 text-[11px] text-text-secondary">
            <span>Max Setup Age Bars (4..64)</span>
            <input
              type="number"
              min={4}
              max={64}
              value={params.maxSetupAgeBars}
              onChange={(e) =>
                onChangeParams({ ...params, maxSetupAgeBars: Number(e.target.value) })
              }
              className="tabular-nums min-h-[38px] w-full rounded-[6px] border border-border-strong bg-bg-base px-2.5 text-xs text-text-primary"
            />
          </label>
        </div>
      </section>

      {/* Risk Bounds & Invalidation */}
      <section className="rounded-[10px] border border-border-subtle bg-bg-elevated p-3.5">
        <h3 className="text-xs font-semibold tracking-wider text-text-secondary uppercase">
          Risk Bounds &amp; Invalidation Policy
        </h3>
        <div className="mt-3 grid gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
          <label className="space-y-1 text-[11px] text-text-secondary">
            <span>Min R:R Ratio (1..20)</span>
            <input
              type="number"
              step="0.1"
              min={1}
              max={20}
              value={astDoc.risk.minRrRatio}
              onChange={(e) =>
                onChangeAstDoc({
                  ...astDoc,
                  risk: { ...astDoc.risk, minRrRatio: Number(e.target.value) },
                })
              }
              data-testid="risk-min-rr-input"
              className="tabular-nums min-h-[38px] w-full rounded-[6px] border border-border-strong bg-bg-base px-2.5 text-xs text-text-primary"
            />
          </label>

          <label className="space-y-1 text-[11px] text-text-secondary">
            <span>Max Risk / Trade % (0.1..1.0)</span>
            <input
              type="number"
              step="0.1"
              min={0.1}
              max={1.0}
              value={astDoc.risk.maxRiskPerTradePct}
              onChange={(e) =>
                onChangeAstDoc({
                  ...astDoc,
                  risk: { ...astDoc.risk, maxRiskPerTradePct: Number(e.target.value) },
                })
              }
              data-testid="risk-max-pct-input"
              className="tabular-nums min-h-[38px] w-full rounded-[6px] border border-border-strong bg-bg-base px-2.5 text-xs text-text-primary"
            />
          </label>

          <label className="space-y-1 text-[11px] text-text-secondary">
            <span>Invalidation Mode</span>
            <select
              value={astDoc.invalidation.mode}
              onChange={(e) =>
                onChangeAstDoc({
                  ...astDoc,
                  invalidation: {
                    ...astDoc.invalidation,
                    mode: e.target.value as AstInvalidationMode,
                  },
                })
              }
              className="min-h-[38px] w-full rounded-[6px] border border-border-strong bg-bg-base px-2 text-xs text-text-primary"
            >
              {INVALIDATION_MODE_OPTIONS.map((mode) => (
                <option key={mode} value={mode}>
                  {mode}
                </option>
              ))}
            </select>
          </label>

          <label className="space-y-1 text-[11px] text-text-secondary">
            <span>ATR Buffer Multiple (0..2)</span>
            <input
              type="number"
              step="0.05"
              min={0}
              max={2}
              value={astDoc.invalidation.atrBufferMultiple}
              onChange={(e) =>
                onChangeAstDoc({
                  ...astDoc,
                  invalidation: {
                    ...astDoc.invalidation,
                    atrBufferMultiple: Number(e.target.value),
                  },
                })
              }
              className="tabular-nums min-h-[38px] w-full rounded-[6px] border border-border-strong bg-bg-base px-2.5 text-xs text-text-primary"
            />
          </label>
        </div>

        <div className="mt-3 flex flex-wrap items-center gap-4">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[11px] font-medium text-text-secondary">Directions:</span>
            {ALL_DIRECTIONS.map((dir) => {
              const selected = astDoc.risk.allowedDirections.includes(dir);
              return (
                <button
                  key={dir}
                  type="button"
                  aria-pressed={selected}
                  data-testid={`risk-dir-${dir}`}
                  onClick={() =>
                    onChangeAstDoc({
                      ...astDoc,
                      risk: {
                        ...astDoc.risk,
                        allowedDirections: toggleStringInList(
                          astDoc.risk.allowedDirections,
                          dir,
                          true,
                        ),
                      },
                    })
                  }
                  className={`min-h-[32px] rounded-[6px] border px-2.5 text-[11px] font-semibold ${
                    selected
                      ? 'border-accent bg-accent-strong text-accent-on-fill'
                      : 'border-border-subtle bg-bg-base text-text-secondary'
                  }`}
                >
                  {dir}
                </button>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[11px] font-medium text-text-secondary">Timeframes:</span>
            {ALL_TIMEFRAMES.map((tf) => {
              const selected = astDoc.risk.allowedTimeframes.includes(tf);
              return (
                <button
                  key={tf}
                  type="button"
                  aria-pressed={selected}
                  data-testid={`risk-tf-${tf}`}
                  onClick={() =>
                    onChangeAstDoc({
                      ...astDoc,
                      risk: {
                        ...astDoc.risk,
                        allowedTimeframes: toggleStringInList(
                          astDoc.risk.allowedTimeframes,
                          tf,
                          true,
                        ),
                      },
                    })
                  }
                  className={`tabular-nums min-h-[32px] rounded-[6px] border px-2.5 text-[11px] font-semibold ${
                    selected
                      ? 'border-accent bg-accent-strong text-accent-on-fill'
                      : 'border-border-subtle bg-bg-base text-text-secondary'
                  }`}
                >
                  {tf}
                </button>
              );
            })}
          </div>

          <label className="inline-flex min-h-[32px] cursor-pointer items-center gap-2 text-xs text-text-primary">
            <input
              type="checkbox"
              checked={astDoc.invalidation.requireCloseInvalidation}
              onChange={(e) =>
                onChangeAstDoc({
                  ...astDoc,
                  invalidation: {
                    ...astDoc.invalidation,
                    requireCloseInvalidation: e.target.checked,
                  },
                })
              }
              className="h-4 w-4 accent-accent"
            />
            <span>Require Close Invalidation</span>
          </label>
        </div>
      </section>

      {/* Closed-World Rule AST Editor */}
      <section className="rounded-[10px] border border-border-subtle bg-bg-elevated p-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-xs font-semibold tracking-wider text-text-secondary uppercase">
              Closed-World Rule AST
            </h3>
            <p className="mt-0.5 text-[11px] text-text-secondary">
              Bounded declarative DSL (max depth {STRATEGY_DSL_MAX_DEPTH}, max 128 nodes, zero
              executable code).
            </p>
          </div>

          <div
            className="inline-flex rounded-[6px] border border-border-strong bg-bg-base p-0.5"
            role="group"
            aria-label="Rule AST editor mode"
          >
            <button
              type="button"
              aria-pressed={editMode === 'visual'}
              onClick={() => onChangeEditMode('visual')}
              data-testid="ast-mode-visual-btn"
              className={`min-h-[34px] rounded-[4px] px-2.5 text-xs font-semibold ${
                editMode === 'visual'
                  ? 'bg-accent-strong text-accent-on-fill'
                  : 'text-text-secondary hover:text-text-primary'
              }`}
            >
              Visual Builder
            </button>
            <button
              type="button"
              aria-pressed={editMode === 'json'}
              onClick={() => onChangeEditMode('json')}
              data-testid="ast-mode-json-btn"
              className={`min-h-[34px] rounded-[4px] px-2.5 text-xs font-semibold ${
                editMode === 'json'
                  ? 'bg-accent-strong text-accent-on-fill'
                  : 'text-text-secondary hover:text-text-primary'
              }`}
            >
              AST JSON
            </button>
          </div>
        </div>

        {editMode === 'json' ? (
          <div className="mt-3 space-y-2">
            <label
              htmlFor="ast-json-input"
              className="block text-xs font-medium text-text-secondary"
            >
              Declarative Rule AST JSON Document
            </label>
            <textarea
              id="ast-json-input"
              value={rawAstJson}
              onChange={(e) => onChangeRawAstJson(e.target.value)}
              rows={14}
              data-testid="ast-json-textarea"
              className="tabular-nums w-full rounded-[8px] border border-border-strong bg-bg-base p-3 text-xs leading-relaxed text-text-primary"
            />
            <div className="flex items-center gap-1.5 text-[11px] text-text-secondary">
              <AlertTriangle className="h-3.5 w-3.5 text-warn-text" aria-hidden="true" />
              <span>
                Run Dry-Run Validation to verify closed-world schema bounds before saving a new
                immutable version.
              </span>
            </div>
          </div>
        ) : (
          <div className="mt-3 space-y-4">
            <div>
              <div className="mb-1.5 text-[11px] font-semibold text-text-secondary uppercase">
                Mandatory Entry Gate (`root`)
              </div>
              <RuleAstNodeEditor
                node={astDoc.root}
                path="root"
                depth={1}
                onChange={(nextRoot) => onChangeAstDoc({ ...astDoc, root: nextRoot })}
              />
            </div>

            <div className="space-y-2 border-t border-border-subtle pt-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-[11px] font-semibold text-text-secondary uppercase">
                  Confluence Rules ({astDoc.confluenceRules.length}/
                  {STRATEGY_DSL_MAX_CONFLUENCE_RULES})
                </div>
                <button
                  type="button"
                  disabled={astDoc.confluenceRules.length >= STRATEGY_DSL_MAX_CONFLUENCE_RULES}
                  onClick={handleAddConfluenceRule}
                  data-testid="ast-add-confluence-btn"
                  className="inline-flex min-h-[34px] items-center gap-1 rounded-[6px] border border-border-strong bg-bg-base px-2.5 text-[11px] font-semibold text-text-primary hover:bg-bg-overlay disabled:opacity-50"
                >
                  <Plus className="h-3.5 w-3.5 text-accent-strong" aria-hidden="true" />
                  <span>Add Confluence Rule</span>
                </button>
              </div>

              {astDoc.confluenceRules.length === 0 ? (
                <p className="text-xs text-text-secondary">
                  No optional confluence rules attached. Passing `root` alone awards Grade A+.
                </p>
              ) : (
                <div className="space-y-2.5">
                  {astDoc.confluenceRules.map((cr, idx) => (
                    <div
                      key={`${cr.key}-${idx}`}
                      data-testid={`confluence-rule-${idx}`}
                      className="space-y-2 rounded-[8px] border border-border-subtle bg-bg-base/70 p-2.5"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="grid flex-1 gap-2 sm:grid-cols-2">
                          <label className="space-y-1 text-[11px] text-text-secondary">
                            <span>Rule Key (UPPER_SNAKE_CASE)</span>
                            <input
                              type="text"
                              value={cr.key}
                              onChange={(e) => {
                                const updated = [...astDoc.confluenceRules];
                                updated[idx] = { ...cr, key: e.target.value };
                                onChangeAstDoc({ ...astDoc, confluenceRules: updated });
                              }}
                              className="tabular-nums min-h-[34px] w-full rounded-[6px] border border-border-strong bg-bg-base px-2 text-xs text-text-primary"
                            />
                          </label>
                          <label className="space-y-1 text-[11px] text-text-secondary">
                            <span>Label</span>
                            <input
                              type="text"
                              value={cr.label}
                              onChange={(e) => {
                                const updated = [...astDoc.confluenceRules];
                                updated[idx] = { ...cr, label: e.target.value };
                                onChangeAstDoc({ ...astDoc, confluenceRules: updated });
                              }}
                              className="min-h-[34px] w-full rounded-[6px] border border-border-strong bg-bg-base px-2 text-xs text-text-primary"
                            />
                          </label>
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            onChangeAstDoc({
                              ...astDoc,
                              confluenceRules: astDoc.confluenceRules.filter((_, i) => i !== idx),
                            });
                          }}
                          className="inline-flex min-h-[34px] items-center gap-1 self-end rounded-[6px] border border-bear/40 bg-bg-base px-2 text-[11px] font-semibold text-bear-text hover:bg-bg-overlay"
                        >
                          <Trash2 className="h-3 w-3" aria-hidden="true" />
                          <span>Remove</span>
                        </button>
                      </div>

                      <RuleAstNodeEditor
                        node={cr.rule}
                        path={`confluenceRules.${idx}.rule`}
                        depth={1}
                        onChange={(nextRule) => {
                          const updated = [...astDoc.confluenceRules];
                          updated[idx] = { ...cr, rule: nextRule };
                          onChangeAstDoc({ ...astDoc, confluenceRules: updated });
                        }}
                      />
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
