import { z, type Clock } from '@liqora/contracts';
import { AI_EXPLANATION_RESPONSE_JSON_SCHEMA } from '../prompt-builder.js';
import { sanitizeAiErrorMessage } from '../redaction.js';
import type {
  AiFetchFn,
  AiNarrativeProvider,
  AiProviderRequest,
  AiProviderSuccess,
} from '../types.js';

export const DEFAULT_GEMINI_MODEL = 'gemini-2.5-flash' as const;
export const DEFAULT_GEMINI_BASE_URL = 'https://generativelanguage.googleapis.com' as const;

const GeminiResponseSchema = z.object({
  candidates: z
    .array(
      z.object({
        content: z
          .object({
            parts: z
              .array(
                z.object({
                  text: z.string().optional(),
                }),
              )
              .optional(),
          })
          .optional(),
      }),
    )
    .optional(),
  usageMetadata: z
    .object({
      promptTokenCount: z.number().int().nonnegative().optional(),
      candidatesTokenCount: z.number().int().nonnegative().optional(),
    })
    .optional(),
});

export interface GeminiProviderOptions {
  readonly apiKey?: string;
  readonly model?: string;
  readonly baseUrl?: string;
  readonly clock: Clock;
  readonly fetchFn?: AiFetchFn;
}

/**
 * Primary Gemini REST provider using Node 22 built-in `fetch` + `AbortController`
 * (`INTEGRATIONS.md §7`). Passes API key exclusively via `x-goog-api-key` header.
 */
export class GeminiProvider implements AiNarrativeProvider {
  readonly kind = 'gemini' as const;
  readonly model: string;

  readonly #apiKey: string;
  readonly #baseUrl: string;
  readonly #clock: Clock;
  readonly #fetchFn: AiFetchFn;

  constructor(options: GeminiProviderOptions) {
    this.#apiKey = (options.apiKey ?? '').trim();
    this.model = (options.model ?? DEFAULT_GEMINI_MODEL).trim() || DEFAULT_GEMINI_MODEL;
    const rawBase = (options.baseUrl ?? DEFAULT_GEMINI_BASE_URL).trim() || DEFAULT_GEMINI_BASE_URL;
    this.#baseUrl = rawBase.replace(/\/+$/, '');
    this.#clock = options.clock;
    this.#fetchFn = options.fetchFn ?? fetch;
  }

  isConfigured(): boolean {
    return this.#apiKey.length > 0;
  }

  async generateExplanation(request: AiProviderRequest): Promise<AiProviderSuccess> {
    if (!this.isConfigured()) {
      throw new Error('Gemini provider is not configured');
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
      controller.abort(new Error(`Gemini request timed out after ${request.timeoutMs}ms`));
    }, request.timeoutMs);

    const endpoint = `${this.#baseUrl}/v1beta/models/${encodeURIComponent(this.model)}:generateContent`;

    try {
      const response = await this.#fetchFn(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': this.#apiKey,
        },
        body: JSON.stringify({
          systemInstruction: {
            parts: [{ text: request.systemPrompt }],
          },
          contents: [
            {
              role: 'user',
              parts: [{ text: request.userPrompt }],
            },
          ],
          generationConfig: {
            temperature: 0.2,
            maxOutputTokens: request.maxOutputTokens ?? 1024,
            responseMimeType: 'application/json',
            ...(request.responseJsonSchema !== null
              ? {
                  responseJsonSchema:
                    request.responseJsonSchema ?? AI_EXPLANATION_RESPONSE_JSON_SCHEMA,
                }
              : {}),
          },
        }),
        signal: controller.signal,
      });

      if (!response.ok) {
        return { ok: false, message: `Gemini HTTP ${response.status}` };
      }

      const jsonPayload: unknown = await response.json();
      const parsed = GeminiResponseSchema.safeParse(jsonPayload);
      if (!parsed.success) {
        return { ok: false, message: 'Gemini response envelope failed schema validation' };
      }

      const rawText = parsed.data.candidates?.[0]?.content?.parts?.[0]?.text ?? '';
      if (rawText.trim().length === 0) {
        return { ok: false, message: 'Gemini returned empty candidate text' };
      }

      const latencyMs = Math.max(0, this.#clock.nowUtcMs() - startedAtUtcMs);
      const usage = parsed.data.usageMetadata;

      return {
        ok: true,
        value: {
          provider: 'gemini',
          model: this.model,
          rawText,
          latencyMs,
          ...(usage
            ? {
                tokenUsage: {
                  inputTokens: usage.promptTokenCount ?? null,
                  outputTokens: usage.candidatesTokenCount ?? null,
                },
              }
            : {}),
        },
      };
    } catch (error) {
      return { ok: false, message: sanitizeAiErrorMessage(error, [this.#apiKey]) };
    } finally {
      clearTimeout(timer);
    }
  }
}
