import { NextRequest, NextResponse } from "next/server";
import { requireUser, requireRole } from "@/lib/auth/session";
import { DELETE_ROLES } from "@/lib/auth/roles";
import {
  deleteCompany,
  companyUpdateSchema,
  getCompany,
  updateCompany,
} from "@/services/company.service";
import { jsonSuccess, jsonError } from "@/lib/api/envelope";
import { handleApiError } from "@/lib/api/handle-error";
import { assertJsonContentType, readJsonBody } from "@/lib/api/body-limit";
import { assertSameOrigin } from "@/lib/api/origin";
import { buildRateLimitKey, enforceRateLimit } from "@/lib/api/server-handler";
import { getClientIp } from "@/lib/api/request-ip";

const COMPANY_BODY_LIMIT = 64 * 1024;
const COMPANY_RATE_LIMIT = 100;
const COMPANY_RATE_WINDOW_MS = 60_000;

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  try {
    const user = await requireUser();
    const { id } = await params;

    const company = await getCompany(user, id);

    if (!company) {
      return jsonError("NOT_FOUND", "Организация не найдена", 404);
    }

    return jsonSuccess(company);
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
    const { id } = await params;

    const limited = enforceRateLimit(
      buildRateLimitKey("companies", getClientIp(request), user.id),
      COMPANY_RATE_LIMIT,
      COMPANY_RATE_WINDOW_MS,
    );

    if (limited) {
      return limited;
    }

    assertSameOrigin(request, process.env.APP_BASE_URL ?? request.nextUrl.origin);
    assertJsonContentType(request);
    const rawBody = await readJsonBody(request, COMPANY_BODY_LIMIT);

    const parsed = companyUpdateSchema.safeParse(rawBody);

    if (!parsed.success) {
      return jsonError(
        "VALIDATION_ERROR",
        "Некорректные данные организации",
        400,
        parsed.error.issues,
      );
    }

    const company = await updateCompany(user, id, parsed.data);

    return jsonSuccess(company);
  } catch (error) {
    const handled = handleApiError(error);

    return NextResponse.json(handled.body, { status: handled.status });
  }
}

export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  try {
    const user = await requireUser();
    requireRole(user, DELETE_ROLES);
    const { id } = await params;

    assertSameOrigin(request, process.env.APP_BASE_URL ?? request.nextUrl.origin);
    await deleteCompany(user, id);

    return NextResponse.json({ success: true, data: null, error: null });
  } catch (error) {
    const handled = handleApiError(error);

    return NextResponse.json(handled.body, { status: handled.status });
  }
}
