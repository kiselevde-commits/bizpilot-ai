import "server-only";
import {
  Prisma,
  type AcceptanceMethod,
  type Currency,
  type Order,
  type OrderStatus,
  type PaymentStatus,
  type ProposalStatus,
} from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/database/prisma";
import { AppError } from "@/lib/errors";
import { requireRole, type SessionUser } from "@/lib/auth/session";
import { ORDER_MANAGE_ROLES } from "@/lib/auth/roles";
import {
  ORDER_STATUSES,
  PAYMENT_STATUSES,
} from "@/lib/constants";
import {
  paginationQuerySchema,
  parseSort,
  type PaginationQuery,
} from "@/lib/validation/query";
import {
  parseProposalClientSnapshot,
  type ProposalCompanySnapshot,
  type ProposalContactSnapshot,
} from "@/lib/utils/proposal-snapshot";

function emptyStringToUndefined(value: unknown): unknown {
  return value === null || (typeof value === "string" && value.trim().length === 0)
    ? undefined
    : value;
}

const optionalId = z.preprocess(
  emptyStringToUndefined,
  z.string().trim().max(64).optional(),
);

const optionalDueDate = z.preprocess(
  (value) =>
    typeof value === "string" && value.trim().length === 0 ? undefined : value,
  z.union([z.null(), z.coerce.date()]).optional(),
);

export const orderListQuerySchema = paginationQuerySchema.extend({
  status: z.enum(ORDER_STATUSES).optional(),
  paymentStatus: z.enum(PAYMENT_STATUSES).optional(),
  companyId: optionalId,
  contactId: optionalId,
});

/**
 * Conversion never accepts order lines, amounts or client data: the only
 * trusted inputs are the source proposal and (optionally) its accepted
 * revision. Unknown keys are rejected so a manual order cannot be disguised
 * as a conversion request.
 */
export const orderConvertSchema = z
  .object({
    proposalId: z.string().trim().min(1, "Укажите предложение").max(64),
    revisionId: optionalId,
  })
  .strict();

export const orderUpdateSchema = z
  .object({
    status: z.enum(ORDER_STATUSES).optional(),
    dueDate: optionalDueDate,
  })
  .strict()
  .refine((data) => data.status !== undefined || data.dueDate !== undefined, {
    message: "Укажите статус или срок выполнения",
    path: ["status"],
  });

export type OrderListQuery = PaginationQuery & {
  status?: string;
  paymentStatus?: string;
  companyId?: string;
  contactId?: string;
};

export type OrderConvertInput = z.infer<typeof orderConvertSchema>;
export type OrderUpdateInput = z.infer<typeof orderUpdateSchema>;

const ORDER_SORT_ALLOW_LIST = [
  "createdAt",
  "updatedAt",
  "number",
  "title",
  "status",
  "totalAmount",
  "dueDate",
] as const;

const ORDER_STATUS_TRANSITIONS: Record<OrderStatus, readonly OrderStatus[]> = {
  NEW: ["IN_PROGRESS", "CANCELLED"],
  IN_PROGRESS: ["COMPLETED", "CANCELLED"],
  COMPLETED: [],
  CANCELLED: [],
};

const orderActorSelect = {
  id: true,
  name: true,
  email: true,
  workspaceId: true,
} satisfies Prisma.UserSelect;

type OrderActorRow = Prisma.UserGetPayload<{ select: typeof orderActorSelect }>;

export type OrderActor = Omit<OrderActorRow, "workspaceId">;

export type OrderCompanySummary = {
  id: string;
  name: string;
  inn: string | null;
};

export type OrderContactSummary = {
  id: string;
  name: string;
  email: string | null;
  phone: string | null;
};

export type OrderProposalSummary = {
  id: string;
  number: string;
  title: string;
  status: ProposalStatus;
};

export type OrderRevisionSummary = {
  id: string;
  revisionNumber: number;
  status: ProposalStatus;
};

export type OrderAcceptanceSummary = {
  id: string;
  acceptedAt: Date;
  method: AcceptanceMethod;
};

/**
 * Snapshots are historical document data, not live relations. Their stored
 * company/contact identifiers are deliberately dropped so a legacy bad link
 * can never leak a foreign scalar ID through an order response.
 */
export type OrderClientSnapshot = {
  type: "B2B" | "B2C";
  company: Omit<ProposalCompanySnapshot, "id"> | null;
  contact: Omit<ProposalContactSnapshot, "id"> | null;
};

export type OrderItemDto = {
  id: string;
  position: number;
  name: string;
  description: string | null;
  unit: string;
  quantity: Prisma.Decimal;
  unitPrice: Prisma.Decimal;
  discountPercent: Prisma.Decimal;
  lineSubtotal: Prisma.Decimal;
  lineDiscount: Prisma.Decimal;
  lineTotal: Prisma.Decimal;
};

export type OrderPaymentSummary = {
  paymentStatus: PaymentStatus;
  paidAmount: Prisma.Decimal;
  refundedAmount: Prisma.Decimal;
  netPaidAmount: Prisma.Decimal;
  outstandingAmount: Prisma.Decimal;
};

export type OrderListItem = {
  id: string;
  workspaceId: string;
  number: string;
  title: string;
  status: OrderStatus;
  paymentStatus: PaymentStatus;
  currency: Currency;
  totalAmount: Prisma.Decimal;
  paidAmount: Prisma.Decimal;
  outstandingAmount: Prisma.Decimal;
  dueDate: Date | null;
  createdAt: Date;
  updatedAt: Date;
  companyId: string | null;
  contactId: string | null;
  company: OrderCompanySummary | null;
  contact: OrderContactSummary | null;
  clientSnapshot: OrderClientSnapshot;
  proposal: OrderProposalSummary | null;
  createdBy: OrderActor | null;
};

export type OrderActivityLog = {
  id: string;
  action: string;
  metadata: Prisma.JsonValue;
  createdAt: Date;
  actor: OrderActor | null;
};

export type OrderDetail = OrderListItem & {
  description: string | null;
  paymentTerms: string | null;
  notes: string | null;
  discountType: Order["discountType"];
  discountValue: Prisma.Decimal;
  taxMode: Order["taxMode"];
  taxRate: Prisma.Decimal;
  subtotalAmount: Prisma.Decimal;
  discountAmount: Prisma.Decimal;
  taxAmount: Prisma.Decimal;
  refundedAmount: Prisma.Decimal;
  netPaidAmount: Prisma.Decimal;
  completedAt: Date | null;
  updatedBy: OrderActor | null;
  revision: OrderRevisionSummary | null;
  acceptance: OrderAcceptanceSummary | null;
  items: OrderItemDto[];
  paymentSummary: OrderPaymentSummary;
  activityLogs: OrderActivityLog[];
};

export type OrderListResult = {
  items: OrderListItem[];
  pagination: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
};

/**
 * Minimal safe result for a conversion. Callers can navigate to the order
 * detail endpoint to read the assembled snapshot and items.
 */
export type OrderConversionResult = {
  id: string;
  number: string;
  status: OrderStatus;
  paymentStatus: PaymentStatus;
  currency: Currency;
  totalAmount: Prisma.Decimal;
  outstandingAmount: Prisma.Decimal;
};

export type OrderMutationResult = {
  id: string;
  number: string;
  status: OrderStatus;
  paymentStatus: PaymentStatus;
  dueDate: Date | null;
  completedAt: Date | null;
  updatedAt: Date;
};

const orderSnapshotCompanySchema = z
  .object({
    id: z.string().trim().min(1).max(64),
    name: z.string().trim().min(1).max(255),
  })
  .passthrough();

const orderSnapshotContactSchema = z
  .object({
    id: z.string().trim().min(1).max(64),
    name: z.string().trim().min(1).max(255),
  })
  .passthrough();

const orderClientSnapshotSchema = z.object({
  type: z.enum(["B2B", "B2C"]),
  company: orderSnapshotCompanySchema.nullable(),
  contact: orderSnapshotContactSchema.nullable(),
});

function toPublicActor(actor: OrderActorRow): OrderActor {
  return { id: actor.id, name: actor.name, email: actor.email };
}

function toSafeOrderClientSnapshot(value: Prisma.JsonValue): OrderClientSnapshot {
  const snapshot = parseProposalClientSnapshot(value);

  return {
    type: snapshot.type,
    company: snapshot.company
      ? {
          name: snapshot.company.name,
          legalName: snapshot.company.legalName,
          inn: snapshot.company.inn,
          kpp: snapshot.company.kpp,
          ogrn: snapshot.company.ogrn,
          legalAddress: snapshot.company.legalAddress,
          actualAddress: snapshot.company.actualAddress,
          bankName: snapshot.company.bankName,
          bik: snapshot.company.bik,
          checkingAccount: snapshot.company.checkingAccount,
          correspondentAccount: snapshot.company.correspondentAccount,
          email: snapshot.company.email,
          phone: snapshot.company.phone,
        }
      : null,
    contact: snapshot.contact
      ? {
          name: snapshot.contact.name,
          position: snapshot.contact.position,
          inn: snapshot.contact.inn,
          address: snapshot.contact.address,
          email: snapshot.contact.email,
          phone: snapshot.contact.phone,
        }
      : null,
  };
}

function toOrderPaymentSummary(order: Order): OrderPaymentSummary {
  return {
    paymentStatus: order.paymentStatus,
    paidAmount: order.paidAmount,
    refundedAmount: order.refundedAmount,
    netPaidAmount: order.netPaidAmount,
    outstandingAmount: order.outstandingAmount,
  };
}

function isUniqueConstraintError(error: unknown): boolean {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === "P2002"
  );
}

function toProposalSummary(
  row:
    | {
        id: string;
        number: string;
        title: string;
        status: ProposalStatus;
        workspaceId?: string;
      }
    | null,
  workspaceId: string,
  expectedId: string,
): OrderProposalSummary | null {
  if (
    !row ||
    row.id !== expectedId ||
    (row.workspaceId !== undefined && row.workspaceId !== workspaceId)
  ) {
    return null;
  }

  return {
    id: row.id,
    number: row.number,
    title: row.title,
    status: row.status,
  };
}

/**
 * Returns the next workspace-local order number in the `ЗК-<year>-NNNN`
 * format. The caller must hold the Workspace row lock so concurrent
 * conversions cannot allocate the same number.
 */
async function generateOrderNumber(
  tx: Prisma.TransactionClient,
  workspaceId: string,
  year: number,
): Promise<string> {
  const prefix = `ЗК-${year}-`;
  const rows = await tx.order.findMany({
    where: { workspaceId, number: { startsWith: prefix } },
    select: { number: true },
  });

  let maxSuffix = 0;

  for (const row of rows) {
    const suffix = row.number.slice(prefix.length);

    if (/^\d+$/.test(suffix)) {
      maxSuffix = Math.max(maxSuffix, Number(suffix));
    }
  }

  let candidate = maxSuffix + 1;

  for (let attempt = 0; attempt < 1000; attempt += 1) {
    const number = `${prefix}${String(candidate).padStart(4, "0")}`;
    const existing = await tx.order.findUnique({
      where: { workspaceId_number: { workspaceId, number } },
      select: { id: true },
    });

    if (!existing) {
      return number;
    }

    candidate += 1;
  }

  throw new AppError("CONFLICT", "Не удалось сформировать номер заказа");
}

export async function listOrders(
  user: SessionUser,
  query: OrderListQuery,
): Promise<OrderListResult> {
  requireRole(user, ORDER_MANAGE_ROLES);

  const parsed = orderListQuerySchema.safeParse({
    page: query.page,
    limit: query.limit,
    search: query.search,
    sort: query.sort,
    status: query.status,
    paymentStatus: query.paymentStatus,
    companyId: query.companyId,
    contactId: query.contactId,
  });

  if (!parsed.success) {
    throw new AppError("VALIDATION_ERROR", "Некорректные параметры запроса");
  }

  const { page, limit, search, sort, status, paymentStatus, companyId, contactId } =
    parsed.data;
  const sortSpec = parseSort(sort, ORDER_SORT_ALLOW_LIST, {
    field: "createdAt",
    direction: "desc",
  });

  const where: Prisma.OrderWhereInput = {
    workspaceId: user.workspaceId,
  };

  if (status) {
    where.status = status;
  }

  if (paymentStatus) {
    where.paymentStatus = paymentStatus;
  }

  if (companyId) {
    where.companyId = companyId;
  }

  if (contactId) {
    where.contactId = contactId;
  }

  if (search) {
    where.OR = [
      { number: { contains: search, mode: "insensitive" } },
      { title: { contains: search, mode: "insensitive" } },
    ];
  }

  const [rows, total] = await Promise.all([
    prisma.order.findMany({
      where,
      orderBy: { [sortSpec.field]: sortSpec.direction },
      skip: (page - 1) * limit,
      take: limit,
    }),
    prisma.order.count({ where }),
  ]);

  const proposalIds = [...new Set(rows.map((row) => row.proposalId))];
  const companyIds = [
    ...new Set(rows.map((row) => row.companyId).filter((id): id is string => Boolean(id))),
  ];
  const contactIds = [
    ...new Set(rows.map((row) => row.contactId).filter((id): id is string => Boolean(id))),
  ];
  const actorIds = [
    ...new Set(rows.flatMap((row) => [row.createdById, row.updatedById])),
  ];

  const [companies, contacts, proposals, actorRows] = await Promise.all([
    companyIds.length > 0
      ? prisma.company.findMany({
          where: { workspaceId: user.workspaceId, id: { in: companyIds } },
          select: { id: true, workspaceId: true, name: true, inn: true },
        })
      : Promise.resolve([]),
    contactIds.length > 0
      ? prisma.contact.findMany({
          where: { workspaceId: user.workspaceId, id: { in: contactIds } },
          select: {
            id: true,
            workspaceId: true,
            name: true,
            email: true,
            phone: true,
          },
        })
      : Promise.resolve([]),
    proposalIds.length > 0
      ? prisma.proposal.findMany({
          where: { workspaceId: user.workspaceId, id: { in: proposalIds } },
          select: {
            id: true,
            workspaceId: true,
            number: true,
            title: true,
            status: true,
          },
        })
      : Promise.resolve([]),
    actorIds.length > 0
      ? prisma.user.findMany({
          where: { workspaceId: user.workspaceId, id: { in: actorIds } },
          select: orderActorSelect,
        })
      : Promise.resolve([]),
  ]);

  const companiesById = new Map(
    companies
      .filter((company) => company.workspaceId === user.workspaceId)
      .map((company) => [company.id, company]),
  );
  const contactsById = new Map(
    contacts
      .filter((contact) => contact.workspaceId === user.workspaceId)
      .map((contact) => [contact.id, contact]),
  );
  const proposalsById = new Map(
    proposals
      .filter((proposal) => proposal.workspaceId === user.workspaceId)
      .map((proposal) => [proposal.id, proposal]),
  );
  const actorsById = new Map(
    actorRows
      .filter((actor) => actor.workspaceId === user.workspaceId)
      .map((actor) => [actor.id, toPublicActor(actor)]),
  );

  const items: OrderListItem[] = rows.map((row) => {
    const company = row.companyId ? companiesById.get(row.companyId) ?? null : null;
    const contact = row.contactId ? contactsById.get(row.contactId) ?? null : null;
    const proposalRow = proposalsById.get(row.proposalId) ?? null;
    const proposal =
      proposalRow && proposalRow.id === row.proposalId
        ? {
            id: proposalRow.id,
            number: proposalRow.number,
            title: proposalRow.title,
            status: proposalRow.status,
          }
        : null;

    return {
      id: row.id,
      workspaceId: row.workspaceId,
      number: row.number,
      title: row.title,
      status: row.status,
      paymentStatus: row.paymentStatus,
      currency: row.currency,
      totalAmount: row.totalAmount,
      paidAmount: row.paidAmount,
      outstandingAmount: row.outstandingAmount,
      dueDate: row.dueDate,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      companyId: company?.id ?? null,
      contactId: contact?.id ?? null,
      company: company
        ? { id: company.id, name: company.name, inn: company.inn }
        : null,
      contact: contact
        ? {
            id: contact.id,
            name: contact.name,
            email: contact.email,
            phone: contact.phone,
          }
        : null,
      clientSnapshot: toSafeOrderClientSnapshot(row.clientSnapshot),
      proposal,
      createdBy: actorsById.get(row.createdById) ?? null,
    };
  });

  const totalPages = Math.ceil(total / limit) || 0;

  return { items, pagination: { page, limit, total, totalPages } };
}

export async function getOrder(
  user: SessionUser,
  id: string,
): Promise<OrderDetail | null> {
  requireRole(user, ORDER_MANAGE_ROLES);

  if (!id) {
    throw new AppError("VALIDATION_ERROR", "Не указан ID заказа");
  }

  const order = await prisma.order.findFirst({
    where: { id, workspaceId: user.workspaceId },
  });

  if (!order) {
    return null;
  }

  const [proposal, revision, acceptance, company, contact, items, activityLogs] =
    await Promise.all([
      prisma.proposal.findFirst({
        where: { id: order.proposalId, workspaceId: user.workspaceId },
        select: {
          id: true,
          workspaceId: true,
          number: true,
          title: true,
          status: true,
        },
      }),
      prisma.proposalRevision.findFirst({
        where: {
          id: order.acceptedRevisionId,
          proposalId: order.proposalId,
          workspaceId: user.workspaceId,
        },
        select: {
          id: true,
          workspaceId: true,
          proposalId: true,
          revisionNumber: true,
          status: true,
        },
      }),
      prisma.proposalAcceptance.findFirst({
        where: {
          workspaceId: user.workspaceId,
          revisionId: order.acceptedRevisionId,
        },
        select: {
          id: true,
          workspaceId: true,
          revisionId: true,
          acceptedAt: true,
          method: true,
        },
      }),
      order.companyId
        ? prisma.company.findFirst({
            where: { id: order.companyId, workspaceId: user.workspaceId },
            select: { id: true, workspaceId: true, name: true, inn: true },
          })
        : Promise.resolve(null),
      order.contactId
        ? prisma.contact.findFirst({
            where: { id: order.contactId, workspaceId: user.workspaceId },
            select: {
              id: true,
              workspaceId: true,
              name: true,
              email: true,
              phone: true,
            },
          })
        : Promise.resolve(null),
      prisma.orderItem.findMany({
        where: { orderId: order.id, workspaceId: user.workspaceId },
        orderBy: { position: "asc" },
      }),
      prisma.activityLog.findMany({
        where: {
          workspaceId: user.workspaceId,
          entityType: "order",
          entityId: order.id,
        },
        orderBy: { createdAt: "desc" },
        take: 40,
      }),
    ]);

  const actorIds = [
    ...new Set([
      order.createdById,
      order.updatedById,
      ...activityLogs
        .map((log) => log.actorId)
        .filter((actorId): actorId is string => Boolean(actorId)),
    ]),
  ];
  const actorRows =
    actorIds.length > 0
      ? await prisma.user.findMany({
          where: { workspaceId: user.workspaceId, id: { in: actorIds } },
          select: orderActorSelect,
        })
      : [];
  const actorsById = new Map(
    actorRows
      .filter((actor) => actor.workspaceId === user.workspaceId)
      .map((actor) => [actor.id, toPublicActor(actor)]),
  );

  const scopedProposal =
    proposal && proposal.workspaceId === user.workspaceId && proposal.id === order.proposalId
      ? proposal
      : null;
  const scopedRevision =
    revision &&
    scopedProposal &&
    revision.workspaceId === user.workspaceId &&
    revision.proposalId === order.proposalId &&
    revision.id === order.acceptedRevisionId
      ? revision
      : null;
  const scopedAcceptance =
    acceptance &&
    scopedRevision &&
    acceptance.workspaceId === user.workspaceId &&
    acceptance.revisionId === order.acceptedRevisionId
      ? acceptance
      : null;
  const scopedCompany =
    company && company.workspaceId === user.workspaceId && company.id === order.companyId
      ? company
      : null;
  const scopedContact =
    contact && contact.workspaceId === user.workspaceId && contact.id === order.contactId
      ? contact
      : null;

  const proposalSummary = toProposalSummary(
    scopedProposal,
    user.workspaceId,
    order.proposalId,
  );

  return {
    id: order.id,
    workspaceId: order.workspaceId,
    number: order.number,
    title: order.title,
    status: order.status,
    paymentStatus: order.paymentStatus,
    currency: order.currency,
    totalAmount: order.totalAmount,
    paidAmount: order.paidAmount,
    outstandingAmount: order.outstandingAmount,
    dueDate: order.dueDate,
    createdAt: order.createdAt,
    updatedAt: order.updatedAt,
    companyId: scopedCompany?.id ?? null,
    contactId: scopedContact?.id ?? null,
    company: scopedCompany
      ? { id: scopedCompany.id, name: scopedCompany.name, inn: scopedCompany.inn }
      : null,
    contact: scopedContact
      ? {
          id: scopedContact.id,
          name: scopedContact.name,
          email: scopedContact.email,
          phone: scopedContact.phone,
        }
      : null,
    clientSnapshot: toSafeOrderClientSnapshot(order.clientSnapshot),
    proposal: proposalSummary,
    createdBy: actorsById.get(order.createdById) ?? null,
    updatedBy: actorsById.get(order.updatedById) ?? null,
    description: order.description,
    paymentTerms: order.paymentTerms,
    notes: order.notes,
    discountType: order.discountType,
    discountValue: order.discountValue,
    taxMode: order.taxMode,
    taxRate: order.taxRate,
    subtotalAmount: order.subtotalAmount,
    discountAmount: order.discountAmount,
    taxAmount: order.taxAmount,
    refundedAmount: order.refundedAmount,
    netPaidAmount: order.netPaidAmount,
    completedAt: order.completedAt,
    revision: scopedRevision
      ? {
          id: scopedRevision.id,
          revisionNumber: scopedRevision.revisionNumber,
          status: scopedRevision.status,
        }
      : null,
    acceptance: scopedAcceptance
      ? {
          id: scopedAcceptance.id,
          acceptedAt: scopedAcceptance.acceptedAt,
          method: scopedAcceptance.method,
        }
      : null,
    items: items
      .filter((item) => item.workspaceId === user.workspaceId && item.orderId === order.id)
      .map((item) => ({
        id: item.id,
        position: item.position,
        name: item.name,
        description: item.description,
        unit: item.unit,
        quantity: item.quantity,
        unitPrice: item.unitPrice,
        discountPercent: item.discountPercent,
        lineSubtotal: item.lineSubtotal,
        lineDiscount: item.lineDiscount,
        lineTotal: item.lineTotal,
      })),
    paymentSummary: toOrderPaymentSummary(order),
    activityLogs: activityLogs
      .filter((log) => log.workspaceId === user.workspaceId && log.entityId === order.id)
      .map((log) => ({
        id: log.id,
        action: log.action,
        metadata: log.metadata,
        createdAt: log.createdAt,
        actor: log.actorId ? actorsById.get(log.actorId) ?? null : null,
      })),
  };
}

export async function createOrderFromAcceptedRevision(
  user: SessionUser,
  input: OrderConvertInput,
): Promise<OrderConversionResult> {
  requireRole(user, ORDER_MANAGE_ROLES);

  const parsed = orderConvertSchema.safeParse(input);

  if (!parsed.success) {
    throw new AppError("VALIDATION_ERROR", "Некорректные данные создания заказа", {
      details: parsed.error.issues,
    });
  }

  const { proposalId } = parsed.data;
  const requestedRevisionId = parsed.data.revisionId ?? null;

  return prisma.$transaction(async (tx) => {
    // Lock order: Proposal → ProposalRevision → Workspace. The workspace lock
    // serializes number allocation for concurrent conversions in this tenant.
    const proposalLock = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT "id"
      FROM "Proposal"
      WHERE "id" = ${proposalId}
        AND "workspaceId" = ${user.workspaceId}
      FOR UPDATE
    `;

    if (proposalLock.length === 0) {
      throw new AppError("NOT_FOUND", "Предложение не найдено");
    }

    const proposal = await tx.proposal.findFirst({
      where: { id: proposalId, workspaceId: user.workspaceId },
      select: {
        id: true,
        number: true,
        status: true,
        currentRevisionId: true,
      },
    });

    if (!proposal) {
      throw new AppError("NOT_FOUND", "Предложение не найдено");
    }

    const revisionId = requestedRevisionId ?? proposal.currentRevisionId;

    if (!revisionId) {
      throw new AppError(
        "CONFLICT",
        "В предложении нет принятой редакции для создания заказа",
      );
    }

    const revisionLock = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT "id"
      FROM "ProposalRevision"
      WHERE "id" = ${revisionId}
        AND "proposalId" = ${proposal.id}
        AND "workspaceId" = ${user.workspaceId}
      FOR UPDATE
    `;

    if (revisionLock.length === 0) {
      throw new AppError("NOT_FOUND", "Редакция предложения не найдена");
    }

    const revision = await tx.proposalRevision.findFirst({
      where: {
        id: revisionId,
        proposalId: proposal.id,
        workspaceId: user.workspaceId,
      },
    });

    if (!revision) {
      throw new AppError("NOT_FOUND", "Редакция предложения не найдена");
    }

    if (revision.status !== "ACCEPTED") {
      throw new AppError(
        "CONFLICT",
        "Заказ можно создать только из принятой редакции предложения",
      );
    }

    const acceptance = await tx.proposalAcceptance.findFirst({
      where: {
        workspaceId: user.workspaceId,
        revisionId: revision.id,
      },
      select: { id: true, workspaceId: true, revisionId: true },
    });

    if (
      !acceptance ||
      acceptance.workspaceId !== user.workspaceId ||
      acceptance.revisionId !== revision.id
    ) {
      throw new AppError(
        "CONFLICT",
        "Принятие редакции не подтверждено в текущем рабочем пространстве",
      );
    }

    const snapshotParsed = orderClientSnapshotSchema.safeParse(
      revision.clientSnapshot,
    );

    if (!snapshotParsed.success) {
      throw new AppError(
        "CONFLICT",
        "В принятой редакции некорректный снимок клиента",
      );
    }

    const snapshot = snapshotParsed.data;

    // The revision snapshot is the authoritative source of the ORDER client:
    // the proposal's current links may have moved to a newer draft revision.
    const companyId = snapshot.company?.id ?? null;
    const contactId = snapshot.contact?.id ?? null;

    if (!companyId && !contactId) {
      throw new AppError(
        "CONFLICT",
        "В принятой редакции не указан клиент заказа",
      );
    }

    const [company, contact] = await Promise.all([
      companyId
        ? tx.company.findFirst({
            where: { id: companyId, workspaceId: user.workspaceId },
            select: { id: true, workspaceId: true, name: true },
          })
        : Promise.resolve(null),
      contactId
        ? tx.contact.findFirst({
            where: { id: contactId, workspaceId: user.workspaceId },
            select: { id: true, workspaceId: true, name: true, companyId: true },
          })
        : Promise.resolve(null),
    ]);

    if (
      companyId &&
      (!company || company.workspaceId !== user.workspaceId || company.id !== companyId)
    ) {
      throw new AppError(
        "CONFLICT",
        "Клиент из принятой редакции недоступен в текущем рабочем пространстве",
      );
    }

    if (
      contactId &&
      (!contact || contact.workspaceId !== user.workspaceId || contact.id !== contactId)
    ) {
      throw new AppError(
        "CONFLICT",
        "Контакт из принятой редакции недоступен в текущем рабочем пространстве",
      );
    }

    if (company && contact && contact.companyId !== company.id) {
      throw new AppError(
        "CONFLICT",
        "Контакт не относится к организации заказа",
      );
    }

    const existingOrder = await tx.order.findFirst({
      where: {
        acceptedRevisionId: revision.id,
        workspaceId: user.workspaceId,
      },
      select: { id: true },
    });

    if (existingOrder) {
      throw new AppError(
        "CONFLICT",
        "Заказ для этой принятой редакции уже создан",
      );
    }

    const items = await tx.proposalItem.findMany({
      where: { revisionId: revision.id },
      orderBy: { position: "asc" },
    });

    if (items.length === 0) {
      throw new AppError(
        "CONFLICT",
        "В принятой редакции нет позиций для заказа",
      );
    }

    const workspaceLock = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT "id"
      FROM "Workspace"
      WHERE "id" = ${user.workspaceId}
      FOR UPDATE
    `;

    if (workspaceLock.length === 0) {
      throw new AppError("NOT_FOUND", "Рабочее пространство не найдено");
    }

    const number = await generateOrderNumber(
      tx,
      user.workspaceId,
      new Date().getFullYear(),
    );

    let created: Order;

    try {
      created = await tx.order.create({
        data: {
          workspaceId: user.workspaceId,
          number,
          proposalId: proposal.id,
          acceptedRevisionId: revision.id,
          companyId: company?.id ?? null,
          contactId: contact?.id ?? null,
          clientSnapshot: revision.clientSnapshot as Prisma.InputJsonValue,
          title: revision.title,
          description: revision.description,
          paymentTerms: revision.paymentTerms,
          notes: revision.notes,
          status: "NEW",
          paymentStatus: "UNPAID",
          currency: revision.currency,
          discountType: revision.discountType,
          discountValue: revision.discountValue,
          taxMode: revision.taxMode,
          taxRate: revision.taxRate,
          subtotalAmount: revision.subtotalAmount,
          discountAmount: revision.discountAmount,
          taxAmount: revision.taxAmount,
          totalAmount: revision.totalAmount,
          paidAmount: new Prisma.Decimal(0),
          refundedAmount: new Prisma.Decimal(0),
          netPaidAmount: new Prisma.Decimal(0),
          outstandingAmount: revision.totalAmount,
          dueDate: null,
          completedAt: null,
          createdById: user.id,
          updatedById: user.id,
          items: {
            create: items.map((item) => ({
              workspaceId: user.workspaceId,
              position: item.position,
              name: item.name,
              description: item.description,
              unit: item.unit,
              quantity: item.quantity,
              unitPrice: item.unitPrice,
              discountPercent: item.discountPercent,
              lineSubtotal: item.lineSubtotal,
              lineDiscount: item.lineDiscount,
              lineTotal: item.lineTotal,
            })),
          },
        },
      });
    } catch (error) {
      if (isUniqueConstraintError(error)) {
        throw new AppError(
          "CONFLICT",
          "Заказ для этой принятой редакции уже создан",
        );
      }

      throw error;
    }

    await tx.activityLog.create({
      data: {
        workspaceId: user.workspaceId,
        entityType: "order",
        entityId: created.id,
        action: "order.created_from_proposal",
        actorId: user.id,
        metadata: {
          number: created.number,
          proposalId: proposal.id,
          proposalNumber: proposal.number,
          revisionId: revision.id,
          revisionNumber: revision.revisionNumber,
          totalAmount: created.totalAmount.toString(),
          currency: created.currency,
        },
      },
    });

    return {
      id: created.id,
      number: created.number,
      status: created.status,
      paymentStatus: created.paymentStatus,
      currency: created.currency,
      totalAmount: created.totalAmount,
      outstandingAmount: created.outstandingAmount,
    };
  });
}

export async function updateOrder(
  user: SessionUser,
  id: string,
  input: OrderUpdateInput,
): Promise<OrderMutationResult> {
  requireRole(user, ORDER_MANAGE_ROLES);

  if (!id) {
    throw new AppError("VALIDATION_ERROR", "Не указан ID заказа");
  }

  const parsed = orderUpdateSchema.safeParse(input);

  if (!parsed.success) {
    throw new AppError("VALIDATION_ERROR", "Некорректные данные заказа", {
      details: parsed.error.issues,
    });
  }

  const data = parsed.data;

  return prisma.$transaction(async (tx) => {
    const orderLock = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT "id"
      FROM "Order"
      WHERE "id" = ${id}
        AND "workspaceId" = ${user.workspaceId}
      FOR UPDATE
    `;

    if (orderLock.length === 0) {
      throw new AppError("NOT_FOUND", "Заказ не найден");
    }

    const existing = await tx.order.findFirst({
      where: { id, workspaceId: user.workspaceId },
      select: {
        id: true,
        number: true,
        status: true,
        paymentStatus: true,
        dueDate: true,
        completedAt: true,
        updatedAt: true,
      },
    });

    if (!existing) {
      throw new AppError("NOT_FOUND", "Заказ не найден");
    }

    const updateData: Prisma.OrderUncheckedUpdateInput = {
      updatedById: user.id,
    };
    const activityLogs: Array<{
      action: string;
      metadata: Prisma.InputJsonValue;
    }> = [];

    if (data.status !== undefined) {
      if (data.status === existing.status) {
        throw new AppError(
          "CONFLICT",
          "Заказ уже находится в этом статусе",
        );
      }

      if (!ORDER_STATUS_TRANSITIONS[existing.status].includes(data.status)) {
        throw new AppError(
          "CONFLICT",
          "Недопустимый переход статуса заказа",
        );
      }

      updateData.status = data.status;

      if (data.status === "COMPLETED") {
        updateData.completedAt = new Date();
      }

      activityLogs.push({
        action: "order.status_changed",
        metadata: {
          number: existing.number,
          fromStatus: existing.status,
          toStatus: data.status,
        },
      });
    }

    if (data.dueDate !== undefined) {
      const nextDueDate = data.dueDate;
      const currentDueDate = existing.dueDate;
      const changed =
        (nextDueDate === null) !== (currentDueDate === null) ||
        (nextDueDate !== null &&
          currentDueDate !== null &&
          nextDueDate.getTime() !== currentDueDate.getTime());

      if (changed) {
        updateData.dueDate = nextDueDate;
        activityLogs.push({
          action: "order.due_date_changed",
          metadata: {
            number: existing.number,
            previousDueDate: currentDueDate ? currentDueDate.toISOString() : null,
            dueDate: nextDueDate ? nextDueDate.toISOString() : null,
          },
        });
      }
    }

    if (activityLogs.length === 0) {
      return {
        id: existing.id,
        number: existing.number,
        status: existing.status,
        paymentStatus: existing.paymentStatus,
        dueDate: existing.dueDate,
        completedAt: existing.completedAt,
        updatedAt: existing.updatedAt,
      };
    }

    const updated = await tx.order.update({
      where: { id: existing.id },
      data: updateData,
      select: {
        id: true,
        number: true,
        status: true,
        paymentStatus: true,
        dueDate: true,
        completedAt: true,
        updatedAt: true,
      },
    });

    await Promise.all(
      activityLogs.map((log) =>
        tx.activityLog.create({
          data: {
            workspaceId: user.workspaceId,
            entityType: "order",
            entityId: existing.id,
            action: log.action,
            actorId: user.id,
            metadata: log.metadata,
          },
        }),
      ),
    );

    return {
      id: updated.id,
      number: updated.number,
      status: updated.status,
      paymentStatus: updated.paymentStatus,
      dueDate: updated.dueDate,
      completedAt: updated.completedAt,
      updatedAt: updated.updatedAt,
    };
  });
}
