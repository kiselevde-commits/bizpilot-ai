import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireUser, requireRole } from "@/lib/auth/session";
import { DELETE_ROLES } from "@/lib/auth/roles";
import { getLead, updateLead, deleteLead, type LeadUpdateInput } from "@/services/lead.service";
import { jsonSuccess, jsonError } from "@/lib/api/envelope";
import { handleApiError } from "@/lib/api/handle-error";
import { assertJsonContentType, readJsonBody } from "@/lib/api/body-limit";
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
const leadUpdateSchema = z.object({
  title: z
    .string()
    .max(255)
    .refine((value) => value.trim().length > 0)
    .optional(),
  message: z.string().max(20000).optional(),
  source: z.string().max(100).nullish(),
  status: z.enum(LEAD_STATUSES).nullish(),
  priority: z.enum(PRIORITIES).nullish(),
  category: z.enum(LEAD_CATEGORIES).nullish(),
  intent: z.enum(LEAD_INTENTS).nullish(),
  customerType: z.enum(CUSTOMER_TYPES).nullish(),
  contactId: z.string().nullish(),
  assignedToId: z.string().nullish(),
});

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  try {
    const user = await requireUser();
    const { id } = await params;

    const lead = await getLead(user, id);

    if (!lead) {
      return jsonError("NOT_FOUND", "Заявка не найдена", 404);
    }

    return jsonSuccess(lead);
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

    assertSameOrigin(request, process.env.APP_BASE_URL ?? request.nextUrl.origin);
    assertJsonContentType(request);
    const rawBody = await readJsonBody(request, LEAD_BODY_LIMIT);

    const parsed = leadUpdateSchema.safeParse(rawBody);

    if (!parsed.success) {
      return jsonError(
        "VALIDATION_ERROR",
        "Некорректные данные заявки",
        400,
        parsed.error.issues,
      );
    }

    const body = parsed.data;

    const input: LeadUpdateInput = {};

    if (body.title !== undefined) input.title = String(body.title).trim();
    if (body.message !== undefined) input.message = String(body.message);
    if (body.source !== undefined) input.source = body.source ?? null;
    if (body.status !== undefined) input.status = String(body.status);
    if (body.priority !== undefined) input.priority = String(body.priority);
    if (body.category !== undefined) input.category = body.category ?? null;
    if (body.intent !== undefined) input.intent = body.intent ?? null;
    if (body.customerType !== undefined) input.customerType = body.customerType ?? null;
    if (body.contactId !== undefined) input.contactId = body.contactId ?? null;
    if (body.assignedToId !== undefined) input.assignedToId = body.assignedToId ?? null;

    const lead = await updateLead(user, id, input);

    return jsonSuccess(lead);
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
    await deleteLead(user, id);

    return NextResponse.json({ success: true, data: null, error: null });
  } catch (error) {
    const handled = handleApiError(error);

    return NextResponse.json(handled.body, { status: handled.status });
  }
}
