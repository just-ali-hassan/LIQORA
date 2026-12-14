import {
  McpAnalysisLatestInputSchema,
  McpBacktestReportInputSchema,
  McpEmptyInputSchema,
  McpJournalQueryInputSchema,
  McpListAlertsInputSchema,
  McpListSignalsInputSchema,
  McpListStrategiesInputSchema,
  McpPaperLedgerInputSchema,
  McpSignalEvidenceInputSchema,
  z,
} from '@liqora/contracts';
import type { ReadOnlyStorageReader } from '@liqora/storage';
import { scrubMcpOutput } from './scrubber.js';

export interface McpToolAnnotations {
  readonly readOnlyHint: true;
  readonly destructiveHint: false;
  readonly idempotentHint: true;
  readonly openWorldHint: false;
}

export const READ_ONLY_ANNOTATIONS: McpToolAnnotations = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};

export interface McpToolDefinition<TSchema extends z.ZodTypeAny = z.ZodTypeAny> {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: TSchema;
  readonly jsonSchema: Record<string, unknown>;
  readonly annotations: McpToolAnnotations;
  execute(reader: ReadOnlyStorageReader, args: z.infer<TSchema>): unknown;
}

function defineReadOnlyTool<TSchema extends z.ZodTypeAny>(config: {
  name: string;
  description: string;
  inputSchema: TSchema;
  execute: (reader: ReadOnlyStorageReader, args: z.infer<TSchema>) => unknown;
}): McpToolDefinition<TSchema> {
  const jsonSchema = z.toJSONSchema(config.inputSchema) as Record<string, unknown>;
  return {
    name: config.name,
    description: config.description,
    inputSchema: config.inputSchema,
    jsonSchema,
    annotations: READ_ONLY_ANNOTATIONS,
    execute: config.execute,
  };
}

export const READ_ONLY_MCP_TOOLS: ReadonlyArray<McpToolDefinition> = [
  defineReadOnlyTool({
    name: 'liqora_system_status',
    description:
      'Read-only LIQORA system health, SQLite quick_check, audit hash-chain verification, safety/risk locks, and latest feed provenance. Never returns secrets or host paths.',
    inputSchema: McpEmptyInputSchema,
    execute: (reader) => {
      const summary = reader.getSystemSummary();
      return {
        mode: 'SIGNAL',
        liveTradingEnabled: false,
        autoTradingGate: false,
        sqliteQuickCheck: summary.sqliteQuickCheck,
        auditVerification: summary.auditVerification,
        riskState: summary.riskState,
        feeds: summary.latestMarketProvenance,
      };
    },
  }),

  defineReadOnlyTool({
    name: 'liqora_analysis_latest',
    description:
      'Read-only latest persisted deterministic SMC/ICT analysis snapshot (overlays, HTF/LTF bias, active signal, provenance) for a symbol and timeframe.',
    inputSchema: McpAnalysisLatestInputSchema,
    execute: (reader, args) => {
      const snapshot = reader.getLatestAnalysisSnapshot(args.symbol, args.tf);
      return {
        symbol: args.symbol.trim().toUpperCase(),
        tf: args.tf,
        found: snapshot !== null,
        snapshot,
      };
    },
  }),

  defineReadOnlyTool({
    name: 'liqora_list_signals',
    description:
      'Read-only cursor-paginated deterministic trading setups with grade, direction, entry/SL/TP, R:R, and provenance (limit <= 50).',
    inputSchema: McpListSignalsInputSchema,
    execute: (reader, args) => {
      return reader.listSignals({
        limit: args.limit,
        ...(args.cursor !== undefined ? { cursor: args.cursor } : {}),
        ...(args.symbol !== undefined ? { symbol: args.symbol.trim().toUpperCase() } : {}),
        ...(args.tf !== undefined ? { tf: args.tf } : {}),
        ...(args.grade !== undefined ? { grade: args.grade } : {}),
      });
    },
  }),

  defineReadOnlyTool({
    name: 'liqora_signal_evidence',
    description:
      'Read-only deterministic rule checklist, invalidation price, Entry/SL/TP1/TP2, inputHash, nullable cached AI rationale, and provenance for a signal ULID.',
    inputSchema: McpSignalEvidenceInputSchema,
    execute: (reader, args) => {
      const signal = reader.getSignalById(args.signalId);
      return {
        found: signal !== null,
        signal,
      };
    },
  }),

  defineReadOnlyTool({
    name: 'liqora_list_strategies',
    description:
      'Read-only list of saved strategies and active version metadata (params, AST summary, enabled/archived status).',
    inputSchema: McpListStrategiesInputSchema,
    execute: (reader, args) => {
      const items = reader
        .listStrategies({ includeArchived: args.includeArchived })
        .slice(0, args.limit);
      return { items };
    },
  }),

  defineReadOnlyTool({
    name: 'liqora_backtest_report',
    description:
      'Read-only persisted backtest summary list or detailed run report (cost model, aggregate metrics, grade breakdown, provenance).',
    inputSchema: McpBacktestReportInputSchema,
    execute: (reader, args) => {
      if (args.backtestRunId !== undefined) {
        const detail = reader.getBacktestRunById(args.backtestRunId);
        return {
          found: detail !== null,
          run: detail,
        };
      }
      return reader.listBacktestRuns({ limit: args.limit });
    },
  }),

  defineReadOnlyTool({
    name: 'liqora_paper_ledger',
    description:
      'Read-only PAPER_SIMULATED ledger snapshot (account balance/equity/tilt state, open positions, optional closed positions, recent orders).',
    inputSchema: McpPaperLedgerInputSchema,
    execute: (reader, args) => {
      return reader.getPaperLedgerSnapshot({
        includeClosedPositions: args.includeClosedPositions,
        ordersLimit: args.ordersLimit,
      });
    },
  }),

  defineReadOnlyTool({
    name: 'liqora_journal_query',
    description:
      'Read-only cursor-paginated trade journal entries (planned vs actual R:R, tags, notes, AI post-trade review, and attachment IDs with raw disk paths stripped).',
    inputSchema: McpJournalQueryInputSchema,
    execute: (reader, args) => {
      const page = reader.listJournalEntries({
        limit: args.limit,
        ...(args.cursor !== undefined ? { cursor: args.cursor } : {}),
        ...(args.symbol !== undefined ? { symbol: args.symbol.trim().toUpperCase() } : {}),
        ...(args.environment !== undefined ? { environment: args.environment } : {}),
        ...(args.grade !== undefined ? { grade: args.grade } : {}),
        ...(args.tag !== undefined ? { tag: args.tag } : {}),
        ...(args.strategyVersionId !== undefined
          ? { strategyVersionId: args.strategyVersionId }
          : {}),
        ...(args.outcome !== undefined ? { outcome: args.outcome } : {}),
        ...(args.fromUtcMs !== undefined ? { fromUtcMs: args.fromUtcMs } : {}),
        ...(args.toUtcMs !== undefined ? { toUtcMs: args.toUtcMs } : {}),
      });

      return {
        items: page.items.map((entry) => ({
          ...entry,
          attachments: entry.attachments.map((att) => ({
            id: att.id,
            journalEntryId: att.journalEntryId,
            mimeType: att.mimeType,
            byteSize: att.byteSize,
            sha256: att.sha256,
            caption: att.caption,
            createdUtcMs: att.createdUtcMs,
          })),
        })),
        nextCursor: page.nextCursor,
      };
    },
  }),

  defineReadOnlyTool({
    name: 'liqora_list_alerts',
    description:
      'Read-only cursor-paginated local alert feed and delivery metadata (scrubbed of secrets and host paths).',
    inputSchema: McpListAlertsInputSchema,
    execute: (reader, args) => {
      return reader.listAlerts({
        limit: args.limit,
        ...(args.cursor !== undefined ? { cursor: args.cursor } : {}),
        ...(args.eventType !== undefined ? { eventType: args.eventType } : {}),
        ...(args.severity !== undefined ? { severity: args.severity } : {}),
        ...(args.acknowledged !== undefined ? { acknowledged: args.acknowledged } : {}),
      });
    },
  }),

  defineReadOnlyTool({
    name: 'liqora_verify_audit',
    description:
      'Walks audit_events read-only verifying contiguous seq and SHA-256 prev_hash -> event_hash integrity.',
    inputSchema: McpEmptyInputSchema,
    execute: (reader) => {
      return reader.verifyAuditHashChain();
    },
  }),
];

export const READ_ONLY_MCP_TOOL_MAP = new Map<string, McpToolDefinition>(
  READ_ONLY_MCP_TOOLS.map((tool) => [tool.name, tool]),
);

export function invokeReadOnlyTool(
  reader: ReadOnlyStorageReader,
  toolName: string,
  rawArgs: unknown,
):
  | { readonly ok: true; readonly result: unknown }
  | {
      readonly ok: false;
      readonly code: 'UNKNOWN_TOOL' | 'INVALID_ARGUMENTS';
      readonly message: string;
      readonly details?: Record<string, unknown>;
    } {
  const tool = READ_ONLY_MCP_TOOL_MAP.get(toolName);
  if (!tool) {
    return {
      ok: false,
      code: 'UNKNOWN_TOOL',
      message: `Unknown read-only tool: ${toolName}`,
    };
  }

  const parsed = tool.inputSchema.safeParse(rawArgs ?? {});
  if (!parsed.success) {
    return {
      ok: false,
      code: 'INVALID_ARGUMENTS',
      message: `Invalid arguments for tool '${toolName}'.`,
      details: { issues: parsed.error.issues },
    };
  }

  const rawOutput = tool.execute(reader, parsed.data);
  return {
    ok: true,
    result: scrubMcpOutput(rawOutput),
  };
}
