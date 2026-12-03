import { NextRequest, NextResponse } from "next/server";
import { requireRole, requireUser } from "@/lib/auth/session";
import { ORDER_MANAGE_ROLES } from "@/lib/auth/roles";
import {
  createOrderFromAcceptedRevision,
  listOrders,
  orderConvertSchema,
  orderListQuerySchema,
  type OrderListQuery,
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

export async function GET(request: NextRequest): Promise<Response> {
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

    const searchParams = request.nextUrl.searchParams;
    const query: OrderListQuery = {
      page: Number(searchParams.get("page") ?? "1"),
      limit: Number(searchParams.get("limit") ?? "20"),
      search: searchParams.get("search") ?? "",
      sort: searchParams.get("sort") ?? "createdAt:desc",
      status: searchParams.get("status") || undefined,
      paymentStatus: searchParams.get("paymentStatus") || undefined,
      companyId: searchParams.get("companyId") || undefined,
      contactId: searchParams.get("contactId") || undefined,
    };

    const parsed = orderListQuerySchema.safeParse(query);

    if (!parsed.success) {
      return jsonError("VALIDATION_ERROR", "Некорректные параметры запроса", 400);
    }

    const result = await listOrders(user, query);

    return jsonSuccess(result);
  } catch (error) {
    const handled = handleApiError(error);

    return NextResponse.json(handled.body, { status: handled.status });
  }
}

export async function POST(request: NextRequest): Promise<Response> {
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

    assertSameOrigin(request, process.env.APP_BASE_URL ?? request.nextUrl.origin);
    assertJsonContentType(request);
    const rawBody = await readJsonBody(request, ORDER_BODY_LIMIT);

    const parsed = orderConvertSchema.safeParse(rawBody);

    if (!parsed.success) {
      return jsonError(
        "VALIDATION_ERROR",
        "Некорректные данные создания заказа",
        400,
        parsed.error.issues,
      );
    }

    const order = await createOrderFromAcceptedRevision(user, parsed.data);

    return jsonSuccess(order, { status: 201 });
  } catch (error) {
    const handled = handleApiError(error);

    return NextResponse.json(handled.body, { status: handled.status });
  }
}
