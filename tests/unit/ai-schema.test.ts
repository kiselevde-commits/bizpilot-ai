import { describe, expect, it } from "vitest";
import {
  AIAnalysisResponseSchema,
  GenerateReplyResponseSchema,
  MAX_SUMMARY_LENGTH,
  MAX_DRAFT_REPLY_LENGTH,
  MAX_LEAD_SCORE,
  MIN_LEAD_SCORE,
} from "@/lib/ai/schema";

describe("AIAnalysisResponseSchema", () => {
  const valid = {
    summary: "Краткое резюме заявки",
    leadScore: 75,
    category: "business_automation",
    intent: "request",
    priority: "HIGH",
    scoreBreakdown: { relevance: 80, urgency: 60 },
    justification: "Обоснование оценки",
    factors: ["Бюджет указан", "Сроки реалистичны"],
    recommendations: ["Связаться с клиентом", "Подготовить коммерческое предложение"],
    risks: ["Неизвестный принимающий решение"],
    missingInfo: ["Контактное лицо"],
  };

  it("принимает валидный ответ", () => {
    const result = AIAnalysisResponseSchema.safeParse(valid);
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.summary).toBe("Краткое резюме заявки");
      expect(result.data.leadScore).toBe(75);
    }
  });

  it("отклоняет пустой summary", () => {
    const result = AIAnalysisResponseSchema.safeParse({ ...valid, summary: "" });
    expect(result.success).toBe(false);
  });

  it("отклоняет leadScore вне диапазона 0-100", () => {
    const tooLow = AIAnalysisResponseSchema.safeParse({ ...valid, leadScore: -1 });
    expect(tooLow.success).toBe(false);

    const tooHigh = AIAnalysisResponseSchema.safeParse({ ...valid, leadScore: 101 });
    expect(tooHigh.success).toBe(false);
  });

  it("отклоняет невалидную категорию, намерение и приоритет", () => {
    expect(AIAnalysisResponseSchema.safeParse({ ...valid, category: "invalid" }).success).toBe(
      false,
    );
    expect(AIAnalysisResponseSchema.safeParse({ ...valid, intent: "invalid" }).success).toBe(false);
    expect(AIAnalysisResponseSchema.safeParse({ ...valid, priority: "CRITICAL" }).success).toBe(
      false,
    );
  });

  it("отклоняет non-integer leadScore", () => {
    const result = AIAnalysisResponseSchema.safeParse({ ...valid, leadScore: 50.5 });
    expect(result.success).toBe(false);
  });

  it("отклоняет summary длиннее 300 символов", () => {
    const result = AIAnalysisResponseSchema.safeParse({
      ...valid,
      summary: "a".repeat(301),
    });
    expect(result.success).toBe(false);
  });

  it("отклоняет justification длиннее 1000 символов", () => {
    const result = AIAnalysisResponseSchema.safeParse({
      ...valid,
      justification: "a".repeat(1001),
    });
    expect(result.success).toBe(false);
  });

  it("отклоняет более 20 элементов в массивах", () => {
    const result = AIAnalysisResponseSchema.safeParse({
      ...valid,
      factors: Array(21).fill("x"),
    });
    expect(result.success).toBe(false);
  });

  it("отклоняет строку в факторе длиннее 200 символов", () => {
    const result = AIAnalysisResponseSchema.safeParse({
      ...valid,
      factors: ["a".repeat(201)],
    });
    expect(result.success).toBe(false);
  });

  it("принимает пустой scoreBreakdown", () => {
    const result = AIAnalysisResponseSchema.safeParse({ ...valid, scoreBreakdown: {} });
    expect(result.success).toBe(true);
  });

  it("принимает scoreBreakdown с 10 ключами и ключом длиной 100 символов", () => {
    const breakdown = {
      ["k".repeat(100)]: 100,
      ...Object.fromEntries(Array.from({ length: 9 }, (_, index) => [`factor-${index}`, index])),
    };
    const result = AIAnalysisResponseSchema.safeParse({ ...valid, scoreBreakdown: breakdown });
    expect(result.success).toBe(true);
  });

  it("отклоняет scoreBreakdown с более чем 10 ключами", () => {
    const breakdown = Object.fromEntries(
      Array.from({ length: 11 }, (_, index) => [`factor-${index}`, index]),
    );
    const result = AIAnalysisResponseSchema.safeParse({ ...valid, scoreBreakdown: breakdown });
    expect(result.success).toBe(false);
  });

  it("отклоняет ключ scoreBreakdown длиннее 100 символов", () => {
    const result = AIAnalysisResponseSchema.safeParse({
      ...valid,
      scoreBreakdown: { ["k".repeat(101)]: 50 },
    });
    expect(result.success).toBe(false);
  });

  it("отклоняет пустой ключ scoreBreakdown", () => {
    const result = AIAnalysisResponseSchema.safeParse({
      ...valid,
      scoreBreakdown: { "": 50 },
    });
    expect(result.success).toBe(false);
  });

  it("отклоняет значения scoreBreakdown вне диапазона 0-100", () => {
    expect(
      AIAnalysisResponseSchema.safeParse({ ...valid, scoreBreakdown: { relevance: -1 } }).success,
    ).toBe(false);
    expect(
      AIAnalysisResponseSchema.safeParse({ ...valid, scoreBreakdown: { relevance: 101 } }).success,
    ).toBe(false);
  });

  it("отклоняет дробные и нечисловые значения scoreBreakdown", () => {
    expect(
      AIAnalysisResponseSchema.safeParse({ ...valid, scoreBreakdown: { relevance: 50.5 } }).success,
    ).toBe(false);
    expect(
      AIAnalysisResponseSchema.safeParse({ ...valid, scoreBreakdown: { relevance: "50" } }).success,
    ).toBe(false);
  });

  it("require все обязательные поля", () => {
    const result = AIAnalysisResponseSchema.safeParse({});
    expect(result.success).toBe(false);
  });
});

describe("GenerateReplyResponseSchema", () => {
  it("принимает валидный draftReply", () => {
    const result = GenerateReplyResponseSchema.safeParse({
      draftReply: "Спасибо за вашу заявку!",
    });
    expect(result.success).toBe(true);
  });

  it("отклоняет draftReply длиннее 800 символов", () => {
    const result = GenerateReplyResponseSchema.safeParse({
      draftReply: "a".repeat(801),
    });
    expect(result.success).toBe(false);
  });

  it("отклоняет пустой draftReply", () => {
    const result = GenerateReplyResponseSchema.safeParse({ draftReply: "" });
    expect(result.success).toBe(false);
  });
});

describe("константы схемы", () => {
  it("MAX_SUMMARY_LENGTH = 300", () => {
    expect(MAX_SUMMARY_LENGTH).toBe(300);
  });

  it("MAX_DRAFT_REPLY_LENGTH = 800", () => {
    expect(MAX_DRAFT_REPLY_LENGTH).toBe(800);
  });

  it("MAX_LEAD_SCORE = 100, MIN_LEAD_SCORE = 0", () => {
    expect(MAX_LEAD_SCORE).toBe(100);
    expect(MIN_LEAD_SCORE).toBe(0);
  });
});
