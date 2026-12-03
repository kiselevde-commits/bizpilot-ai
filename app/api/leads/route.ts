import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireUser } from "@/lib/auth/session";
import { listLeads, createLead, type LeadListQuery } from "@/services/lead.service";
import { jsonSuccess, jsonError } from "@/lib/api/envelope";
import { handleApiError } from "@/lib/api/handle-error";
import { assertJsonContentType, readJsonBody } from "@/lib/api/body-limit";
import { paginationQuerySchema } from "@/lib/validation/query";
import { assertSameOrigin } from "@/lib/api/origin";
import {
  CUSTOMER_TYPES,
  LEAD_CATEGORIES,
  LEAD_INTENTS,
  LEAD_STATUSES,
  PRIORITIES,
} from "@/lib/constants";

const LEAD_BODY_LIMIT = 256 * 1024;

// Mirrors the checks previously enforced by the hand-written validator, so
// valid requests keep the same behaviour while invalid ones return 400.
const leadCreateSchema = z.object({
  title: z.string().min(1).max(255).refine((value) => value.trim().length > 0),
  message: z.string().min(1).max(20000),
  source: z.string().max(100).nullish(),
  status: z.enum(LEAD_STATUSES).nullish(),
  priority: z.enum(PRIORITIES).nullish(),
  category: z.enum(LEAD_CATEGORIES).nullish(),
  intent: z.enum(LEAD_INTENTS).nullish(),
  customerType: z.enum(CUSTOMER_TYPES).nullish(),
  contactId: z.string().nullish(),
  assignedToId: z.string().nullish(),
});

export async function GET(request: NextRequest): Promise<Response> {
  try {
    const user = await requireUser();

    const searchParams = request.nextUrl.searchParams;
    const query: LeadListQuery = {
      page: Number(searchParams.get("page") ?? "1"),
      limit: Number(searchParams.get("limit") ?? "20"),
      search: searchParams.get("search") ?? "",
      sort: searchParams.get("sort") ?? "createdAt:desc",
      status: searchParams.get("status") ?? undefined,
      priority: searchParams.get("priority") ?? undefined,
      assignedToId: searchParams.get("assignedToId") ?? undefined,
      contactId: searchParams.get("contactId") ?? undefined,
    };

    const parsed = paginationQuerySchema.safeParse({
      page: query.page,
      limit: query.limit,
      search: query.search,
      sort: query.sort,
    });

    if (!parsed.success) {
      return jsonError("VALIDATION_ERROR", "Некорректные параметры запроса", 400);
    }

    const result = await listLeads(user, { ...query, ...parsed.data });

    return jsonSuccess(result);
  } catch (error) {
    const handled = handleApiError(error);

    return NextResponse.json(handled.body, { status: handled.status });
  }
}

export async function POST(request: NextRequest): Promise<Response> {
  try {
    const user = await requireUser();

    assertSameOrigin(request, process.env.APP_BASE_URL ?? request.nextUrl.origin);
    assertJsonContentType(request);
    const rawBody = await readJsonBody(request, LEAD_BODY_LIMIT);

    const parsed = leadCreateSchema.safeParse(rawBody);

    if (!parsed.success) {
      return jsonError(
        "VALIDATION_ERROR",
        "Некорректные данные заявки",
        400,
        parsed.error.issues,
      );
    }

    const body = parsed.data;

    const lead = await createLead(user, {
      title: body.title.trim(),
      message: body.message,
      source: body.source ?? null,
      status: body.status ?? undefined,
      priority: body.priority ?? undefined,
      category: body.category ?? null,
      intent: body.intent ?? null,
      customerType: body.customerType ?? null,
      contactId: body.contactId ?? null,
      assignedToId: body.assignedToId ?? null,
    });

    return jsonSuccess(lead, { status: 201 });
  } catch (error) {
    const handled = handleApiError(error);

    return NextResponse.json(handled.body, { status: handled.status });
  }
}
