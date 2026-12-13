import type { AiProvenanceProvider, AiTokenUsage, ExplainSignalInput } from '@liqora/contracts';

/**
 * Injectable fetch signature matching Node 22 global `fetch` for zero-network unit testing.
 */
export type AiFetchFn = (url: string, init?: RequestInit) => Promise<Response>;

export type AiProviderKind = 'gemini' | 'ollama';

export interface AiProviderRequest {
  readonly signal?: ExplainSignalInput;
  readonly promptVersion: string;
  readonly systemPrompt: string;
  readonly userPrompt: string;
  readonly timeoutMs: number;
  readonly responseJsonSchema?: Record<string, unknown> | null;
  readonly maxOutputTokens?: number;
}

export interface AiProviderSuccess {
  readonly provider: AiProviderKind;
  readonly model: string;
  readonly rawText: string;
  readonly tokenUsage?: AiTokenUsage;
  readonly latencyMs: number;
}

/**
 * Backend-only provider abstraction for narrative explanations (`INTEGRATIONS.md §7`).
 */
export interface AiNarrativeProvider {
  readonly kind: AiProviderKind;
  readonly model: string;
  isConfigured(): boolean;
  generateExplanation(request: AiProviderRequest): Promise<AiProviderSuccess>;
}

export type AiTelemetryEventType =
  | 'ai.attempt'
  | 'ai.success'
  | 'ai.failure'
  | 'ai.circuit_opened'
  | 'ai.circuit_half_open'
  | 'ai.circuit_closed'
  | 'ai.fallback_deterministic';

export interface AiTelemetryEvent {
  readonly type: AiTelemetryEventType;
  readonly provider: AiProvenanceProvider;
  readonly signalId: string;
  readonly promptVersion: string;
  readonly latencyMs?: number;
  readonly reason?: string;
  readonly timestampUtcMs: number;
}
