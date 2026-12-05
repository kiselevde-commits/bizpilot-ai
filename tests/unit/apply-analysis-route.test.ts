import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { AppError } from "@/lib/errors";
import { rateLimit, resetRateLimitStore } from "@/lib/security/rate-limit";

/**
 * Route-layer coverage for POST /api/leads/[id]/apply-analysis.
 *
 * The session, origin and AI service are replaced; the Zod schema,
 * `assertJsonContentType` and `readJsonBody` are the real ones. The critical
 * contract is that omitted body keys stay `undefined` so the service keeps the
 * stored value instead of clearing it with `null`.
 */
const { applyAnalysisMock } = vi.hoisted(() => ({ applyAnalysisMock: vi.fn() }));

vi.mock("@/lib/auth/session", () => ({
  requireUser: vi.fn(async () => ({
    id: "ai-admin",
    name: "AI Admin",
    email: "ai-admin@example.test",
    role: "ADMIN",
    workspaceId: "workspace-a",
    workspaceName: "Workspace A",
  })),
}));

vi.mock("@/lib/api/origin", () => ({
  assertSameOrigin: vi.fn(),
}));

vi.mock("@/services/ai.service", () => ({
  AIService: class {
    applyAnalysis = applyAnalysisMock;
  },
}));

import { POST } from "@/app/api/leads/[id]/apply-analysis/route";
import { requireUser } from "@/lib/auth/session";
import { assertSameOrigin } from "@/lib/api/origin";

const params = { params: Promise.resolve({ id: "lead-1" }) };

const APPLY_RATE_KEY = "ai:apply:user:ai-admin";
const AI_RATE_KEY = "ai:user:ai-admin";
const APPLY_WINDOW_MS = 60_000;
const AI_WINDOW_MS = 60 * 60 * 1000;

function exhaustApplyBucket(userId = "ai-admin"): void {
  for (let i = 0; i < 30; i += 1) {
    expect(rateLimit(`ai:apply:user:${userId}`, 30, APPLY_WINDOW_MS).allowed).toBe(true);
  }
}

function postRequest(body: unknown): NextRequest {
  return new NextRequest("http://localhost:3000/api/leads/lead-1/apply-analysis", {
    method: "POST",
    headers: { "content-type": "application/json", origin: "http://localhost:3000" },
    body: JSON.stringify(body),
  });
}

function appliedInput(): Record<string, unknown> {
  return applyAnalysisMock.mock.calls[0]![1] as Record<string, unknown>;
}

describe("POST /api/leads/[id]/apply-analysis", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetRateLimitStore();
    applyAnalysisMock.mockResolvedValue({ lead: { id: "lead-1" } });
  });

  it("передаёт undefined для отсутствующих полей и возвращает 200", async () => {
    const response = await POST(postRequest({}), params);

    expect(response.status).toBe(200);
    const json = (await response.json()) as { success: boolean; data: unknown };
    expect(json.success).toBe(true);

    expect(applyAnalysisMock).toHaveBeenCalledWith("lead-1", {}, expect.anything());
    const input = appliedInput();
    expect(input.summary).toBeUndefined();
    expect(input.leadScore).toBeUndefined();
    expect(input.category).toBeUndefined();
    expect(input.intent).toBeUndefined();
    expect(input.customerType).toBeUndefined();
    expect(input.priority).toBeUndefined();
    expect(input.scoreBreakdown).toBeUndefined();
  });

  it("пропускает валидный scoreBreakdown в сервис", async () => {
    const response = await POST(
      postRequest({ scoreBreakdown: { relevance: 80, urgency: 60 } }),
      params,
    );

    expect(response.status).toBe(200);
    expect(appliedInput()).toEqual({ scoreBreakdown: { relevance: 80, urgency: 60 } });
  });

  it("принимает scoreBreakdown из 10 ключей с ключом длиной 100 символов", async () => {
    const scoreBreakdown = {
      ["k".repeat(100)]: 100,
      ...Object.fromEntries(Array.from({ length: 9 }, (_, index) => [`factor-${index}`, index])),
    };
    const response = await POST(postRequest({ scoreBreakdown }), params);

    expect(response.status).toBe(200);
    expect(appliedInput()).toEqual({ scoreBreakdown });
  });

  it("передаёт явный scoreBreakdown: null как null", async () => {
    const response = await POST(postRequest({ scoreBreakdown: null }), params);

    expect(response.status).toBe(200);
    const input = appliedInput();
    expect(input.scoreBreakdown).toBeNull();
    expect(input).toEqual({ scoreBreakdown: null });
  });

  it.each([
    [
      "более 10 ключей",
      {
        scoreBreakdown: Object.fromEntries(
          Array.from({ length: 11 }, (_, index) => [`factor-${index}`, index]),
        ),
      },
    ],
    ["ключ длиннее 100 символов", { scoreBreakdown: { ["k".repeat(101)]: 50 } }],
    ["пустой ключ", { scoreBreakdown: { "": 50 } }],
    ["отрицательное значение", { scoreBreakdown: { relevance: -1 } }],
    ["значение больше 100", { scoreBreakdown: { relevance: 101 } }],
    ["дробное значение", { scoreBreakdown: { relevance: 50.5 } }],
    ["нечисловое значение", { scoreBreakdown: { relevance: "50" } }],
  ])("возвращает 400 VALIDATION_ERROR для scoreBreakdown: %s", async (_case, body) => {
    const response = await POST(postRequest(body), params);
    const json = (await response.json()) as {
      success: boolean;
      error: { code: string; message: string };
    };

    expect(response.status).toBe(400);
    expect(json.success).toBe(false);
    expect(json.error.code).toBe("VALIDATION_ERROR");
    expect(json.error.message).toBe("Некорректный запрос");
    expect(applyAnalysisMock).not.toHaveBeenCalled();
  });

  it("не подменяет отсутствующий summary на null при частичном обновлении", async () => {
    const response = await POST(postRequest({ priority: "HIGH" }), params);

    expect(response.status).toBe(200);
    const input = appliedInput();
    expect(input).toEqual({ priority: "HIGH" });
    expect(input.summary).toBeUndefined();
  });

  it("передаёт явный summary: null как null", async () => {
    const response = await POST(postRequest({ summary: null }), params);

    expect(response.status).toBe(200);
    const input = appliedInput();
    expect(input.summary).toBeNull();
  });

  it.each([
    ["category", { category: "INVALID" }],
    ["intent", { intent: "spam" }],
    ["customerType", { customerType: "b2x" }],
  ])("возвращает 400 VALIDATION_ERROR для несуществующего %s", async (_field, body) => {
    const response = await POST(postRequest(body), params);
    const json = (await response.json()) as {
      success: boolean;
      error: { code: string; message: string };
    };

    expect(response.status).toBe(400);
    expect(json.success).toBe(false);
    expect(json.error.code).toBe("VALIDATION_ERROR");
    expect(json.error.message).toBe("Некорректный запрос");
    expect(applyAnalysisMock).not.toHaveBeenCalled();
  });

  it("пропускает валидную категорию из списка", async () => {
    const response = await POST(postRequest({ category: "ai_bot" }), params);

    expect(response.status).toBe(200);
    expect(appliedInput()).toEqual({ category: "ai_bot" });
  });

  it("возвращает конверт ошибки при исключении сервиса", async () => {
    applyAnalysisMock.mockRejectedValueOnce(new AppError("NOT_FOUND", "Заявка не найдена"));

    const response = await POST(postRequest({ priority: "HIGH" }), params);
    const json = (await response.json()) as {
      success: boolean;
      data: null;
      error: { code: string; message: string };
    };

    expect(response.status).toBe(404);
    expect(json.success).toBe(false);
    expect(json.data).toBeNull();
    expect(json.error.code).toBe("NOT_FOUND");
    expect(json.error.message).toBe("Заявка не найдена");
  });

  it("пропускает запросы в пределах лимита apply (30 в минуту)", async () => {
    for (let i = 0; i < 30; i += 1) {
      const response = await POST(postRequest({ priority: "HIGH" }), params);

      expect(response.status).toBe(200);
    }

    expect(applyAnalysisMock).toHaveBeenCalledTimes(30);
  });

  it("возвращает 429 RATE_LIMITED с Retry-After после 30 запросов в окне", async () => {
    exhaustApplyBucket();

    const response = await POST(postRequest({ priority: "HIGH" }), params);
    const json = (await response.json()) as {
      success: boolean;
      error: { code: string; details?: { retryAfterSeconds?: number } };
    };

    expect(response.status).toBe(429);
    expect(json.success).toBe(false);
    expect(json.error.code).toBe("RATE_LIMITED");
    expect(json.error.details?.retryAfterSeconds).toBeGreaterThan(0);
    expect(Number(response.headers.get("Retry-After"))).toBeGreaterThan(0);
    expect(applyAnalysisMock).not.toHaveBeenCalled();
  });

  it("не блокирует apply при исчерпанной квоте ai:user", async () => {
    for (let i = 0; i < 10; i += 1) {
      expect(rateLimit(AI_RATE_KEY, 10, AI_WINDOW_MS).allowed).toBe(true);
    }
    expect(rateLimit(AI_RATE_KEY, 10, AI_WINDOW_MS).allowed).toBe(false);

    const response = await POST(postRequest({ priority: "HIGH" }), params);

    expect(response.status).toBe(200);
  });

  it("не расходует квоту ai:user ни при успешном, ни при отклонённом apply", async () => {
    // Заранее тратим два запроса из квоты analyze: apply к ней отношения не имеет.
    expect(rateLimit(AI_RATE_KEY, 10, AI_WINDOW_MS).remaining).toBe(9);
    expect(rateLimit(AI_RATE_KEY, 10, AI_WINDOW_MS).remaining).toBe(8);

    const success = await POST(postRequest({ priority: "HIGH" }), params);
    expect(success.status).toBe(200);
    expect(applyAnalysisMock).toHaveBeenCalledTimes(1);

    // Успешный POST не списал ai:user — проба ниже расходует третью единицу.
    const afterSuccess = rateLimit(AI_RATE_KEY, 10, AI_WINDOW_MS);
    expect(afterSuccess.allowed).toBe(true);
    expect(afterSuccess.remaining).toBe(7);

    // Добиваем apply до отказа: успешный POST уже израсходовал одну единицу.
    for (let i = 0; i < 29; i += 1) {
      expect(rateLimit(APPLY_RATE_KEY, 30, APPLY_WINDOW_MS).allowed).toBe(true);
    }
    expect(rateLimit(APPLY_RATE_KEY, 30, APPLY_WINDOW_MS).allowed).toBe(false);

    const blocked = await POST(postRequest({ priority: "HIGH" }), params);
    expect(blocked.status).toBe(429);

    // Отклонённый по лимиту apply запрос тоже не трогает ai:user.
    const afterBlocked = rateLimit(AI_RATE_KEY, 10, AI_WINDOW_MS);
    expect(afterBlocked.allowed).toBe(true);
    expect(afterBlocked.remaining).toBe(6);
    expect(applyAnalysisMock).toHaveBeenCalledTimes(1);
  });

  it("ведёт отдельный лимит apply для каждого пользователя", async () => {
    exhaustApplyBucket("ai-admin");

    vi.mocked(requireUser).mockResolvedValueOnce({
      id: "ai-editor",
      name: "AI Editor",
      email: "ai-editor@example.test",
      role: "ADMIN",
      workspaceId: "workspace-a",
      workspaceName: "Workspace A",
    });

    const editorResponse = await POST(postRequest({ priority: "HIGH" }), params);
    expect(editorResponse.status).toBe(200);

    const blockedResponse = await POST(postRequest({ priority: "HIGH" }), params);
    expect(blockedResponse.status).toBe(429);
  });

  it("не расходует квоту apply при отказе по origin или авторизации", async () => {
    vi.mocked(assertSameOrigin).mockImplementationOnce(() => {
      throw new AppError("FORBIDDEN", "Invalid origin");
    });

    const forbidden = await POST(postRequest({ priority: "HIGH" }), params);
    expect(forbidden.status).toBe(403);

    vi.mocked(requireUser).mockRejectedValueOnce(
      new AppError("UNAUTHORIZED", "Authentication required"),
    );

    const unauthorized = await POST(postRequest({ priority: "HIGH" }), params);
    expect(unauthorized.status).toBe(401);

    // Первое обращение к бакету в этом тесте — проба ниже: если бы
    // отклонённые запросы расходовали квоту, remaining был бы меньше 29.
    const probe = rateLimit(APPLY_RATE_KEY, 30, APPLY_WINDOW_MS);
    expect(probe.allowed).toBe(true);
    expect(probe.remaining).toBe(29);
    expect(applyAnalysisMock).not.toHaveBeenCalled();
  });

  it("не читает тело запроса, если лимит apply уже исчерпан", async () => {
    exhaustApplyBucket();

    const invalidJson = await POST(
      new NextRequest("http://localhost:3000/api/leads/lead-1/apply-analysis", {
        method: "POST",
        headers: { "content-type": "application/json", origin: "http://localhost:3000" },
        body: "{not-json",
      }),
      params,
    );
    const wrongContentType = await POST(
      new NextRequest("http://localhost:3000/api/leads/lead-1/apply-analysis", {
        method: "POST",
        headers: { "content-type": "text/plain", origin: "http://localhost:3000" },
        body: "not json",
      }),
      params,
    );

    expect(invalidJson.status).toBe(429);
    expect(wrongContentType.status).toBe(429);
    expect(applyAnalysisMock).not.toHaveBeenCalled();
  });
});
