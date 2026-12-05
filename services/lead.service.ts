import "server-only";
import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/database/prisma";
import { AppError } from "@/lib/errors";
import type { SessionUser } from "@/lib/auth/session";
import {
  LEAD_STATUSES,
  PRIORITIES,
  LEAD_CATEGORIES,
  LEAD_INTENTS,
  CUSTOMER_TYPES,
} from "@/lib/constants";
import {
  buildLeadEventPayload,
  buildLeadCreatedIdempotencyKey,
  buildLeadUpdatedIdempotencyKey,
  buildLeadStatusChangedIdempotencyKey,
  shouldEmitLeadEvents,
  LEAD_CREATED_EVENT_TYPE,
  LEAD_UPDATED_EVENT_TYPE,
  LEAD_STATUS_CHANGED_EVENT_TYPE,
} from "@/lib/automation/lead-event";
import { queueAutomationDispatch } from "@/services/automation.service";
import { assertLeadRelationsInWorkspace } from "@/services/workspace-relations.service";
import { parseSort, paginationQuerySchema, type PaginationQuery } from "@/lib/validation/query";
import type { Lead } from "@prisma/client";

const LEAD_SORT_ALLOW_LIST: readonly string[] = [
  "createdAt",
  "updatedAt",
  "title",
  "status",
  "priority",
  "leadScore",
];

export type LeadListQuery = PaginationQuery & {
  status?: string;
  priority?: string;
  assignedToId?: string;
  contactId?: string;
};

export type LeadListResult = {
  items: Lead[];
  pagination: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
};

export async function listLeads(user: SessionUser, query: LeadListQuery): Promise<LeadListResult> {
  const parsed = paginationQuerySchema.safeParse({
    page: query.page,
    limit: query.limit,
    search: query.search,
    sort: query.sort,
  });

  if (!parsed.success) {
    throw new AppError("VALIDATION_ERROR", "Некорректные параметры запроса");
  }

  const { page, limit, search, sort } = parsed.data;
  const sortSpec = parseSort(sort, LEAD_SORT_ALLOW_LIST, { field: "createdAt", direction: "desc" });

  const where: Prisma.LeadWhereInput = {
    workspaceId: user.workspaceId,
  };

  if (query.status && LEAD_STATUSES.includes(query.status as (typeof LEAD_STATUSES)[number])) {
    where.status = query.status as typeof where.status;
  }

  if (query.priority && PRIORITIES.includes(query.priority as (typeof PRIORITIES)[number])) {
    where.priority = query.priority as typeof where.priority;
  }

  if (query.assignedToId) {
    where.assignedToId = query.assignedToId;
  }

  if (query.contactId) {
    where.contactId = query.contactId;
  }

  if (search) {
    where.OR = [
      { title: { contains: search, mode: "insensitive" } },
      { message: { contains: search, mode: "insensitive" } },
      { source: { contains: search, mode: "insensitive" } },
    ];
  }

  const [rows, total] = await Promise.all([
    prisma.lead.findMany({
      where,
      orderBy: { [sortSpec.field]: sortSpec.direction },
      skip: (page - 1) * limit,
      take: limit,
      include: {
        contact: {
          where: { workspaceId: user.workspaceId },
          select: { id: true, name: true, email: true, phone: true },
        },
        assignedTo: {
          where: { workspaceId: user.workspaceId },
          select: { id: true, name: true, email: true },
        },
      },
    }),
    prisma.lead.count({ where }),
  ]);

  const items = rows.map((lead) => ({
    ...lead,
    contactId: lead.contact ? lead.contactId : null,
    assignedToId: lead.assignedTo ? lead.assignedToId : null,
  }));
  const totalPages = Math.ceil(total / limit) || 0;

  return { items, pagination: { page, limit, total, totalPages } };
}

export async function getLead(user: SessionUser, id: string): Promise<Lead | null> {
  if (!id) {
    throw new AppError("VALIDATION_ERROR", "Не указан ID заявки");
  }

  const lead = await prisma.lead.findFirst({
    where: { id, workspaceId: user.workspaceId },
    include: {
      contact: {
        where: { workspaceId: user.workspaceId },
        select: {
          id: true,
          name: true,
          company: true,
          email: true,
          phone: true,
          emailNormalized: true,
          phoneNormalized: true,
          status: true,
        },
      },
      assignedTo: {
        where: { workspaceId: user.workspaceId },
        select: { id: true, name: true, email: true, role: true },
      },
      createdBy: { select: { id: true, name: true, email: true } },
      updatedBy: { select: { id: true, name: true, email: true } },
      tasks: {
        where: { workspaceId: user.workspaceId },
        orderBy: { createdAt: "desc" },
        select: {
          id: true,
          title: true,
          status: true,
          priority: true,
          dueDate: true,
          assignedTo: {
            where: { workspaceId: user.workspaceId },
            select: { id: true, name: true, email: true },
          },
        },
      },
      analyses: {
        orderBy: { createdAt: "desc" },
        take: 1,
        select: {
          id: true,
          status: true,
          provider: true,
          model: true,
          resultJson: true,
          errorMessage: true,
          createdAt: true,
        },
      },
    },
  });

  if (!lead) {
    return null;
  }

  return {
    ...lead,
    contactId: lead.contact ? lead.contactId : null,
    assignedToId: lead.assignedTo ? lead.assignedToId : null,
  };
}

type LeadOutboxEventInput = {
  tx: Prisma.TransactionClient;
  workspaceId: string;
  eventType: string;
  entityId: string;
  payload: Record<string, unknown>;
  idempotencyKey: string;
};

/**
 * Outbox: the event is committed together with the Lead. If this insert fails,
 * the whole transaction rolls back and no partial Lead exists.
 */
async function emitLeadOutboxEvent(input: LeadOutboxEventInput): Promise<void> {
  await input.tx.automationEvent.create({
    data: {
      workspaceId: input.workspaceId,
      eventType: input.eventType,
      entityId: input.entityId,
      payload: input.payload as unknown as Prisma.InputJsonValue,
      status: "PENDING",
      idempotencyKey: input.idempotencyKey,
    },
  });
}

/** Fields compared on update to decide whether a lead event is worth emitting. */
const TRACKED_LEAD_FIELDS = [
  "title",
  "message",
  "source",
  "status",
  "priority",
  "category",
  "intent",
  "customerType",
  "contactId",
  "assignedToId",
] as const;

export type LeadCreateInput = {
  title: string;
  message: string;
  source?: string | null;
  status?: string;
  priority?: string;
  category?: string | null;
  intent?: string | null;
  customerType?: string | null;
  contactId?: string | null;
  assignedToId?: string | null;
};

export async function createLead(user: SessionUser, input: LeadCreateInput): Promise<Lead> {
  if (!input.title || input.title.trim().length === 0) {
    throw new AppError("VALIDATION_ERROR", "Название заявки обязательно");
  }

  if (input.title.length > 255) {
    throw new AppError("VALIDATION_ERROR", "Название слишком длинное");
  }

  if (!input.message || input.message.length === 0) {
    throw new AppError("VALIDATION_ERROR", "Текст заявки обязателен");
  }

  if (input.message.length > 20000) {
    throw new AppError("VALIDATION_ERROR", "Текст заявки слишком длинный");
  }

  if (input.source && input.source.length > 100) {
    throw new AppError("VALIDATION_ERROR", "Источник слишком длинный");
  }

  const status =
    input.status && LEAD_STATUSES.includes(input.status as (typeof LEAD_STATUSES)[number])
      ? (input.status as (typeof LEAD_STATUSES)[number])
      : "NEW";

  const priority =
    input.priority && PRIORITIES.includes(input.priority as (typeof PRIORITIES)[number])
      ? (input.priority as (typeof PRIORITIES)[number])
      : "MEDIUM";

  const category =
    input.category && LEAD_CATEGORIES.includes(input.category as (typeof LEAD_CATEGORIES)[number])
      ? (input.category as (typeof LEAD_CATEGORIES)[number] | null)
      : null;

  const intent =
    input.intent && LEAD_INTENTS.includes(input.intent as (typeof LEAD_INTENTS)[number])
      ? (input.intent as (typeof LEAD_INTENTS)[number] | null)
      : null;

  const customerType =
    input.customerType &&
    CUSTOMER_TYPES.includes(input.customerType as (typeof CUSTOMER_TYPES)[number])
      ? (input.customerType as (typeof CUSTOMER_TYPES)[number] | null)
      : null;

  const lead = await prisma.$transaction(async (tx) => {
    await assertLeadRelationsInWorkspace(tx, user.workspaceId, input);

    const created = await tx.lead.create({
      data: {
        title: input.title.trim(),
        message: input.message,
        source: input.source || null,
        status,
        priority,
        category,
        intent,
        customerType,
        contactId: input.contactId || null,
        assignedToId: input.assignedToId || null,
        workspaceId: user.workspaceId,
        createdById: user.id,
        updatedById: user.id,
      },
    });

    await tx.activityLog.create({
      data: {
        workspaceId: user.workspaceId,
        entityType: "lead",
        entityId: created.id,
        action: "lead.created",
        actorId: user.id,
        metadata: { title: input.title.trim() },
      },
    });

    if (shouldEmitLeadEvents()) {
      await emitLeadOutboxEvent({
        tx,
        workspaceId: user.workspaceId,
        eventType: LEAD_CREATED_EVENT_TYPE,
        entityId: created.id,
        payload: buildLeadEventPayload({
          lead: {
            title: created.title,
            status: created.status,
            priority: created.priority,
            category: created.category,
          },
          leadId: created.id,
          oldStatus: null,
          newStatus: null,
          appBaseUrl: process.env.APP_BASE_URL,
        }) as unknown as Record<string, unknown>,
        idempotencyKey: buildLeadCreatedIdempotencyKey(created.id),
      });
    }

    return created;
  });

  // Best-effort accelerator only. Reliability is guaranteed by the PENDING row.
  queueAutomationDispatch();

  return lead;
}

export type LeadUpdateInput = Partial<
  Omit<LeadCreateInput, "title" | "message"> & { title?: string; message?: string }
>;

export async function updateLead(
  user: SessionUser,
  id: string,
  input: LeadUpdateInput,
): Promise<Lead> {
  const existing = await prisma.lead.findFirst({
    where: { id, workspaceId: user.workspaceId },
  });

  if (!existing) {
    throw new AppError("NOT_FOUND", "Заявка не найдена");
  }

  const status =
    input.status && LEAD_STATUSES.includes(input.status as (typeof LEAD_STATUSES)[number])
      ? (input.status as (typeof LEAD_STATUSES)[number])
      : existing.status;

  const priority =
    input.priority && PRIORITIES.includes(input.priority as (typeof PRIORITIES)[number])
      ? (input.priority as (typeof PRIORITIES)[number])
      : existing.priority;

  const category =
    input.category !== undefined
      ? input.category === null ||
        LEAD_CATEGORIES.includes(input.category as (typeof LEAD_CATEGORIES)[number])
        ? (input.category as (typeof LEAD_CATEGORIES)[number] | null)
        : existing.category
      : existing.category;

  const intent =
    input.intent !== undefined
      ? input.intent === null ||
        LEAD_INTENTS.includes(input.intent as (typeof LEAD_INTENTS)[number])
        ? (input.intent as (typeof LEAD_INTENTS)[number] | null)
        : existing.intent
      : existing.intent;

  const customerType =
    input.customerType !== undefined
      ? input.customerType === null ||
        CUSTOMER_TYPES.includes(input.customerType as (typeof CUSTOMER_TYPES)[number])
        ? (input.customerType as (typeof CUSTOMER_TYPES)[number] | null)
        : existing.customerType
      : existing.customerType;

  const updatedLead = await prisma.$transaction(async (tx) => {
    await assertLeadRelationsInWorkspace(tx, user.workspaceId, input);

    const updated = await tx.lead.update({
      where: { id },
      data: {
        ...(input.title !== undefined && { title: input.title.trim() }),
        ...(input.message !== undefined && { message: input.message }),
        ...(input.source !== undefined && { source: input.source || null }),
        status,
        priority,
        category,
        intent,
        customerType,
        ...(input.contactId !== undefined && {
          contactId: input.contactId || null,
        }),
        ...(input.assignedToId !== undefined && {
          assignedToId: input.assignedToId || null,
        }),
        updatedById: user.id,
      },
      include: {
        contact: {
          select: { id: true, name: true, email: true, phone: true },
        },
        assignedTo: { select: { id: true, name: true, email: true } },
      },
    });

    await tx.activityLog.create({
      data: {
        workspaceId: user.workspaceId,
        entityType: "lead",
        entityId: id,
        action: "lead.updated",
        actorId: user.id,
        metadata: { fields: Object.keys(input) },
      },
    });

    const changedFields: string[] = [];

    for (const field of TRACKED_LEAD_FIELDS) {
      if (updated[field] !== existing[field]) {
        changedFields.push(field);
      }
    }

    // An empty diff means the request changed nothing: do not emit an event.
    if (changedFields.length > 0 && shouldEmitLeadEvents()) {
      const statusChanged = changedFields.includes("status");
      // Spec draft said "<cuid>"; the codebase has no cuid dependency, so a UUID v4 segment is used. Uniqueness per attempt is what the contract needs.
      const unique = randomUUID();

      await emitLeadOutboxEvent({
        tx,
        workspaceId: user.workspaceId,
        eventType: statusChanged ? LEAD_STATUS_CHANGED_EVENT_TYPE : LEAD_UPDATED_EVENT_TYPE,
        entityId: updated.id,
        payload: buildLeadEventPayload({
          lead: {
            title: updated.title,
            status: updated.status,
            priority: updated.priority,
            category: updated.category,
          },
          leadId: updated.id,
          oldStatus: statusChanged ? existing.status : null,
          newStatus: statusChanged ? updated.status : null,
          appBaseUrl: process.env.APP_BASE_URL,
        }) as unknown as Record<string, unknown>,
        idempotencyKey: statusChanged
          ? buildLeadStatusChangedIdempotencyKey(id, unique)
          : buildLeadUpdatedIdempotencyKey(id, unique),
      });
    }

    return updated;
  });

  // Best-effort accelerator only. Reliability is guaranteed by the PENDING row.
  queueAutomationDispatch();

  return updatedLead;
}

export async function deleteLead(user: SessionUser, id: string): Promise<void> {
  const existing = await prisma.lead.findFirst({
    where: { id, workspaceId: user.workspaceId },
  });

  if (!existing) {
    throw new AppError("NOT_FOUND", "Заявка не найдена");
  }

  await prisma.$transaction(async (tx) => {
    // Task.leadId uses ON DELETE SET NULL. A historical task from another
    // Workspace would be changed by the database, so refuse the delete instead
    // of mutating data outside the current Workspace.
    const foreignTaskCount = await tx.task.count({
      where: {
        leadId: id,
        workspaceId: { not: user.workspaceId },
      },
    });

    if (foreignTaskCount > 0) {
      throw new AppError("CONFLICT", "Невозможно безопасно удалить заявку", {
        status: 409,
      });
    }

    await tx.task.updateMany({
      where: { leadId: id, workspaceId: user.workspaceId },
      data: { leadId: null },
    });

    await tx.activityLog.create({
      data: {
        workspaceId: user.workspaceId,
        entityType: "lead",
        entityId: id,
        action: "lead.deleted",
        actorId: user.id,
        metadata: { title: existing.title },
      },
    });

    await tx.lead.delete({ where: { id } });
  });
}

export async function getLeadStats(user: SessionUser): Promise<{
  total: number;
  byStatus: Record<string, number>;
  byPriority: Record<string, number>;
}> {
  const [total, byStatusRows, byPriorityRows] = await Promise.all([
    prisma.lead.count({ where: { workspaceId: user.workspaceId } }),
    prisma.lead.groupBy({
      by: ["status"],
      where: { workspaceId: user.workspaceId },
      _count: { status: true },
    }),
    prisma.lead.groupBy({
      by: ["priority"],
      where: { workspaceId: user.workspaceId },
      _count: { priority: true },
    }),
  ]);

  const byStatus: Record<string, number> = {};
  for (const row of byStatusRows) {
    byStatus[row.status] = row._count.status;
  }

  const byPriority: Record<string, number> = {};
  for (const row of byPriorityRows) {
    byPriority[row.priority] = row._count.priority;
  }

  return { total, byStatus, byPriority };
}
