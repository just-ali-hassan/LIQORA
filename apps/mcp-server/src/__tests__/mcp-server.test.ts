import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { afterAll, describe, expect, it } from 'vitest';
import {
  CreateJournalEntryRequestSchema,
  SignalEvidenceSchema,
  type Clock,
} from '@liqora/contracts';
import {
  BASELINE_STRATEGY_VERSION_ID,
  ReadOnlyStorageReader,
  bootStorage,
  openReadOnlySqliteConnection,
  openReadOnlyStorageReader,
  openSqliteConnection,
} from '@liqora/storage';
import { ReadOnlyMcpServer, type JsonRpcResponse } from '../index.js';

class VirtualClock implements Clock {
  #nowUtcMs: number;
  constructor(initialUtcMs: number) {
    this.#nowUtcMs = initialUtcMs;
  }
  nowUtcMs(): number {
    return this.#nowUtcMs;
  }
}

const PNG_SAMPLE = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from('IHDR-mcp-readonly-test'),
]);

const TEMP_DIRS: string[] = [];

function createTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `liqora-mcp-${prefix}-`));
  TEMP_DIRS.push(dir);
  return dir;
}

function createJsonRpcClient(stdin: PassThrough, stdout: PassThrough) {
  const responses: JsonRpcResponse[] = [];
  const waiters: Array<(msg: JsonRpcResponse) => void> = [];
  let buffer = '';

  stdout.on('data', (chunk) => {
    buffer += chunk.toString('utf8');
    let idx = buffer.indexOf('\n');
    while (idx !== -1) {
      const line = buffer.slice(0, idx).trim();
      buffer = buffer.slice(idx + 1);
      if (line.length > 0) {
        const parsed = JSON.parse(line) as JsonRpcResponse;
        const waiter = waiters.shift();
        if (waiter) {
          waiter(parsed);
        } else {
          responses.push(parsed);
        }
      }
      idx = buffer.indexOf('\n');
    }
  });

  return {
    sendRaw(line: string): void {
      stdin.write(`${line}\n`);
    },
    async request(id: number | string, method: string, params?: unknown): Promise<JsonRpcResponse> {
      const payload =
        params !== undefined
          ? { jsonrpc: '2.0', id, method, params }
          : { jsonrpc: '2.0', id, method };
      stdin.write(`${JSON.stringify(payload)}\n`);
      const existing = responses.shift();
      if (existing) {
        return existing;
      }
      return new Promise((resolve) => {
        waiters.push(resolve);
      });
    },
    async readNext(): Promise<JsonRpcResponse> {
      const existing = responses.shift();
      if (existing) {
        return existing;
      }
      return new Promise((resolve) => {
        waiters.push(resolve);
      });
    },
  };
}

afterAll(() => {
  for (const dir of TEMP_DIRS) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('apps/mcp-server Read-Only stdio MCP Server (Phase 7B)', () => {
  const baseNowUtcMs = Date.UTC(2026, 2, 10, 16, 0, 0);

  it('completes JSON-RPC handshake, lists strictly read-only tools, invokes all tools against :memory: SQLite, and scrubs paths/secrets', async () => {
    const clock = new VirtualClock(baseNowUtcMs);
    const attachmentsDir = createTempDir('attachments');
    const storage = await bootStorage({
      dbPath: ':memory:',
      attachmentsDir,
      clock,
      seedPhase1: true,
    });

    // Seed signal, journal entry with attachment, and alert event using existing repos
    const fakeSecretInText = ['AIza', 'SySecretLeakShouldBeScrubbed01234567890'].join('');
    const signalOutcome = storage.repos.analysis.upsertSignal({
      provider: 'mock-seeded',
      isMock: true,
      symbol: 'BTCUSDT',
      tf: '15m',
      candleOpenUtcMs: baseNowUtcMs - 900_000,
      strategyVersionId: BASELINE_STRATEGY_VERSION_ID,
      poiId: 'poi-ob-1',
      direction: 'LONG',
      grade: 'A+',
      invalidationPrice: '93500.00',
      entryPrice: '94000.00',
      slPrice: '93500.00',
      tp1Price: '95250.00',
      tp2Price: '96000.00',
      rrRatio: 2.5,
      inputHash: 'a'.repeat(64),
      evidence: SignalEvidenceSchema.parse({
        poiId: 'poi-ob-1',
        poiKind: 'OB',
        poiHighPrice: '94100.00',
        poiLowPrice: '93900.00',
        checklist: [
          {
            ruleKey: 'HTF_BIAS_ALIGNED',
            gateType: 'MANDATORY',
            passed: true,
            reason: '4h and 1h bullish.',
            evidenceRefIds: ['htf-1'],
          },
          {
            ruleKey: 'LIQUIDITY_SWEEP',
            gateType: 'CONFLUENCE',
            passed: true,
            reason: 'Equal lows swept.',
            evidenceRefIds: ['liq-1'],
          },
          {
            ruleKey: 'DISPLACEMENT_STRUCTURE',
            gateType: 'MANDATORY',
            passed: true,
            reason: 'BOS displacement confirmed.',
            evidenceRefIds: ['bos-1'],
          },
          {
            ruleKey: 'UNMITIGATED_POI',
            gateType: 'MANDATORY',
            passed: true,
            reason: 'OB unmitigated.',
            evidenceRefIds: ['poi-ob-1'],
          },
          {
            ruleKey: 'ACTIVE_KILLZONE',
            gateType: 'CONFLUENCE',
            passed: true,
            reason: 'NY AM killzone active.',
            evidenceRefIds: ['kz-1'],
          },
          {
            ruleKey: 'MIN_RR_SATISFIED',
            gateType: 'MANDATORY',
            passed: true,
            reason: '2.5R exceeds 2.0R minimum.',
            evidenceRefIds: ['rr-1'],
          },
        ],
        passedRulesCount: 6,
        mandatoryPassed: true,
        mtfConfluence: {
          htfBias: {
            overallBias: 'BULLISH',
            byTimeframe: { '1D': 'BULLISH', '4h': 'BULLISH', '1h': 'BULLISH' },
            confirmedCount: 3,
          },
          ltfBias: 'BULLISH',
          alignment: 'ALIGNED_BULLISH',
          alignedTimeframes: ['1D', '4h', '1h'],
          conflictingTimeframes: [],
          htfStructureCount: 3,
          htfPoiCount: 2,
          confluenceScore: 92,
        },
        invalidationRule: '15m close below 93500.00',
        explanationMode: 'DETERMINISTIC_ONLY',
        status: 'ACTIVE',
        outcome: null,
        anchorTimeUtc: baseNowUtcMs - 1_800_000,
        confirmedAtUtc: baseNowUtcMs - 900_000,
        activatedAtUtc: null,
        completedAtUtc: null,
        invalidatedAtUtc: null,
        expiredAtUtc: null,
        activeKillzones: ['NY_AM'],
      }),
    });

    const entry = storage.repos.journal.createEntry(
      CreateJournalEntryRequestSchema.parse({
        environment: 'MANUAL',
        signalId: signalOutcome.signal.id,
        strategyVersionId: BASELINE_STRATEGY_VERSION_ID,
        symbol: 'BTCUSDT',
        tf: '15m',
        side: 'LONG',
        setupGrade: 'A+',
        actual: { pnl: '250.00', realizedRr: 2.5 },
        tags: ['ny-am'],
        ownerNotes: `Reviewed locally at C:\\Users\\Owner\\secret.txt with ${fakeSecretInText}`,
      }),
      { source: 'test:mcp' },
    );

    storage.repos.journal.addAttachment({
      journalEntryId: entry.id,
      buffer: PNG_SAMPLE,
      claimedMimeType: 'image/png',
      caption: 'Entry screenshot',
      audit: { source: 'test:mcp' },
    });

    storage.repos.alerts.recordAlertWithDeliveries(
      {
        ruleId: null,
        eventType: 'SETUP_DETECTED',
        severity: 'INFO',
        symbol: 'BTCUSDT',
        tf: '15m',
        dedupKey: `sig:${signalOutcome.signal.id}`,
        title: 'A+ Setup',
        message: 'BTCUSDT 15m LONG A+',
        screenRef: '/signals',
        payload: { signalId: signalOutcome.signal.id },
        occurredUtcMs: baseNowUtcMs,
        deliveries: [],
      },
      { source: 'test:mcp' },
    );

    // Boot a temp file-backed DB via bootStorage as well? No, for :memory: reader we can pass
    // a ReadOnlyStorageReader backed by a file DB OR expose sqlite handle from a file DB.
    // Let's test ReadOnlyMcpServer against a real file-backed WAL DB (opened strictly readonly + query_only)
    // AND verify in-memory ReadOnlyStorageReader works too!
    const tmpDbDir = createTempDir('wal-db');
    const tmpDbPath = path.join(tmpDbDir, 'liqora.db');
    const fileStorage = await bootStorage({
      dbPath: tmpDbPath,
      attachmentsDir,
      clock,
      seedPhase1: true,
    });

    // Copy seeded rows into fileStorage so we exercise full WAL + readonly: true + query_only = ON
    const fSig = fileStorage.repos.analysis.upsertSignal({
      provider: 'mock-seeded',
      isMock: true,
      symbol: 'BTCUSDT',
      tf: '15m',
      candleOpenUtcMs: baseNowUtcMs - 900_000,
      strategyVersionId: BASELINE_STRATEGY_VERSION_ID,
      poiId: 'poi-ob-1',
      direction: 'LONG',
      grade: 'A+',
      invalidationPrice: '93500.00',
      entryPrice: '94000.00',
      slPrice: '93500.00',
      tp1Price: '95250.00',
      tp2Price: '96000.00',
      rrRatio: 2.5,
      inputHash: 'b'.repeat(64),
      evidence: signalOutcome.signal.evidence,
    });
    const fEntry = fileStorage.repos.journal.createEntry(
      CreateJournalEntryRequestSchema.parse({
        environment: 'MANUAL',
        signalId: fSig.signal.id,
        strategyVersionId: BASELINE_STRATEGY_VERSION_ID,
        symbol: 'BTCUSDT',
        tf: '15m',
        side: 'LONG',
        setupGrade: 'A+',
        actual: { pnl: '250.00', realizedRr: 2.5 },
        tags: ['ny-am'],
        ownerNotes: `Reviewed locally at C:\\Users\\Owner\\secret.txt with ${fakeSecretInText}`,
      }),
      { source: 'test:mcp' },
    );
    fileStorage.repos.journal.addAttachment({
      journalEntryId: fEntry.id,
      buffer: PNG_SAMPLE,
      claimedMimeType: 'image/png',
      caption: 'Entry screenshot',
      audit: { source: 'test:mcp' },
    });
    fileStorage.repos.alerts.recordAlertWithDeliveries(
      {
        ruleId: null,
        eventType: 'SETUP_DETECTED',
        severity: 'INFO',
        symbol: 'BTCUSDT',
        tf: '15m',
        dedupKey: `sig:${fSig.signal.id}`,
        title: 'A+ Setup',
        message: 'BTCUSDT 15m LONG A+',
        screenRef: '/signals',
        payload: { signalId: fSig.signal.id },
        occurredUtcMs: baseNowUtcMs,
        deliveries: [],
      },
      { source: 'test:mcp' },
    );

    // Keep fileStorage open concurrently (WAL mode!) while MCP server opens strictly readonly!
    const roSqlite = openReadOnlySqliteConnection(tmpDbPath);
    expect(Number(roSqlite.pragma('query_only', { simple: true }))).toBe(1);
    expect(() => roSqlite.prepare("DELETE FROM journal_entries WHERE id = 'x'").run()).toThrow();
    roSqlite.close();

    const reader: ReadOnlyStorageReader = openReadOnlyStorageReader(tmpDbPath);
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    const stderrChunks: string[] = [];
    stderr.on('data', (c) => {
      stderrChunks.push(c.toString('utf8'));
    });

    const server = new ReadOnlyMcpServer({
      reader,
      clock,
      stdin,
      stdout,
      stderr,
    });
    server.start();
    const client = createJsonRpcClient(stdin, stdout);

    try {
      // 1. Handshake & ping
      const initRes = await client.request(1, 'initialize', {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'vitest-mcp-client', version: '1.0.0' },
      });
      expect(initRes.error).toBeUndefined();
      expect((initRes.result as { serverInfo: { name: string } }).serverInfo.name).toBe(
        'liqora-mcp-readonly',
      );

      client.sendRaw(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }));

      const pingRes = await client.request(2, 'ping');
      expect(pingRes.result).toEqual({});

      // 2. tools/list: verify strictly read-only annotations and zero mutating/execution tools
      const listRes = await client.request(3, 'tools/list');
      const tools = (
        listRes.result as {
          tools: Array<{
            name: string;
            annotations: {
              readOnlyHint: boolean;
              destructiveHint: boolean;
              idempotentHint: boolean;
              openWorldHint: boolean;
            };
          }>;
        }
      ).tools;
      expect(tools.length).toBeGreaterThanOrEqual(10);
      for (const tool of tools) {
        expect(tool.annotations).toEqual({
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false,
        });
        expect(tool.name).not.toMatch(
          /(order|execute|trade|approve|reject|disarm|override|create|update|delete|mutate|sql|secret|env)/i,
        );
      }

      // 3. Invoke read-only tools
      const statusRes = await client.request(4, 'tools/call', {
        name: 'liqora_system_status',
        arguments: {},
      });
      const statusStructured = (
        statusRes.result as {
          structuredContent: { liveTradingEnabled: boolean; sqliteQuickCheck: string };
        }
      ).structuredContent;
      expect(statusStructured.liveTradingEnabled).toBe(false);
      expect(statusStructured.sqliteQuickCheck).toBe('ok');

      const sigListRes = await client.request(5, 'tools/call', {
        name: 'liqora_list_signals',
        arguments: { symbol: 'BTCUSDT', limit: 10 },
      });
      expect(
        (sigListRes.result as { structuredContent: { items: unknown[] } }).structuredContent.items,
      ).toHaveLength(1);

      const sigEvidenceRes = await client.request(6, 'tools/call', {
        name: 'liqora_signal_evidence',
        arguments: { signalId: fSig.signal.id },
      });
      expect(
        (sigEvidenceRes.result as { structuredContent: { found: boolean } }).structuredContent
          .found,
      ).toBe(true);

      const strategiesRes = await client.request(7, 'tools/call', {
        name: 'liqora_list_strategies',
        arguments: {},
      });
      expect(
        (strategiesRes.result as { structuredContent: { items: unknown[] } }).structuredContent
          .items.length,
      ).toBeGreaterThanOrEqual(1);

      const backtestRes = await client.request(8, 'tools/call', {
        name: 'liqora_backtest_report',
        arguments: { limit: 5 },
      });
      expect(
        (backtestRes.result as { structuredContent: { items: unknown[] } }).structuredContent.items,
      ).toEqual([]);

      const paperRes = await client.request(9, 'tools/call', {
        name: 'liqora_paper_ledger',
        arguments: {},
      });
      expect(
        (
          paperRes.result as {
            structuredContent: { account: { mode: string } | null };
          }
        ).structuredContent.account?.mode,
      ).toBe('PAPER_SIMULATED');

      const journalRes = await client.request(10, 'tools/call', {
        name: 'liqora_journal_query',
        arguments: { symbol: 'BTCUSDT', outcome: 'WIN', limit: 10 },
      });
      const journalJson = JSON.stringify(journalRes.result);
      expect(journalJson).not.toContain('relPath');
      expect(journalJson).not.toContain('C:\\Users\\Owner');
      expect(journalJson).not.toContain(fakeSecretInText);
      const journalItems = (
        journalRes.result as {
          structuredContent: { items: Array<{ attachments: Array<{ id: string }> }> };
        }
      ).structuredContent.items;
      expect(journalItems).toHaveLength(1);
      expect(journalItems[0]?.attachments).toHaveLength(1);

      const alertsRes = await client.request(11, 'tools/call', {
        name: 'liqora_list_alerts',
        arguments: { limit: 10 },
      });
      expect(
        (alertsRes.result as { structuredContent: { items: unknown[] } }).structuredContent.items,
      ).toHaveLength(1);

      const auditRes = await client.request(12, 'tools/call', {
        name: 'liqora_verify_audit',
        arguments: {},
      });
      expect(
        (auditRes.result as { structuredContent: { valid: boolean } }).structuredContent.valid,
      ).toBe(true);

      const analysisRes = await client.request(13, 'tools/call', {
        name: 'liqora_analysis_latest',
        arguments: { symbol: 'BTCUSDT', tf: '15m' },
      });
      expect(
        (analysisRes.result as { structuredContent: { found: boolean } }).structuredContent.found,
      ).toBe(false);

      // 4. Read-only resources
      const resourcesList = await client.request(14, 'resources/list');
      expect(
        (resourcesList.result as { resources: unknown[] }).resources.length,
      ).toBeGreaterThanOrEqual(2);
      const resourceRead = await client.request(15, 'resources/read', {
        uri: 'liqora://audit/verify',
      });
      expect(resourceRead.error).toBeUndefined();

      // 5. Clean error handling on malformed JSON, unknown method, unknown tool, invalid params
      client.sendRaw('{not valid json');
      const parseErr = await client.readNext();
      expect(parseErr.error?.code).toBe(-32700);

      const methodErr = await client.request(16, 'execution/submitOrder', {});
      expect(methodErr.error?.code).toBe(-32601);

      const unknownToolErr = await client.request(17, 'tools/call', {
        name: 'liqora_submit_live_order',
        arguments: {},
      });
      expect(unknownToolErr.error?.code).toBe(-32602);

      const invalidArgsErr = await client.request(18, 'tools/call', {
        name: 'liqora_list_signals',
        arguments: { limit: 999 },
      });
      expect(invalidArgsErr.error?.code).toBe(-32602);

      // Diagnostics go strictly to stderr, never stdout
      const stderrText = stderrChunks.join('');
      expect(stderrText).toContain('"source":"mcp-readonly"');
    } finally {
      server.close();
      fileStorage.close();
      storage.close();
    }
  });

  it('invokes read-only tools cleanly against an :memory: SQLite connection', async () => {
    const conn = openSqliteConnection(':memory:');
    conn.sqlite.exec(`
      CREATE TABLE IF NOT EXISTS audit_events (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        event_id TEXT NOT NULL UNIQUE,
        event_type TEXT NOT NULL,
        occurred_utc_ms INTEGER NOT NULL,
        source TEXT NOT NULL,
        correlation_id TEXT,
        payload_json TEXT NOT NULL,
        prev_hash TEXT NOT NULL,
        event_hash TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS risk_state (
        scope TEXT PRIMARY KEY,
        emergency_stop_engaged INTEGER NOT NULL DEFAULT 0,
        emergency_stop_reason TEXT,
        emergency_stop_at_utc_ms INTEGER,
        close_open_positions_on_stop INTEGER NOT NULL DEFAULT 0,
        daily_realized_pnl TEXT NOT NULL DEFAULT '0',
        daily_loss_pct REAL NOT NULL DEFAULT 0,
        daily_trade_count INTEGER NOT NULL DEFAULT 0,
        daily_window_date_utc TEXT NOT NULL,
        weekly_realized_pnl TEXT NOT NULL DEFAULT '0',
        weekly_loss_pct REAL NOT NULL DEFAULT 0,
        weekly_window_start_utc TEXT NOT NULL,
        consecutive_losses INTEGER NOT NULL DEFAULT 0,
        tilt_locked INTEGER NOT NULL DEFAULT 0,
        tilt_lock_reason TEXT,
        tilt_cooldown_until_utc_ms INTEGER,
        updated_utc_ms INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS analysis_snapshots (
        id TEXT PRIMARY KEY,
        provider TEXT NOT NULL,
        is_mock INTEGER NOT NULL DEFAULT 0,
        feed_state TEXT NOT NULL,
        symbol TEXT NOT NULL,
        tf TEXT NOT NULL,
        strategy_version_id TEXT NOT NULL,
        evaluation_now_utc_ms INTEGER NOT NULL,
        input_hash TEXT NOT NULL,
        ltf_bias TEXT NOT NULL,
        htf_overall_bias TEXT NOT NULL,
        snapshot_json TEXT NOT NULL,
        created_utc_ms INTEGER NOT NULL
      );
    `);

    const reader = new ReadOnlyStorageReader(conn.sqlite, { ownsConnection: false });
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    const server = new ReadOnlyMcpServer({ reader, stdin, stdout, stderr });
    server.start();
    const client = createJsonRpcClient(stdin, stdout);

    try {
      const statusRes = await client.request(1, 'tools/call', {
        name: 'liqora_system_status',
        arguments: {},
      });
      expect(statusRes.error).toBeUndefined();
      const structured = (
        statusRes.result as {
          structuredContent: { liveTradingEnabled: boolean; sqliteQuickCheck: string };
        }
      ).structuredContent;
      expect(structured.liveTradingEnabled).toBe(false);
      expect(structured.sqliteQuickCheck).toBe('ok');
    } finally {
      server.close();
      conn.sqlite.close();
    }
  });
});
