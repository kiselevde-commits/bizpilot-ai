import "server-only";
import { Prisma, type Company } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/database/prisma";
import { AppError } from "@/lib/errors";
import { requireRole, type SessionUser } from "@/lib/auth/session";
import { DELETE_ROLES, canManageOrders } from "@/lib/auth/roles";
import { normalizeEmail, normalizePhone } from "@/lib/utils/normalize";
import { COMPANY_STATUSES } from "@/lib/constants";
import {
  parseSort,
  paginationQuerySchema,
  type PaginationQuery,
} from "@/lib/validation/query";

const COMPANY_SORT_ALLOW_LIST: readonly string[] = [
  "createdAt",
  "updatedAt",
  "name",
  "status",
];

function emptyStringToNull(value: unknown): unknown {
  return typeof value === "string" && value.trim().length === 0 ? null : value;
}

const optionalText = (max: number) =>
  z.preprocess(
    emptyStringToNull,
    z.string().trim().max(max).nullable().optional(),
  );

const optionalEmail = z.preprocess(
  emptyStringToNull,
  z.string().trim().max(254).email().nullable().optional(),
);

const optionalWebsite = z.preprocess(
  emptyStringToNull,
  z
    .string()
    .trim()
    .max(255)
    .refine((value) => /^https?:\/\//i.test(value), {
      message: "Сайт должен начинаться с http:// или https://",
    })
    .nullable()
    .optional(),
);

const optionalInn = z.preprocess(
  emptyStringToNull,
  z
    .string()
    .trim()
    .max(20)
    .refine((value) => !/^\d+$/.test(value) || value.length === 10 || value.length === 12, {
      message: "ИНН должен содержать 10 или 12 цифр",
    })
    .nullable()
    .optional(),
);

export const companyCreateSchema = z.object({
  name: z.string().trim().min(1, "Название обязательно").max(255),
  legalName: optionalText(255),
  inn: optionalInn,
  kpp: optionalText(20),
  ogrn: optionalText(20),
  email: optionalEmail,
  phone: optionalText(50),
  website: optionalWebsite,
  legalAddress: optionalText(500),
  actualAddress: optionalText(500),
  bankName: optionalText(255),
  bik: optionalText(20),
  correspondentAccount: optionalText(20),
  checkingAccount: optionalText(20),
  notes: optionalText(5000),
  status: z.enum(COMPANY_STATUSES).optional(),
});

export const companyUpdateSchema = companyCreateSchema.partial();

export type CompanyCreateInput = z.infer<typeof companyCreateSchema>;
export type CompanyUpdateInput = z.infer<typeof companyUpdateSchema>;

export type CompanyListQuery = PaginationQuery & {
  status?: string;
  search?: string;
};

export type CompanyListItem = Omit<
  Company,
  "createdById" | "updatedById"
> & {
  createdById: string | null;
  updatedById: string | null;
  createdBy: CompanyActor | null;
  updatedBy: CompanyActor | null;
  _count: {
    contacts: number;
    proposals: number;
    orders?: number;
  };
};

export type CompanyListResult = {
  items: CompanyListItem[];
  pagination: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
};

export type CompanyActivityLog = Prisma.ActivityLogGetPayload<
  Record<string, never>
> & {
  actor: CompanyActor | null;
};

const companyActorSelect = {
  id: true,
  name: true,
  email: true,
  workspaceId: true,
} satisfies Prisma.UserSelect;

type CompanyActorRow = Prisma.UserGetPayload<{
  select: typeof companyActorSelect;
}>;

export type CompanyActor = Omit<CompanyActorRow, "workspaceId">;

function toCompanyActor(actor: CompanyActorRow): CompanyActor {
  return { id: actor.id, name: actor.name, email: actor.email };
}

function toCompanyPublicFields(
  company: Company,
): Omit<Company, "createdById" | "updatedById"> {
  return {
    id: company.id,
    workspaceId: company.workspaceId,
    name: company.name,
    legalName: company.legalName,
    inn: company.inn,
    kpp: company.kpp,
    ogrn: company.ogrn,
    email: company.email,
    phone: company.phone,
    emailNormalized: company.emailNormalized,
    phoneNormalized: company.phoneNormalized,
    website: company.website,
    legalAddress: company.legalAddress,
    actualAddress: company.actualAddress,
    bankName: company.bankName,
    bik: company.bik,
    correspondentAccount: company.correspondentAccount,
    checkingAccount: company.checkingAccount,
    notes: company.notes,
    status: company.status,
    createdAt: company.createdAt,
    updatedAt: company.updatedAt,
  };
}

export type CompanySimple = {
  id: string;
  name: string;
  inn: string | null;
  status: string;
};

export async function listCompanies(
  user: SessionUser,
  query: CompanyListQuery,
): Promise<CompanyListResult> {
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
  const sortSpec = parseSort(sort, COMPANY_SORT_ALLOW_LIST, {
    field: "createdAt",
    direction: "desc",
  });

  const where: Prisma.CompanyWhereInput = {
    workspaceId: user.workspaceId,
  };

  if (
    query.status &&
    COMPANY_STATUSES.includes(query.status as (typeof COMPANY_STATUSES)[number])
  ) {
    where.status = query.status as typeof where.status;
  }

  if (search) {
    where.OR = [
      { name: { contains: search, mode: "insensitive" } },
      { legalName: { contains: search, mode: "insensitive" } },
      { inn: { contains: search, mode: "insensitive" } },
      { email: { contains: search, mode: "insensitive" } },
      { phone: { contains: search, mode: "insensitive" } },
    ];
  }

  const [rows, total] = await Promise.all([
    prisma.company.findMany({
      where,
      orderBy: { [sortSpec.field]: sortSpec.direction },
      skip: (page - 1) * limit,
      take: limit,
    }),
    prisma.company.count({ where }),
  ]);

  const companyIds = rows.map((row) => row.id);
  const actorIds = [
    ...new Set(
      rows.flatMap((row) => [row.createdById, row.updatedById]),
    ),
  ];
  const canReadOrders = canManageOrders(user.role);
  const [contactCounts, proposalCounts, orderCounts, actorRows] =
    companyIds.length > 0
      ? await Promise.all([
          prisma.contact.groupBy({
            by: ["companyId"],
            where: {
              workspaceId: user.workspaceId,
              companyId: { in: companyIds },
            },
            _count: { _all: true },
          }),
          prisma.proposal.groupBy({
            by: ["companyId"],
            where: {
              workspaceId: user.workspaceId,
              companyId: { in: companyIds },
            },
            _count: { _all: true },
          }),
          canReadOrders
            ? prisma.order.groupBy({
                by: ["companyId"],
                where: {
                  workspaceId: user.workspaceId,
                  companyId: { in: companyIds },
                },
                _count: { _all: true },
              })
            : Promise.resolve(
                [] as Array<{
                  companyId: string | null;
                  _count: { _all: number };
                }>,
              ),
          prisma.user.findMany({
            where: {
              workspaceId: user.workspaceId,
              id: { in: actorIds },
            },
            select: companyActorSelect,
          }),
        ])
      : [[], [], [], []];

  const countByCompany = (
    counts: Array<{ companyId: string | null; _count: { _all: number } }>,
  ) => new Map(counts.map((row) => [row.companyId, row._count._all]));
  const contactsByCompanyId = countByCompany(contactCounts);
  const proposalsByCompanyId = countByCompany(proposalCounts);
  const ordersByCompanyId = countByCompany(orderCounts);
  const actorsById = new Map(
    actorRows
      .filter((actor) => actor.workspaceId === user.workspaceId)
      .map((actor) => [actor.id, toCompanyActor(actor)]),
  );

  const items: CompanyListItem[] = rows.map((row) => {
    const createdBy = actorsById.get(row.createdById) ?? null;
    const updatedBy = actorsById.get(row.updatedById) ?? null;

    return {
      ...toCompanyPublicFields(row),
      createdById: createdBy?.id ?? null,
      updatedById: updatedBy?.id ?? null,
      createdBy,
      updatedBy,
      _count: {
        contacts: contactsByCompanyId.get(row.id) ?? 0,
        proposals: proposalsByCompanyId.get(row.id) ?? 0,
        ...(canReadOrders
          ? { orders: ordersByCompanyId.get(row.id) ?? 0 }
          : {}),
      },
    };
  });

  const totalPages = Math.ceil(total / limit) || 0;

  return { items, pagination: { page, limit, total, totalPages } };
}

export async function listWorkspaceCompaniesSimple(
  user: SessionUser,
): Promise<CompanySimple[]> {
  return prisma.company.findMany({
    where: { workspaceId: user.workspaceId },
    select: { id: true, name: true, inn: true, status: true },
    orderBy: { name: "asc" },
  });
}

export async function getCompany(user: SessionUser, id: string) {
  if (!id) {
    throw new AppError("VALIDATION_ERROR", "Не указан ID организации");
  }

  const canReadOrders = canManageOrders(user.role);
  const company = await prisma.company.findFirst({
    where: { id, workspaceId: user.workspaceId },
    include: {
      contacts: {
        where: { workspaceId: user.workspaceId },
        orderBy: { createdAt: "desc" },
        select: {
          id: true,
          name: true,
          position: true,
          email: true,
          phone: true,
          status: true,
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

  if (!company) {
    return null;
  }

  const proposalIds = company.proposals.map((proposal) => proposal.id);
  const currentRevisionIds = [
    ...new Set(
      company.proposals
        .map((proposal) => proposal.currentRevisionId)
        .filter((revisionId): revisionId is string => Boolean(revisionId)),
    ),
  ];

  const [currentRevisions, activityLogs] = await Promise.all([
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
    prisma.activityLog.findMany({
      where: {
        workspaceId: user.workspaceId,
        entityType: "company",
        entityId: id,
      },
      orderBy: { createdAt: "desc" },
      take: 30,
    }),
  ]);

  const actorIds = [
    ...new Set([
      company.createdById,
      company.updatedById,
      ...activityLogs
        .map((log) => log.actorId)
        .filter((actorId): actorId is string => Boolean(actorId)),
    ]),
  ];
  const actorRows =
    actorIds.length > 0
      ? await prisma.user.findMany({
          where: { workspaceId: user.workspaceId, id: { in: actorIds } },
          select: companyActorSelect,
        })
      : [];
  const actorsById = new Map(
    actorRows
      .filter((actor) => actor.workspaceId === user.workspaceId)
      .map((actor) => [actor.id, toCompanyActor(actor)]),
  );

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
  const proposals = company.proposals.map((proposal) => {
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

  const createdBy = actorsById.get(company.createdById) ?? null;
  const updatedBy = actorsById.get(company.updatedById) ?? null;

  return {
    ...toCompanyPublicFields(company),
    createdById: createdBy?.id ?? null,
    updatedById: updatedBy?.id ?? null,
    createdBy,
    updatedBy,
    contacts: company.contacts,
    proposals,
    ...(canReadOrders && "orders" in company
      ? { orders: company.orders ?? [] }
      : {}),
    activityLogs: activityLogs.map((log) => {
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
    }),
  };
}

export async function createCompany(
  user: SessionUser,
  input: CompanyCreateInput,
) {
  const parsed = companyCreateSchema.safeParse(input);

  if (!parsed.success) {
    throw new AppError("VALIDATION_ERROR", "Некорректные данные организации", {
      details: parsed.error.issues,
    });
  }

  const data = parsed.data;
  const name = data.name.trim();
  const emailNormalized = normalizeEmail(data.email ?? null);
  const phoneNormalized = normalizePhone(data.phone ?? null);

  return prisma.$transaction(async (tx) => {
    const created = await tx.company.create({
      data: {
        name,
        legalName: data.legalName ?? null,
        inn: data.inn ?? null,
        kpp: data.kpp ?? null,
        ogrn: data.ogrn ?? null,
        email: data.email ?? null,
        phone: data.phone ?? null,
        emailNormalized,
        phoneNormalized,
        website: data.website ?? null,
        legalAddress: data.legalAddress ?? null,
        actualAddress: data.actualAddress ?? null,
        bankName: data.bankName ?? null,
        bik: data.bik ?? null,
        correspondentAccount: data.correspondentAccount ?? null,
        checkingAccount: data.checkingAccount ?? null,
        notes: data.notes ?? null,
        status: data.status ?? "ACTIVE",
        workspaceId: user.workspaceId,
        createdById: user.id,
        updatedById: user.id,
      },
    });

    await tx.activityLog.create({
      data: {
        workspaceId: user.workspaceId,
        entityType: "company",
        entityId: created.id,
        action: "company.created",
        actorId: user.id,
        metadata: { name },
      },
    });

    return created;
  });
}

export async function updateCompany(
  user: SessionUser,
  id: string,
  input: CompanyUpdateInput,
) {
  const parsed = companyUpdateSchema.safeParse(input);

  if (!parsed.success) {
    throw new AppError("VALIDATION_ERROR", "Некорректные данные организации", {
      details: parsed.error.issues,
    });
  }

  const existing = await prisma.company.findFirst({
    where: { id, workspaceId: user.workspaceId },
  });

  if (!existing) {
    throw new AppError("NOT_FOUND", "Организация не найдена");
  }

  const data = parsed.data;
  const emailProvided = data.email !== undefined;
  const phoneProvided = data.phone !== undefined;
  const emailNormalized = emailProvided
    ? normalizeEmail(data.email ?? null)
    : existing.emailNormalized;
  const phoneNormalized = phoneProvided
    ? normalizePhone(data.phone ?? null)
    : existing.phoneNormalized;
  const nameChanged = data.name !== undefined && data.name !== existing.name;

  return prisma.$transaction(async (tx) => {
    const updated = await tx.company.update({
      where: { id },
      data: {
        ...(data.name !== undefined && { name: data.name }),
        ...(data.legalName !== undefined && { legalName: data.legalName }),
        ...(data.inn !== undefined && { inn: data.inn }),
        ...(data.kpp !== undefined && { kpp: data.kpp }),
        ...(data.ogrn !== undefined && { ogrn: data.ogrn }),
        ...(emailProvided && { email: data.email, emailNormalized }),
        ...(phoneProvided && { phone: data.phone, phoneNormalized }),
        ...(data.website !== undefined && { website: data.website }),
        ...(data.legalAddress !== undefined && { legalAddress: data.legalAddress }),
        ...(data.actualAddress !== undefined && { actualAddress: data.actualAddress }),
        ...(data.bankName !== undefined && { bankName: data.bankName }),
        ...(data.bik !== undefined && { bik: data.bik }),
        ...(data.correspondentAccount !== undefined && {
          correspondentAccount: data.correspondentAccount,
        }),
        ...(data.checkingAccount !== undefined && {
          checkingAccount: data.checkingAccount,
        }),
        ...(data.notes !== undefined && { notes: data.notes }),
        ...(data.status !== undefined && { status: data.status }),
        updatedById: user.id,
      },
    });

    if (nameChanged && data.name) {
      // Keep the legacy free-text contact field in sync for linked contacts.
      await tx.contact.updateMany({
        where: { companyId: id, workspaceId: user.workspaceId },
        data: { company: data.name },
      });
    }

    await tx.activityLog.create({
      data: {
        workspaceId: user.workspaceId,
        entityType: "company",
        entityId: id,
        action: "company.updated",
        actorId: user.id,
        metadata: { fields: Object.keys(input) },
      },
    });

    return updated;
  });
}

export async function deleteCompany(
  user: SessionUser,
  id: string,
): Promise<void> {
  requireRole(user, DELETE_ROLES);

  const existing = await prisma.company.findFirst({
    where: { id, workspaceId: user.workspaceId },
    select: { id: true, name: true },
  });

  if (!existing) {
    throw new AppError("NOT_FOUND", "Организация не найдена");
  }

  const [contactCount, proposalCount, orderCount] = await Promise.all([
    prisma.contact.count({
      where: { workspaceId: user.workspaceId, companyId: id },
    }),
    prisma.proposal.count({
      where: { workspaceId: user.workspaceId, companyId: id },
    }),
    prisma.order.count({
      where: { workspaceId: user.workspaceId, companyId: id },
    }),
  ]);

  if (contactCount > 0 || proposalCount > 0 || orderCount > 0) {
    throw new AppError(
      "ENTITY_IN_USE",
      "Организация связана с контактами, предложениями или заказами.",
      { status: 409 },
    );
  }

  await prisma.$transaction(async (tx) => {
    await tx.activityLog.create({
      data: {
        workspaceId: user.workspaceId,
        entityType: "company",
        entityId: id,
        action: "company.deleted",
        actorId: user.id,
        metadata: { name: existing.name },
      },
    });

    await tx.company.delete({ where: { id } });
  });
}
