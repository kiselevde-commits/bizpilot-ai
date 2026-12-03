import { NextRequest, NextResponse } from "next/server";
import { requireRole, requireUser } from "@/lib/auth/session";
import { ORDER_MANAGE_ROLES } from "@/lib/auth/roles";
import {
  getOrder,
  orderUpdateSchema,
  updateOrder,
} from "@/services/order.service";
import { jsonSuccess, jsonError } from "@/lib/api/envelope";
import { handleApiError } from "@/lib/api/handle-error";
import { assertJsonContentType, readJsonBody } from "@/lib/api/body-limit";
import { assertSameOrigin } from "@/lib/api/origin";
import { buildRateLimitKey, enforceRateLimit } from "@/lib/api/server-handler";
import { getClientIp } from "@/lib/api/request-ip";

const ORDER_BODY_LIMIT = 16 * 1024;
const ORDER_RATE_LIMIT = 100;
const ORDER_RATE_WINDOW_MS = 60_000;

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  try {
    const user = await requireUser();
    requireRole(user, ORDER_MANAGE_ROLES);

    const limited = enforceRateLimit(
      buildRateLimitKey("orders", getClientIp(request), user.id),
      ORDER_RATE_LIMIT,
      ORDER_RATE_WINDOW_MS,
    );

    if (limited) {
      return limited;
    }

    const { id } = await params;

    const order = await getOrder(user, id);

    if (!order) {
      return jsonError("NOT_FOUND", "Заказ не найден", 404);
    }

    return jsonSuccess(order);
  } catch (error) {
    const handled = handleApiError(error);

    return NextResponse.json(handled.body, { status: handled.status });
  }
}

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  try {
    const user = await requireUser();
    requireRole(user, ORDER_MANAGE_ROLES);

    const limited = enforceRateLimit(
      buildRateLimitKey("orders", getClientIp(request), user.id),
      ORDER_RATE_LIMIT,
      ORDER_RATE_WINDOW_MS,
    );

    if (limited) {
      return limited;
    }

    const { id } = await params;

    assertSameOrigin(request, process.env.APP_BASE_URL ?? request.nextUrl.origin);
    assertJsonContentType(request);
    const rawBody = await readJsonBody(request, ORDER_BODY_LIMIT);

    const parsed = orderUpdateSchema.safeParse(rawBody);

    if (!parsed.success) {
      return jsonError(
        "VALIDATION_ERROR",
        "Некорректные данные заказа",
        400,
        parsed.error.issues,
      );
    }

    const order = await updateOrder(user, id, parsed.data);

    return jsonSuccess(order);
  } catch (error) {
    const handled = handleApiError(error);

    return NextResponse.json(handled.body, { status: handled.status });
  }
}
