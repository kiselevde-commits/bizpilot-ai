import { NextResponse } from "next/server";
import { jsonSuccess } from "@/lib/api/envelope";
import { resetRateLimitStore } from "@/lib/security/rate-limit";

export const dynamic = "force-dynamic";

const HOOK_HEADER = "x-test-only-hook-token";

/**
 * Test-only hook that empties the in-memory rate-limit store.
 *
 * The live HTTP suites share one server process, so a bucket left partially
 * spent by an earlier suite would make the exact 100-request threshold
 * unreachable. The reset lets a test observe the limit from request #1 instead
 * of waiting out a full window.
 *
 * Guarding cannot rely on `NODE_ENV`: `next dev` inlines it as `development`
 * inside the route runtime regardless of the value the test runner exported.
 * The hook is therefore gated on a shared secret that only the test harness
 * provides (`TEST_ONLY_HOOK_TOKEN` in `.env.test`, passed to both this server
 * and the Playwright process). The checks fail closed and run first: with no
 * configured token, a missing header or a mismatch the route answers 404 and
 * never touches the store, and production is additionally refused outright.
 */
export async function POST(request: Request): Promise<Response> {
  if (process.env.NODE_ENV === "production") {
    return NextResponse.json({ error: "Not Found" }, { status: 404 });
  }

  const expected = process.env.TEST_ONLY_HOOK_TOKEN;

  if (!expected) {
    return NextResponse.json({ error: "Not Found" }, { status: 404 });
  }

  if (request.headers.get(HOOK_HEADER) !== expected) {
    return NextResponse.json({ error: "Not Found" }, { status: 404 });
  }

  resetRateLimitStore();

  return jsonSuccess({ reset: true });
}
