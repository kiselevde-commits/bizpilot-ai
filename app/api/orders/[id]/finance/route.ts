import { NextRequest, NextResponse } from "next/server";
import { requireRole, requireUser } from "@/lib/auth/session";
import { FINANCE_ANALYTICS_ROLES } from "@/lib/auth/roles";
import { getOrderFinance } from "@/services/payment.service";
import { jsonSuccess } from "@/lib/api/envelope";
import { handleApiError } from "@/lib/api/handle-error";
import { buildRateLimitKey, enforceRateLimit } from "@/lib/api/server-handler";
import { getClientIp } from "@/lib/api/request-ip";

const FINANCE_RATE_LIMIT = 60;
const FINANCE_RATE_WINDOW_MS = 60_000;

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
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

    const { id } = await params;

    const finance = await getOrderFinance(user, id);

    return jsonSuccess(finance);
  } catch (error) {
    const handled = handleApiError(error);

    return NextResponse.json(handled.body, { status: handled.status });
  }
}
