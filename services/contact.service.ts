import "server-only";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/database/prisma";
import { AppError } from "@/lib/errors";
import { requireRole, type SessionUser } from "@/lib/auth/session";
import { DELETE_ROLES, canManageOrders } from "@/lib/auth/roles";
import {
  normalizeEmail,
  normalizePhone,
} from "@/lib/utils/normalize";
import { CONTACT_STATUSES } from "@/lib/constants";
import {
  parseSort,
  paginationQuerySchema,
  type PaginationQuery,
} from "@/lib/validation/query";
import type { Contact } from "@prisma/client";

const CONTACT_SORT_ALLOW_LIST: readonly string[] = [
  "createdAt",
  "updatedAt",
  "name",
  "company",
  "status",
];

export type ContactListQuery = PaginationQuery & {
  status?: string;
  search?: string;
};

export type ContactCompanySummary = {
  id: string;
  name: string;
  inn: string | null;
};

const contactActorSelect = {
  id: true,
  name: true,
  email: true,
  workspaceId: true,
} satisfies Prisma.UserSelect;

type ContactActorRow = Prisma.UserGetPayload<{
  select: typeof contactActorSelect;
}>;

export type ContactActor = Omit<ContactActorRow, "workspaceId">;

function toContactActor(actor: ContactActorRow): ContactActor {
  return { id: actor.id, name: actor.name, email: actor.email };
}

function toContactPublicFields(
  contact: Contact,
): Omit<Contact, "companyId" | "createdById" | "updatedById"> {
  return {
    id: contact.id,
    workspaceId: contact.workspaceId,
    name: contact.name,
    company: contact.company,
    position: contact.position,
    inn: contact.inn,
    address: contact.address,
    email: contact.email,
    phone: contact.phone,
    emailNormalized: contact.emailNormalized,
    phoneNormalized: contact.phoneNormalized,
    notes: contact.notes,
    status: contact.status,
    createdAt: contact.createdAt,
    updatedAt: contact.updatedAt,
  };
}

export type ContactListItem = Omit<
  Contact,
  "companyId" | "createdById" | "updatedById"
> & {
  companyId: string | null;
  createdById: string | null;
  updatedById: string | null;
  companyEntity: ContactCompanySummary | null;
  createdBy: ContactActor | null;
  updatedBy: ContactActor | null;
  _count: {
    leads: number;
    tasks: number;
    proposals: number;
    orders?: number;
  };
};

export type ContactListResult = {
  items: ContactListItem[];
  pagination: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
};

export async function listContacts(
  user: SessionUser,
  query: ContactListQuery,
): Promise<ContactListResult> {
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
  const sortSpec = parseSort(
    sort,
    CONTACT_SORT_ALLOW_LIST,
    { field: "createdAt", direction: "desc" },
  );

  const where: Prisma.ContactWhereInput = {
    workspaceId: user.workspaceId,
  };

  if (query.status && CONTACT_STATUSES.includes(query.status as (typeof CONTACT_STATUSES)[number])) {
    where.status = query.status as typeof where.status;
  }

  if (search) {
    where.OR = [
      { name: { contains: search, mode: "insensitive" } },
      { company: { contains: search, mode: "insensitive" } },
      { email: { contains: search, mode: "insensitive" } },
      { phone: { contains: search, mode: "insensitive" } },
    ];
  }

  const [rows, total] = await Promise.all([
    prisma.contact.findMany({
      where,
      orderBy: { [sortSpec.field]: sortSpec.direction },
      skip: (page - 1) * limit,
      take: limit,
    }),
    prisma.contact.count({ where }),
  ]);

  const contactIds = rows.map((row) => row.id);
  const companyIds = [
    ...new Set(
      rows
        .map((row) => row.companyId)
        .filter((companyId): companyId is string => Boolean(companyId)),
    ),
  ];
  const actorIds = [
    ...new Set(rows.flatMap((row) => [row.createdById, row.updatedById])),
  ];
  const canReadOrders = canManageOrders(user.role);
  const [
    leadCounts,
    taskCounts,
    proposalCounts,
    orderCounts,
    companies,
    actorRows,
  ] =
    contactIds.length > 0
      ? await Promise.all([
          prisma.lead.groupBy({
            by: ["contactId"],
            where: {
              workspaceId: user.workspaceId,
              contactId: { in: contactIds },
            },
            _count: { _all: true },
          }),
          prisma.task.groupBy({
            by: ["contactId"],
            where: {
              workspaceId: user.workspaceId,
              contactId: { in: contactIds },
            },
            _count: { _all: true },
          }),
          prisma.proposal.groupBy({
            by: ["contactId"],
            where: {
              workspaceId: user.workspaceId,
              contactId: { in: contactIds },
            },
            _count: { _all: true },
          }),
          canReadOrders
            ? prisma.order.groupBy({
                by: ["contactId"],
                where: {
                  workspaceId: user.workspaceId,
                  contactId: { in: contactIds },
                },
                _count: { _all: true },
              })
            : Promise.resolve(
                [] as Array<{
                  contactId: string | null;
                  _count: { _all: number };
                }>,
              ),
          companyIds.length > 0
            ? prisma.company.findMany({
                where: {
                  workspaceId: user.workspaceId,
                  id: { in: companyIds },
                },
                select: {
                  id: true,
                  name: true,
                  inn: true,
                  workspaceId: true,
                },
              })
            : Promise.resolve([]),
          prisma.user.findMany({
            where: {
              workspaceId: user.workspaceId,
              id: { in: actorIds },
            },
            select: contactActorSelect,
          }),
        ])
      : [[], [], [], [], [], []];

  const countByContact = (
    counts: Array<{ contactId: string | null; _count: { _all: number } }>,
  ) => new Map(counts.map((row) => [row.contactId, row._count._all]));
  const leadsByContactId = countByContact(leadCounts);
  const tasksByContactId = countByContact(taskCounts);
  const proposalsByContactId = countByContact(proposalCounts);
  const ordersByContactId = countByContact(orderCounts);
  const companiesById = new Map(
    companies
      .filter((company) => company.workspaceId === user.workspaceId)
      .map((company) => [
        company.id,
        { id: company.id, name: company.name, inn: company.inn },
      ]),
  );
  const actorsById = new Map(
    actorRows
      .filter((actor) => actor.workspaceId === user.workspaceId)
      .map((actor) => [actor.id, toContactActor(actor)]),
  );

  const items: ContactListItem[] = rows.map((row) => {
    const companyEntity = row.companyId
      ? companiesById.get(row.companyId) ?? null
      : null;
    const createdBy = actorsById.get(row.createdById) ?? null;
    const updatedBy = actorsById.get(row.updatedById) ?? null;

    return {
      ...toContactPublicFields(row),
      companyId: companyEntity?.id ?? null,
      createdById: createdBy?.id ?? null,
      updatedById: updatedBy?.id ?? null,
      companyEntity,
      createdBy,
      updatedBy,
      _count: {
        leads: leadsByContactId.get(row.id) ?? 0,
        tasks: tasksByContactId.get(row.id) ?? 0,
        proposals: proposalsByContactId.get(row.id) ?? 0,
        ...(canReadOrders
          ? { orders: ordersByContactId.get(row.id) ?? 0 }
          : {}),
      },
    };
  });
  const totalPages = Math.ceil(total / limit) || 0;

  return { items, pagination: { page, limit, total, totalPages } };
}

export type ContactActivityLog = Prisma.ActivityLogGetPayload<
  Record<string, never>
> & {
  actor: ContactActor | null;
};

export async function getContactActivityLogs(
  user: SessionUser,
  contactId: string,
): Promise<ContactActivityLog[]> {
  const logs = await prisma.activityLog.findMany({
    where: {
      workspaceId: user.workspaceId,
      entityType: "contact",
      entityId: contactId,
    },
    orderBy: { createdAt: "desc" },
    take: 50,
  });

  const actorIds = [
    ...new Set(
      logs
        .map((log) => log.actorId)
        .filter((actorId): actorId is string => Boolean(actorId)),
    ),
  ];
  const actorRows =
    actorIds.length > 0
      ? await prisma.user.findMany({
          where: { workspaceId: user.workspaceId, id: { in: actorIds } },
          select: contactActorSelect,
        })
      : [];
  const actorsById = new Map(
    actorRows
      .filter((actor) => actor.workspaceId === user.workspaceId)
      .map((actor) => [actor.id, toContactActor(actor)]),
  );

  return logs.map((log) => {
    const actor = log.actorId ? actorsById.get(log.actorId) ?? null : null;

    return {
      id: log.id,
      workspaceId: log.workspaceId,
      entityType: log.entityType,
      entityId: log.entityId,
      action: log.action,
      actorId: actor?.id ?? null,
      metadata: log.metadata,
      createdAt: log.createdAt,
      actor,
    };
  });
}

export async function getContact(user: SessionUser, id: string) {
  if (!id) {
    throw new AppError("VALIDATION_ERROR", "Не указан ID контакта");
  }

  const canReadOrders = canManageOrders(user.role);
  const contact = await prisma.contact.findFirst({
    where: { id, workspaceId: user.workspaceId },
    include: {
      leads: {
        where: { workspaceId: user.workspaceId },
        orderBy: { createdAt: "desc" },
        select: {
          id: true,
          title: true,
          status: true,
          priority: true,
          leadScore: true,
        },
      },
      tasks: {
        where: { workspaceId: user.workspaceId },
        orderBy: { createdAt: "desc" },
        select: {
          id: true,
          title: true,
          status: true,
          priority: true,
          dueDate: true,
        },
      },
      proposals: {
        where: { workspaceId: user.workspaceId },
        orderBy: { createdAt: "desc" },
        select: {
          id: true,
          number: true,
          title: true,
          status: true,
          currency: true,
          currentRevisionId: true,
          createdAt: true,
        },
      },
      ...(canReadOrders
        ? {
            orders: {
              where: { workspaceId: user.workspaceId },
              orderBy: { createdAt: "desc" },
              select: {
                id: true,
                number: true,
                title: true,
                status: true,
                paymentStatus: true,
                currency: true,
                totalAmount: true,
                paidAmount: true,
                outstandingAmount: true,
                createdAt: true,
              },
            },
          }
        : {}),
    },
  });

  if (!contact) {
    return null;
  }

  const proposalIds = contact.proposals.map((proposal) => proposal.id);
  const currentRevisionIds = [
    ...new Set(
      contact.proposals
        .map((proposal) => proposal.currentRevisionId)
        .filter((revisionId): revisionId is string => Boolean(revisionId)),
    ),
  ];

  const [currentRevisions, activityLogs, companyRow, actorRows] =
    await Promise.all([
      currentRevisionIds.length > 0
        ? prisma.proposalRevision.findMany({
            where: {
              workspaceId: user.workspaceId,
              proposalId: { in: proposalIds },
              id: { in: currentRevisionIds },
            },
            select: {
              id: true,
              workspaceId: true,
              proposalId: true,
              totalAmount: true,
              revisionNumber: true,
            },
          })
        : Promise.resolve([]),
      getContactActivityLogs(user, id),
      contact.companyId
        ? prisma.company.findFirst({
            where: {
              id: contact.companyId,
              workspaceId: user.workspaceId,
            },
            select: {
              id: true,
              name: true,
              inn: true,
              workspaceId: true,
            },
          })
        : Promise.resolve(null),
      prisma.user.findMany({
        where: {
          workspaceId: user.workspaceId,
          id: { in: [contact.createdById, contact.updatedById] },
        },
        select: contactActorSelect,
      }),
    ]);

  const companyEntity =
    companyRow && companyRow.workspaceId === user.workspaceId
      ? {
          id: companyRow.id,
          name: companyRow.name,
          inn: companyRow.inn,
        }
      : null;
  const actorsById = new Map(
    actorRows
      .filter((actor) => actor.workspaceId === user.workspaceId)
      .map((actor) => [actor.id, toContactActor(actor)]),
  );
  const createdBy = actorsById.get(contact.createdById) ?? null;
  const updatedBy = actorsById.get(contact.updatedById) ?? null;

  const currentRevisionsById = new Map(
    currentRevisions
      .filter(
        (revision) =>
          revision.workspaceId === user.workspaceId &&
          proposalIds.includes(revision.proposalId) &&
          currentRevisionIds.includes(revision.id),
      )
      .map((revision) => [revision.id, revision]),
  );
  const proposals = contact.proposals.map((proposal) => {
    const matched = proposal.currentRevisionId
      ? currentRevisionsById.get(proposal.currentRevisionId) ?? null
      : null;
    const currentRevision =
      matched && matched.proposalId === proposal.id
        ? {
            totalAmount: matched.totalAmount,
            revisionNumber: matched.revisionNumber,
          }
        : null;

    return {
      id: proposal.id,
      number: proposal.number,
      title: proposal.title,
      status: proposal.status,
      currency: proposal.currency,
      currentRevision,
      createdAt: proposal.createdAt,
    };
  });

  return {
    ...toContactPublicFields(contact),
    companyId: companyEntity?.id ?? null,
    createdById: createdBy?.id ?? null,
    updatedById: updatedBy?.id ?? null,
    companyEntity,
    createdBy,
    updatedBy,
    leads: contact.leads,
    tasks: contact.tasks,
    proposals,
    ...(canReadOrders && "orders" in contact
      ? { orders: contact.orders ?? [] }
      : {}),
    activityLogs,
  };
}

export type ContactCreateInput = {
  name: string;
  company?: string | null;
  companyId?: string | null;
  position?: string | null;
  inn?: string | null;
  address?: string | null;
  email?: string | null;
  phone?: string | null;
  notes?: string | null;
  status?: string;
  force?: boolean;
};

export type DuplicateCandidate = {
  id: string;
  name: string;
  email: string | null;
  phone: string | null;
  emailNormalized: string | null;
  phoneNormalized: string | null;
  status: string;
};

export async function createContact(
  user: SessionUser,
  input: ContactCreateInput,
): Promise<{ contact: Contact; duplicateCandidates?: DuplicateCandidate[] }> {
  if (!input.name || input.name.trim().length === 0) {
    throw new AppError("VALIDATION_ERROR", "Имя контакта обязательно");
  }

  if (input.name.length > 255) {
    throw new AppError("VALIDATION_ERROR", "Имя слишком длинное");
  }

  const requestedCompanyId = input.companyId?.trim() || null;
  let linkedCompany: { id: string; name: string } | null = null;

  if (requestedCompanyId) {
    linkedCompany = await prisma.company.findFirst({
      where: { id: requestedCompanyId, workspaceId: user.workspaceId },
      select: { id: true, name: true },
    });

    if (!linkedCompany) {
      throw new AppError("NOT_FOUND", "Организация не найдена");
    }
  }

  const explicitCompany = input.company?.trim() || null;
  const companyName = explicitCompany ?? linkedCompany?.name ?? null;

  const normalizedEmail = normalizeEmail(input.email || null);
  const normalizedPhone = normalizePhone(input.phone || null);

  if (normalizedEmail === null && normalizedPhone === null) {
    throw new AppError(
      "VALIDATION_ERROR",
      "Укажите хотя бы email или телефон",
    );
  }

  const candidates: DuplicateCandidate[] = [];

  if (normalizedEmail) {
    const emailMatches = await prisma.contact.findMany({
      where: {
        workspaceId: user.workspaceId,
        emailNormalized: normalizedEmail,
        id: { not: undefined },
      },
      select: {
        id: true,
        name: true,
        email: true,
        phone: true,
        emailNormalized: true,
        phoneNormalized: true,
        status: true,
      },
    });

    for (const m of emailMatches) {
      candidates.push({
        id: m.id,
        name: m.name,
        email: m.email,
        phone: m.phone,
        emailNormalized: m.emailNormalized,
        phoneNormalized: m.phoneNormalized,
        status: m.status,
      });
    }
  }

  if (normalizedPhone) {
    const phoneMatches = await prisma.contact.findMany({
      where: {
        workspaceId: user.workspaceId,
        phoneNormalized: normalizedPhone,
      },
      select: {
        id: true,
        name: true,
        email: true,
        phone: true,
        emailNormalized: true,
        phoneNormalized: true,
        status: true,
      },
    });

    for (const m of phoneMatches) {
      const already = candidates.some((c) => c.id === m.id);
      if (!already) {
        candidates.push({
          id: m.id,
          name: m.name,
          email: m.email,
          phone: m.phone,
          emailNormalized: m.emailNormalized,
          phoneNormalized: m.phoneNormalized,
          status: m.status,
        });
      }
    }
  }

  if (candidates.length > 0 && !input.force) {
    throw new AppError("DUPLICATE_CONTACT", "Найдены возможные дубли контакта", {
      details: { candidates },
    });
  }

  const status =
    input.status && CONTACT_STATUSES.includes(input.status as (typeof CONTACT_STATUSES)[number])
      ? (input.status as (typeof CONTACT_STATUSES)[number])
      : "NEW";

  const contact = await prisma.$transaction(async (tx) => {
    const created = await tx.contact.create({
      data: {
        name: input.name.trim(),
        company: companyName,
        companyId: linkedCompany?.id ?? null,
        position: input.position?.trim() || null,
        inn: input.inn?.trim() || null,
        address: input.address?.trim() || null,
        email: input.email || null,
        phone: input.phone || null,
        emailNormalized: normalizedEmail,
        phoneNormalized: normalizedPhone,
        notes: input.notes || null,
        status,
        workspaceId: user.workspaceId,
        createdById: user.id,
        updatedById: user.id,
      },
    });

    await tx.activityLog.create({
      data: {
        workspaceId: user.workspaceId,
        entityType: "contact",
        entityId: created.id,
        action: "contact.created",
        actorId: user.id,
        metadata: { name: input.name.trim() },
      },
    });

    return created;
  });

  return { contact };
}

export type ContactUpdateInput = Partial<ContactCreateInput>;

export async function updateContact(
  user: SessionUser,
  id: string,
  input: ContactUpdateInput,
): Promise<Contact> {
  const existing = await prisma.contact.findFirst({
    where: { id, workspaceId: user.workspaceId },
  });

  if (!existing) {
    throw new AppError("NOT_FOUND", "Контакт не найден");
  }

  let nextCompanyId: string | null | undefined;
  let nextCompanyName: string | null | undefined;

  if (input.companyId !== undefined) {
    const requestedCompanyId = input.companyId?.trim() || null;

    if (requestedCompanyId) {
      const linkedCompany = await prisma.company.findFirst({
        where: { id: requestedCompanyId, workspaceId: user.workspaceId },
        select: { id: true, name: true },
      });

      if (!linkedCompany) {
        throw new AppError("NOT_FOUND", "Организация не найдена");
      }

      nextCompanyId = linkedCompany.id;
      nextCompanyName = input.company?.trim() || linkedCompany.name;
    } else {
      nextCompanyId = null;
      nextCompanyName =
        input.company !== undefined ? input.company?.trim() || null : undefined;
    }
  } else if (input.company !== undefined) {
    nextCompanyName = input.company?.trim() || null;
  }

  const normalizedEmail = input.email !== undefined
    ? normalizeEmail(input.email || null)
    : existing.emailNormalized;

  const normalizedPhone = input.phone !== undefined
    ? normalizePhone(input.phone || null)
    : existing.phoneNormalized;

  const candidates: DuplicateCandidate[] = [];

  if (
    (input.email !== undefined || input.phone !== undefined) &&
    (normalizedEmail || normalizedPhone)
  ) {
    const where: Prisma.ContactWhereInput = {
      workspaceId: user.workspaceId,
      id: { not: id },
    };

    if (normalizedEmail && normalizedPhone) {
      where.OR = [
        { emailNormalized: normalizedEmail },
        { phoneNormalized: normalizedPhone },
      ];
    } else if (normalizedEmail) {
      where.emailNormalized = normalizedEmail;
    } else if (normalizedPhone) {
      where.phoneNormalized = normalizedPhone;
    }

    const matches = await prisma.contact.findMany({
      where,
      select: {
        id: true,
        name: true,
        email: true,
        phone: true,
        emailNormalized: true,
        phoneNormalized: true,
        status: true,
      },
    });

    for (const m of matches) {
      candidates.push({
        id: m.id,
        name: m.name,
        email: m.email,
        phone: m.phone,
        emailNormalized: m.emailNormalized,
        phoneNormalized: m.phoneNormalized,
        status: m.status,
      });
    }
  }

  if (candidates.length > 0 && !input.force) {
    throw new AppError("DUPLICATE_CONTACT", "Найдены возможные дубли контакта", {
      details: { candidates },
    });
  }

  const status =
    input.status !== undefined
      ? CONTACT_STATUSES.includes(input.status as (typeof CONTACT_STATUSES)[number])
        ? (input.status as (typeof CONTACT_STATUSES)[number])
        : existing.status
      : existing.status;

  return prisma.$transaction(async (tx) => {
    const updated = await tx.contact.update({
      where: { id },
      data: {
        ...(input.name !== undefined && { name: input.name.trim() }),
        ...(nextCompanyName !== undefined && { company: nextCompanyName }),
        ...(nextCompanyId !== undefined && { companyId: nextCompanyId }),
        ...(input.position !== undefined && {
          position: input.position?.trim() || null,
        }),
        ...(input.inn !== undefined && { inn: input.inn?.trim() || null }),
        ...(input.address !== undefined && {
          address: input.address?.trim() || null,
        }),
        ...(input.email !== undefined && { email: input.email || null }),
        ...(input.phone !== undefined && { phone: input.phone || null }),
        ...(input.email !== undefined && { emailNormalized: normalizedEmail }),
        ...(input.phone !== undefined && { phoneNormalized: normalizedPhone }),
        ...(input.notes !== undefined && { notes: input.notes || null }),
        ...(input.status !== undefined && { status }),
        updatedById: user.id,
      },
    });

    await tx.activityLog.create({
      data: {
        workspaceId: user.workspaceId,
        entityType: "contact",
        entityId: id,
        action: "contact.updated",
        actorId: user.id,
        metadata: { fields: Object.keys(input) },
      },
    });

    return updated;
  });
}

export async function deleteContact(
  user: SessionUser,
  id: string,
): Promise<void> {
  requireRole(user, DELETE_ROLES);

  const existing = await prisma.contact.findFirst({
    where: { id, workspaceId: user.workspaceId },
    select: { id: true, name: true },
  });

  if (!existing) {
    throw new AppError("NOT_FOUND", "Контакт не найден");
  }

  const [leadCount, taskCount, proposalCount, orderCount] = await Promise.all([
    prisma.lead.count({
      where: { workspaceId: user.workspaceId, contactId: id },
    }),
    prisma.task.count({
      where: { workspaceId: user.workspaceId, contactId: id },
    }),
    prisma.proposal.count({
      where: { workspaceId: user.workspaceId, contactId: id },
    }),
    prisma.order.count({
      where: { workspaceId: user.workspaceId, contactId: id },
    }),
  ]);

  if (
    leadCount > 0 ||
    taskCount > 0 ||
    proposalCount > 0 ||
    orderCount > 0
  ) {
    throw new AppError(
      "ENTITY_IN_USE",
      "Контакт связан с заявками, задачами, предложениями или заказами. Сначала отвяжите их.",
      { status: 409 },
    );
  }

  await prisma.$transaction(async (tx) => {
    await tx.activityLog.create({
      data: {
        workspaceId: user.workspaceId,
        entityType: "contact",
        entityId: id,
        action: "contact.deleted",
        actorId: user.id,
        metadata: { name: existing.name },
      },
    });

    await tx.contact.delete({ where: { id } });
  });
}

export async function getContactDuplicateCandidates(
  user: SessionUser,
  email?: string | null,
  phone?: string | null,
): Promise<DuplicateCandidate[]> {
  const normalizedEmail = normalizeEmail(email || null);
  const normalizedPhone = normalizePhone(phone || null);

  if (!normalizedEmail && !normalizedPhone) {
    return [];
  }

  const where: Prisma.ContactWhereInput = {
    workspaceId: user.workspaceId,
  };

  if (normalizedEmail && normalizedPhone) {
    where.OR = [
      { emailNormalized: normalizedEmail },
      { phoneNormalized: normalizedPhone },
    ];
  } else if (normalizedEmail) {
    where.emailNormalized = normalizedEmail;
  } else if (normalizedPhone) {
    where.phoneNormalized = normalizedPhone;
  }

  const matches = await prisma.contact.findMany({
    where,
    select: {
      id: true,
      name: true,
      email: true,
      phone: true,
      emailNormalized: true,
      phoneNormalized: true,
      status: true,
    },
  });

  return matches.map((m) => ({
    id: m.id,
    name: m.name,
    email: m.email,
    phone: m.phone,
    emailNormalized: m.emailNormalized,
    phoneNormalized: m.phoneNormalized,
    status: m.status,
  }));
}
