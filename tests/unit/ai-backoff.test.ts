import { describe, expect, it, vi } from "vitest";
import { computeBackoffMs } from "@/services/ai.service";
import { parseRetryAfterMs } from "@/lib/ai/provider";

/**
 * Dedicated suite for the retry-delay helpers used by the AI service.
 *
 * `computeBackoffMs` is pure: jitter is driven by the injected `random`
 * callback, so the tests below never mock globals and always assert exact
 * numbers. Passing `random: () => 0.5` pins the jitter factor to exactly 1.0,
 * which makes the nominal exponential values observable again.
 *
 * Deliberate boundary of this file: the shared deadline budget is NOT part of
 * `computeBackoffMs`. Trimming a delay that would not fit the remaining budget
 * happens in the private `AIService.waitBeforeRetry` and is covered in
 * tests/unit/ai-service.test.ts ("Retry-After больше бюджета дедлайна: ...").
 * `computeBackoffMs` only knows the hard cap MAX_RETRY_DELAY_MS.
 */

/**
 * IEEE-754 makes `base * 2^attempt * factor` inexact for some samples (e.g.
 * 1000 * 1.2 === 1200.0000000000002), so decimals are compared at millisecond
 * resolution. Anything coarser than 1ms would hide a real jitter regression.
 */
const approx = (ms: number): number => Math.round(ms * 1000) / 1000;

const mid = (): number => 0.5;
const low = (): number => 0;
const high = (): number => 1;

// --- computeBackoffMs: exponential branch ---------------------------------

describe("computeBackoffMs: exponential base", () => {
  it("attempt 0 uses the default base of 500ms", () => {
    expect(computeBackoffMs({ attempt: 0, random: mid })).toBe(500);
  });

  it("doubles per attempt", () => {
    expect(computeBackoffMs({ attempt: 1, random: mid })).toBe(1000);
    expect(computeBackoffMs({ attempt: 2, random: mid })).toBe(2000);
  });

  it("honours an explicit baseDelayMs", () => {
    expect(computeBackoffMs({ attempt: 0, baseDelayMs: 1000, random: mid })).toBe(1000);
    expect(computeBackoffMs({ attempt: 1, baseDelayMs: 1000, random: mid })).toBe(2000);
    expect(computeBackoffMs({ attempt: 2, baseDelayMs: 1000, random: mid })).toBe(4000);
  });
});

describe("computeBackoffMs: attempt normalisation", () => {
  it("treats a negative attempt as 0", () => {
    expect(computeBackoffMs({ attempt: -5, random: mid })).toBe(500);
  });

  it("treats NaN as 0", () => {
    expect(computeBackoffMs({ attempt: Number.NaN, random: mid })).toBe(500);
  });

  it("floors a fractional attempt", () => {
    expect(computeBackoffMs({ attempt: 1.7, random: mid })).toBe(1000);
    expect(computeBackoffMs({ attempt: 1.7, random: mid })).toBe(
      computeBackoffMs({ attempt: 1, random: mid }),
    );
  });

  it("saturates a non-finite attempt at the hard cap regardless of jitter", () => {
    expect(computeBackoffMs({ attempt: Number.POSITIVE_INFINITY, random: mid })).toBe(30_000);
    expect(computeBackoffMs({ attempt: Number.POSITIVE_INFINITY, random: low })).toBe(30_000);
    expect(computeBackoffMs({ attempt: Number.POSITIVE_INFINITY, random: high })).toBe(30_000);
  });
});

describe("computeBackoffMs: jitter window", () => {
  it("applies a symmetric +/-20% window at attempt 1 (nominal 1000ms)", () => {
    expect(approx(computeBackoffMs({ attempt: 1, random: low }))).toBe(800);
    expect(approx(computeBackoffMs({ attempt: 1, random: mid }))).toBe(1000);
    expect(approx(computeBackoffMs({ attempt: 1, random: high }))).toBe(1200);
  });

  it("stays within the window for an arbitrary sample", () => {
    const value = computeBackoffMs({ attempt: 2, random: () => 0.25 });
    // nominal 2000ms, factor = 1 - 0.2 + 0.25 * 0.4 = 0.9
    expect(approx(value)).toBe(1800);
    expect(value).toBeGreaterThanOrEqual(1600);
    expect(value).toBeLessThanOrEqual(2400);
  });

  it("clamps a sample outside [0, 1] instead of overshooting the window", () => {
    expect(approx(computeBackoffMs({ attempt: 1, random: () => 5 }))).toBe(1200);
    expect(approx(computeBackoffMs({ attempt: 1, random: () => -5 }))).toBe(800);
  });

  it("never exceeds the hard cap after jitter is applied", () => {
    // attempt 7 -> 500 * 128 = 64_000 nominal; even the widest downward jitter
    // sample (0.8x -> 51_200) stays above the 30_000 cap, so the cap must win.
    expect(computeBackoffMs({ attempt: 7, random: mid })).toBe(30_000);
    expect(computeBackoffMs({ attempt: 7, random: high })).toBe(30_000);
    expect(computeBackoffMs({ attempt: 7, random: low })).toBe(30_000);
  });

  it("caps after jitter, not before: a sample that would dip below the cap is kept", () => {
    // attempt 6 -> 500 * 64 = 32_000 nominal. Jitter is applied first, so the
    // low sample yields 25_600 and is NOT clamped up; the cap only trims.
    expect(approx(computeBackoffMs({ attempt: 6, random: low }))).toBe(25_600);
    expect(computeBackoffMs({ attempt: 6, random: mid })).toBe(30_000);
    expect(computeBackoffMs({ attempt: 6, random: high })).toBe(30_000);
  });

  it("defaults to Math.random without throwing and stays bounded", () => {
    const spy = vi.spyOn(Math, "random").mockReturnValue(0.5);
    try {
      expect(computeBackoffMs({ attempt: 1 })).toBe(1000);
    } finally {
      spy.mockRestore();
    }
  });
});

// --- computeBackoffMs: Retry-After branch ---------------------------------

describe("computeBackoffMs: Retry-After is honoured and never jittered", () => {
  it("returns Retry-After verbatim for every random sample", () => {
    expect(computeBackoffMs({ attempt: 1, retryAfterMs: 1234, random: mid })).toBe(1234);
    expect(computeBackoffMs({ attempt: 1, retryAfterMs: 1234, random: low })).toBe(1234);
    expect(computeBackoffMs({ attempt: 1, retryAfterMs: 1234, random: high })).toBe(1234);
  });

  it("caps an oversized Retry-After at MAX_RETRY_DELAY_MS", () => {
    expect(computeBackoffMs({ attempt: 0, retryAfterMs: 90_000, random: mid })).toBe(30_000);
    expect(computeBackoffMs({ attempt: 0, retryAfterMs: 10 * 60_000, random: high })).toBe(30_000);
  });

  it("falls back to the exponential branch for non-positive / invalid Retry-After", () => {
    expect(computeBackoffMs({ attempt: 1, retryAfterMs: 0, random: mid })).toBe(1000);
    expect(computeBackoffMs({ attempt: 1, retryAfterMs: -500, random: mid })).toBe(1000);
    expect(computeBackoffMs({ attempt: 1, retryAfterMs: Number.NaN, random: mid })).toBe(1000);
    expect(computeBackoffMs({ attempt: 1, retryAfterMs: null, random: mid })).toBe(1000);
    expect(computeBackoffMs({ attempt: 1, random: mid })).toBe(1000);
  });

  it("jitters the fallback branch when Retry-After is unusable", () => {
    expect(approx(computeBackoffMs({ attempt: 1, retryAfterMs: -500, random: low }))).toBe(800);
    expect(approx(computeBackoffMs({ attempt: 1, retryAfterMs: Number.NaN, random: high }))).toBe(1200);
  });
});

// --- parseRetryAfterMs ----------------------------------------------------

describe("parseRetryAfterMs: empty and non-string input", () => {
  it("returns 0 for null, blank strings and non-strings", () => {
    expect(parseRetryAfterMs(null)).toBe(0);
    expect(parseRetryAfterMs("")).toBe(0);
    expect(parseRetryAfterMs("   ")).toBe(0);
    expect(parseRetryAfterMs(undefined as unknown as string)).toBe(0);
  });
});

describe("parseRetryAfterMs: delta-seconds", () => {
  it("converts whole seconds to milliseconds and trims whitespace", () => {
    expect(parseRetryAfterMs("7")).toBe(7000);
    expect(parseRetryAfterMs("0")).toBe(0);
    expect(parseRetryAfterMs(" 12 ")).toBe(12_000);
  });

  it("rejects a negative delta", () => {
    // `^\d+$` does not match "-5"; Date.parse("-5") yields a 2001 date in the
    // past, and the negative difference is clamped to 0.
    expect(parseRetryAfterMs("-5")).toBe(0);
  });

  it("rejects a fractional delta", () => {
    // "1.5" is not delta-seconds; Date.parse("1.5") resolves to a past date.
    expect(parseRetryAfterMs("1.5")).toBe(0);
  });

  it("rejects garbage", () => {
    expect(parseRetryAfterMs("soon")).toBe(0);
  });

  it("caps an absurd delta at MAX_RETRY_AFTER_MS", () => {
    expect(parseRetryAfterMs("999999999999")).toBe(120_000);
    expect(parseRetryAfterMs("99999")).toBe(120_000);
  });
});

describe("parseRetryAfterMs: HTTP-date", () => {
  const now = Date.parse("2026-12-06T10:00:00Z");

  it("returns the remaining milliseconds for a future date", () => {
    const value = new Date(now + 7000).toUTCString();
    expect(parseRetryAfterMs(value, now)).toBe(7000);
  });

  it("returns 0 for a date in the past", () => {
    const value = new Date(now - 5000).toUTCString();
    expect(parseRetryAfterMs(value, now)).toBe(0);
  });

  it("caps a far-future date at MAX_RETRY_AFTER_MS", () => {
    expect(parseRetryAfterMs("Fri, 01 Jan 2100 00:00:00 GMT", now)).toBe(120_000);
  });
});
