import "server-only";
import { Prisma } from "@prisma/client";
import { ZodError } from "zod";
import { prisma } from "@/lib/database/prisma";
import type { SessionUser } from "@/lib/auth/session";
import { AppError } from "@/lib/errors";
import { AIProviderError, type AIAnalysisResult, type AIProvider } from "@/lib/ai/provider";
import { DEFAULT_AI_TIMEOUT_MS } from "@/lib/ai/timeout";
import {
  AIRetentionConfigError,
  computeRetentionCutoffs,
  parseRetentionConfig,
} from "@/lib/ai/retention";
import { filterExtractedContacts } from "@/lib/ai/contacts";
import {
  AIAnalysisResponseSchema,
  type AIAnalysisResponse,
  GenerateReplyResponseSchema,
  type GenerateReplyResponse,
  MAX_LEAD_SCORE,
  MIN_LEAD_SCORE,
} from "@/lib/ai/schema";
import {
  computePromptHash,
  buildSystemPrompt,
  buildReplySystemPrompt,
  wrapUserInput,
} from "@/lib/ai/prompt";

const MAX_ANALYZE_TEXT_LENGTH = 20000;
const MAX_REPLY_TEXT_LENGTH = 20000;
const MAX_OUTPUT_TOKENS = 4000;
const RETRY_COUNT = 1;

/**
 * Minimum budget required to start another provider attempt. Attempts below
 * this threshold would almost certainly be aborted anyway, and skipping them
 * keeps the total deadline meaningful (D-010: skipping does not create a
 * FAILED history row because no provider attempt happened).
 */
const MIN_ATTEMPT_BUDGET_MS = 1000;

const RETRY_BASE_DELAY_MS = 500;
const MAX_RETRY_DELAY_MS = 30_000;

/**
 * Relative width of the randomised backoff window.
 *
 * A retry storm from many workspaces hitting the same rate-limited provider
 * would otherwise line up on identical delays. 40% is wide enough to spread
 * clients apart while still keeping the order of magnitude predictable.
 */
const BACKOFF_JITTER_RATIO = 0.4;

/**
 * Normalises the retry attempt index: negatives become 0, NaN becomes 0 and
 * a non-finite positive value saturates the exponent so the caller ends up at
 * the hard cap instead of Infinity. Fractional values are floored.
 */
function normalizeAttempt(attempt: number): number {
  if (typeof attempt !== "number" || Number.isNaN(attempt)) {
    return 0;
  }

  if (attempt <= 0) {
    return 0;
  }

  if (!Number.isFinite(attempt)) {
    return Number.POSITIVE_INFINITY;
  }

  return Math.floor(attempt);
}

/**
 * Applies symmetric jitter to an exponential delay.
 *
 * The factor spans [1 - ratio/2, 1 + ratio/2], so `random() = 0` yields 0.8x,
 * `random() = 0.5` yields exactly 1x (deterministic for tests) and
 * `random() = 1` yields 1.2x of the nominal delay.
 */
function applyJitter(delayMs: number, ratio: number, random: () => number): number {
  const sample = random();
  const normalized = Number.isFinite(sample) ? Math.min(Math.max(sample, 0), 1) : 0.5;
  const factor = 1 - ratio / 2 + normalized * ratio;
  return delayMs * factor;
}

/**
 * Delay before the next provider attempt.
 *
 * Two branches with deliberately different behaviour:
 *
 * 1. Retry-After present (> 0, finite). The provider told us when it is ready
 *    to serve us again, so the delay is honoured verbatim and NOT jittered:
 *    shortening it would hammer a throttled provider and lengthening it would
 *    waste budget we do not own. Only the hard cap applies.
 *
 * 2. No Retry-After. The delay grows exponentially as `base * 2^attempt` and
 *    is then jittered by BACKOFF_JITTER_RATIO:
 *        delay = exponential * (1 - ratio/2 + random() * ratio)
 *    so concurrent clients do not retry in lockstep. `random` is injectable
 *    (defaults to Math.random) to keep this helper pure and deterministic in
 *    unit tests without mocking globals.
 *
 * In both branches MAX_RETRY_DELAY_MS is applied AFTER the jitter, so the cap
 * can never be exceeded. The caller still clamps the result to the shared
 * deadline budget, so this helper knows nothing about budgets and stays pure.
 */
export function computeBackoffMs(input: {
  attempt: number;
  retryAfterMs?: number | null;
  baseDelayMs?: number;
  random?: () => number;
}): number {
  const base = input.baseDelayMs ?? RETRY_BASE_DELAY_MS;
  const attempt = normalizeAttempt(input.attempt);
  const random = input.random ?? Math.random;

  const requested =
    typeof input.retryAfterMs === "number" && Number.isFinite(input.retryAfterMs) && input.retryAfterMs > 0
      ? input.retryAfterMs
      : 0;

  if (requested > 0) {
    // Provider-supplied deadline: respected as-is, never jittered.
    return Math.min(requested, MAX_RETRY_DELAY_MS);
  }

  const exponential = base * 2 ** attempt;
  const jittered = applyJitter(exponential, BACKOFF_JITTER_RATIO, random);

  return Math.min(jittered, MAX_RETRY_DELAY_MS);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));
}

export type AnalyzeInput = {
  text: string;
  leadId: string;
};

export type ApplyAnalysisInput = {
  summary?: string | null;
  leadScore?: number | null;
  category?: string | null;
  intent?: string | null;
  customerType?: string | null;
  priority?: string | null;
  scoreBreakdown?: Record<string, number> | null;
};

const LEAD_CATEGORIES = [
  "business_automation",
  "crm_integration",
  "ai_bot",
  "document_flow",
  "web_app",
  "other",
] as const;

const LEAD_INTENTS = ["request", "question", "complaint", "info", "other"] as const;

const CUSTOMER_TYPES = ["b2b", "b2c", "b2g", "unknown"] as const;

const PRIORITIES = ["LOW", "MEDIUM", "HIGH", "URGENT"] as const;

export type GenerateReplyInput = {
  text: string;
  leadId: string;
};

export type AIHistoryItem = {
  id: string;
  leadId: string;
  provider: string;
  model: string;
  status: string;
  promptHash: string;
  tokensInput: number | null;
  tokensOutput: number | null;
  durationMs: number | null;
  errorMessage: string | null;
  createdAt: Date;
};

export type AIRetentionResult = {
  /** Сколько строк потеряло resultJson (N1). */
  scrubbed: number;
  /** Сколько строк удалено безвозвратно (N2). */
  deleted: number;
  /** true — работали в режиме счёта, ничего не меняли. */
  dryRun: boolean;
};

export type AIHistoryResult = {
  items: AIHistoryItem[];
  pagination: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
};

export class AIService {
  constructor(
    private readonly provider?: AIProvider,
    private readonly retryCount: number = RETRY_COUNT,
    private readonly timeoutMs: number = DEFAULT_AI_TIMEOUT_MS,
  ) {}

  async analyze(
    input: AnalyzeInput,
    user: SessionUser,
  ): Promise<{
    analysis: AIAnalysisResult;
    rawResponse: AIAnalysisResponse;
    tokensInput: number | null;
    tokensOutput: number | null;
    durationMs: number;
    provider: string;
    model: string;
  }> {
    if (!input.text || input.text.trim().length === 0) {
      throw new AppError("VALIDATION_ERROR", "Текст для анализа обязателен");
    }

    if (input.text.length > MAX_ANALYZE_TEXT_LENGTH) {
      throw new AppError("VALIDATION_ERROR", "Текст слишком длинный");
    }

    if (input.leadId) {
      const lead = await prisma.lead.findFirst({
        where: { id: input.leadId, workspaceId: user.workspaceId },
        select: { id: true },
      });

      if (!lead) {
        throw new AppError("NOT_FOUND", "Заявка не найдена");
      }
    }

    const systemPrompt = buildSystemPrompt();
    const wrapped = wrapUserInput(input.text);
    const fullPrompt = `${systemPrompt}\n${wrapped}`;
    const promptHash = computePromptHash(fullPrompt);
    const provider = this.requireProvider();

    let lastError: unknown = null;
    const totalDeadlineMs = Date.now() + this.timeoutMs * (this.retryCount + 1);

    for (let attempt = 0; attempt <= this.retryCount; attempt++) {
      const remainingMs = totalDeadlineMs - Date.now();

      if (remainingMs <= MIN_ATTEMPT_BUDGET_MS) {
        throw new AppError("AI_TIMEOUT", "Превышен таймаут запроса к AI-провайдеру");
      }

      const attemptTimeoutMs = Math.min(this.timeoutMs, remainingMs);
      const start = Date.now();

      let providerResult: Awaited<ReturnType<AIProvider["analyze"]>>;

      try {
        providerResult = await provider.analyze(
          {
            text: wrapped,
            systemPrompt,
            maxOutputTokens: MAX_OUTPUT_TOKENS,
          },
          { timeoutMs: attemptTimeoutMs },
        );
      } catch (error) {
        const durationMs = Date.now() - start;

        // D-010: every actual provider attempt gets a history row, including a
        // provider that throws AppError. classifyError() stores a stable,
        // non-sensitive code (AI_TIMEOUT / PROVIDER_NETWORK / PROVIDER_HTTP_<n>
        // / AI_INVALID_RESPONSE / PROVIDER_ERROR) that describes the real
        // failure, never the provider message or response body.
        // Persisting first must not mask the original error; the failure write
        // is best-effort and the rethrow below stays intact.
        await this.recordFailedAttempt({
          user,
          leadId: input.leadId,
          provider: provider.name,
          model: this.getModel(),
          promptHash,
          durationMs,
          errorCode: this.classifyError(error),
        });

        if (error instanceof AppError) {
          throw error;
        }

        // A per-attempt timeout keeps its own retry rule instead of going
        // through isRetryableProviderError(): one retry is still allowed while
        // the shared deadline has budget left (a slow provider may answer
        // faster on the second attempt), and the loop guard above skips any
        // attempt that would start with too little budget. The row is already
        // persisted as AI_TIMEOUT, so the earlier code is never rewritten.
        if (error instanceof DOMException && error.name === "AbortError") {
          lastError = error;
          if (attempt < this.retryCount) {
            continue;
          }
          throw new AppError("AI_TIMEOUT", "Превышен таймаут запроса к AI-провайдеру", {
            details: { durationMs },
          });
        }

        lastError = error;

        if (attempt < this.retryCount && this.isRetryableProviderError(error)) {
          await this.waitBeforeRetry({
            attempt,
            error,
            remainingMs: totalDeadlineMs - Date.now(),
          });
          continue;
        }

        if (error instanceof AIProviderError && error.kind === "invalid-response") {
          throw new AppError("AI_INVALID_RESPONSE", "Некорректный ответ от AI-провайдера", {
            details: { cause: this.classifyError(error) },
          });
        }

        throw new AppError("AI_PROVIDER_ERROR", "Ошибка AI-провайдера", {
          details: { cause: this.classifyError(error) },
        });
      }

      const durationMs = Date.now() - start;

      let parsed: AIAnalysisResponse;
      try {
        parsed = AIAnalysisResponseSchema.parse(providerResult.result);
      } catch (cause) {
        await this.recordFailedAttempt({
          user,
          leadId: input.leadId,
          provider: provider.name,
          model: this.getModel(),
          promptHash,
          durationMs,
          errorCode: this.classifyError(cause),
        });
        if (attempt < this.retryCount) {
          lastError = cause;
          continue;
        }
        throw new AppError("AI_INVALID_RESPONSE", "Некорректный ответ от AI-провайдера", {
          details: { cause: this.classifyError(cause) },
        });
      }

      // Hallucinated contact data must never reach the interface or storage:
      // keep only values that are really mentioned in the source text.
      const analysis: AIAnalysisResult = {
        ...parsed,
        extractedContacts: filterExtractedContacts(input.text, parsed.extractedContacts),
      };

      // Success persistence is deliberately outside every failure/retry handler:
      // a successfully answered attempt must never become a FAILED row (D-010),
      // and a storage failure must not trigger another external provider call.
      await this.saveAnalysis({
        user,
        leadId: input.leadId,
        provider: provider.name,
        model: this.getModel(),
        status: "SUCCESS",
        resultJson: analysis,
        promptHash,
        tokensInput: providerResult.tokensInput ?? null,
        tokensOutput: providerResult.tokensOutput ?? null,
        durationMs,
        errorMessage: null,
      });

      return {
        analysis,
        rawResponse: parsed,
        tokensInput: providerResult.tokensInput ?? null,
        tokensOutput: providerResult.tokensOutput ?? null,
        durationMs,
        provider: provider.name,
        model: this.getModel(),
      };
    }

    throw new AppError("AI_PROVIDER_ERROR", "Ошибка AI-провайдера", {
      details: { cause: this.classifyError(lastError) },
    });
  }

  async generateReply(
    input: GenerateReplyInput,
    user: SessionUser,
  ): Promise<{
    draftReply: string;
    tokensInput: number | null;
    tokensOutput: number | null;
    durationMs: number;
    provider: string;
    model: string;
  }> {
    if (!input.text || input.text.trim().length === 0) {
      throw new AppError("VALIDATION_ERROR", "Текст для генерации ответа обязателен");
    }

    if (input.text.length > MAX_REPLY_TEXT_LENGTH) {
      throw new AppError("VALIDATION_ERROR", "Текст слишком длинный");
    }

    if (input.leadId) {
      const lead = await prisma.lead.findFirst({
        where: { id: input.leadId, workspaceId: user.workspaceId },
        select: { id: true },
      });

      if (!lead) {
        throw new AppError("NOT_FOUND", "Заявка не найдена");
      }
    }

    const systemPrompt = buildReplySystemPrompt();
    const wrapped = wrapUserInput(input.text);
    const fullPrompt = `${systemPrompt}\n${wrapped}`;
    const promptHash = computePromptHash(fullPrompt);
    const provider = this.requireProvider();

    let lastError: unknown = null;
    const totalDeadlineMs = Date.now() + this.timeoutMs * (this.retryCount + 1);

    for (let attempt = 0; attempt <= this.retryCount; attempt++) {
      const remainingMs = totalDeadlineMs - Date.now();

      if (remainingMs <= MIN_ATTEMPT_BUDGET_MS) {
        throw new AppError("AI_TIMEOUT", "Превышен таймаут запроса к AI-провайдеру");
      }

      const attemptTimeoutMs = Math.min(this.timeoutMs, remainingMs);
      const start = Date.now();

      let providerResult: Awaited<ReturnType<AIProvider["generateReply"]>>;

      try {
        providerResult = await provider.generateReply(
          {
            text: wrapped,
            systemPrompt,
            maxOutputTokens: MAX_OUTPUT_TOKENS,
          },
          { timeoutMs: attemptTimeoutMs },
        );
      } catch (error) {
        const durationMs = Date.now() - start;

        // D-010: every actual provider attempt gets a history row, including a
        // provider that throws AppError. classifyError() stores a stable,
        // non-sensitive code (AI_TIMEOUT / PROVIDER_NETWORK / PROVIDER_HTTP_<n>
        // / AI_INVALID_RESPONSE / PROVIDER_ERROR) that describes the real
        // failure, never the provider message or response body.
        // Persisting first must not mask the original error; the failure write
        // is best-effort and the rethrow below stays intact.
        await this.recordFailedAttempt({
          user,
          leadId: input.leadId,
          provider: provider.name,
          model: this.getModel(),
          promptHash,
          durationMs,
          errorCode: this.classifyError(error),
        });

        if (error instanceof AppError) {
          throw error;
        }

        // Same deliberate timeout rule as analyze(): one retry while the shared
        // deadline has budget left, and the attempt row is already AI_TIMEOUT.
        if (error instanceof DOMException && error.name === "AbortError") {
          lastError = error;
          if (attempt < this.retryCount) {
            continue;
          }
          throw new AppError("AI_TIMEOUT", "Превышен таймаут запроса к AI-провайдеру", {
            details: { durationMs },
          });
        }

        lastError = error;

        if (attempt < this.retryCount && this.isRetryableProviderError(error)) {
          await this.waitBeforeRetry({
            attempt,
            error,
            remainingMs: totalDeadlineMs - Date.now(),
          });
          continue;
        }

        if (error instanceof AIProviderError && error.kind === "invalid-response") {
          throw new AppError("AI_INVALID_RESPONSE", "Некорректный ответ от AI-провайдера", {
            details: { cause: this.classifyError(error) },
          });
        }

        throw new AppError("AI_PROVIDER_ERROR", "Ошибка AI-провайдера", {
          details: { cause: this.classifyError(error) },
        });
      }

      const durationMs = Date.now() - start;

      let parsed: GenerateReplyResponse;
      try {
        parsed = GenerateReplyResponseSchema.parse(providerResult.result);
      } catch (cause) {
        await this.recordFailedAttempt({
          user,
          leadId: input.leadId,
          provider: provider.name,
          model: this.getModel(),
          promptHash,
          durationMs,
          errorCode: this.classifyError(cause),
        });
        if (attempt < this.retryCount) {
          lastError = cause;
          continue;
        }
        throw new AppError("AI_INVALID_RESPONSE", "Некорректный ответ от AI-провайдера", {
          details: { cause: this.classifyError(cause) },
        });
      }

      // Success persistence is deliberately outside every failure/retry handler:
      // a successfully answered attempt must never become a FAILED row (D-010),
      // and a storage failure must not trigger another external provider call.
      await this.saveAnalysis({
        user,
        leadId: input.leadId,
        provider: provider.name,
        model: this.getModel(),
        status: "SUCCESS",
        resultJson: parsed,
        promptHash,
        tokensInput: providerResult.tokensInput ?? null,
        tokensOutput: providerResult.tokensOutput ?? null,
        durationMs,
        errorMessage: null,
      });

      return {
        draftReply: parsed.draftReply,
        tokensInput: providerResult.tokensInput ?? null,
        tokensOutput: providerResult.tokensOutput ?? null,
        durationMs,
        provider: provider.name,
        model: this.getModel(),
      };
    }

    throw new AppError("AI_PROVIDER_ERROR", "Ошибка AI-провайдера", {
      details: { cause: this.classifyError(lastError) },
    });
  }

  async applyAnalysis(
    leadId: string,
    input: ApplyAnalysisInput,
    user: SessionUser,
  ): Promise<{
    lead: {
      id: string;
      title: string;
      status: string;
      priority: string;
      summary: string | null;
      leadScore: number | null;
      category: string | null;
      intent: string | null;
      customerType: string | null;
      updatedAt: Date;
    };
  }> {
    const lead = await prisma.lead.findFirst({
      where: { id: leadId, workspaceId: user.workspaceId },
    });

    if (!lead) {
      throw new AppError("NOT_FOUND", "Заявка не найдена");
    }

    const priority =
      input.priority !== undefined && input.priority !== null
        ? (PRIORITIES as readonly string[]).includes(input.priority)
          ? input.priority
          : lead.priority
        : lead.priority;

    const category =
      input.category !== undefined && input.category !== null
        ? (LEAD_CATEGORIES as readonly string[]).includes(input.category)
          ? (input.category as NonNullable<typeof lead.category>)
          : lead.category
        : lead.category;

    const intent =
      input.intent !== undefined && input.intent !== null
        ? (LEAD_INTENTS as readonly string[]).includes(input.intent)
          ? (input.intent as NonNullable<typeof lead.intent>)
          : lead.intent
        : lead.intent;

    const customerType =
      input.customerType !== undefined && input.customerType !== null
        ? (CUSTOMER_TYPES as readonly string[]).includes(input.customerType)
          ? (input.customerType as NonNullable<typeof lead.customerType>)
          : lead.customerType
        : lead.customerType;

    const leadScore =
      input.leadScore !== undefined && input.leadScore !== null
        ? typeof input.leadScore === "number" &&
          input.leadScore >= MIN_LEAD_SCORE &&
          input.leadScore <= MAX_LEAD_SCORE
          ? input.leadScore
          : lead.leadScore
        : lead.leadScore;

    const summary = input.summary !== undefined ? (input.summary ?? null) : lead.summary;

    const updated = await prisma.$transaction(async (tx) => {
      const leadUpdated = await tx.lead.update({
        where: { id: leadId },
        data: {
          summary,
          leadScore,
          category,
          intent,
          customerType,
          priority: priority as NonNullable<typeof lead.priority>,
          updatedById: user.id,
          ...(input.scoreBreakdown !== undefined
            ? {
                scoreBreakdown:
                  input.scoreBreakdown === null
                    ? Prisma.DbNull
                    : (input.scoreBreakdown as Prisma.InputJsonValue),
              }
            : {}),
        },
      });

      await tx.activityLog.create({
        data: {
          workspaceId: user.workspaceId,
          entityType: "lead",
          entityId: leadId,
          action: "lead.ai.applied",
          actorId: user.id,
          metadata: {
            summary: input.summary !== undefined,
            leadScore: input.leadScore !== undefined,
            category: input.category !== undefined,
            intent: input.intent !== undefined,
            customerType: input.customerType !== undefined,
            priority: input.priority !== undefined,
            scoreBreakdown: input.scoreBreakdown !== undefined,
          },
        },
      });

      return leadUpdated;
    });

    // If the notification has not left the outbox yet, enrich its payload with
    // the applied AI result. A SENT/DELIVERED event is intentionally immutable.
    await this.refreshPendingLeadEvent(user, leadId, updated);

    return {
      lead: {
        id: updated.id,
        title: updated.title,
        status: updated.status,
        priority: updated.priority,
        summary: updated.summary,
        leadScore: updated.leadScore,
        category: updated.category,
        intent: updated.intent,
        customerType: updated.customerType,
        updatedAt: updated.updatedAt,
      },
    };
  }

  private async refreshPendingLeadEvent(
    user: SessionUser,
    leadId: string,
    lead: {
      priority: string;
      category: string | null;
    },
  ): Promise<void> {
    try {
      const event = await prisma.automationEvent.findFirst({
        where: {
          workspaceId: user.workspaceId,
          entityId: leadId,
          eventType: "lead.created",
          status: { in: ["PENDING", "RETRYING"] },
          lockedAt: null,
        },
        select: { id: true, payload: true },
      });

      if (!event) {
        return;
      }

      const currentPayload =
        event.payload && typeof event.payload === "object" && !Array.isArray(event.payload)
          ? (event.payload as Prisma.JsonObject)
          : {};

      const currentLead = currentPayload.lead;

      // Legacy flat payloads are left untouched: the dispatcher quarantines them.
      if (!currentLead || typeof currentLead !== "object" || Array.isArray(currentLead)) {
        return;
      }

      const nextLead: Prisma.JsonObject = {
        ...(currentLead as Prisma.JsonObject),
        priority: lead.priority,
      };

      // The payload contract has no nullable category; keep the existing value
      // instead of writing null.
      if (lead.category !== null) {
        nextLead.category = lead.category;
      }

      await prisma.automationEvent.updateMany({
        where: {
          id: event.id,
          workspaceId: user.workspaceId,
          status: { in: ["PENDING", "RETRYING"] },
          lockedAt: null,
        },
        data: {
          payload: {
            ...currentPayload,
            lead: nextLead,
          } as unknown as Prisma.InputJsonValue,
        },
      });
    } catch (error) {
      // Enrichment is best-effort; the applied analysis must not fail because of it.
      console.error("Failed to refresh pending automation event payload", {
        leadId,
        name: error instanceof Error ? error.name : "UnknownError",
      });
    }
  }

  /**
   * Retention AI-истории (D-012): SUCCESS старше N1 теряет resultJson, любые
   * строки старше N2 удаляются. Сроки читаются из ENV через
   * parseRetentionConfig() — некорректная конфигурация валит запуск, а не
   * маскируется дефолтами (fail-closed).
   *
   * Порядок внутри транзакции: сначала delete, затем scrub. Удаляемое всё
   * равно уйдёт, поэтому update для него — лишняя запись.
   *
   * dryRun только считает строки и ничего не меняет — это прогон для
   * оператора перед реальной чисткой.
   */
  async purgeAiHistory(params: {
    now?: Date;
    dryRun?: boolean;
  } = {}): Promise<AIRetentionResult> {
    const dryRun = params.dryRun === true;
    const now = params.now ?? new Date();

    let config;
    try {
      config = parseRetentionConfig(process.env);
    } catch (error) {
      if (error instanceof AIRetentionConfigError) {
        throw new AppError("AI_RETENTION_CONFIG_INVALID", error.message);
      }
      throw error;
    }

    const { scrubBefore, deleteBefore } = computeRetentionCutoffs(config, now);

    const deleteWhere: Prisma.AIAnalysisWhereInput = {
      createdAt: { lt: deleteBefore },
    };
    const scrubWhere: Prisma.AIAnalysisWhereInput = {
      status: "SUCCESS",
      createdAt: { gte: deleteBefore, lt: scrubBefore },
    };

    if (dryRun) {
      const [deleted, scrubbed] = await Promise.all([
        prisma.aIAnalysis.count({ where: deleteWhere }),
        prisma.aIAnalysis.count({ where: scrubWhere }),
      ]);

      return { scrubbed, deleted, dryRun };
    }

    const [deleteResult, scrubResult] = await prisma.$transaction([
      prisma.aIAnalysis.deleteMany({ where: deleteWhere }),
      prisma.aIAnalysis.updateMany({
        where: scrubWhere,
        data: { resultJson: Prisma.DbNull },
      }),
    ]);

    return {
      scrubbed: scrubResult.count,
      deleted: deleteResult.count,
      dryRun,
    };
  }

  async getHistory(
    user: SessionUser,
    query: { page?: number; limit?: number; leadId?: string | null },
  ): Promise<AIHistoryResult> {
    const page = Math.max(1, query.page ?? 1);
    const limit = Math.min(100, Math.max(1, query.limit ?? 20));
    const skip = (page - 1) * limit;

    const where: Prisma.AIAnalysisWhereInput = {
      lead: {
        workspaceId: user.workspaceId,
        ...(query.leadId ? { id: query.leadId } : {}),
      },
    };

    const [itemsRaw, total] = await Promise.all([
      prisma.aIAnalysis.findMany({
        where,
        select: {
          id: true,
          leadId: true,
          provider: true,
          model: true,
          status: true,
          promptHash: true,
          tokensInput: true,
          tokensOutput: true,
          durationMs: true,
          errorMessage: true,
          createdAt: true,
        },
        orderBy: { createdAt: "desc" },
        skip,
        take: limit,
      }),
      prisma.aIAnalysis.count({ where }),
    ]);

    const items: AIHistoryItem[] = itemsRaw.map(
      (row: {
        id: string;
        leadId: string;
        provider: string;
        model: string;
        status: string;
        promptHash: string;
        tokensInput: number | null;
        tokensOutput: number | null;
        durationMs: number | null;
        errorMessage: string | null;
        createdAt: Date;
      }) => ({
        id: row.id,
        leadId: row.leadId,
        provider: row.provider,
        model: row.model,
        status: row.status,
        promptHash: row.promptHash,
        tokensInput: row.tokensInput,
        tokensOutput: row.tokensOutput,
        durationMs: row.durationMs,
        errorMessage: row.errorMessage,
        createdAt: row.createdAt,
      }),
    );

    return {
      items,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit),
      },
    };
  }

  private requireProvider(): AIProvider {
    if (!this.provider) {
      throw new AppError("AI_NOT_CONFIGURED", "AI provider is not configured");
    }

    return this.provider;
  }

  private getModel(): string {
    return this.provider?.model ?? "unknown";
  }

  /**
   * Backs off before the next provider attempt and never sleeps past the
   * shared deadline. A delay that would consume the whole budget is skipped;
   * the loop guard (MIN_ATTEMPT_BUDGET_MS) then ends the retry sequence.
   */
  private async waitBeforeRetry(input: {
    attempt: number;
    error: unknown;
    remainingMs: number;
  }): Promise<void> {
    const retryAfterMs =
      input.error instanceof AIProviderError ? input.error.retryAfterMs : undefined;
    const delay = computeBackoffMs({ attempt: input.attempt, retryAfterMs });
    const budget = input.remainingMs - MIN_ATTEMPT_BUDGET_MS;

    if (budget <= 0 || delay > budget) {
      return;
    }

    await sleep(delay);
  }

  private isRetryableProviderError(error: unknown): boolean {
    if (error instanceof AppError) {
      return false;
    }

    if (error instanceof AIProviderError) {
      // Invalid/truncated provider payloads are transient: retry them.
      if (error.kind === "invalid-response") {
        return true;
      }

      // Timeouts, rate limits and server errors are transient.
      if (typeof error.status === "number") {
        return error.status === 429 || error.status >= 500;
      }

      // Provider error without status (e.g. body too large) is not transient.
      return false;
    }

    if (error instanceof TypeError) {
      return true;
    }

    // Any other exception is a programming/unexpected failure, not a transient
    // provider condition. The retry matrix is exhaustive: retrying it would
    // duplicate non-idempotent work without any chance of recovery.
    return false;
  }

  /**
   * Maps any provider/parse failure to a stable, non-sensitive code.
   *
   * The result is safe to persist in `errorMessage` and to return to the client
   * as `AppError.details`: it never contains the provider response body, prompt
   * text, or original error message.
   */
  private classifyError(error: unknown): string {
    if (error instanceof AIProviderError) {
      if (error.kind === "invalid-response") {
        return "AI_INVALID_RESPONSE";
      }

      return typeof error.status === "number"
        ? `PROVIDER_HTTP_${error.status}`
        : "PROVIDER_ERROR";
    }

    // A per-attempt timeout aborts `fetch`/the body read, so the provider
    // surfaces it as a DOM AbortError. It must be recorded as AI_TIMEOUT rather
    // than degraded into a generic provider failure (D-010: the history code
    // has to describe what actually happened).
    if (error instanceof DOMException && error.name === "AbortError") {
      return "AI_TIMEOUT";
    }

    // `fetch` rejects network failures (DNS, refused connection, TLS) with a
    // TypeError. Keep that distinct from unknown provider errors; it may also
    // arrive while the response body is being read, i.e. after headers.
    if (error instanceof TypeError) {
      return "PROVIDER_NETWORK";
    }

    if (error instanceof ZodError) {
      return "AI_INVALID_RESPONSE";
    }

    return "PROVIDER_ERROR";
  }

  /**
   * Persists one FAILED history row for an actual provider attempt.
   *
   * A history write must never mask the provider error that is being handled,
   * so failures are swallowed and logged with a non-sensitive code only.
   */
  private async recordFailedAttempt(input: {
    user: SessionUser;
    leadId: string;
    provider: string;
    model: string;
    promptHash: string;
    durationMs: number;
    errorCode: string;
  }): Promise<void> {
    try {
      await this.saveAnalysis({
        user: input.user,
        leadId: input.leadId,
        provider: input.provider,
        model: input.model,
        status: "FAILED",
        resultJson: null,
        promptHash: input.promptHash,
        tokensInput: null,
        tokensOutput: null,
        durationMs: input.durationMs,
        errorMessage: input.errorCode,
      });
    } catch (error) {
      console.error("Failed to persist AI analysis failure", {
        code: error instanceof Error ? error.name : "UnknownError",
      });
    }
  }

  private async saveAnalysis(input: {
    user: SessionUser;
    leadId: string;
    provider: string;
    model: string;
    status: "SUCCESS" | "FAILED";
    resultJson: unknown;
    promptHash: string;
    tokensInput: number | null;
    tokensOutput: number | null;
    durationMs: number;
    errorMessage: string | null;
  }): Promise<void> {
    await prisma.aIAnalysis.create({
      data: {
        lead: {
          connect: { id: input.leadId },
        },
        provider: input.provider,
        model: input.model,
        status: input.status,
        resultJson:
          input.resultJson === null
            ? Prisma.DbNull
            : (input.resultJson as Prisma.InputJsonValue),
        promptHash: input.promptHash,
        tokensInput: input.tokensInput,
        tokensOutput: input.tokensOutput,
        durationMs: input.durationMs,
        errorMessage: input.errorMessage,
      },
    });
  }
}
