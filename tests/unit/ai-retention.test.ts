import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";

vi.mock("@/lib/database/prisma", () => ({
  prisma: {
    aIAnalysis: {
      updateMany: vi.fn(),
      deleteMany: vi.fn(),
      count: vi.fn(),
    },
    $transaction: vi.fn(),
  },
}));

import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/database/prisma";
import { AIService } from "@/services/ai.service";
import {
  AIRetentionConfigError,
  DEFAULT_AI_RETENTION_PURGE_DAYS,
  DEFAULT_AI_RETENTION_SUCCESS_DAYS,
  computeRetentionCutoffs,
  parseRetentionConfig,
} from "@/lib/ai/retention";

const DAY_MS = 24 * 60 * 60 * 1000;
const NOW = new Date("2026-12-06T00:00:00.000Z");

function mockCounts(deleted: number, scrubbed: number) {
  (prisma.aIAnalysis.count as ReturnType<typeof vi.fn>)
    .mockResolvedValueOnce(deleted)
    .mockResolvedValueOnce(scrubbed);
}

function mockTransaction(deleted: number, scrubbed: number) {
  (prisma.aIAnalysis.deleteMany as ReturnType<typeof vi.fn>).mockResolvedValue({ count: deleted });
  (prisma.aIAnalysis.updateMany as ReturnType<typeof vi.fn>).mockResolvedValue({ count: scrubbed });
  (prisma.$transaction as ReturnType<typeof vi.fn>).mockImplementation((operations: unknown) =>
    Promise.all(operations as Promise<unknown>[]),
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("AI_RETENTION_SUCCESS_DAYS", undefined);
  vi.stubEnv("AI_RETENTION_PURGE_DAYS", undefined);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("parseRetentionConfig", () => {
  it("дефолты 180 / 365 при пустом окружении", () => {
    expect(parseRetentionConfig({})).toEqual({
      successDays: DEFAULT_AI_RETENTION_SUCCESS_DAYS,
      purgeDays: DEFAULT_AI_RETENTION_PURGE_DAYS,
    });
    expect(DEFAULT_AI_RETENTION_SUCCESS_DAYS).toBe(180);
    expect(DEFAULT_AI_RETENTION_PURGE_DAYS).toBe(365);
  });

  it("читает значения из окружения", () => {
    expect(
      parseRetentionConfig({
        AI_RETENTION_SUCCESS_DAYS: "30",
        AI_RETENTION_PURGE_DAYS: "90",
      }),
    ).toEqual({ successDays: 30, purgeDays: 90 });
  });

  it("N2 < N1 — ошибка конфигурации (fail-closed)", () => {
    expect(() =>
      parseRetentionConfig({
        AI_RETENTION_SUCCESS_DAYS: "180",
        AI_RETENTION_PURGE_DAYS: "90",
      }),
    ).toThrow(AIRetentionConfigError);
  });

  it("не-целое значение — ошибка конфигурации", () => {
    for (const value of ["180.5", "abc", "0", "-7", "1e3"]) {
      expect(() => parseRetentionConfig({ AI_RETENTION_SUCCESS_DAYS: value })).toThrow(
        AIRetentionConfigError,
      );
    }
  });

  it("пустые строки считаются отсутствующими", () => {
    expect(
      parseRetentionConfig({ AI_RETENTION_SUCCESS_DAYS: "  ", AI_RETENTION_PURGE_DAYS: "" }),
    ).toEqual({
      successDays: DEFAULT_AI_RETENTION_SUCCESS_DAYS,
      purgeDays: DEFAULT_AI_RETENTION_PURGE_DAYS,
    });
  });
});

describe("computeRetentionCutoffs", () => {
  it("считает границы окна от переданного now", () => {
    const { scrubBefore, deleteBefore } = computeRetentionCutoffs(
      { successDays: 180, purgeDays: 365 },
      NOW,
    );

    expect(scrubBefore.toISOString()).toBe(new Date(NOW.getTime() - 180 * DAY_MS).toISOString());
    expect(deleteBefore.toISOString()).toBe(new Date(NOW.getTime() - 365 * DAY_MS).toISOString());
  });
});

describe("AIService.purgeAiHistory", () => {
  it("удаляет старше N2 и обнуляет resultJson у SUCCESS между N1 и N2", async () => {
    mockTransaction(3, 7);

    const result = await new AIService().purgeAiHistory({ now: NOW });

    expect(result).toEqual({ scrubbed: 7, deleted: 3, dryRun: false });

    const deleteWhere = (prisma.aIAnalysis.deleteMany as ReturnType<typeof vi.fn>).mock.calls[0]![0]
      .where;
    expect(deleteWhere.createdAt.lt.toISOString()).toBe(
      new Date(NOW.getTime() - 365 * DAY_MS).toISOString(),
    );

    const updateArg = (prisma.aIAnalysis.updateMany as ReturnType<typeof vi.fn>).mock.calls[0]![0];
    expect(updateArg.where.status).toBe("SUCCESS");
    expect(updateArg.where.createdAt.gte.toISOString()).toBe(
      new Date(NOW.getTime() - 365 * DAY_MS).toISOString(),
    );
    expect(updateArg.where.createdAt.lt.toISOString()).toBe(
      new Date(NOW.getTime() - 180 * DAY_MS).toISOString(),
    );
    expect(updateArg.data.resultJson).toBe(Prisma.DbNull);
  });

  it("delete выполняется раньше scrub", async () => {
    const order: string[] = [];
    (prisma.aIAnalysis.deleteMany as ReturnType<typeof vi.fn>).mockImplementation(() => {
      order.push("delete");
      return Promise.resolve({ count: 0 });
    });
    (prisma.aIAnalysis.updateMany as ReturnType<typeof vi.fn>).mockImplementation(() => {
      order.push("update");
      return Promise.resolve({ count: 0 });
    });
    (prisma.$transaction as ReturnType<typeof vi.fn>).mockImplementation((operations: unknown) =>
      Promise.all(operations as Promise<unknown>[]),
    );

    await new AIService().purgeAiHistory({ now: NOW });

    expect(order).toEqual(["delete", "update"]);
  });

  it("dryRun только считает строки и не меняет данные", async () => {
    mockCounts(4, 9);

    const result = await new AIService().purgeAiHistory({ now: NOW, dryRun: true });

    expect(result).toEqual({ scrubbed: 9, deleted: 4, dryRun: true });
    expect(prisma.aIAnalysis.deleteMany).not.toHaveBeenCalled();
    expect(prisma.aIAnalysis.updateMany).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(prisma.aIAnalysis.count).toHaveBeenCalledTimes(2);
  });

  it("уважает переопределение сроков из ENV", async () => {
    vi.stubEnv("AI_RETENTION_SUCCESS_DAYS", "30");
    vi.stubEnv("AI_RETENTION_PURGE_DAYS", "60");
    mockTransaction(0, 0);

    await new AIService().purgeAiHistory({ now: NOW });

    const deleteWhere = (prisma.aIAnalysis.deleteMany as ReturnType<typeof vi.fn>).mock.calls[0]![0]
      .where;
    expect(deleteWhere.createdAt.lt.toISOString()).toBe(
      new Date(NOW.getTime() - 60 * DAY_MS).toISOString(),
    );
  });

  it("некорректная конфигурация валит запуск до обращения к БД", async () => {
    vi.stubEnv("AI_RETENTION_SUCCESS_DAYS", "180");
    vi.stubEnv("AI_RETENTION_PURGE_DAYS", "90");

    await expect(new AIService().purgeAiHistory({ now: NOW })).rejects.toMatchObject({
      code: "AI_RETENTION_CONFIG_INVALID",
    });
    expect(prisma.aIAnalysis.deleteMany).not.toHaveBeenCalled();
    expect(prisma.aIAnalysis.updateMany).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
});
