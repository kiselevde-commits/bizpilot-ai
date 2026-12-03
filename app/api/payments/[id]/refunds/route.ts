import { NextRequest, NextResponse } from "next/server";
import { requireRole, requireUser } from "@/lib/auth/session";
import { REFUND_PERMISSION_ROLES } from "@/lib/auth/roles";
import { recordRefund } from "@/services/payment.service";
import { refundCreateSchema } from "@/lib/validation/payments";
import { jsonSuccess, jsonError } from "@/lib/api/envelope";
import { handleApiError } from "@/lib/api/handle-error";
import { assertJsonContentType, readJsonBody } from "@/lib/api/body-limit";
import { assertSameOrigin } from "@/lib/api/origin";
import { buildRateLimitKey, enforceRateLimit } from "@/lib/api/server-handler";
import { getClientIp } from "@/lib/api/request-ip";

const REFUND_BODY_LIMIT = 16 * 1024;
const REFUND_RATE_LIMIT = 100;
const REFUND_RATE_WINDOW_MS = 60_000;

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  try {
    const user = await requireUser();
    requireRole(user, REFUND_PERMISSION_ROLES);

    const limited = enforceRateLimit(
      buildRateLimitKey("refunds", getClientIp(request), user.id),
      REFUND_RATE_LIMIT,
      REFUND_RATE_WINDOW_MS,
    );

    if (limited) {
      return limited;
    }

    const { id } = await params;

    assertSameOrigin(request, process.env.APP_BASE_URL ?? request.nextUrl.origin);
    assertJsonContentType(request);
    const rawBody = await readJsonBody(request, REFUND_BODY_LIMIT);

    const parsed = refundCreateSchema.safeParse(rawBody);

    if (!parsed.success) {
      return jsonError(
        "VALIDATION_ERROR",
        "Некорректные данные возврата",
        400,
        parsed.error.issues,
      );
    }

    const result = await recordRefund(user, id, parsed.data);

    return jsonSuccess(result, { status: 201 });
  } catch (error) {
    const handled = handleApiError(error);

    return NextResponse.json(handled.body, { status: handled.status });
  }
}
