import readline from 'node:readline';
import type { Readable, Writable } from 'node:stream';
import { z, type Clock } from '@liqora/contracts';
import type { ReadOnlyStorageReader } from '@liqora/storage';
import { scrubMcpOutput, scrubMcpText } from './scrubber.js';
import { READ_ONLY_MCP_TOOLS, invokeReadOnlyTool } from './tools.js';

export const MCP_PROTOCOL_VERSION = '2024-11-05' as const;
const SUPPORTED_PROTOCOL_VERSIONS = new Set(['2024-11-05', '2025-03-26']);

const JsonRpcIdSchema = z.union([z.string(), z.number().int(), z.null()]);

const JsonRpcRequestSchema = z.object({
  jsonrpc: z.literal('2.0'),
  id: JsonRpcIdSchema.optional(),
  method: z.string().min(1),
  params: z.unknown().optional(),
});

const ToolCallParamsSchema = z.object({
  name: z.string().min(1),
  arguments: z.unknown().optional(),
});

const ResourceReadParamsSchema = z.object({
  uri: z.string().min(1),
});

export interface ReadOnlyMcpServerOptions {
  readonly reader: ReadOnlyStorageReader;
  readonly clock?: Clock;
  readonly stdin?: Readable;
  readonly stdout?: Writable;
  readonly stderr?: Writable;
  readonly serverName?: string;
  readonly serverVersion?: string;
}

export interface JsonRpcResponse {
  readonly jsonrpc: '2.0';
  readonly id: string | number | null;
  readonly result?: unknown;
  readonly error?: {
    readonly code: number;
    readonly message: string;
    readonly data?: unknown;
  };
}

/**
 * Local-only, strictly read-only `stdio` MCP server (`MCP_CONNECTION.md §5–7`).
 * All JSON-RPC frames travel over `stdout`; diagnostics write exclusively to `stderr`.
 */
export class ReadOnlyMcpServer {
  readonly #reader: ReadOnlyStorageReader;
  readonly #clock: Clock;
  readonly #stdin: Readable;
  readonly #stdout: Writable;
  readonly #stderr: Writable;
  readonly #serverName: string;
  readonly #serverVersion: string;
  #rl: readline.Interface | null = null;
  #closed = false;

  constructor(options: ReadOnlyMcpServerOptions) {
    this.#reader = options.reader;
    this.#clock = options.clock ?? { nowUtcMs: () => Date.now() };
    this.#stdin = options.stdin ?? process.stdin;
    this.#stdout = options.stdout ?? process.stdout;
    this.#stderr = options.stderr ?? process.stderr;
    this.#serverName = options.serverName ?? 'liqora-mcp-readonly';
    this.#serverVersion = options.serverVersion ?? '0.1.0';
  }

  #logStderr(record: Record<string, unknown>): void {
    const safe = scrubMcpOutput(record);
    this.#stderr.write(`${JSON.stringify(safe)}\n`);
  }

  #writeResponse(response: JsonRpcResponse): void {
    this.#stdout.write(`${JSON.stringify(response)}\n`);
  }

  /**
   * Processes a single JSON-RPC 2.0 line and returns the response (or `null` for notifications).
   */
  handleMessage(rawLine: string): JsonRpcResponse | null {
    const trimmed = rawLine.trim();
    if (trimmed.length === 0) {
      return null;
    }

    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(trimmed) as unknown;
    } catch {
      return {
        jsonrpc: '2.0',
        id: null,
        error: {
          code: -32700,
          message: 'Parse error: malformed JSON-RPC payload.',
        },
      };
    }

    const reqParsed = JsonRpcRequestSchema.safeParse(parsedJson);
    if (!reqParsed.success) {
      const rawId =
        parsedJson !== null && typeof parsedJson === 'object' && 'id' in parsedJson
          ? ((parsedJson as { id?: unknown }).id ?? null)
          : null;
      const safeId =
        typeof rawId === 'string' || typeof rawId === 'number' || rawId === null ? rawId : null;
      return {
        jsonrpc: '2.0',
        id: safeId,
        error: {
          code: -32600,
          message: 'Invalid Request: expected JSON-RPC 2.0 envelope.',
        },
      };
    }

    const req = reqParsed.data;
    const isNotification = req.id === undefined;

    if (req.method === 'notifications/initialized' || req.method === 'notifications/cancelled') {
      return null;
    }

    if (isNotification) {
      return null;
    }

    const id = req.id ?? null;

    if (req.method === 'ping') {
      return { jsonrpc: '2.0', id, result: {} };
    }

    if (req.method === 'initialize') {
      const clientVersion =
        req.params !== null &&
        typeof req.params === 'object' &&
        'protocolVersion' in req.params &&
        typeof (req.params as { protocolVersion?: unknown }).protocolVersion === 'string'
          ? (req.params as { protocolVersion: string }).protocolVersion
          : MCP_PROTOCOL_VERSION;
      const protocolVersion = SUPPORTED_PROTOCOL_VERSIONS.has(clientVersion)
        ? clientVersion
        : MCP_PROTOCOL_VERSION;

      return {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion,
          capabilities: {
            tools: { listChanged: false },
            resources: { subscribe: false, listChanged: false },
          },
          serverInfo: {
            name: this.#serverName,
            version: this.#serverVersion,
          },
          instructions:
            'LIQORA read-only diagnostic MCP server. Strictly read-only: zero trade execution, zero settings mutation, zero secrets.',
        },
      };
    }

    if (req.method === 'tools/list') {
      return {
        jsonrpc: '2.0',
        id,
        result: {
          tools: READ_ONLY_MCP_TOOLS.map((tool) => ({
            name: tool.name,
            description: tool.description,
            inputSchema: tool.jsonSchema,
            annotations: tool.annotations,
          })),
        },
      };
    }

    if (req.method === 'tools/call') {
      const callParsed = ToolCallParamsSchema.safeParse(req.params);
      if (!callParsed.success) {
        return {
          jsonrpc: '2.0',
          id,
          error: {
            code: -32602,
            message: 'Invalid params: tools/call requires a non-empty tool name.',
            data: { issues: callParsed.error.issues },
          },
        };
      }

      const startedUtcMs = this.#clock.nowUtcMs();
      const { name, arguments: rawArgs } = callParsed.data;

      try {
        const outcome = invokeReadOnlyTool(this.#reader, name, rawArgs);
        const durationMs = Math.max(0, this.#clock.nowUtcMs() - startedUtcMs);

        this.#logStderr({
          source: 'mcp-readonly',
          tool: name,
          ok: outcome.ok,
          argsRedacted: scrubMcpOutput(rawArgs ?? {}),
          durationMs,
          utcMs: startedUtcMs,
        });

        if (!outcome.ok) {
          return {
            jsonrpc: '2.0',
            id,
            error: {
              code: -32602,
              message: outcome.message,
              ...(outcome.details ? { data: outcome.details } : {}),
            },
          };
        }

        return {
          jsonrpc: '2.0',
          id,
          result: {
            content: [
              {
                type: 'text',
                text: JSON.stringify(outcome.result),
              },
            ],
            structuredContent: outcome.result,
            isError: false,
          },
        };
      } catch (error) {
        const safeMessage = scrubMcpText(
          error instanceof Error ? error.message : 'Read-only query failed',
        );
        this.#logStderr({
          source: 'mcp-readonly',
          tool: name,
          ok: false,
          error: safeMessage,
          utcMs: startedUtcMs,
        });
        return {
          jsonrpc: '2.0',
          id,
          error: {
            code: -32603,
            message: `Internal read-only query error: ${safeMessage}`,
          },
        };
      }
    }

    if (req.method === 'resources/list') {
      return {
        jsonrpc: '2.0',
        id,
        result: {
          resources: [
            {
              uri: 'liqora://system/status',
              name: 'LIQORA System Status',
              description: 'Read-only system health, risk locks, and latest feed provenance.',
              mimeType: 'application/json',
            },
            {
              uri: 'liqora://audit/verify',
              name: 'LIQORA Audit Chain Verification',
              description: 'Read-only SHA-256 audit_events hash-chain verification report.',
              mimeType: 'application/json',
            },
          ],
        },
      };
    }

    if (req.method === 'resources/read') {
      const resParsed = ResourceReadParamsSchema.safeParse(req.params);
      if (!resParsed.success) {
        return {
          jsonrpc: '2.0',
          id,
          error: {
            code: -32602,
            message: 'Invalid params: resources/read requires a resource uri.',
          },
        };
      }

      if (resParsed.data.uri === 'liqora://system/status') {
        const summary = scrubMcpOutput({
          mode: 'SIGNAL',
          liveTradingEnabled: false,
          autoTradingGate: false,
          ...this.#reader.getSystemSummary(),
        });
        return {
          jsonrpc: '2.0',
          id,
          result: {
            contents: [
              {
                uri: resParsed.data.uri,
                mimeType: 'application/json',
                text: JSON.stringify(summary),
              },
            ],
          },
        };
      }

      if (resParsed.data.uri === 'liqora://audit/verify') {
        const verify = scrubMcpOutput(this.#reader.verifyAuditHashChain());
        return {
          jsonrpc: '2.0',
          id,
          result: {
            contents: [
              {
                uri: resParsed.data.uri,
                mimeType: 'application/json',
                text: JSON.stringify(verify),
              },
            ],
          },
        };
      }

      return {
        jsonrpc: '2.0',
        id,
        error: {
          code: -32602,
          message: `Unknown read-only resource URI: ${resParsed.data.uri}`,
        },
      };
    }

    return {
      jsonrpc: '2.0',
      id,
      error: {
        code: -32601,
        message: `Method not found: ${req.method}`,
      },
    };
  }

  start(): void {
    if (this.#rl !== null || this.#closed) {
      return;
    }

    this.#rl = readline.createInterface({
      input: this.#stdin,
      crlfDelay: Infinity,
    });

    this.#rl.on('line', (line) => {
      const response = this.handleMessage(line);
      if (response !== null) {
        this.#writeResponse(response);
      }
    });

    this.#rl.on('close', () => {
      this.close();
    });
  }

  close(): void {
    if (this.#closed) {
      return;
    }
    this.#closed = true;
    if (this.#rl !== null) {
      this.#rl.close();
      this.#rl = null;
    }
    this.#reader.close();
  }
}
