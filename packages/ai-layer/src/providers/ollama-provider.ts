import { z, type Clock } from '@liqora/contracts';
import { AI_EXPLANATION_RESPONSE_JSON_SCHEMA } from '../prompt-builder.js';
import { sanitizeAiErrorMessage } from '../redaction.js';
import type {
  AiFetchFn,
  AiNarrativeProvider,
  AiProviderRequest,
  AiProviderSuccess,
} from '../types.js';

export const DEFAULT_OLLAMA_BASE_URL = 'http://127.0.0.1:11434' as const;
export const DEFAULT_OLLAMA_MODEL = 'qwen2.5:7b' as const;

const OllamaChatResponseSchema = z.object({
  model: z.string().optional(),
  message: z
    .object({
      content: z.string().optional(),
    })
    .optional(),
  prompt_eval_count: z.number().int().nonnegative().optional(),
  eval_count: z.number().int().nonnegative().optional(),
});

function isLoopbackHostname(hostname: string): boolean {
  const normalized = hostname.trim().toLowerCase();
  return (
    normalized === '127.0.0.1' ||
    normalized === 'localhost' ||
    normalized === '::1' ||
    normalized === '[::1]'
  );
}

export interface OllamaProviderOptions {
  readonly baseUrl?: string;
  readonly model?: string;
  readonly allowNonLoopback?: boolean;
  readonly clock: Clock;
  readonly fetchFn?: AiFetchFn;
}

/**
 * Local offline Ollama fallback provider (`INTEGRATIONS.md §7`, `SETUP.md §8`).
 * Restricted to loopback hosts (`127.0.0.1` / `localhost` / `::1`) by default.
 */
export class OllamaProvider implements AiNarrativeProvider {
  readonly kind = 'ollama' as const;
  readonly model: string;

  readonly #baseUrl: string;
  readonly #configured: boolean;
  readonly #clock: Clock;
  readonly #fetchFn: AiFetchFn;

  constructor(options: OllamaProviderOptions) {
    this.model = (options.model ?? DEFAULT_OLLAMA_MODEL).trim() || DEFAULT_OLLAMA_MODEL;
    this.#clock = options.clock;
    this.#fetchFn = options.fetchFn ?? fetch;

    const rawBase = (options.baseUrl ?? '').trim();
    if (rawBase.length === 0) {
      this.#baseUrl = '';
      this.#configured = false;
      return;
    }

    let parsedUrl: URL;
    try {
      parsedUrl = new URL(rawBase);
    } catch {
      this.#baseUrl = '';
      this.#configured = false;
      return;
    }

    if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
      this.#baseUrl = '';
      this.#configured = false;
      return;
    }

    if (!options.allowNonLoopback && !isLoopbackHostname(parsedUrl.hostname)) {
      throw new Error(
        `Ollama baseUrl must target loopback host (received ${parsedUrl.hostname}) unless allowNonLoopback is enabled.`,
      );
    }

    this.#baseUrl = rawBase.replace(/\/+$/, '');
    this.#configured = this.model.length > 0;
  }

  isConfigured(): boolean {
    return this.#configured;
  }

  async generateExplanation(request: AiProviderRequest): Promise<AiProviderSuccess> {
    if (!this.isConfigured()) {
      throw new Error('Ollama provider is not configured');
    }

    const result = await this.#executeRequest(request);
    if (!result.ok) {
      throw new Error(result.message);
    }
    return result.value;
  }

  async #executeRequest(
    request: AiProviderRequest,
  ): Promise<{ ok: true; value: AiProviderSuccess } | { ok: false; message: string }> {
    const startedAtUtcMs = this.#clock.nowUtcMs();
    const controller = new AbortController();
    const timer = setTimeout(() => {
      controller.abort(new Error(`Ollama request timed out after ${request.timeoutMs}ms`));
    }, request.timeoutMs);

    const endpoint = `${this.#baseUrl}/api/chat`;

    try {
      const response = await this.#fetchFn(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model: this.model,
          stream: false,
          format:
            request.responseJsonSchema === null
              ? 'json'
              : (request.responseJsonSchema ?? AI_EXPLANATION_RESPONSE_JSON_SCHEMA),
          options: {
            temperature: 0.2,
            num_predict: request.maxOutputTokens ?? 1024,
          },
          messages: [
            { role: 'system', content: request.systemPrompt },
            { role: 'user', content: request.userPrompt },
          ],
        }),
        signal: controller.signal,
      });

      if (!response.ok) {
        return { ok: false, message: `Ollama HTTP ${response.status}` };
      }

      const jsonPayload: unknown = await response.json();
      const parsed = OllamaChatResponseSchema.safeParse(jsonPayload);
      if (!parsed.success) {
        return { ok: false, message: 'Ollama response envelope failed schema validation' };
      }

      const rawText = parsed.data.message?.content ?? '';
      if (rawText.trim().length === 0) {
        return { ok: false, message: 'Ollama returned empty message content' };
      }

      const latencyMs = Math.max(0, this.#clock.nowUtcMs() - startedAtUtcMs);
      const hasUsage =
        parsed.data.prompt_eval_count !== undefined || parsed.data.eval_count !== undefined;

      return {
        ok: true,
        value: {
          provider: 'ollama',
          model: this.model,
          rawText,
          latencyMs,
          ...(hasUsage
            ? {
                tokenUsage: {
                  inputTokens: parsed.data.prompt_eval_count ?? null,
                  outputTokens: parsed.data.eval_count ?? null,
                },
              }
            : {}),
        },
      };
    } catch (error) {
      return { ok: false, message: sanitizeAiErrorMessage(error) };
    } finally {
      clearTimeout(timer);
    }
  }
}
