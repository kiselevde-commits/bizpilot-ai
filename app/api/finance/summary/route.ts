import { NextRequest, NextResponse } from "next/server";
import { requireRole, requireUser } from "@/lib/auth/session";
import { FINANCE_ANALYTICS_ROLES } from "@/lib/auth/roles";
import { getFinanceSummary } from "@/services/payment.service";
import { financeSummaryQuerySchema } from "@/lib/validation/payments";
import { jsonSuccess, jsonError } from "@/lib/api/envelope";
import { handleApiError } from "@/lib/api/handle-error";
import { buildRateLimitKey, enforceRateLimit } from "@/lib/api/server-handler";
import { getClientIp } from "@/lib/api/request-ip";

const FINANCE_RATE_LIMIT = 60;
const FINANCE_RATE_WINDOW_MS = 60_000;

export async function GET(request: NextRequest): Promise<Response> {
  try {
    const user = await requireUser();
    requireRole(user, FINANCE_ANALYTICS_ROLES);

    const limited = enforceRateLimit(
      buildRateLimitKey("finance", getClientIp(request), user.id),
      FINANCE_RATE_LIMIT,
      FINANCE_RATE_WINDOW_MS,
    );

    if (limited) {
      return limited;
    }

    const searchParams = request.nextUrl.searchParams;
    const parsed = financeSummaryQuerySchema.safeParse({
      dateFrom: searchParams.get("dateFrom") ?? undefined,
      dateTo: searchParams.get("dateTo") ?? undefined,
      currency: searchParams.get("currency") ?? undefined,
    });

    if (!parsed.success) {
      return jsonError(
        "VALIDATION_ERROR",
        "Некорректные параметры запроса",
        400,
        parsed.error.issues,
      );
    }

    const summary = await getFinanceSummary(user, parsed.data);

    return jsonSuccess(summary);
  } catch (error) {
    const handled = handleApiError(error);

    return NextResponse.json(handled.body, { status: handled.status });
  }
}
