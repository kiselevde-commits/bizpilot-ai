// Must stay first: the guard refuses an unsafe target before Prisma is imported.
// This suite fully mocks Prisma and performs no database access; the guard stays
// fail-closed here so a future de-mocking cannot silently target a non-test DB.
import "./helpers/enforce-test-database";
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { AIService } from "@/services/ai.service";
import { AIProviderError, MockAIProvider } from "@/lib/ai/provider";
import type { SessionUser } from "@/lib/auth/session";
vi.mock("@/lib/database/prisma", () => ({
  prisma: {
    lead: {
      findFirst: vi.fn(),
    },
    aIAnalysis: {
      create: vi.fn(),
      findMany: vi.fn(),
      count: vi.fn(),
    },
    automationEvent: {
      findFirst: vi.fn(),
      updateMany: vi.fn(),
    },
    $transaction: vi.fn(),
  },
}));

import { prisma } from "@/lib/database/prisma";

const adminUser: SessionUser = {
  id: "admin-1",
  name: "Admin",
  email: "admin@example.com",
  role: "ADMIN",
  workspaceId: "workspace-a",
  workspaceName: "Workspace A",
};

const workspaceBUser: SessionUser = {
  id: "user-b",
  name: "User B",
  email: "user-b@example.com",
  role: "OPERATOR",
  workspaceId: "workspace-b",
  workspaceName: "Workspace B",
};

const leadIdA = "lead-a";

function makeService() {
  return new AIService(new MockAIProvider());
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("AIService Workspace Isolation (integration)", () => {
  it("analyze: лид из чужого workspace не найден (404)", async () => {
    const service = makeService();

    (prisma.lead.findFirst as ReturnType<typeof vi.fn>).mockResolvedValue(null);

    await expect(
      service.analyze({ text: "Текст", leadId: leadIdA }, workspaceBUser),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });

    const findCall = (prisma.lead.findFirst as ReturnType<typeof vi.fn>).mock.calls[0]![0];
    expect(findCall.where.workspaceId).toBe("workspace-b");
  });

  it("generateReply: лид из чужого workspace не найден (404)", async () => {
    const service = makeService();
    (prisma.lead.findFirst as ReturnType<typeof vi.fn>).mockResolvedValue(null);

    await expect(
      service.generateReply({ text: "Текст", leadId: leadIdA }, workspaceBUser),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });

    const findCall = (prisma.lead.findFirst as ReturnType<typeof vi.fn>).mock.calls[0]![0];
    expect(findCall.where.workspaceId).toBe("workspace-b");
  });

  it("applyAnalysis: лид из чужого workspace не найден (404)", async () => {
    const service = makeService();
    (prisma.lead.findFirst as ReturnType<typeof vi.fn>).mockResolvedValue(null);

    await expect(
      service.applyAnalysis(leadIdA, { priority: "HIGH" }, workspaceBUser),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });

    const findCall = (prisma.lead.findFirst as ReturnType<typeof vi.fn>).mock.calls[0]![0];
    expect(findCall.where.workspaceId).toBe("workspace-b");
  });

  it("getHistory: только анализы своего workspace", async () => {
    const service = makeService();

    vi.spyOn(prisma.aIAnalysis, "findMany").mockResolvedValue([]);
    vi.spyOn(prisma.aIAnalysis, "count").mockResolvedValue(0);

    await service.getHistory(workspaceBUser, { page: 1, limit: 20 });

    const whereArg = (prisma.aIAnalysis.findMany as ReturnType<typeof vi.fn>).mock.calls[0]![0]
      .where;
    expect(whereArg.lead.workspaceId).toBe("workspace-b");
    expect(whereArg.lead.workspaceId).not.toBe("workspace-a");
  });

  it("getHistory: не отдаёт resultJson даже для старых строк с полным результатом", async () => {
    const service = makeService();

    // Legacy row: Prisma mock ignores `select`, so the service must drop resultJson itself.
    const legacyRow = {
      id: "a-old",
      leadId: leadIdA,
      provider: "mock",
      model: "mock-model",
      status: "SUCCESS" as const,
      resultJson: {
        summary: "Резюме",
        extractedContacts: [{ name: "Ivan", email: "ivan@example.com" }],
        draftReply: "Черновик",
      },
      promptHash: "hash-old",
      tokensInput: 5,
      tokensOutput: 7,
      durationMs: 42,
      errorMessage: null,
      createdAt: new Date(),
    };

    vi.spyOn(prisma.aIAnalysis, "findMany").mockResolvedValue([legacyRow]);
    vi.spyOn(prisma.aIAnalysis, "count").mockResolvedValue(1);

    const result = await service.getHistory(adminUser, { page: 1, limit: 20 });

    expect(result.items).toHaveLength(1);
    expect(result.items[0]).not.toHaveProperty("resultJson");
    expect(JSON.stringify(result.items[0])).not.toContain("extractedContacts");
    expect(JSON.stringify(result.items[0])).not.toContain("draftReply");
    expect(result.items[0]!.promptHash).toBe("hash-old");
    expect(result.items[0]!.status).toBe("SUCCESS");
    expect(result.pagination.total).toBe(1);

    const findCall = (prisma.aIAnalysis.findMany as ReturnType<typeof vi.fn>).mock.calls[0]![0];
    expect(findCall.select.resultJson).toBeUndefined();
  });

  it("saveAnalysis: запись привязана к лиду своего workspace", async () => {
    const service = makeService();
    (prisma.lead.findFirst as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: leadIdA,
      workspaceId: "workspace-a",
    });

    await service.analyze({ text: "Текст", leadId: leadIdA }, adminUser);

    const createCall = (prisma.aIAnalysis.create as ReturnType<typeof vi.fn>).mock.calls[0]![0];
    expect(createCall.data.lead.connect.id).toBe(leadIdA);
  });
});

describe("AIService applyAnalysis partial update (integration)", () => {
  const lead = {
    id: leadIdA,
    title: "Заявка",
    status: "NEW" as const,
    priority: "MEDIUM" as const,
    category: null,
    intent: null,
    customerType: null,
    summary: "Существующее резюме",
    leadScore: null,
    workspaceId: "workspace-a",
    createdById: "admin-1",
    updatedById: "admin-1",
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  it("частичное применение сохраняет существующий summary", async () => {
    const service = makeService();
    (prisma.lead.findFirst as ReturnType<typeof vi.fn>).mockResolvedValue(lead);

    const txUpdate = vi.fn().mockResolvedValue({
      ...lead,
      priority: "HIGH" as const,
      updatedAt: new Date(),
    });
    const txCreate = vi.fn().mockResolvedValue({});
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- Prisma mock type is complex; any is acceptable for test double
    (prisma.$transaction as any).mockImplementation(async (callback: any) => {
      const tx = { lead: { update: txUpdate }, activityLog: { create: txCreate } };
      return callback(tx);
    });
    (prisma.automationEvent.findFirst as ReturnType<typeof vi.fn>).mockResolvedValue(null);

    const result = await service.applyAnalysis(leadIdA, { priority: "HIGH" }, adminUser);

    expect(txUpdate.mock.calls[0]![0].data.summary).toBe("Существующее резюме");
    expect(result.lead.summary).toBe("Существующее резюме");
    expect(result.lead.priority).toBe("HIGH");
  });

  it("применяет scoreBreakdown в одной транзакции с ActivityLog", async () => {
    const service = makeService();
    (prisma.lead.findFirst as ReturnType<typeof vi.fn>).mockResolvedValue(lead);

    const order: string[] = [];
    const txUpdate = vi.fn().mockImplementation(async () => {
      order.push("lead.update");
      return { ...lead, updatedAt: new Date() };
    });
    const txCreate = vi.fn().mockImplementation(async () => {
      order.push("activityLog.create");
      return {};
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- Prisma mock type is complex; any is acceptable for test double
    (prisma.$transaction as any).mockImplementation(async (callback: any) => {
      const tx = { lead: { update: txUpdate }, activityLog: { create: txCreate } };
      return callback(tx);
    });
    (prisma.automationEvent.findFirst as ReturnType<typeof vi.fn>).mockResolvedValue(null);

    const scoreBreakdown = { relevance: 70, urgency: 55 };
    await service.applyAnalysis(leadIdA, { scoreBreakdown }, adminUser);

    expect(txUpdate.mock.calls[0]![0].data.scoreBreakdown).toEqual(scoreBreakdown);
    expect(txCreate.mock.calls[0]![0].data).toMatchObject({
      workspaceId: "workspace-a",
      entityType: "lead",
      entityId: leadIdA,
      action: "lead.ai.applied",
      metadata: { scoreBreakdown: true },
    });
    expect(order).toEqual(["lead.update", "activityLog.create"]);
  });
});

describe("AIService error handling (integration)", () => {
  it("AI_PROVIDER_ERROR при падении провайдера", async () => {
    const service = new AIService({
      name: "failing",
      model: "failing-model",
      analyze: vi.fn().mockRejectedValue(new Error("boom")),
      generateReply: vi.fn().mockRejectedValue(new Error("boom")),
    });
    (prisma.lead.findFirst as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: leadIdA,
    });

    await expect(
      service.analyze({ text: "Текст", leadId: leadIdA }, adminUser),
    ).rejects.toMatchObject({ code: "AI_PROVIDER_ERROR" });
  });

  it("AI_INVALID_RESPONSE при невалидном JSON от провайдера", async () => {
    const service = new AIService({
      name: "bad-json",
      model: "bad-json-model",
      analyze: vi.fn().mockResolvedValue({
        result: { summary: "no leadScore" },
        tokensInput: 10,
        tokensOutput: 5,
      }),
      generateReply: vi.fn().mockResolvedValue({
        result: { draftReply: "ok" },
        tokensInput: 10,
        tokensOutput: 5,
      }),
    });
    (prisma.lead.findFirst as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: leadIdA,
    });

    await expect(
      service.analyze({ text: "Текст", leadId: leadIdA }, adminUser),
    ).rejects.toMatchObject({ code: "AI_INVALID_RESPONSE" });
  });

  it("неизвестная ошибка провайдера: одна попытка, одна FAILED-запись, AI_PROVIDER_ERROR", async () => {
    class UnexpectedProviderFailure extends Error {}
    const analyze = vi.fn().mockRejectedValue(new UnexpectedProviderFailure("boom"));
    const service = new AIService({
      name: "retry-fail",
      model: "retry-model",
      analyze,
      generateReply: vi.fn().mockResolvedValue({
        result: { draftReply: "ok" },
        tokensInput: 10,
        tokensOutput: 5,
      }),
    });
    (prisma.lead.findFirst as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: leadIdA,
    });

    let thrown: unknown;
    try {
      await service.analyze({ text: "Текст", leadId: leadIdA }, adminUser);
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toMatchObject({
      code: "AI_PROVIDER_ERROR",
      details: { cause: "PROVIDER_ERROR" },
    });
    // Unknown exceptions are not in the retry matrix: exactly one attempt.
    expect(analyze).toHaveBeenCalledTimes(1);

    const calls = (prisma.aIAnalysis.create as ReturnType<typeof vi.fn>).mock.calls;
    expect(calls).toHaveLength(1);
    expect(calls[0]![0].data.status).toBe("FAILED");
    expect(calls[0]![0].data.errorMessage).toBe("PROVIDER_ERROR");
  });
});

describe("AIService per-attempt history (integration)", () => {
  const validAnalysis = {
    summary: "Резюме",
    leadScore: 50,
    category: "business_automation",
    intent: "request",
    priority: "MEDIUM",
    scoreBreakdown: { relevance: 50 },
    justification: "Обоснование",
    factors: [],
    recommendations: [],
    risks: [],
    missingInfo: [],
  };

  function createCalls() {
    return (prisma.aIAnalysis.create as ReturnType<typeof vi.fn>).mock.calls;
  }

  it("HTTP 500: одна FAILED-запись на попытку без тела ответа в details", async () => {
    const analyze = vi.fn().mockRejectedValue(
      new AIProviderError("AI provider error: 500 SECRET_BODY_MARKER", { status: 500 }),
    );
    const service = new AIService({
      name: "http-error",
      model: "http-model",
      analyze,
      generateReply: vi.fn(),
    });
    (prisma.lead.findFirst as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: leadIdA,
      workspaceId: "workspace-a",
    });

    let thrown: unknown;
    try {
      await service.analyze({ text: "Текст", leadId: leadIdA }, adminUser);
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toMatchObject({
      code: "AI_PROVIDER_ERROR",
      details: { cause: "PROVIDER_HTTP_500" },
    });
    expect(JSON.stringify((thrown as { details?: unknown }).details)).not.toContain(
      "SECRET_BODY_MARKER",
    );

    expect(analyze).toHaveBeenCalledTimes(2);
    const calls = createCalls();
    expect(calls).toHaveLength(2);
    for (const [arg] of calls) {
      expect(arg.data.status).toBe("FAILED");
      expect(arg.data.errorMessage).toBe("PROVIDER_HTTP_500");
      expect(typeof arg.data.durationMs).toBe("number");
      expect(arg.data.durationMs).toBeGreaterThanOrEqual(0);
      expect(arg.data.lead.connect.id).toBe(leadIdA);
      expect(arg.data).not.toHaveProperty("workspaceId");
    }
    const persisted = JSON.stringify(calls.map(([arg]) => arg.data.errorMessage));
    expect(persisted).not.toContain("SECRET_BODY_MARKER");
  });

  it("FAILED → SUCCESS: две записи по порядку и привязка к лиду своего workspace", async () => {
    const analyze = vi
      .fn()
      .mockResolvedValueOnce({
        result: { summary: "нет оценки" },
        tokensInput: 1,
        tokensOutput: 1,
      })
      .mockResolvedValueOnce({
        result: validAnalysis,
        tokensInput: 2,
        tokensOutput: 2,
      });
    const service = new AIService({
      name: "flaky",
      model: "flaky-model",
      analyze,
      generateReply: vi.fn(),
    });
    (prisma.lead.findFirst as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: leadIdA,
      workspaceId: "workspace-a",
    });

    await service.analyze({ text: "Текст", leadId: leadIdA }, adminUser);

    const calls = createCalls();
    expect(calls.map(([arg]) => arg.data.status)).toEqual(["FAILED", "SUCCESS"]);
    expect(calls[0]![0].data.errorMessage).toBe("AI_INVALID_RESPONSE");
    expect(calls[1]![0].data.errorMessage).toBeNull();
    for (const [arg] of calls) {
      expect(typeof arg.data.durationMs).toBe("number");
      expect(arg.data.durationMs).toBeGreaterThanOrEqual(0);
      expect(arg.data.lead.connect.id).toBe(leadIdA);
    }

    const findCall = (prisma.lead.findFirst as ReturnType<typeof vi.fn>).mock.calls[0]![0];
    expect(findCall.where.workspaceId).toBe("workspace-a");
  });

  it("ошибка записи SUCCESS: ошибка пробрасывается, провайдер вызван один раз, FAILED-записей нет", async () => {
    const analyze = vi.fn().mockResolvedValue({
      result: validAnalysis,
      tokensInput: 1,
      tokensOutput: 1,
    });
    const service = new AIService({
      name: "success-save-failure",
      model: "success-save-model",
      analyze,
      generateReply: vi.fn(),
    });
    (prisma.lead.findFirst as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: leadIdA,
      workspaceId: "workspace-a",
    });

    const dbError = new Error("database down");
    (prisma.aIAnalysis.create as ReturnType<typeof vi.fn>).mockRejectedValue(dbError);
    vi.spyOn(console, "error").mockImplementation(() => {});

    let thrown: unknown;
    try {
      await service.analyze({ text: "Текст", leadId: leadIdA }, adminUser);
    } catch (error) {
      thrown = error;
    }

    // handleApiError превратит это в 500 INTERNAL_ERROR без деталей.
    expect(thrown).toBe(dbError);
    expect(analyze).toHaveBeenCalledTimes(1);

    const calls = createCalls();
    expect(calls).toHaveLength(1);
    expect(calls[0]![0].data.status).toBe("SUCCESS");
    expect(calls.some(([arg]) => arg.data.status === "FAILED")).toBe(false);
  });
});
