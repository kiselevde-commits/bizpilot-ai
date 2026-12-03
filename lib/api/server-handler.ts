import "server-only";
import { NextResponse } from "next/server";
import { handleApiError } from "@/lib/api/handle-error";
import { apiFailure } from "@/lib/api/envelope";
import { rateLimit } from "@/lib/security/rate-limit";

export type ServerHandlerContext = {
  ip: string;
  userAgent?: string;
  appBaseUrl: string;
};

export async function withServerHandler(
  context: ServerHandlerContext,
  handler: () => Promise<Response>,
): Promise<Response> {
  try {
    return await handler();
  } catch (error) {
    const handled = handleApiError(error);

    return NextResponse.json(handled.body, { status: handled.status });
  }
}

export function buildRateLimitKey(prefix: string, ip: string, userId?: string): string {
  return userId ? `${prefix}:user:${userId}` : `${prefix}:ip:${ip}`;
}

export function rateLimitHeaders(retryAfterSeconds: number): Record<string, string> {
  return {
    "Retry-After": String(retryAfterSeconds),
  };
}

/**
 * Returns a ready 429 response when the bucket is exhausted. Route handlers use
 * this instead of throwing so the `Retry-After` header survives generic error
 * conversion.
 */
export function enforceRateLimit(
  key: string,
  limit: number,
  windowMs: number,
): Response | null {
  const result = rateLimit(key, limit, windowMs);

  if (result.allowed) {
    return null;
  }

  return NextResponse.json(
    apiFailure("RATE_LIMITED", "Слишком много запросов. Попробуйте позже.", {
      retryAfterSeconds: result.retryAfterSeconds,
    }),
    {
      status: 429,
      headers: rateLimitHeaders(result.retryAfterSeconds),
    },
  );
}

export function jsonErrorResponse(code: string, message: string, status: number): Response {
  return NextResponse.json(
    { success: false, data: null, error: { code, message } },
    { status },
  );
}
