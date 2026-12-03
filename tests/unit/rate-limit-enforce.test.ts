import { beforeEach, describe, expect, it } from "vitest";
import { resetRateLimitStore } from "@/lib/security/rate-limit";
import { enforceRateLimit } from "@/lib/api/server-handler";

type RateLimitedBody = {
  success: boolean;
  data: null;
  error: {
    code: string;
    message: string;
    details?: { retryAfterSeconds?: number };
  };
};

describe("enforceRateLimit", () => {
  beforeEach(() => {
    resetRateLimitStore();
  });

  it("returns a 429 response when the bucket is exhausted", async () => {
    const key = "enforce:test:exhausted";

    expect(enforceRateLimit(key, 1, 60_000)).toBeNull();

    const response = enforceRateLimit(key, 1, 60_000);

    expect(response).toBeInstanceOf(Response);
    expect(response?.status).toBe(429);

    await response?.json();
  });

  it("sets a positive integer Retry-After header", async () => {
    const key = "enforce:test:header";

    enforceRateLimit(key, 1, 60_000);
    const response = enforceRateLimit(key, 1, 60_000);

    const retryAfter = response?.headers.get("Retry-After");

    expect(retryAfter).not.toBeNull();
    expect(Number.isInteger(Number(retryAfter))).toBe(true);
    expect(Number(retryAfter)).toBeGreaterThan(0);

    await response?.json();
  });

  it("returns the standard failure envelope with retryAfterSeconds", async () => {
    const key = "enforce:test:body";

    enforceRateLimit(key, 1, 60_000);
    const response = enforceRateLimit(key, 1, 60_000);
    const body = (await response?.json()) as RateLimitedBody;

    expect(body.success).toBe(false);
    expect(body.data).toBeNull();
    expect(body.error.code).toBe("RATE_LIMITED");
    expect(typeof body.error.message).toBe("string");
    expect(body.error.message.length).toBeGreaterThan(0);
    expect(typeof body.error.details?.retryAfterSeconds).toBe("number");
    expect(Number(body.error.details?.retryAfterSeconds)).toBeGreaterThan(0);
  });

  it("returns null while the bucket still has quota", () => {
    expect(enforceRateLimit("enforce:test:null", 3, 60_000)).toBeNull();
  });

  it("allows the first two calls and blocks the third with limit = 2", async () => {
    const key = "enforce:test:limit-2";

    expect(enforceRateLimit(key, 2, 60_000)).toBeNull();
    expect(enforceRateLimit(key, 2, 60_000)).toBeNull();

    const response = enforceRateLimit(key, 2, 60_000);

    expect(response?.status).toBe(429);

    await response?.json();
  });

  it("no longer exports checkRateLimit", async () => {
    const serverHandler = await import("@/lib/api/server-handler");

    expect("checkRateLimit" in serverHandler).toBe(false);
  });
});
