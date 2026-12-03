import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireUser, requireRole } from "@/lib/auth/session";
import { DELETE_ROLES } from "@/lib/auth/roles";
import {
  getTask,
  updateTask,
  deleteTask,
  type TaskUpdateInput,
} from "@/services/task.service";
import { jsonSuccess, jsonError } from "@/lib/api/envelope";
import { handleApiError } from "@/lib/api/handle-error";
import { assertJsonContentType, readJsonBody } from "@/lib/api/body-limit";
import { assertSameOrigin } from "@/lib/api/origin";
import { PRIORITIES, TASK_STATUSES } from "@/lib/constants";

const TASK_BODY_LIMIT = 64 * 1024;

// Mirrors the checks previously enforced by the hand-written validator, so
// valid requests keep the same behaviour while invalid ones return 400.
const taskUpdateSchema = z.object({
  title: z
    .string()
    .max(255)
    .refine((value) => value.trim().length > 0)
    .optional(),
  description: z.string().max(2000).nullish(),
  status: z.enum(TASK_STATUSES).optional(),
  priority: z.enum(PRIORITIES).optional(),
  dueDate: z
    .string()
    .nullish()
    .refine((value) => value == null || value === "" || !isNaN(new Date(value).getTime())),
  assignedToId: z.string().nullish(),
  leadId: z.string().nullish(),
  contactId: z.string().nullish(),
});

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  try {
    const user = await requireUser();
    const { id } = await params;

    const task = await getTask(user, id);

    if (!task) {
      return jsonError("NOT_FOUND", "Задача не найдена", 404);
    }

    return jsonSuccess(task);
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
    const rawBody = await readJsonBody(request, TASK_BODY_LIMIT);

    const parsed = taskUpdateSchema.safeParse(rawBody);

    if (!parsed.success) {
      return jsonError(
        "VALIDATION_ERROR",
        "Некорректные данные задачи",
        400,
        parsed.error.issues,
      );
    }

    const body = parsed.data;

    const input: TaskUpdateInput = {};

    if (body.title !== undefined) input.title = String(body.title).trim();
    if (body.description !== undefined) input.description = body.description ?? null;
    if (body.status !== undefined) input.status = String(body.status);
    if (body.priority !== undefined) input.priority = String(body.priority);
    if (body.dueDate !== undefined) input.dueDate = body.dueDate ?? null;
    if (body.assignedToId !== undefined) input.assignedToId = body.assignedToId ?? null;
    if (body.leadId !== undefined) input.leadId = body.leadId ?? null;
    if (body.contactId !== undefined) input.contactId = body.contactId ?? null;

    const task = await updateTask(user, id, input);

    return jsonSuccess(task);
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
    await deleteTask(user, id);

    return NextResponse.json({ success: true, data: null, error: null });
  } catch (error) {
    const handled = handleApiError(error);

    return NextResponse.json(handled.body, { status: handled.status });
  }
}
