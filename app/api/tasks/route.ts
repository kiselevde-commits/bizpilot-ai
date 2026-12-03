import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireUser } from "@/lib/auth/session";
import { listTasks, createTask, type TaskListQuery } from "@/services/task.service";
import { jsonSuccess, jsonError } from "@/lib/api/envelope";
import { handleApiError } from "@/lib/api/handle-error";
import { assertJsonContentType, readJsonBody } from "@/lib/api/body-limit";
import { paginationQuerySchema } from "@/lib/validation/query";
import { assertSameOrigin } from "@/lib/api/origin";
import { PRIORITIES, TASK_STATUSES } from "@/lib/constants";

const TASK_BODY_LIMIT = 64 * 1024;

// Mirrors the checks previously enforced by the hand-written validator, so
// valid requests keep the same behaviour while invalid ones return 400.
const taskCreateSchema = z.object({
  title: z.string().max(255).refine((value) => value.trim().length > 0),
  description: z.string().max(2000).nullish(),
  status: z.enum(TASK_STATUSES).optional(),
  priority: z.enum(PRIORITIES).optional(),
  dueDate: z
    .string()
    .nullish()
    .refine((value) => value == null || !isNaN(new Date(value).getTime())),
  assignedToId: z.string().nullish(),
  leadId: z.string().nullish(),
  contactId: z.string().nullish(),
});

export async function GET(request: NextRequest): Promise<Response> {
  try {
    const user = await requireUser();

    const searchParams = request.nextUrl.searchParams;
    const query: TaskListQuery = {
      page: Number(searchParams.get("page") ?? "1"),
      limit: Number(searchParams.get("limit") ?? "20"),
      search: searchParams.get("search") ?? "",
      sort: searchParams.get("sort") ?? "createdAt:desc",
      status: searchParams.get("status") ?? undefined,
      priority: searchParams.get("priority") ?? undefined,
      assignedToId: searchParams.get("assignedToId") ?? undefined,
      leadId: searchParams.get("leadId") ?? undefined,
      contactId: searchParams.get("contactId") ?? undefined,
      overdue:
        searchParams.get("overdue") === "true"
          ? true
          : searchParams.get("overdue") === "false"
            ? false
            : undefined,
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

    const result = await listTasks(user, { ...query, ...parsed.data });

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
    const rawBody = await readJsonBody(request, TASK_BODY_LIMIT);

    const parsed = taskCreateSchema.safeParse(rawBody);

    if (!parsed.success) {
      return jsonError(
        "VALIDATION_ERROR",
        "Некорректные данные задачи",
        400,
        parsed.error.issues,
      );
    }

    const body = parsed.data;

    const task = await createTask(user, {
      title: String(body.title).trim(),
      description: body.description ?? null,
      status: body.status ?? undefined,
      priority: body.priority ?? undefined,
      dueDate: body.dueDate ?? null,
      assignedToId: body.assignedToId ?? null,
      leadId: body.leadId ?? null,
      contactId: body.contactId ?? null,
    });

    return jsonSuccess(task, { status: 201 });
  } catch (error) {
    const handled = handleApiError(error);

    return NextResponse.json(handled.body, { status: handled.status });
  }
}
