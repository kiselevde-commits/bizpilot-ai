import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { Prisma } from "@prisma/client";
import { AIService, computeBackoffMs } from "@/services/ai.service";
import { parseRetryAfterMs } from "@/lib/ai/provider";
import { AIProviderError, MockAIProvider, buildAIProvider, type AIProvider } from "@/lib/ai/provider";
import type { SessionUser } from "@/lib/auth/session";
import { AppError } from "@/lib/errors";

// Мокаем prisma перед импортом сервиса
vi.mock("@/lib/database/prisma", () => ({
  prisma: {
    lead: {
      findFirst: vi.fn(),
    },
    aIAnalysis: {
      create: vi.fn(),
      findMany: vi.fn(),
      count: vi.fn(),
      updateMany: vi.fn(),
      deleteMany: vi.fn(),
    },
    automationEvent: {
      findFirst: vi.fn(),
      updateMany: vi.fn(),
    },
    $transaction: vi.fn(),
  },
}));

import { prisma } from "@/lib/database/prisma";

const mockUser: SessionUser = {
  id: "user-1",
  name: "Test User",
  email: "test@example.com",
  role: "ADMIN",
  workspaceId: "workspace-1",
  workspaceName: "Test Workspace",
};

const adminUser: SessionUser = {
  id: "admin-1",
  name: "Admin",
  email: "admin@example.com",
  role: "ADMIN",
  workspaceId: "workspace-a",
  workspaceName: "Workspace A",
};

const mockLeadId = "lead-1";

function makeService() {
  return new AIService(new MockAIProvider());
}

beforeEach(() => {
  vi.clearAllMocks();
  (prisma.lead.findFirst as ReturnType<typeof vi.fn>).mockResolvedValue({
    id: mockLeadId,
  });
  (prisma.automationEvent.findFirst as ReturnType<typeof vi.fn>).mockResolvedValue(null);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("AIService.analyze", () => {
  it("возвращает результат анализа и сохраняет в БД", async () => {
    const service = makeService();

    const result = await service.analyze(
      { text: "Заявка на разработку CRM-системы", leadId: mockLeadId },
      mockUser,
    );

    expect(result.analysis.summary).toBeDefined();
    expect(result.analysis.leadScore).toBeGreaterThanOrEqual(0);
    expect(result.analysis.leadScore).toBeLessThanOrEqual(100);
    expect(result.provider).toBe("mock");
    expect(result.model).toBe("mock");
    expect(result.durationMs).toBeGreaterThanOrEqual(0);

    expect(prisma.aIAnalysis.create).toHaveBeenCalledTimes(1);
    const createCall = (prisma.aIAnalysis.create as ReturnType<typeof vi.fn>).mock.calls[0]![0];
    expect(createCall.data.provider).toBe("mock");
    expect(createCall.data.status).toBe("SUCCESS");
    expect(createCall.data.promptHash).toBeDefined();
  });

  it("валидирует непустой текст", async () => {
    const service = makeService();

    await expect(
      service.analyze({ text: "", leadId: mockLeadId }, mockUser),
    ).rejects.toBeInstanceOf(AppError);

    await expect(
      service.analyze({ text: "   ", leadId: mockLeadId }, mockUser),
    ).rejects.toBeInstanceOf(AppError);
  });

  it("NOT_FOUND если лид не найден в workspace", async () => {
    const service = makeService();
    (prisma.lead.findFirst as ReturnType<typeof vi.fn>).mockResolvedValueOnce(null);

    await expect(
      service.analyze({ text: "Текст", leadId: "missing-lead" }, mockUser),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("отбрасывает выдуманные контакты и сохраняет отфильтрованный результат", async () => {
    const service = new AIService({
      name: "mock",
      model: "mock",
      analyze: vi.fn().mockResolvedValue({
        result: {
          summary: "Резюме заявки",
          leadScore: 50,
          category: "business_automation",
          intent: "request",
          priority: "MEDIUM",
          scoreBreakdown: { relevance: 50 },
          justification: "Недостаточно данных",
          factors: [],
          recommendations: [],
          risks: [],
          missingInfo: [],
          extractedContacts: {
            name: "Мария Петрова",
            company: null,
            email: "maria@hallucinated.example",
            phone: "+79990001122",
          },
        },
        tokensInput: 10,
        tokensOutput: 5,
      }),
      generateReply: vi.fn().mockResolvedValue({
        result: { draftReply: "Спасибо за заявку!" },
        tokensInput: 10,
        tokensOutput: 5,
      }),
    });
    (prisma.lead.findFirst as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: mockLeadId,
    });

    const result = await service.analyze(
      { text: "Заявка без контактных данных", leadId: mockLeadId },
      mockUser,
    );

    expect(result.analysis.extractedContacts?.name).toBeNull();
    expect(result.analysis.extractedContacts?.email).toBeNull();
    expect(result.analysis.extractedContacts?.phone).toBeNull();

    const createCall = (prisma.aIAnalysis.create as ReturnType<typeof vi.fn>).mock.calls[0]?.[0];
    expect(createCall?.data.resultJson).toEqual({
      summary: "Резюме заявки",
      leadScore: 50,
      category: "business_automation",
      intent: "request",
      priority: "MEDIUM",
      scoreBreakdown: { relevance: 50 },
      justification: "Недостаточно данных",
      factors: [],
      recommendations: [],
      risks: [],
      missingInfo: [],
      extractedContacts: { name: null, company: null, email: null, phone: null },
    });
  });
});

describe("AIService.generateReply", () => {
  it("возвращает черновик ответа и сохраняет в БД", async () => {
    const service = makeService();

    const result = await service.generateReply(
      { text: "Заявка на разработку", leadId: mockLeadId },
      mockUser,
    );

    expect(result.draftReply).toBeDefined();
    expect(result.draftReply.length).toBeLessThanOrEqual(800);
    expect(result.provider).toBe("mock");
    expect(result.model).toBe("mock");
    expect(result.durationMs).toBeGreaterThanOrEqual(0);

    expect(prisma.aIAnalysis.create).toHaveBeenCalledTimes(1);
  });

  it("валидирует непустой текст", async () => {
    const service = makeService();

    await expect(
      service.generateReply({ text: "", leadId: mockLeadId }, mockUser),
    ).rejects.toBeInstanceOf(AppError);
  });
});

describe("AIService.applyAnalysis", () => {
  const applyInput = {
    summary: "Резюме по заявке",
    leadScore: 85,
    category: "crm_integration",
    intent: "request",
    customerType: "b2b",
    priority: "HIGH",
  };

  const mockLead = {
    id: mockLeadId,
    title: "Заявка",
    status: "NEW" as const,
    priority: "MEDIUM" as const,
    category: null,
    intent: null,
    customerType: null,
    summary: null,
    leadScore: null,
    workspaceId: "workspace-1",
    createdById: "user-1",
    updatedById: "user-1",
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  it("применяет анализ в транзакции с ActivityLog", async () => {
    const service = makeService();
    (prisma.lead.findFirst as ReturnType<typeof vi.fn>).mockResolvedValue(mockLead);

    const mockUpdated = {
      id: mockLeadId,
      title: "Заявка",
      status: "NEW" as const,
      priority: "HIGH" as const,
      summary: "Резюме по заявке",
      leadScore: 85,
      category: "crm_integration" as const,
      intent: "request" as const,
      customerType: "b2b" as const,
      updatedAt: new Date(),
    };

    const txUpdate = vi.fn().mockResolvedValue(mockUpdated);
    const txCreate = vi.fn().mockResolvedValue({});
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- Prisma mock type is complex; any is acceptable for test double
    (prisma.$transaction as any).mockImplementation(async (callback: any) => {
      const tx = { lead: { update: txUpdate }, activityLog: { create: txCreate } };
      return callback(tx);
    });

    const result = await service.applyAnalysis(mockLeadId, applyInput, mockUser);

    expect(result.lead.id).toBe(mockLeadId);
    expect(result.lead.priority).toBe("HIGH");
    expect(result.lead.leadScore).toBe(85);
    expect(result.lead.category).toBe("crm_integration");
    expect(result.lead.summary).toBe("Резюме по заявке");

    expect(txUpdate).toHaveBeenCalledTimes(1);
    expect(txCreate).toHaveBeenCalledTimes(1);
    const logCall = txCreate.mock.calls[0]![0].data;
    expect(logCall.entityType).toBe("lead");
    expect(logCall.action).toBe("lead.ai.applied");
    expect(logCall.workspaceId).toBe("workspace-1");
  });

  it("обновляет payload ожидающего automation event после apply", async () => {
    const service = makeService();
    (prisma.lead.findFirst as ReturnType<typeof vi.fn>).mockResolvedValue(mockLead);

    const mockUpdated = {
      id: mockLeadId,
      title: "Заявка",
      status: "NEW" as const,
      priority: "HIGH" as const,
      summary: "Резюме по заявке",
      leadScore: 85,
      category: "crm_integration" as const,
      intent: "request" as const,
      customerType: "b2b" as const,
      updatedAt: new Date(),
    };

    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- Prisma mock type is complex
    (prisma.$transaction as any).mockImplementation(async (callback: any) =>
      callback({
        lead: { update: vi.fn().mockResolvedValue(mockUpdated) },
        activityLog: { create: vi.fn().mockResolvedValue({}) },
      }),
    );

    (prisma.automationEvent.findFirst as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: "event-1",
      payload: {
        lead: {
          title: "Заявка",
          status: "NEW",
          priority: "MEDIUM",
          category: "other",
        },
        url: "https://crm.example.com/leads/lead-1",
        oldStatus: null,
        newStatus: null,
      },
    });
    (prisma.automationEvent.updateMany as ReturnType<typeof vi.fn>).mockResolvedValue({ count: 1 });

    await service.applyAnalysis(mockLeadId, applyInput, mockUser);

    expect(prisma.automationEvent.updateMany).toHaveBeenCalledTimes(1);

    const data = (
      (prisma.automationEvent.updateMany as ReturnType<typeof vi.fn>).mock.calls[0]![0] as {
        data: { payload: Record<string, unknown> };
      }
    ).data;

    expect(data.payload).toEqual({
      lead: {
        title: "Заявка",
        status: "NEW",
        priority: "HIGH",
        category: "crm_integration",
      },
      url: "https://crm.example.com/leads/lead-1",
      oldStatus: null,
      newStatus: null,
    });
    expect(data.payload).not.toHaveProperty("summary");
    expect(data.payload).not.toHaveProperty("priority");
    expect(data.payload).not.toHaveProperty("category");
  });

  it("не трогает legacy payload без вложенного lead", async () => {
    const service = makeService();
    (prisma.lead.findFirst as ReturnType<typeof vi.fn>).mockResolvedValue(mockLead);

    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- Prisma mock type is complex
    (prisma.$transaction as any).mockImplementation(async (callback: any) =>
      callback({
        lead: {
          update: vi.fn().mockResolvedValue({
            id: mockLeadId,
            title: "Заявка",
            status: "NEW",
            priority: "HIGH",
            summary: "Резюме по заявке",
            leadScore: 85,
            category: "crm_integration",
            intent: "request",
            customerType: "b2b",
            updatedAt: new Date(),
          }),
        },
        activityLog: { create: vi.fn().mockResolvedValue({}) },
      }),
    );

    (prisma.automationEvent.findFirst as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: "event-legacy",
      payload: { title: "Заявка", summary: "Резюме", url: null },
    });

    await service.applyAnalysis(mockLeadId, applyInput, mockUser);

    expect(prisma.automationEvent.updateMany).not.toHaveBeenCalled();
  });

  it("отклоняет несуществующий лид", async () => {
    const service = makeService();
    (prisma.lead.findFirst as ReturnType<typeof vi.fn>).mockResolvedValue(null);

    await expect(service.applyAnalysis("missing-lead", applyInput, mockUser)).rejects.toMatchObject(
      { code: "NOT_FOUND" },
    );
  });

  it("отклоняет невалидную категорию (остаётся значение лида)", async () => {
    const service = makeService();
    (prisma.lead.findFirst as ReturnType<typeof vi.fn>).mockResolvedValue({
      ...mockLead,
      category: "crm_integration" as const,
    });

    const txUpdate = vi.fn().mockResolvedValue({
      ...mockLead,
      category: "crm_integration" as const,
      updatedAt: new Date(),
    });
    const txCreate = vi.fn().mockResolvedValue({});
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- Prisma mock type is complex; any is acceptable for test double
    (prisma.$transaction as any).mockImplementation(async (callback: any) => {
      const tx = { lead: { update: txUpdate }, activityLog: { create: txCreate } };
      return callback(tx);
    });

    const result = await service.applyAnalysis(
      mockLeadId,
      {
        ...applyInput,
        category: "invalid_category" as const,
      },
      mockUser,
    );

    expect(result.lead.category).toBe("crm_integration" as const); // старое значение сохранено
  });

  it("отклоняет leadScore вне диапазона 0-100", async () => {
    const service = makeService();
    (prisma.lead.findFirst as ReturnType<typeof vi.fn>).mockResolvedValue(mockLead);

    const txUpdate = vi.fn().mockResolvedValue({
      ...mockLead,
      leadScore: null,
      updatedAt: new Date(),
    });
    const txCreate = vi.fn().mockResolvedValue({});
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- Prisma mock type is complex; any is acceptable for test double
    (prisma.$transaction as any).mockImplementation(async (callback: any) => {
      const tx = { lead: { update: txUpdate }, activityLog: { create: txCreate } };
      return callback(tx);
    });

    // leadScore = 150 должен быть отклонён, остаётся старый (null)
    const result = await service.applyAnalysis(
      mockLeadId,
      {
        ...applyInput,
        leadScore: 150,
      },
      mockUser,
    );

    expect(result.lead.leadScore).toBeNull();
  });

  it("частичное обновление: меняются только переданные поля", async () => {
    const service = makeService();
    const leadWithValues = {
      ...mockLead,
      summary: "Старое резюме",
      leadScore: 42,
      category: "web_app" as const,
      intent: "question" as const,
      customerType: "b2c" as const,
    };
    (prisma.lead.findFirst as ReturnType<typeof vi.fn>).mockResolvedValue(leadWithValues);

    const txUpdate = vi.fn().mockResolvedValue({
      ...leadWithValues,
      priority: "HIGH" as const,
      updatedAt: new Date(),
    });
    const txCreate = vi.fn().mockResolvedValue({});
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- Prisma mock type is complex; any is acceptable for test double
    (prisma.$transaction as any).mockImplementation(async (callback: any) => {
      const tx = { lead: { update: txUpdate }, activityLog: { create: txCreate } };
      return callback(tx);
    });

    const result = await service.applyAnalysis(mockLeadId, { priority: "HIGH" }, mockUser);

    expect(result.lead.priority).toBe("HIGH");
    expect(result.lead.summary).toBe("Старое резюме");

    const updateData = txUpdate.mock.calls[0]![0].data;
    expect(updateData).toEqual({
      summary: "Старое резюме",
      leadScore: 42,
      category: "web_app",
      intent: "question",
      customerType: "b2c",
      priority: "HIGH",
      updatedById: "user-1",
    });

    // Флаги логируются только для полей, реально присутствовавших во входе.
    const metadata = txCreate.mock.calls[0]![0].data.metadata;
    expect(metadata).toEqual({
      summary: false,
      leadScore: false,
      category: false,
      intent: false,
      customerType: false,
      priority: true,
      scoreBreakdown: false,
    });
  });

  it("summary: null очищает существующее резюме", async () => {
    const service = makeService();
    const leadWithSummary = { ...mockLead, summary: "Старое резюме" };
    (prisma.lead.findFirst as ReturnType<typeof vi.fn>).mockResolvedValue(leadWithSummary);

    const txUpdate = vi
      .fn()
      .mockImplementation(async (args: { data: { summary: string | null } }) => ({
        ...leadWithSummary,
        summary: args.data.summary,
        updatedAt: new Date(),
      }));
    const txCreate = vi.fn().mockResolvedValue({});
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- Prisma mock type is complex; any is acceptable for test double
    (prisma.$transaction as any).mockImplementation(async (callback: any) => {
      const tx = { lead: { update: txUpdate }, activityLog: { create: txCreate } };
      return callback(tx);
    });

    const result = await service.applyAnalysis(mockLeadId, { summary: null }, mockUser);

    expect(txUpdate.mock.calls[0]![0].data.summary).toBeNull();
    expect(result.lead.summary).toBeNull();
    expect(txCreate.mock.calls[0]![0].data.metadata.summary).toBe(true);
  });

  it("отсутствующий summary сохраняет существующее резюме", async () => {
    const service = makeService();
    const leadWithSummary = { ...mockLead, summary: "Старое резюме" };
    (prisma.lead.findFirst as ReturnType<typeof vi.fn>).mockResolvedValue(leadWithSummary);

    const txUpdate = vi.fn().mockResolvedValue({
      ...leadWithSummary,
      leadScore: 10,
      updatedAt: new Date(),
    });
    const txCreate = vi.fn().mockResolvedValue({});
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- Prisma mock type is complex; any is acceptable for test double
    (prisma.$transaction as any).mockImplementation(async (callback: any) => {
      const tx = { lead: { update: txUpdate }, activityLog: { create: txCreate } };
      return callback(tx);
    });

    const result = await service.applyAnalysis(mockLeadId, { leadScore: 10 }, mockUser);

    const updateData = txUpdate.mock.calls[0]![0].data;
    expect(updateData.summary).toBe("Старое резюме");
    expect(result.lead.summary).toBe("Старое резюме");
    expect(updateData.leadScore).toBe(10);
  });

  it("сохраняет переданный scoreBreakdown и логирует флаг", async () => {
    const service = makeService();
    (prisma.lead.findFirst as ReturnType<typeof vi.fn>).mockResolvedValue(mockLead);

    const txUpdate = vi.fn().mockResolvedValue({ ...mockLead, updatedAt: new Date() });
    const txCreate = vi.fn().mockResolvedValue({});
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- Prisma mock type is complex; any is acceptable for test double
    (prisma.$transaction as any).mockImplementation(async (callback: any) => {
      const tx = { lead: { update: txUpdate }, activityLog: { create: txCreate } };
      return callback(tx);
    });

    const scoreBreakdown = { relevance: 80, urgency: 60 };
    await service.applyAnalysis(mockLeadId, { ...applyInput, scoreBreakdown }, mockUser);

    const updateData = txUpdate.mock.calls[0]![0].data;
    expect(updateData.scoreBreakdown).toEqual(scoreBreakdown);
    expect(txCreate.mock.calls[0]![0].data.metadata.scoreBreakdown).toBe(true);
  });

  it("отсутствующий scoreBreakdown не попадает в update data и не затирает значение", async () => {
    const service = makeService();
    (prisma.lead.findFirst as ReturnType<typeof vi.fn>).mockResolvedValue({
      ...mockLead,
      scoreBreakdown: { relevance: 42 },
    });

    const txUpdate = vi.fn().mockResolvedValue({ ...mockLead, updatedAt: new Date() });
    const txCreate = vi.fn().mockResolvedValue({});
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- Prisma mock type is complex; any is acceptable for test double
    (prisma.$transaction as any).mockImplementation(async (callback: any) => {
      const tx = { lead: { update: txUpdate }, activityLog: { create: txCreate } };
      return callback(tx);
    });

    await service.applyAnalysis(mockLeadId, { priority: "HIGH" }, mockUser);

    const updateData = txUpdate.mock.calls[0]![0].data;
    expect(updateData).not.toHaveProperty("scoreBreakdown");
    expect(txCreate.mock.calls[0]![0].data.metadata.scoreBreakdown).toBe(false);
  });

  it("scoreBreakdown: null очищает поле через Prisma.DbNull", async () => {
    const service = makeService();
    (prisma.lead.findFirst as ReturnType<typeof vi.fn>).mockResolvedValue({
      ...mockLead,
      scoreBreakdown: { relevance: 42 },
    });

    const txUpdate = vi.fn().mockResolvedValue({ ...mockLead, updatedAt: new Date() });
    const txCreate = vi.fn().mockResolvedValue({});
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- Prisma mock type is complex; any is acceptable for test double
    (prisma.$transaction as any).mockImplementation(async (callback: any) => {
      const tx = { lead: { update: txUpdate }, activityLog: { create: txCreate } };
      return callback(tx);
    });

    await service.applyAnalysis(mockLeadId, { scoreBreakdown: null }, mockUser);

    const updateData = txUpdate.mock.calls[0]![0].data;
    expect(updateData.scoreBreakdown).toBe(Prisma.DbNull);
    expect(txCreate.mock.calls[0]![0].data.metadata.scoreBreakdown).toBe(true);
  });
});

describe("AIService.getHistory", () => {
  it("возвращает пагинированную историю для workspace пользователя", async () => {
    const service = makeService();

    const mockItems = [
      {
        id: "a-1",
        leadId: mockLeadId,
        provider: "mock" as const,
        model: "mock" as const,
        status: "SUCCESS" as const,
        // Old rows may still carry a full result; Prisma mocks ignore `select`,
        // so this proves the service never maps resultJson into the response.
        resultJson: {
          summary: "s",
          extractedContacts: [{ name: "Ivan", email: "ivan@example.com" }],
          draftReply: "Draft",
        },
        promptHash: "hash1",
        tokensInput: 10,
        tokensOutput: 20,
        durationMs: 100,
        errorMessage: null,
        createdAt: new Date(),
      },
    ];

    vi.spyOn(prisma.aIAnalysis, "findMany").mockResolvedValue(mockItems);
    vi.spyOn(prisma.aIAnalysis, "count").mockResolvedValue(1);

    const result = await service.getHistory(mockUser, { page: 1, limit: 20 });

    expect(result.items).toHaveLength(1);
    expect(result.items[0]!.provider).toBe("mock" as const);
    expect(result.items[0]!.promptHash).toBe("hash1");
    expect(result.items[0]!.tokensInput).toBe(10);
    expect(result.items[0]!.tokensOutput).toBe(20);
    expect(result.items[0]!.durationMs).toBe(100);
    expect(result.items[0]!.errorMessage).toBeNull();
    expect(result.items[0]).not.toHaveProperty("resultJson");
    expect(JSON.stringify(result.items[0])).not.toContain("extractedContacts");
    expect(JSON.stringify(result.items[0])).not.toContain("draftReply");
    expect(result.pagination).toEqual({
      page: 1,
      limit: 20,
      total: 1,
      totalPages: 1,
    });

    const findCall = (prisma.aIAnalysis.findMany as ReturnType<typeof vi.fn>).mock.calls[0]![0];
    expect(findCall.select.resultJson).toBeUndefined();
    expect(findCall.where.lead.workspaceId).toBe("workspace-1");
  });

  it("фильтрует по leadId если передан", async () => {
    const service = makeService();

    vi.spyOn(prisma.aIAnalysis, "findMany").mockResolvedValue([]);
    vi.spyOn(prisma.aIAnalysis, "count").mockResolvedValue(0);

    await service.getHistory(mockUser, {
      page: 1,
      limit: 20,
      leadId: mockLeadId,
    });

    const whereArg = (prisma.aIAnalysis.findMany as ReturnType<typeof vi.fn>).mock.calls[0]![0]
      .where;
    expect(whereArg.lead.id).toBe(mockLeadId);
    expect(whereArg.lead.workspaceId).toBe("workspace-1");
  });

  it("пагинация: page минимум 1, limit максимум 100", async () => {
    const service = makeService();

    vi.spyOn(prisma.aIAnalysis, "findMany").mockResolvedValue([]);
    vi.spyOn(prisma.aIAnalysis, "count").mockResolvedValue(0);

    await service.getHistory(mockUser, { page: 0, limit: 999 });

    const call = (prisma.aIAnalysis.findMany as ReturnType<typeof vi.fn>).mock.calls[0]![0];
    expect(call.skip).toBe(0); // page 0 -> max(1, 0) = 1 -> skip 0
    expect(call.take).toBe(100); // limit clamped to 100
  });

  it("сортировка по createdAt DESC", async () => {
    const service = makeService();

    vi.spyOn(prisma.aIAnalysis, "findMany").mockResolvedValue([]);
    vi.spyOn(prisma.aIAnalysis, "count").mockResolvedValue(0);

    await service.getHistory(mockUser, { page: 1, limit: 20 });

    const orderBy = (prisma.aIAnalysis.findMany as ReturnType<typeof vi.fn>).mock.calls[0]![0]
      .orderBy;
    expect(orderBy).toEqual({ createdAt: "desc" });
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
      id: mockLeadId,
    });

    await expect(
      service.analyze({ text: "Текст", leadId: mockLeadId }, adminUser),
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
      id: mockLeadId,
    });

    await expect(
      service.analyze({ text: "Текст", leadId: mockLeadId }, adminUser),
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
      id: mockLeadId,
    });

    let thrown: unknown;
    try {
      await service.analyze({ text: "Текст", leadId: mockLeadId }, adminUser);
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

describe("AIService per-attempt history (D-010)", () => {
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

  beforeEach(() => {
    // Outer beforeEach only clears calls; reset implementations set by previous tests.
    (prisma.aIAnalysis.create as ReturnType<typeof vi.fn>).mockReset();
  });

  it("HTTP 500: по одной FAILED-записи на попытку, тело ответа не утекает", async () => {
    const analyze = vi.fn().mockRejectedValue(
      new AIProviderError("AI provider error: 500 SECRET_BODY_MARKER", { status: 500 }),
    );
    const service = new AIService({
      name: "http-error",
      model: "http-model",
      analyze,
      generateReply: vi.fn(),
    });
    (prisma.lead.findFirst as ReturnType<typeof vi.fn>).mockResolvedValue({ id: mockLeadId });

    let thrown: unknown;
    try {
      await service.analyze({ text: "Текст", leadId: mockLeadId }, adminUser);
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toMatchObject({
      code: "AI_PROVIDER_ERROR",
      details: { cause: "PROVIDER_HTTP_500" },
    });
    expect((thrown as Error).message).not.toContain("SECRET_BODY_MARKER");
    expect(JSON.stringify((thrown as { details?: unknown }).details)).not.toContain(
      "SECRET_BODY_MARKER",
    );

    expect(analyze).toHaveBeenCalledTimes(2);
    const calls = createCalls();
    expect(calls).toHaveLength(2);

    for (const [arg] of calls) {
      expect(arg.data.status).toBe("FAILED");
      expect(arg.data.errorMessage).toBe("PROVIDER_HTTP_500");
      expect(arg.data.resultJson).toBe(Prisma.DbNull);
      expect(arg.data.tokensInput).toBeNull();
      expect(arg.data.tokensOutput).toBeNull();
      expect(typeof arg.data.durationMs).toBe("number");
      expect(arg.data.durationMs).toBeGreaterThanOrEqual(0);
      expect(arg.data.lead.connect.id).toBe(mockLeadId);
    }

    const persisted = calls
      .map(([arg]) =>
        [
          arg.data.provider,
          arg.data.model,
          arg.data.promptHash,
          arg.data.errorMessage,
        ].join("|"),
      )
      .join("\n");
    expect(persisted).not.toContain("SECRET_BODY_MARKER");
  });

  it("FAILED (AI_INVALID_RESPONSE) → SUCCESS: ровно две записи по порядку", async () => {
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
    (prisma.lead.findFirst as ReturnType<typeof vi.fn>).mockResolvedValue({ id: mockLeadId });

    const result = await service.analyze(
      { text: "Текст", leadId: mockLeadId },
      adminUser,
    );

    expect(result.analysis.summary).toBe("Резюме");
    expect(analyze).toHaveBeenCalledTimes(2);

    const calls = createCalls();
    expect(calls.map(([arg]) => arg.data.status)).toEqual(["FAILED", "SUCCESS"]);
    expect(calls[0]![0].data.errorMessage).toBe("AI_INVALID_RESPONSE");
    expect(calls[1]![0].data.errorMessage).toBeNull();
    for (const [arg] of calls) {
      expect(typeof arg.data.durationMs).toBe("number");
      expect(arg.data.durationMs).toBeGreaterThanOrEqual(0);
    }
  });

  it("FAILED → FAILED → SUCCESS: три независимые записи", async () => {
    const analyze = vi
      .fn()
      .mockRejectedValueOnce(
        new AIProviderError("AI provider error: 503 SECRET_BODY_MARKER", { status: 503 }),
      )
      .mockResolvedValueOnce({
        result: { draftReply: "" },
        tokensInput: 1,
        tokensOutput: 1,
      })
      .mockResolvedValueOnce({
        result: { draftReply: "Готовый ответ" },
        tokensInput: 2,
        tokensOutput: 2,
      });
    const service = new AIService(
      {
        name: "flaky-3",
        model: "flaky-3-model",
        analyze: vi.fn(),
        generateReply: analyze,
      },
      2,
    );
    (prisma.lead.findFirst as ReturnType<typeof vi.fn>).mockResolvedValue({ id: mockLeadId });

    const result = await service.generateReply(
      { text: "Текст", leadId: mockLeadId },
      adminUser,
    );

    expect(result.draftReply).toBe("Готовый ответ");
    expect(analyze).toHaveBeenCalledTimes(3);

    const calls = createCalls();
    expect(calls.map(([arg]) => arg.data.status)).toEqual(["FAILED", "FAILED", "SUCCESS"]);
    expect(calls[0]![0].data.errorMessage).toBe("PROVIDER_HTTP_503");
    expect(calls[1]![0].data.errorMessage).toBe("AI_INVALID_RESPONSE");
    expect(calls[2]![0].data.errorMessage).toBeNull();
    for (const [arg] of calls) {
      expect(typeof arg.data.durationMs).toBe("number");
      expect(arg.data.durationMs).toBeGreaterThanOrEqual(0);
    }
  });

  it("AbortError: FAILED(AI_TIMEOUT) на каждую попытку и AI_TIMEOUT на выходе", async () => {
    const analyze = vi.fn().mockRejectedValue(new DOMException("aborted", "AbortError"));
    const service = new AIService({
      name: "timeout",
      model: "timeout-model",
      analyze,
      generateReply: vi.fn(),
    });
    (prisma.lead.findFirst as ReturnType<typeof vi.fn>).mockResolvedValue({ id: mockLeadId });

    await expect(
      service.analyze({ text: "Текст", leadId: mockLeadId }, adminUser),
    ).rejects.toMatchObject({ code: "AI_TIMEOUT" });

    expect(analyze).toHaveBeenCalledTimes(2);
    const calls = createCalls();
    expect(calls).toHaveLength(2);
    for (const [arg] of calls) {
      expect(arg.data.status).toBe("FAILED");
      expect(arg.data.errorMessage).toBe("AI_TIMEOUT");
      expect(typeof arg.data.durationMs).toBe("number");
      expect(arg.data.durationMs).toBeGreaterThanOrEqual(0);
    }
  });

  it("durationMs считается от начала каждой попытки", async () => {
    const analyze = vi
      .fn()
      .mockRejectedValue(new AIProviderError("AI provider error: 503", { status: 503 }));
    const service = new AIService({
      name: "duration",
      model: "duration-model",
      analyze,
      generateReply: vi.fn(),
    });
    (prisma.lead.findFirst as ReturnType<typeof vi.fn>).mockResolvedValue({ id: mockLeadId });

    // По попытке: deadline, remaining, start -> замер durationMs, затем
    // Date.now() в waitBeforeRetry. Пауза перед повтором виртуальное время
    // не двигает. У попыток дедлайн 1000 и 1100: у второй остаётся бюджет
    // сверх минимального, поэтому пропуск повтора сюда не вмешивается.
    const clock = [1000, 1000, 1000, 1012, 1000, 1100, 5000, 5033];
    let tick = 0;
    vi.spyOn(Date, "now").mockImplementation(() => clock[tick++] ?? 5033);

    await expect(
      service.analyze({ text: "Текст", leadId: mockLeadId }, adminUser),
    ).rejects.toMatchObject({ code: "AI_PROVIDER_ERROR" });

    // 8 обращений: по 4 на попытку (дедлайн, remaining, start, замер/wait).
    expect(tick).toBe(8);
    expect(createCalls().map(([arg]) => arg.data.durationMs)).toEqual([12, 33]);
  });

  it("ошибка записи FAILED не маскирует ошибку провайдера и не логирует тело", async () => {
    const analyze = vi
      .fn()
      .mockRejectedValue(new AIProviderError("AI provider error: 500 SECRET_BODY_MARKER", { status: 500 }));
    const service = new AIService({
      name: "http-error-db-down",
      model: "http-model",
      analyze,
      generateReply: vi.fn(),
    });
    (prisma.lead.findFirst as ReturnType<typeof vi.fn>).mockResolvedValue({ id: mockLeadId });
    (prisma.aIAnalysis.create as ReturnType<typeof vi.fn>).mockRejectedValue(
      new Error("database rejected SECRET_BODY_MARKER"),
    );
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});

    await expect(
      service.analyze({ text: "Текст", leadId: mockLeadId }, adminUser),
    ).rejects.toMatchObject({
      code: "AI_PROVIDER_ERROR",
      details: { cause: "PROVIDER_HTTP_500" },
    });

    expect(consoleError).toHaveBeenCalled();
    const logged = consoleError.mock.calls
      .map((args) => args.map((value) => String(value)).join(" "))
      .join("\n");
    expect(logged).not.toContain("SECRET_BODY_MARKER");
    expect(logged).not.toContain("Текст");
  });

  it("ошибка записи SUCCESS распространяется как есть: без FAILED-записи и без повторного вызова провайдера", async () => {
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
    (prisma.lead.findFirst as ReturnType<typeof vi.fn>).mockResolvedValue({ id: mockLeadId });

    const dbError = new Error("database down");
    (prisma.aIAnalysis.create as ReturnType<typeof vi.fn>).mockRejectedValue(dbError);
    vi.spyOn(console, "error").mockImplementation(() => {});

    let thrown: unknown;
    try {
      await service.analyze({ text: "Текст", leadId: mockLeadId }, adminUser);
    } catch (error) {
      thrown = error;
    }

    // Ошибка не подменяется на AppError: handleApiError вернёт 500 без деталей.
    expect(thrown).toBe(dbError);
    expect(thrown).not.toBeInstanceOf(AppError);
    expect(analyze).toHaveBeenCalledTimes(1);

    const calls = createCalls();
    expect(calls).toHaveLength(1);
    expect(calls[0]![0].data.status).toBe("SUCCESS");
    expect(calls.some(([arg]) => arg.data.status === "FAILED")).toBe(false);
  });

  it("generateReply: ошибка записи SUCCESS — один вызов провайдера и ноль FAILED-записей", async () => {
    const generateReply = vi.fn().mockResolvedValue({
      result: { draftReply: "Готовый ответ" },
      tokensInput: 1,
      tokensOutput: 1,
    });
    const service = new AIService({
      name: "reply-success-save-failure",
      model: "reply-save-model",
      analyze: vi.fn(),
      generateReply,
    });
    (prisma.lead.findFirst as ReturnType<typeof vi.fn>).mockResolvedValue({ id: mockLeadId });

    const dbError = new Error("database down");
    (prisma.aIAnalysis.create as ReturnType<typeof vi.fn>).mockRejectedValue(dbError);

    let thrown: unknown;
    try {
      await service.generateReply({ text: "Текст", leadId: mockLeadId }, adminUser);
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBe(dbError);
    expect(thrown).not.toBeInstanceOf(AppError);
    expect(generateReply).toHaveBeenCalledTimes(1);

    const calls = createCalls();
    expect(calls).toHaveLength(1);
    expect(calls[0]![0].data.status).toBe("SUCCESS");
  });

  it("ошибки до цикла (validation / AI_NOT_CONFIGURED / NOT_FOUND) не создают записей", async () => {
    const noProvider = new AIService();

    await expect(
      noProvider.analyze({ text: "", leadId: mockLeadId }, mockUser),
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });

    (prisma.lead.findFirst as ReturnType<typeof vi.fn>).mockResolvedValue({ id: mockLeadId });
    await expect(
      noProvider.analyze({ text: "Текст", leadId: mockLeadId }, mockUser),
    ).rejects.toMatchObject({ code: "AI_NOT_CONFIGURED" });

    (prisma.lead.findFirst as ReturnType<typeof vi.fn>).mockResolvedValueOnce(null);
    await expect(
      noProvider.generateReply({ text: "Текст", leadId: "missing-lead" }, mockUser),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });

    expect(prisma.aIAnalysis.create).not.toHaveBeenCalled();
  });

  it("AppError из provider.analyze: одна FAILED-запись PROVIDER_ERROR и исходная ошибка пробрасывается", async () => {
    const providerError = new AppError("AI_NOT_CONFIGURED", "provider failed internally");
    const analyze = vi.fn().mockRejectedValue(providerError);
    const service = new AIService({
      name: "app-error",
      model: "app-error-model",
      analyze,
      generateReply: vi.fn(),
    });
    (prisma.lead.findFirst as ReturnType<typeof vi.fn>).mockResolvedValue({ id: mockLeadId });

    let thrown: unknown;
    try {
      await service.analyze({ text: "Текст", leadId: mockLeadId }, adminUser);
    } catch (error) {
      thrown = error;
    }

    // The original AppError still propagates unchanged.
    expect(thrown).toBe(providerError);
    expect(thrown).toMatchObject({ code: "AI_NOT_CONFIGURED" });
    expect(analyze).toHaveBeenCalledTimes(1);

    const calls = createCalls();
    expect(calls).toHaveLength(1);
    expect(calls[0]![0].data.status).toBe("FAILED");
    expect(calls[0]![0].data.errorMessage).toBe("PROVIDER_ERROR");
  });

  it("AppError из provider.generateReply: одна FAILED-запись PROVIDER_ERROR и исходная ошибка пробрасывается", async () => {
    const providerError = new AppError("AI_NOT_CONFIGURED", "provider failed internally");
    const generateReply = vi.fn().mockRejectedValue(providerError);
    const service = new AIService({
      name: "reply-app-error",
      model: "reply-app-error-model",
      analyze: vi.fn(),
      generateReply,
    });
    (prisma.lead.findFirst as ReturnType<typeof vi.fn>).mockResolvedValue({ id: mockLeadId });

    let thrown: unknown;
    try {
      await service.generateReply({ text: "Текст", leadId: mockLeadId }, adminUser);
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBe(providerError);
    expect(thrown).toMatchObject({ code: "AI_NOT_CONFIGURED" });
    expect(generateReply).toHaveBeenCalledTimes(1);

    const calls = createCalls();
    expect(calls).toHaveLength(1);
    expect(calls[0]![0].data.status).toBe("FAILED");
    expect(calls[0]![0].data.errorMessage).toBe("PROVIDER_ERROR");
  });
});

describe("computeBackoffMs", () => {
  it("exponential from base 500", () => {
    expect(computeBackoffMs({ attempt: 0 })).toBe(500);
    expect(computeBackoffMs({ attempt: 1 })).toBe(1000);
    expect(computeBackoffMs({ attempt: 2 })).toBe(2000);
  });

  it("honours Retry-After when present", () => {
    expect(computeBackoffMs({ attempt: 1, retryAfterMs: 1234 })).toBe(1234);
  });

  it("ignores invalid / non-positive Retry-After", () => {
    expect(computeBackoffMs({ attempt: 1, retryAfterMs: -100 })).toBe(1000);
    expect(computeBackoffMs({ attempt: 1, retryAfterMs: NaN })).toBe(1000);
    expect(computeBackoffMs({ attempt: 1, retryAfterMs: null })).toBe(1000);
  });

  it("clamps Retry-After to the hard cap", () => {
    expect(computeBackoffMs({ attempt: 0, retryAfterMs: 10 * 60_000 })).toBe(30_000);
  });
});

describe("parseRetryAfterMs", () => {
  it("parses delta-seconds", () => {
    expect(parseRetryAfterMs("7")).toBe(7000);
  });

  it("parses an HTTP-date relative to now", () => {
    const now = Date.parse("2026-12-06T10:00:00Z");
    const at = new Date(now + 5000).toUTCString();
    expect(parseRetryAfterMs(at, now)).toBe(5000);
  });

  it("returns 0 for empty, negative, or garbage", () => {
    expect(parseRetryAfterMs(null)).toBe(0);
    expect(parseRetryAfterMs("  ")).toBe(0);
    expect(parseRetryAfterMs("-3")).toBe(0);
    expect(parseRetryAfterMs("soon")).toBe(0);
  });

  it("caps absurdly large values", () => {
    expect(parseRetryAfterMs("99999")).toBe(120_000);
  });
});

describe("AIService retry policy (G.8.4)", () => {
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

  function buildService(analyze: AIProvider["analyze"]) {
    return new AIService({
      name: "retry-policy",
      model: "retry-model",
      analyze,
      generateReply: vi.fn(),
    });
  }

  beforeEach(() => {
    (prisma.aIAnalysis.create as ReturnType<typeof vi.fn>).mockReset();
    (prisma.lead.findFirst as ReturnType<typeof vi.fn>).mockResolvedValue({ id: mockLeadId });
  });

  it("401: одна попытка, одна FAILED-запись, AI_PROVIDER_ERROR", async () => {
    const analyze = vi
      .fn()
      .mockRejectedValue(new AIProviderError("AI provider error: HTTP 401", { status: 401 }));
    const service = buildService(analyze);

    let thrown: unknown;
    try {
      await service.analyze({ text: "Текст", leadId: mockLeadId }, adminUser);
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toMatchObject({
      code: "AI_PROVIDER_ERROR",
      details: { cause: "PROVIDER_HTTP_401" },
    });
    expect(analyze).toHaveBeenCalledTimes(1);

    const calls = createCalls();
    expect(calls).toHaveLength(1);
    expect(calls[0]![0].data.status).toBe("FAILED");
    expect(calls[0]![0].data.errorMessage).toBe("PROVIDER_HTTP_401");
  });

  it("Retry-After honoured: пауза не меньше retryAfterMs", async () => {
    const delay = vi.spyOn(globalThis, "setTimeout").mockImplementation((fn: () => void) => { fn(); return 0 as never; });
    const analyze = vi
      .fn()
      .mockRejectedValueOnce(
        new AIProviderError("AI provider error: HTTP 429", { status: 429, retryAfterMs: 2000 }),
      )
      .mockResolvedValueOnce({
        result: validAnalysis,
        tokensInput: 1,
        tokensOutput: 1,
      });
    const service = new AIService(
      { name: "retry-policy", model: "retry-model", analyze, generateReply: vi.fn() },
      3,
      30_000,
    );

    await expect(
      service.analyze({ text: "Текст", leadId: mockLeadId }, adminUser),
    ).resolves.toBeTruthy();

    const waits = delay.mock.calls.map((c) => c[1]).filter((ms) => typeof ms === "number" && ms === 2000);
    expect(waits.length).toBeGreaterThanOrEqual(1);
    delay.mockRestore();
  });

  it("429 без Retry-After: экспоненциальная пауза (500ms) между попытками", async () => {
    const delay = vi.spyOn(globalThis, "setTimeout").mockImplementation((fn: () => void) => { fn(); return 0 as never; });
    const analyze = vi
      .fn()
      .mockRejectedValueOnce(new AIProviderError("AI provider error: HTTP 429", { status: 429 }))
      .mockResolvedValueOnce({ result: validAnalysis, tokensInput: 1, tokensOutput: 1 });
    const service = new AIService(
      { name: "retry-policy", model: "retry-model", analyze, generateReply: vi.fn() },
      3,
      30_000,
    );

    await expect(
      service.analyze({ text: "Текст", leadId: mockLeadId }, adminUser),
    ).resolves.toBeTruthy();

    const waits = delay.mock.calls.map((c) => c[1]).filter((ms) => ms === 500);
    expect(waits.length).toBeGreaterThanOrEqual(1);
    delay.mockRestore();
  });

  it("Retry-After больше бюджета дедлайна: пауза не выполняется, попытка продолжается без sleep", async () => {
    const delay = vi.spyOn(globalThis, "setTimeout").mockImplementation((fn: () => void) => { fn(); return 0 as never; });
    const analyze = vi
      .fn()
      .mockRejectedValueOnce(
        new AIProviderError("AI provider error: HTTP 429", { status: 429, retryAfterMs: 60_000 }),
      )
      .mockResolvedValueOnce({ result: validAnalysis, tokensInput: 1, tokensOutput: 1 });
    const service = new AIService(
      { name: "retry-policy", model: "retry-model", analyze, generateReply: vi.fn() },
      3,
      5_000,
    );

    let ok = false;
    try {
      await service.analyze({ text: "Текст", leadId: mockLeadId }, adminUser);
      ok = true;
    } catch {
      ok = false;
    }

    const bigWaits = delay.mock.calls.map((c) => c[1]).filter((ms) => ms === 60_000);
    expect(bigWaits.length).toBe(0);
    expect(ok).toBe(true);
    delay.mockRestore();
  });

  it("generateReply 429 с Retry-After: пауза не меньше retryAfterMs", async () => {
    const delay = vi.spyOn(globalThis, "setTimeout").mockImplementation((fn: () => void) => { fn(); return 0 as never; });
    const generateReply = vi
      .fn()
      .mockRejectedValueOnce(
        new AIProviderError("AI provider error: HTTP 429", { status: 429, retryAfterMs: 1500 }),
      )
      .mockResolvedValueOnce({ result: { draftReply: "Ответ" }, tokensInput: 1, tokensOutput: 1 });
    const service = new AIService(
      { name: "retry-policy", model: "retry-model", analyze: vi.fn(), generateReply },
      3,
      30_000,
    );

    await expect(
      service.generateReply({ text: "Текст", leadId: mockLeadId }, adminUser),
    ).resolves.toBeTruthy();

    const waits = delay.mock.calls.map((c) => c[1]).filter((ms) => ms === 1500);
    expect(waits.length).toBeGreaterThanOrEqual(1);
    delay.mockRestore();
  });

  it("429: две попытки", async () => {
    const analyze = vi
      .fn()
      .mockRejectedValue(new AIProviderError("AI provider error: HTTP 429", { status: 429 }));
    const service = buildService(analyze);

    await expect(
      service.analyze({ text: "Текст", leadId: mockLeadId }, adminUser),
    ).rejects.toMatchObject({ code: "AI_PROVIDER_ERROR" });

    expect(analyze).toHaveBeenCalledTimes(2);
    expect(createCalls()).toHaveLength(2);
  });

  it("сетевая TypeError: две попытки, PROVIDER_NETWORK", async () => {
    const analyze = vi.fn().mockRejectedValue(new TypeError("fetch failed"));
    const service = buildService(analyze);

    let thrown: unknown;
    try {
      await service.analyze({ text: "Текст", leadId: mockLeadId }, adminUser);
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toMatchObject({
      code: "AI_PROVIDER_ERROR",
      details: { cause: "PROVIDER_NETWORK" },
    });
    expect(analyze).toHaveBeenCalledTimes(2);
  });

  it("invalid-response: два вызова и итоговый AI_INVALID_RESPONSE", async () => {
    const analyze = vi
      .fn()
      .mockRejectedValue(
        new AIProviderError("AI provider returned invalid JSON", { kind: "invalid-response" }),
      );
    const service = buildService(analyze);

    await expect(
      service.analyze({ text: "Текст", leadId: mockLeadId }, adminUser),
    ).rejects.toMatchObject({
      code: "AI_INVALID_RESPONSE",
      details: { cause: "AI_INVALID_RESPONSE" },
    });

    expect(analyze).toHaveBeenCalledTimes(2);
    const calls = createCalls();
    expect(calls).toHaveLength(2);
    for (const [arg] of calls) {
      expect(arg.data.status).toBe("FAILED");
      expect(arg.data.errorMessage).toBe("AI_INVALID_RESPONSE");
    }
  });

  it("слишком большое тело ответа: одна попытка, AI_PROVIDER_ERROR", async () => {
    const analyze = vi
      .fn()
      .mockRejectedValue(new AIProviderError("AI provider response body too large"));
    const service = buildService(analyze);

    await expect(
      service.analyze({ text: "Текст", leadId: mockLeadId }, adminUser),
    ).rejects.toMatchObject({
      code: "AI_PROVIDER_ERROR",
      details: { cause: "PROVIDER_ERROR" },
    });

    expect(analyze).toHaveBeenCalledTimes(1);
    expect(createCalls()).toHaveLength(1);
  });

  it("AbortError одной попытки: в истории AI_TIMEOUT, а не PROVIDER_ERROR", async () => {
    const analyze = vi.fn().mockRejectedValue(new DOMException("aborted", "AbortError"));
    const service = buildService(analyze);

    await expect(
      service.analyze({ text: "Текст", leadId: mockLeadId }, adminUser),
    ).rejects.toMatchObject({ code: "AI_TIMEOUT" });

    // Таймаут попытки сохраняет своё правило повтора: две попытки в рамках
    // общего дедлайна, и каждая запись истории несёт честный код AI_TIMEOUT.
    expect(analyze).toHaveBeenCalledTimes(2);
    const calls = createCalls();
    expect(calls).toHaveLength(2);
    for (const [arg] of calls) {
      expect(arg.data.status).toBe("FAILED");
      expect(arg.data.errorMessage).toBe("AI_TIMEOUT");
    }
  });

  it("generateReply AbortError одной попытки: в истории AI_TIMEOUT", async () => {
    const generateReply = vi.fn().mockRejectedValue(new DOMException("aborted", "AbortError"));
    const service = new AIService({
      name: "reply-timeout",
      model: "reply-timeout-model",
      analyze: vi.fn(),
      generateReply,
    });
    (prisma.lead.findFirst as ReturnType<typeof vi.fn>).mockResolvedValue({ id: mockLeadId });

    await expect(
      service.generateReply({ text: "Текст", leadId: mockLeadId }, adminUser),
    ).rejects.toMatchObject({ code: "AI_TIMEOUT" });

    expect(generateReply).toHaveBeenCalledTimes(2);
    const calls = createCalls();
    expect(calls).toHaveLength(2);
    for (const [arg] of calls) {
      expect(arg.data.status).toBe("FAILED");
      expect(arg.data.errorMessage).toBe("AI_TIMEOUT");
    }
  });

  it("сетевая TypeError: каждая попытка в истории помечена PROVIDER_NETWORK", async () => {
    const analyze = vi.fn().mockRejectedValue(new TypeError("fetch failed"));
    const service = buildService(analyze);

    await expect(
      service.analyze({ text: "Текст", leadId: mockLeadId }, adminUser),
    ).rejects.toMatchObject({
      code: "AI_PROVIDER_ERROR",
      details: { cause: "PROVIDER_NETWORK" },
    });

    expect(analyze).toHaveBeenCalledTimes(2);
    const calls = createCalls();
    expect(calls).toHaveLength(2);
    for (const [arg] of calls) {
      expect(arg.data.status).toBe("FAILED");
      expect(arg.data.errorMessage).toBe("PROVIDER_NETWORK");
    }
  });

  it("generateReply TypeError: в истории PROVIDER_NETWORK, на клиент AI_PROVIDER_ERROR", async () => {
    const generateReply = vi.fn().mockRejectedValue(new TypeError("fetch failed"));
    const service = new AIService({
      name: "reply-network",
      model: "reply-network-model",
      analyze: vi.fn(),
      generateReply,
    });
    (prisma.lead.findFirst as ReturnType<typeof vi.fn>).mockResolvedValue({ id: mockLeadId });

    await expect(
      service.generateReply({ text: "Текст", leadId: mockLeadId }, adminUser),
    ).rejects.toMatchObject({
      code: "AI_PROVIDER_ERROR",
      details: { cause: "PROVIDER_NETWORK" },
    });

    const calls = createCalls();
    expect(calls).toHaveLength(2);
    for (const [arg] of calls) {
      expect(arg.data.errorMessage).toBe("PROVIDER_NETWORK");
    }
  });

  it("TypeError после получения заголовков (чтение тела): PROVIDER_NETWORK в истории", async () => {
    // fetch резолвится заголовками, но чтение тела падает сетевой ошибкой —
    // ровно тот случай, когда TypeError бросается уже после ответа.
    const brokenResponse = {
      ok: true,
      status: 200,
      headers: new Headers(),
      body: null,
      arrayBuffer: () => Promise.reject(new TypeError("terminated")),
    } as unknown as Response;
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(brokenResponse));

    try {
      const provider = buildAIProvider(
        {
          baseUrl: "https://example.test/v1",
          apiKey: "test-key",
          model: "test-model",
          timeoutMs: 1000,
        },
        false,
      );
      const service = new AIService(provider, 1, 1000);

      await expect(
        service.analyze({ text: "Текст", leadId: mockLeadId }, adminUser),
      ).rejects.toMatchObject({
        code: "AI_PROVIDER_ERROR",
        details: { cause: "PROVIDER_NETWORK" },
      });

      const calls = createCalls();
      expect(calls.length).toBeGreaterThan(0);
      for (const [arg] of calls) {
        expect(arg.data.status).toBe("FAILED");
        expect(arg.data.errorMessage).toBe("PROVIDER_NETWORK");
      }
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("исчерпанный дедлайн пропускает повтор без FAILED-записи", async () => {
    let now = 1_000_000;
    vi.spyOn(Date, "now").mockImplementation(() => now);

    const analyze = vi.fn().mockImplementation(async () => {
      // Первая попытка «зависает» до конца общего бюджета (60_000 * 2).
      now += 120_000;
      throw new DOMException("aborted", "AbortError");
    });

    const service = new AIService(
      {
        name: "deadline",
        model: "deadline-model",
        analyze,
        generateReply: vi.fn(),
      },
      1,
      60_000,
    );

    await expect(
      service.analyze({ text: "Текст", leadId: mockLeadId }, adminUser),
    ).rejects.toMatchObject({ code: "AI_TIMEOUT" });

    expect(analyze).toHaveBeenCalledTimes(1);
    const calls = createCalls();
    expect(calls).toHaveLength(1);
    expect(calls[0]![0].data.status).toBe("FAILED");
    expect(calls[0]![0].data.errorMessage).toBe("AI_TIMEOUT");
  });

  it("передаёт провайдеру текст ровно с одной парой маркеров", async () => {
    const analyze = vi.fn().mockResolvedValue({
      result: validAnalysis,
      tokensInput: 1,
      tokensOutput: 1,
    });
    const service = buildService(analyze);

    await service.analyze({ text: "Обычный текст заявки", leadId: mockLeadId }, adminUser);

    expect(analyze).toHaveBeenCalledTimes(1);
    const input = analyze.mock.calls[0]![0] as { text: string };
    expect(input.text.match(/<<<USER_INPUT>>>/g)).toHaveLength(1);
    expect(input.text.match(/<<<END_USER_INPUT>>>/g)).toHaveLength(1);
    expect(input.text).toContain("Обычный текст заявки");
  });

  it("зависшее чтение тела ответа превращается в AI_TIMEOUT", async () => {
    const hangingResponse = {
      ok: true,
      status: 200,
      headers: new Headers(),
      body: null,
      arrayBuffer: () => new Promise<ArrayBuffer>(() => {}),
    } as unknown as Response;
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(hangingResponse));

    const provider = buildAIProvider(
      {
        baseUrl: "https://example.test/v1",
        apiKey: "test-key",
        model: "test-model",
        timeoutMs: 2000,
      },
      false,
    );
    const service = new AIService(provider, 0, 2000);

    vi.useFakeTimers();

    try {
      const pending = service.analyze({ text: "Текст", leadId: mockLeadId }, adminUser);
      const assertion = expect(pending).rejects.toMatchObject({ code: "AI_TIMEOUT" });

      await vi.advanceTimersByTimeAsync(2000);
      await assertion;

      const calls = createCalls();
      expect(calls).toHaveLength(1);
      expect(calls[0]![0].data.status).toBe("FAILED");
      expect(calls[0]![0].data.errorMessage).toBe("AI_TIMEOUT");
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });
});

describe("AIService without AI provider", () => {
  const lead = {
    id: mockLeadId,
    title: "Заявка",
    status: "NEW" as const,
    priority: "MEDIUM" as const,
    category: null,
    intent: null,
    customerType: null,
    summary: null,
    leadScore: null,
    workspaceId: "workspace-1",
    createdById: "user-1",
    updatedById: "user-1",
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  it("applyAnalysis does not require a provider", async () => {
    const service = new AIService();
    (prisma.lead.findFirst as ReturnType<typeof vi.fn>).mockResolvedValue(lead);

    const txUpdate = vi.fn().mockResolvedValue({ ...lead, updatedAt: new Date() });
    const txCreate = vi.fn().mockResolvedValue({});
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- Prisma mock type is complex; any is acceptable for test double
    (prisma.$transaction as any).mockImplementation(async (callback: any) => {
      const tx = { lead: { update: txUpdate }, activityLog: { create: txCreate } };
      return callback(tx);
    });

    const result = await service.applyAnalysis(
      mockLeadId,
      {
        summary: "Резюме по заявке",
        leadScore: 85,
        category: "crm_integration",
        intent: "request",
        customerType: "b2b",
        priority: "HIGH",
      },
      mockUser,
    );
    expect(result.lead.id).toBe(lead.id);
  });

  it("getHistory does not require a provider", async () => {
    const service = new AIService();
    vi.spyOn(prisma.aIAnalysis, "findMany").mockResolvedValue([]);
    vi.spyOn(prisma.aIAnalysis, "count").mockResolvedValue(0);

    const result = await service.getHistory(mockUser, { page: 1, limit: 20 });
    expect(result.pagination.total).toBe(0);
  });

  it("analyze without a provider fails with AI_NOT_CONFIGURED", async () => {
    const service = new AIService();
    (prisma.lead.findFirst as ReturnType<typeof vi.fn>).mockResolvedValue({ id: mockLeadId });

    await expect(
      service.analyze({ text: "Текст", leadId: mockLeadId }, mockUser),
    ).rejects.toMatchObject({ code: "AI_NOT_CONFIGURED" });
  });
});
