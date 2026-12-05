import { describe, expect, it } from "vitest";
import {
  DEFAULT_AI_TIMEOUT_MS,
  MAX_AI_TIMEOUT_MS,
  MIN_AI_TIMEOUT_MS,
  parseAiTimeoutMs,
} from "@/lib/ai/timeout";

describe("parseAiTimeoutMs", () => {
  it("uses the default for undefined, empty and whitespace values", () => {
    expect(parseAiTimeoutMs(undefined)).toBe(DEFAULT_AI_TIMEOUT_MS);
    expect(parseAiTimeoutMs("")).toBe(DEFAULT_AI_TIMEOUT_MS);
    expect(parseAiTimeoutMs("   ")).toBe(DEFAULT_AI_TIMEOUT_MS);
  });

  it("falls back for non-numeric, non-finite, zero and negative values", () => {
    expect(parseAiTimeoutMs("abc")).toBe(DEFAULT_AI_TIMEOUT_MS);
    expect(parseAiTimeoutMs("Infinity")).toBe(DEFAULT_AI_TIMEOUT_MS);
    expect(parseAiTimeoutMs("NaN")).toBe(DEFAULT_AI_TIMEOUT_MS);
    expect(parseAiTimeoutMs("0")).toBe(DEFAULT_AI_TIMEOUT_MS);
    expect(parseAiTimeoutMs("-5")).toBe(DEFAULT_AI_TIMEOUT_MS);
  });

  it("clamps positive values below the minimum instead of falling back", () => {
    expect(parseAiTimeoutMs("1")).toBe(MIN_AI_TIMEOUT_MS);
    expect(parseAiTimeoutMs("999")).toBe(MIN_AI_TIMEOUT_MS);
  });

  it("keeps valid values", () => {
    expect(parseAiTimeoutMs("1000")).toBe(1000);
    expect(parseAiTimeoutMs("60000")).toBe(60000);
    expect(parseAiTimeoutMs("120000")).toBe(120000);
  });

  it("clamps values above the maximum", () => {
    expect(parseAiTimeoutMs("120001")).toBe(MAX_AI_TIMEOUT_MS);
    expect(parseAiTimeoutMs("121000")).toBe(MAX_AI_TIMEOUT_MS);
  });

  it("accepts a custom fallback", () => {
    expect(parseAiTimeoutMs("bad", 5000)).toBe(5000);
  });
});
