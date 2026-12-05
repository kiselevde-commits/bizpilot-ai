import { describe, expect, it } from "vitest";
import {
  MAX_SCORE_BREAKDOWN_ENTRIES,
  humanizeBreakdownKey,
  parseScoreBreakdown,
} from "@/lib/utils/labels";

describe("parseScoreBreakdown", () => {
  it("возвращает пары ключ/значение для корректного объекта", () => {
    expect(parseScoreBreakdown({ relevance: 80, urgency: 40 })).toEqual([
      { key: "relevance", value: 80 },
      { key: "urgency", value: 40 },
    ]);
  });

  it("не-объекты и массивы дают пустой список", () => {
    expect(parseScoreBreakdown(null)).toEqual([]);
    expect(parseScoreBreakdown(undefined)).toEqual([]);
    expect(parseScoreBreakdown("relevance: 80")).toEqual([]);
    expect(parseScoreBreakdown(42)).toEqual([]);
    expect(parseScoreBreakdown([{ relevance: 80 }])).toEqual([]);
  });

  it("отбрасывает нечисловые, отрицательные и превышающие 100 значения", () => {
    expect(
      parseScoreBreakdown({
        ok: 50,
        text: "80",
        notFinite: Number.NaN,
        infinite: Number.POSITIVE_INFINITY,
        negative: -1,
        above: 101,
        boolean: true,
        nul: null,
      }),
    ).toEqual([{ key: "ok", value: 50 }]);
  });

  it("сохраняет граничные значения 0 и 100", () => {
    expect(parseScoreBreakdown({ zero: 0, hundred: 100 })).toEqual([
      { key: "zero", value: 0 },
      { key: "hundred", value: 100 },
    ]);
  });

  it("отбрасывает пустые ключи", () => {
    expect(parseScoreBreakdown({ "  ": 50, relevance: 10 })).toEqual([
      { key: "relevance", value: 10 },
    ]);
  });

  it("ограничивает число ключей значением MAX_SCORE_BREAKDOWN_ENTRIES", () => {
    const raw: Record<string, number> = {};
    for (let index = 0; index < MAX_SCORE_BREAKDOWN_ENTRIES + 5; index++) {
      raw[`key-${index}`] = index;
    }

    expect(parseScoreBreakdown(raw)).toHaveLength(MAX_SCORE_BREAKDOWN_ENTRIES);
  });
});

describe("humanizeBreakdownKey", () => {
  it("переводит известные ключи AI-схемы", () => {
    expect(humanizeBreakdownKey("relevance")).toBe("Релевантность");
    expect(humanizeBreakdownKey("URGENCY")).toBe("Срочность");
  });

  it("нормализует неизвестные ключи", () => {
    expect(humanizeBreakdownKey("deal_size")).toBe("Deal size");
    expect(humanizeBreakdownKey("timeline")).toBe("Сроки");
  });

  it("возвращает запасной ярлык для пустой строки", () => {
    expect(humanizeBreakdownKey("   ")).toBe("Фактор");
  });
});
