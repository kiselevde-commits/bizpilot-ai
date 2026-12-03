import { NextRequest, NextResponse } from "next/server";
import { requireRole, requireUser } from "@/lib/auth/session";
import { PAYMENT_RECORD_ROLES } from "@/lib/auth/roles";
import { listPayments, recordPayment } from "@/services/payment.service";
import { paymentCreateSchema } from "@/lib/validation/payments";
import { jsonSuccess, jsonError } from "@/lib/api/envelope";
import { handleApiError } from "@/lib/api/handle-error";
import { assertJsonContentType, readJsonBody } from "@/lib/api/body-limit";
import { assertSameOrigin } from "@/lib/api/origin";
import { buildRateLimitKey, enforceRateLimit } from "@/lib/api/server-handler";
import { getClientIp } from "@/lib/api/request-ip";

const PAYMENT_BODY_LIMIT = 16 * 1024;
const PAYMENT_RATE_LIMIT = 100;
const PAYMENT_RATE_WINDOW_MS = 60_000;

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  try {
    const user = await requireUser();
    requireRole(user, PAYMENT_RECORD_ROLES);

    const limited = enforceRateLimit(
      buildRateLimitKey("payments", getClientIp(request), user.id),
      PAYMENT_RATE_LIMIT,
      PAYMENT_RATE_WINDOW_MS,
    );

    if (limited) {
      return limited;
    }

    const { id } = await params;

    const payments = await listPayments(user, id);

    return jsonSuccess(payments);
  } catch (error) {
    const handled = handleApiError(error);

    return NextResponse.json(handled.body, { status: handled.status });
  }
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  try {
    const user = await requireUser();
    requireRole(user, PAYMENT_RECORD_ROLES);

    const limited = enforceRateLimit(
      buildRateLimitKey("payments", getClientIp(request), user.id),
      PAYMENT_RATE_LIMIT,
      PAYMENT_RATE_WINDOW_MS,
    );

    if (limited) {
      return limited;
    }

    const { id } = await params;

    assertSameOrigin(request, process.env.APP_BASE_URL ?? request.nextUrl.origin);
    assertJsonContentType(request);
    const rawBody = await readJsonBody(request, PAYMENT_BODY_LIMIT);

    const parsed = paymentCreateSchema.safeParse(rawBody);

    if (!parsed.success) {
      return jsonError(
        "VALIDATION_ERROR",
        "Некорректные данные платежа",
        400,
        parsed.error.issues,
      );
    }

    const result = await recordPayment(user, id, parsed.data);

    return jsonSuccess(result, { status: 201 });
  } catch (error) {
    const handled = handleApiError(error);

    return NextResponse.json(handled.body, { status: handled.status });
  }
}
