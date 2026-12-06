import "server-only";
import { AppError } from "@/lib/errors";
import type { LeadCategoryValue, LeadIntentValue, PriorityValue } from "@/lib/constants";
import type { ExtractedContacts } from "@/lib/ai/schema";

export type AIAnalysisResult = {
  summary: string;
  leadScore: number;
  category: LeadCategoryValue;
  intent: LeadIntentValue;
  priority: PriorityValue;
  scoreBreakdown: Record<string, number>;
  justification: string;
  factors: string[];
  recommendations: string[];
  risks: string[];
  missingInfo: string[];
  extractedContacts?: ExtractedContacts | null;
};

export type GenerateReplyResult = {
  draftReply: string;
};

export type AIProviderConfig = {
  baseUrl: string;
  apiKey: string;
  model: string;
  timeoutMs: number;
};

export type AIProviderSettings = {
  baseUrl?: string | null;
  apiKey?: string | null;
  model?: string | null;
};

function normalizeSetting(value: string | null | undefined): string {
  return typeof value === "string" ? value.trim() : "";
}

function missingAISettings(settings: AIProviderSettings): string[] {
  const missing: string[] = [];

  if (normalizeSetting(settings.baseUrl).length === 0) missing.push("AI_BASE_URL");
  if (normalizeSetting(settings.apiKey).length === 0) missing.push("AI_API_KEY");
  if (normalizeSetting(settings.model).length === 0) missing.push("AI_MODEL");

  return missing;
}

/**
 * Single source of truth for "is the AI provider configured".
 *
 * Whitespace-only values count as missing, so the public health endpoint and
 * the runtime provider can never disagree about an unusable configuration.
 */
export function isAIProviderConfigured(settings: AIProviderSettings): boolean {
  return missingAISettings(settings).length === 0;
}

export type AIProviderCallOptions = {
  /** Per-attempt timeout; defaults to the provider configuration. */
  timeoutMs?: number;
};

export interface AIProvider {
  readonly name: string;
  readonly model: string;

  analyze(
    input: {
      text: string;
      systemPrompt: string;
      maxOutputTokens: number;
    },
    options?: AIProviderCallOptions,
  ): Promise<{ result: AIAnalysisResult; tokensInput?: number; tokensOutput?: number }>;

  generateReply(
    input: {
      text: string;
      systemPrompt: string;
      maxOutputTokens: number;
    },
    options?: AIProviderCallOptions,
  ): Promise<{ result: GenerateReplyResult; tokensInput?: number; tokensOutput?: number }>;
}

export type AIProviderErrorKind = "invalid-response";

/**
 * `kind` marks failures that were produced by the provider but are unusable
 * (invalid or truncated JSON, empty content). They are retryable and surface
 * as `AI_INVALID_RESPONSE`, never as a generic provider/HTTP error.
 */
export class AIProviderError extends Error {
  readonly status?: number;
  readonly kind?: AIProviderErrorKind;
  /**
   * Milliseconds requested by the provider via Retry-After (0 when absent).
   * It is advisory input for the service backoff, never trusted beyond the
   * shared deadline, and it is not a provider response body.
   */
  readonly retryAfterMs?: number;

  constructor(
    message: string,
    options?: {
      status?: number;
      cause?: unknown;
      kind?: AIProviderErrorKind;
      retryAfterMs?: number;
    },
  ) {
    super(message, { cause: options?.cause });
    this.name = "AIProviderError";
    this.status = options?.status;
    this.kind = options?.kind;
    this.retryAfterMs = options?.retryAfterMs;
  }
}

/** Upper bound for an honoured Retry-After, so a broken header cannot stall a run. */
const MAX_RETRY_AFTER_MS = 120_000;

/**
 * Parses an HTTP Retry-After header into milliseconds.
 *
 * Supports both RFC 9110 forms: delta-seconds and an HTTP-date. Anything else
 * (empty, negative, garbage, absurdly large) is ignored instead of guessed, so
 * a hostile or broken header cannot stall the retry loop.
 */
export function parseRetryAfterMs(value: string | null, now: number = Date.now()): number {
  if (typeof value !== "string") {
    return 0;
  }

  const trimmed = value.trim();

  if (trimmed.length === 0) {
    return 0;
  }

  if (/^\d+$/.test(trimmed)) {
    return Math.min(Number(trimmed) * 1000, MAX_RETRY_AFTER_MS);
  }

  const at = Date.parse(trimmed);

  if (Number.isNaN(at)) {
    return 0;
  }

  return Math.min(Math.max(at - now, 0), MAX_RETRY_AFTER_MS);
}

/**
 * Mock mode is a development/testing facility only. It is explicitly disabled
 * in production, so a misconfigured deployment cannot silently work on fake AI.
 */
export function isMockAiEnabled(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return env.AI_PROVIDER === "mock" && env.ALLOW_MOCK_AI === "true" && env.NODE_ENV !== "production";
}

function parseJsonContent(content: string): unknown {
  const trimmed = content.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
  const candidate = fenced?.[1] ? fenced[1] : trimmed;

  try {
    return JSON.parse(candidate) as unknown;
  } catch (cause) {
    throw new AIProviderError("AI provider returned invalid JSON", {
      cause,
      kind: "invalid-response",
    });
  }
}

/**
 * Extracts contact data that is explicitly present in the text.
 *
 * Used by the mock provider so E2E tests exercise the same "contacts are only
 * shown when they exist in the source" behaviour as a real model. The service
 * re-checks every value against the source text before saving.
 */
function extractContactsFromText(text: string): ExtractedContacts | undefined {
  const email = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i.exec(text)?.[0] ?? null;

  const phone =
    text
      .match(/\+?\d[\d\s()\-]{8,}\d/g)
      ?.map((candidate) => candidate.trim())
      .find((candidate) => {
        const digits = candidate.replace(/\D/g, "");
        return digits.length >= 10 && digits.length <= 15;
      }) ?? null;

  if (!email && !phone) {
    return undefined;
  }

  return { name: null, company: null, email, phone };
}

export function buildAIProvider(config: AIProviderConfig, mock: boolean): AIProvider {
  if (mock) {
    if (process.env.NODE_ENV === "production") {
      throw new AppError("AI_NOT_CONFIGURED", "Mock AI provider is not allowed in production");
    }

    return new MockAIProvider();
  }

  const missing = missingAISettings(config);

  if (missing.length > 0) {
    throw new AppError(
      "AI_NOT_CONFIGURED",
      `AI provider configuration is incomplete: ${missing.join(", ")}`,
    );
  }

  return new OpenAICompatibleProvider({
    ...config,
    baseUrl: config.baseUrl.trim().replace(/\/+$/, ""),
    apiKey: config.apiKey.trim(),
    model: config.model.trim(),
  });
}

export class MockAIProvider implements AIProvider {
  readonly name = "mock";
  readonly model = "mock";

  async analyze(input: {
    text: string;
    systemPrompt: string;
    maxOutputTokens: number;
  }): Promise<{ result: AIAnalysisResult; tokensInput?: number; tokensOutput?: number }> {
    const textLength = input.text.length;

    return {
      result: {
        summary: `Мок-анализ текста длиной ${textLength} символов`,
        leadScore: 50,
        category: "business_automation",
        intent: "request",
        priority: "MEDIUM",
        scoreBreakdown: { relevance: 50, urgency: 50 },
        justification: "Моковый результат для разработки и тестирования",
        factors: ["Текст заявки получен", "Моковый провайдер"],
        recommendations: ["Связаться с клиентом", "Уточнить требования"],
        risks: ["Недостаточно данных для точной оценки"],
        missingInfo: ["Контактное лицо", "Бюджет"],
        extractedContacts: extractContactsFromText(input.text),
      },
      tokensInput: Math.ceil(input.text.length / 4),
      tokensOutput: 50,
    };
  }

  async generateReply(input: {
    text: string;
    systemPrompt: string;
    maxOutputTokens: number;
  }): Promise<{ result: GenerateReplyResult; tokensInput?: number; tokensOutput?: number }> {
    return {
      result: {
        draftReply: `Благодарим за заявку. Мы получили ваше сообщение длиной ${input.text.length} символов и свяжемся с вами в ближайшее время.`,
      },
      tokensInput: Math.ceil(input.text.length / 4),
      tokensOutput: 30,
    };
  }
}

/** Upper bound for any provider response body that is read into memory. */
export const MAX_AI_RESPONSE_BODY_BYTES = 256 * 1024;

type ChatCompletionChoice = {
  message?: { content?: unknown };
  text?: unknown;
  finish_reason?: unknown;
};

type ChatCompletionPayload = {
  choices?: ChatCompletionChoice[];
  usage?: { prompt_tokens?: number; completion_tokens?: number };
};

function createAbortError(): DOMException {
  return new DOMException("The operation was aborted", "AbortError");
}

/**
 * Races an operation against an abort signal.
 *
 * The provider timer must cover the body read too, and a stub/stream that does
 * not observe the signal would otherwise hang forever. The explicit race makes
 * the timeout deterministic for both `fetch` and body consumption.
 */
async function raceWithAbort<T>(operation: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    throw createAbortError();
  }

  let onAbort: (() => void) | undefined;
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => reject(createAbortError());
    signal.addEventListener("abort", onAbort, { once: true });
  });

  try {
    return await Promise.race([operation, aborted]);
  } finally {
    if (onAbort) {
      signal.removeEventListener("abort", onAbort);
    }
  }
}

async function readBoundedBody(res: Response, signal: AbortSignal): Promise<string> {
  const declaredLength = Number(res.headers.get("content-length"));

  if (Number.isFinite(declaredLength) && declaredLength > MAX_AI_RESPONSE_BODY_BYTES) {
    await res.body?.cancel().catch(() => undefined);
    throw new AIProviderError("AI provider response body too large");
  }

  const body = res.body;

  // A bodiless/stubbed Response has no stream to read incrementally. The
  // fallback still checks the cap before decoding.
  if (!body) {
    const buffer = await raceWithAbort(res.arrayBuffer(), signal);

    if (buffer.byteLength > MAX_AI_RESPONSE_BODY_BYTES) {
      throw new AIProviderError("AI provider response body too large");
    }

    return new TextDecoder().decode(buffer);
  }

  // Always read incrementally, even without Content-Length: allocating the
  // whole body first would defeat the memory cap. Stop and cancel the stream
  // as soon as the cumulative size exceeds the bound.
  const reader = body.getReader();
  const decoder = new TextDecoder();
  const parts: string[] = [];
  let totalBytes = 0;

  const cancelOnAbort = () => {
    void reader.cancel().catch(() => undefined);
  };
  signal.addEventListener("abort", cancelOnAbort, { once: true });

  try {
    for (;;) {
      const { done, value } = await raceWithAbort(reader.read(), signal);

      // The abort listener cancels the reader, so a pending read may resolve
      // as `done` in the same tick the abort rejection would have fired.
      // Re-check the signal so a timed-out body always surfaces as AbortError.
      if (signal.aborted) {
        throw createAbortError();
      }

      if (done) {
        break;
      }

      if (!value) {
        continue;
      }

      totalBytes += value.byteLength;

      if (totalBytes > MAX_AI_RESPONSE_BODY_BYTES) {
        await reader.cancel().catch(() => undefined);
        throw new AIProviderError("AI provider response body too large");
      }

      parts.push(decoder.decode(value, { stream: true }));
    }

    parts.push(decoder.decode());

    return parts.join("");
  } finally {
    signal.removeEventListener("abort", cancelOnAbort);

    try {
      reader.releaseLock();
    } catch {
      // An outstanding read request can keep the lock; it is already cancelled.
    }
  }
}

class OpenAICompatibleProvider implements AIProvider {
  readonly name = "openai-compatible";

  constructor(private readonly config: AIProviderConfig) {}

  get model(): string {
    return this.config.model;
  }

  /**
   * Performs one chat-completion request and consumes the whole response body
   * while the timeout is still armed: fetch headers alone must not disarm it.
   * Never puts the response body into an error message.
   */
  private async postChatCompletion(
    path: string,
    body: unknown,
    timeoutMs: number,
  ): Promise<ChatCompletionPayload> {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const res = await raceWithAbort(
        fetch(`${this.config.baseUrl}${path}`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${this.config.apiKey}`,
          },
          body: JSON.stringify(body),
          signal: controller.signal,
        }),
        controller.signal,
      );

      if (!res.ok) {
        // Consume the bounded error body so the connection is released, but
        // never include its content in the persisted/returned error.
        await readBoundedBody(res, controller.signal);

        throw new AIProviderError(`AI provider error: HTTP ${res.status}`, {
          status: res.status,
          retryAfterMs: parseRetryAfterMs(res.headers.get("retry-after")),
        });
      }

      const raw = await readBoundedBody(res, controller.signal);

      try {
        return JSON.parse(raw) as ChatCompletionPayload;
      } catch (cause) {
        throw new AIProviderError("AI provider returned invalid response body", {
          cause,
          kind: "invalid-response",
        });
      }
    } finally {
      clearTimeout(timeoutId);
    }
  }

  async analyze(
    input: {
      text: string;
      systemPrompt: string;
      maxOutputTokens: number;
    },
    options?: AIProviderCallOptions,
  ): Promise<{ result: AIAnalysisResult; tokensInput?: number; tokensOutput?: number }> {
    const data = await this.postChatCompletion(
      "/chat/completions",
      {
        model: this.config.model,
        messages: [
          { role: "system", content: input.systemPrompt },
          // The service has already wrapped the user text with markers:
          // wrapping again here would duplicate the marker pair.
          { role: "user", content: input.text },
        ],
        temperature: 0.2,
        max_tokens: input.maxOutputTokens,
        response_format: { type: "json_object" },
      },
      options?.timeoutMs ?? this.config.timeoutMs,
    );

    const choice = data.choices?.[0];

    if (choice?.finish_reason === "length") {
      throw new AIProviderError("AI provider response truncated", {
        kind: "invalid-response",
      });
    }

    const content =
      typeof choice?.message?.content === "string"
        ? choice.message.content
        : typeof choice?.text === "string"
          ? choice.text
          : "";

    if (!content) {
      throw new AIProviderError("AI provider returned empty response", {
        kind: "invalid-response",
      });
    }

    const parsed = parseJsonContent(content);

    return {
      result: parsed as AIAnalysisResult,
      tokensInput: data.usage?.prompt_tokens,
      tokensOutput: data.usage?.completion_tokens,
    };
  }

  async generateReply(
    input: {
      text: string;
      systemPrompt: string;
      maxOutputTokens: number;
    },
    options?: AIProviderCallOptions,
  ): Promise<{ result: GenerateReplyResult; tokensInput?: number; tokensOutput?: number }> {
    const data = await this.postChatCompletion(
      "/chat/completions",
      {
        model: this.config.model,
        messages: [
          { role: "system", content: input.systemPrompt },
          { role: "user", content: input.text },
        ],
        temperature: 0.3,
        max_tokens: input.maxOutputTokens,
        response_format: { type: "json_object" },
      },
      options?.timeoutMs ?? this.config.timeoutMs,
    );

    const choice = data.choices?.[0];

    if (choice?.finish_reason === "length") {
      throw new AIProviderError("AI provider response truncated", {
        kind: "invalid-response",
      });
    }

    const content =
      typeof choice?.message?.content === "string"
        ? choice.message.content
        : typeof choice?.text === "string"
          ? choice.text
          : "";

    if (!content) {
      throw new AIProviderError("AI provider returned empty response", {
        kind: "invalid-response",
      });
    }

    const parsed = parseJsonContent(content);
    const draftReply =
      typeof parsed === "object" && parsed !== null && "draftReply" in parsed
        ? (parsed as { draftReply?: unknown }).draftReply
        : undefined;

    if (typeof draftReply !== "string" || draftReply.trim().length === 0) {
      throw new AIProviderError("AI provider returned invalid reply JSON", {
        kind: "invalid-response",
      });
    }

    return {
      result: { draftReply },
      tokensInput: data.usage?.prompt_tokens,
      tokensOutput: data.usage?.completion_tokens,
    };
  }
}
