import "server-only";
import { Prisma, type Proposal, type ProposalRevision } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/database/prisma";
import { AppError } from "@/lib/errors";
import { requireRole, type SessionUser } from "@/lib/auth/session";
import { COMMERCIAL_ACCEPT_ROLES, canManageOrders } from "@/lib/auth/roles";
import {
  ACCEPTANCE_METHODS,
  CURRENCIES,
  DISCOUNT_TYPES,
  PROPOSAL_STATUSES,
  TAX_MODES,
} from "@/lib/constants";
import {
  calculateDocumentTotals,
  toMoneyDecimal,
  toQuantityDecimal,
  type DocumentTotals,
} from "@/lib/utils/money";
import {
  isAcceptedWithinValidity,
  isValidityExpired,
} from "@/lib/utils/dates";
import {
  buildProposalClientSnapshot,
  type ProposalClientSnapshot,
} from "@/lib/utils/proposal-snapshot";
import {
  paginationQuerySchema,
  parseSort,
  type PaginationQuery,
} from "@/lib/validation/query";

function emptyStringToNull(value: unknown): unknown {
  return typeof value === "string" && value.trim().length === 0 ? null : value;
}

function emptyStringToUndefined(value: unknown): unknown {
  return value === null || (typeof value === "string" && value.trim().length === 0)
    ? undefined
    : value;
}

const optionalText = (max: number) =>
  z.preprocess(emptyStringToNull, z.string().trim().max(max).nullable().optional());

const optionalId = z.preprocess(
  emptyStringToNull,
  z.string().trim().max(64).nullable().optional(),
);

const optionalDate = z.preprocess(
  emptyStringToUndefined,
  z.coerce.date().optional(),
);

const moneyInput = z.union([
  z.number(),
  z.string().trim().min(1, "Укажите сумму").max(64),
]);

const proposalItemSchema = z.object({
  name: z.string().trim().min(1, "Название позиции обязательно").max(255),
  description: optionalText(2000),
  unit: z.string().trim().min(1).max(32).default("шт."),
  quantity: moneyInput,
  unitPrice: moneyInput,
  discountPercent: moneyInput.optional(),
});

const proposalBaseSchema = z.object({
  title: z.string().trim().min(1, "Укажите название предложения").max(255),
  description: optionalText(5000),
  companyId: optionalId,
  contactId: optionalId,
  currency: z.enum(CURRENCIES).optional(),
  issueDate: optionalDate,
  validUntil: optionalDate,
  paymentTerms: optionalText(2000),
  notes: optionalText(5000),
  discountType: z.enum(DISCOUNT_TYPES).optional(),
  discountValue: moneyInput.optional(),
  taxMode: z.enum(TAX_MODES).optional(),
  taxRate: moneyInput.optional(),
  items: z
    .array(proposalItemSchema)
    .min(1, "Добавьте хотя бы одну позицию")
    .max(100, "Слишком много позиций"),
});

function requireClient(
  data: { companyId?: string | null; contactId?: string | null },
  ctx: z.RefinementCtx,
) {
  if (!data.companyId && !data.contactId) {
    ctx.addIssue({
      code: "custom",
      path: ["companyId"],
      message: "Укажите организацию или контактное лицо",
    });
  }
}

export const proposalCreateSchema = proposalBaseSchema
  .extend({
    number: z.preprocess(
      emptyStringToNull,
      z.string().trim().max(64).nullable().optional(),
    ),
  })
  .superRefine(requireClient);

/**
 * Optimistic concurrency marker for a draft edit. The client echoes the
 * `currentRevision.updatedAt` it rendered; the service compares it with the
 * locked revision before any write. `expectedUpdatedAt` is required so a stale
 * client cannot silently overwrite another user's draft, while creation keeps
 * using `proposalCreateSchema` without a version.
 */
export const proposalUpdateSchema = proposalBaseSchema
  .extend({ expectedUpdatedAt: z.coerce.date() })
  .superRefine(requireClient);

const SCHEME_PATTERN = /^[a-z][a-z0-9+.-]*:/i;

function isAllowedConfirmationUrl(value: string): boolean {
  if (!SCHEME_PATTERN.test(value)) {
    return true;
  }

  return /^https?:\/\//i.test(value);
}

export const proposalAcceptSchema = z.object({
  revisionId: optionalId,
  acceptedAt: optionalDate,
  method: z.enum(ACCEPTANCE_METHODS),
  comment: optionalText(2000),
  confirmationUrl: z.preprocess(
    emptyStringToNull,
    z
      .string()
      .trim()
      .max(500)
      .refine(isAllowedConfirmationUrl, {
        message: "Ссылка должна начинаться с http:// или https://",
      })
      .nullable()
      .optional(),
  ),
});

export const proposalDeclineSchema = z.object({
  revisionId: optionalId,
  reason: z.string().trim().min(1, "Укажите причину отклонения").max(2000),
});

export const proposalExpireSchema = z.object({
  revisionId: optionalId,
});

export type ProposalCreateInput = z.infer<typeof proposalCreateSchema>;
export type ProposalUpdateInput = z.infer<typeof proposalUpdateSchema>;
export type ProposalAcceptInput = z.infer<typeof proposalAcceptSchema>;
export type ProposalDeclineInput = z.infer<typeof proposalDeclineSchema>;
export type ProposalExpireInput = z.infer<typeof proposalExpireSchema>;

export type ProposalListQuery = PaginationQuery & {
  status?: string;
  companyId?: string;
  contactId?: string;
};

const PROPOSAL_SORT_ALLOW_LIST = [
  "createdAt",
  "updatedAt",
  "number",
  "title",
  "status",
] as const;

const proposalRevisionSummarySelect = {
  id: true,
  proposalId: true,
  workspaceId: true,
  revisionNumber: true,
  status: true,
  totalAmount: true,
  currency: true,
  validUntil: true,
  issuedAt: true,
} satisfies Prisma.ProposalRevisionSelect;

const proposalAcceptanceSummarySelect = {
  id: true,
  workspaceId: true,
  revisionId: true,
  acceptedAt: true,
  method: true,
} satisfies Prisma.ProposalAcceptanceSelect;

const proposalOrderSummarySelect = {
  id: true,
  workspaceId: true,
  proposalId: true,
  acceptedRevisionId: true,
  number: true,
  status: true,
  paymentStatus: true,
} satisfies Prisma.OrderSelect;

type ProposalRevisionSummaryRow = Prisma.ProposalRevisionGetPayload<{
  select: typeof proposalRevisionSummarySelect;
}>;

type ProposalAcceptanceSummaryRow = Prisma.ProposalAcceptanceGetPayload<{
  select: typeof proposalAcceptanceSummarySelect;
}>;

type ProposalOrderSummaryRow = Prisma.OrderGetPayload<{
  select: typeof proposalOrderSummarySelect;
}>;

type ProposalRevisionSummaryAcceptance = Omit<
  ProposalAcceptanceSummaryRow,
  "workspaceId" | "revisionId"
>;

type ProposalRevisionSummaryOrder = Omit<
  ProposalOrderSummaryRow,
  "workspaceId" | "proposalId" | "acceptedRevisionId"
>;

export type ProposalRevisionSummary = Omit<
  ProposalRevisionSummaryRow,
  "workspaceId" | "proposalId"
> & {
  acceptance: ProposalRevisionSummaryAcceptance | null;
  order?: ProposalRevisionSummaryOrder | null;
};

/**
 * To-one `acceptance`/`order` relations cannot be filtered by workspace in a
 * Prisma include. They are fetched separately with workspace-scoped predicates
 * and composed only when both the revision and the related row match the
 * current workspace and proposal.
 */
function composeProposalRevisionSummary(
  revision: ProposalRevisionSummaryRow | null,
  workspaceId: string,
  proposalId: string,
  acceptance: ProposalAcceptanceSummaryRow | null,
  order: ProposalOrderSummaryRow | null,
  includeOrder: boolean,
): ProposalRevisionSummary | null {
  if (
    !revision ||
    revision.workspaceId !== workspaceId ||
    revision.proposalId !== proposalId
  ) {
    return null;
  }

  const scopedAcceptance =
    acceptance &&
    acceptance.workspaceId === workspaceId &&
    acceptance.revisionId === revision.id
      ? {
          id: acceptance.id,
          acceptedAt: acceptance.acceptedAt,
          method: acceptance.method,
        }
      : null;

  const scopedOrder =
    order &&
    order.workspaceId === workspaceId &&
    order.proposalId === proposalId &&
    order.acceptedRevisionId === revision.id
      ? {
          id: order.id,
          number: order.number,
          status: order.status,
          paymentStatus: order.paymentStatus,
        }
      : null;

  return {
    id: revision.id,
    revisionNumber: revision.revisionNumber,
    status: revision.status,
    totalAmount: revision.totalAmount,
    currency: revision.currency,
    validUntil: revision.validUntil,
    issuedAt: revision.issuedAt,
    acceptance: scopedAcceptance,
    ...(includeOrder ? { order: scopedOrder } : {}),
  };
}

function stripOrderInternalFields<
  T extends {
    workspaceId: string;
    proposalId: string;
    acceptedRevisionId: string;
  },
>(order: T): Omit<T, "workspaceId" | "proposalId" | "acceptedRevisionId"> {
  const clone: Partial<T> = { ...order };
  delete clone.workspaceId;
  delete clone.proposalId;
  delete clone.acceptedRevisionId;

  return clone as Omit<T, "workspaceId" | "proposalId" | "acceptedRevisionId">;
}

function sanitizeRevisionOrder<
  T extends {
    workspaceId: string;
    proposalId: string;
    acceptedRevisionId: string;
  },
>(
  order: T | null,
  workspaceId: string,
  proposalId: string,
  revisionId: string,
): Omit<T, "workspaceId" | "proposalId" | "acceptedRevisionId"> | null {
  if (
    !order ||
    order.workspaceId !== workspaceId ||
    order.proposalId !== proposalId ||
    order.acceptedRevisionId !== revisionId
  ) {
    return null;
  }

  return stripOrderInternalFields(order);
}

const proposalAcceptanceDetailSelect = {
  id: true,
  workspaceId: true,
  revisionId: true,
  acceptedAt: true,
  method: true,
  comment: true,
  confirmationUrl: true,
  acceptedById: true,
  createdAt: true,
} satisfies Prisma.ProposalAcceptanceSelect;

const proposalOrderDetailSelect = {
  id: true,
  number: true,
  status: true,
  paymentStatus: true,
  totalAmount: true,
  paidAmount: true,
  outstandingAmount: true,
  currency: true,
  workspaceId: true,
  proposalId: true,
  acceptedRevisionId: true,
} satisfies Prisma.OrderSelect;

const proposalActorSelect = {
  id: true,
  name: true,
  email: true,
  workspaceId: true,
} satisfies Prisma.UserSelect;

type ProposalAcceptanceDetailRow = Prisma.ProposalAcceptanceGetPayload<{
  select: typeof proposalAcceptanceDetailSelect;
}>;

type ProposalOrderDetailRow = Prisma.OrderGetPayload<{
  select: typeof proposalOrderDetailSelect;
}>;

type ProposalActorRow = Prisma.UserGetPayload<{
  select: typeof proposalActorSelect;
}>;

type ProposalActor = Omit<ProposalActorRow, "workspaceId">;

function toPublicActor(actor: ProposalActorRow): ProposalActor {
  return { id: actor.id, name: actor.name, email: actor.email };
}

function stripWorkspaceId<T extends { workspaceId: string }>(
  row: T,
): Omit<T, "workspaceId"> {
  const clone: Partial<T> = { ...row };
  delete clone.workspaceId;

  return clone as Omit<T, "workspaceId">;
}

type ProposalRevisionPublicFields = Omit<ProposalRevision, "createdById">;

/**
 * Revisions are exposed without their raw creator FK. Callers must add a
 * sanitized `createdById` only after resolving the actor inside the workspace.
 */
function toPublicRevisionFields(
  revision: ProposalRevision,
): ProposalRevisionPublicFields {
  return {
    id: revision.id,
    workspaceId: revision.workspaceId,
    proposalId: revision.proposalId,
    revisionNumber: revision.revisionNumber,
    status: revision.status,
    issueDate: revision.issueDate,
    validUntil: revision.validUntil,
    currency: revision.currency,
    clientSnapshot: revision.clientSnapshot,
    title: revision.title,
    description: revision.description,
    paymentTerms: revision.paymentTerms,
    notes: revision.notes,
    discountType: revision.discountType,
    discountValue: revision.discountValue,
    taxMode: revision.taxMode,
    taxRate: revision.taxRate,
    subtotalAmount: revision.subtotalAmount,
    discountAmount: revision.discountAmount,
    taxAmount: revision.taxAmount,
    totalAmount: revision.totalAmount,
    issuedAt: revision.issuedAt,
    createdAt: revision.createdAt,
    updatedAt: revision.updatedAt,
  };
}

type RevisionAcceptanceDetail = ProposalAcceptanceDetailRow & {
  acceptedBy: ProposalActor;
};

type CurrentRevisionOrderDetail = Omit<
  ProposalOrderDetailRow,
  "workspaceId" | "proposalId" | "acceptedRevisionId"
>;

type HistoryRevisionOrderDetail = Pick<
  ProposalOrderDetailRow,
  "id" | "number" | "status" | "paymentStatus"
>;

function composeRevisionAcceptance(
  acceptance: ProposalAcceptanceDetailRow | null,
  workspaceId: string,
  revisionId: string,
  acceptedByUsers: Map<string, ProposalActor>,
): RevisionAcceptanceDetail | null {
  if (
    !acceptance ||
    acceptance.workspaceId !== workspaceId ||
    acceptance.revisionId !== revisionId
  ) {
    return null;
  }

  const acceptedBy = acceptedByUsers.get(acceptance.acceptedById);

  if (!acceptedBy) {
    return null;
  }

  return {
    id: acceptance.id,
    workspaceId: acceptance.workspaceId,
    revisionId: acceptance.revisionId,
    acceptedAt: acceptance.acceptedAt,
    method: acceptance.method,
    comment: acceptance.comment,
    confirmationUrl: acceptance.confirmationUrl,
    acceptedById: acceptedBy.id,
    createdAt: acceptance.createdAt,
    acceptedBy,
  };
}

function composeCurrentRevisionOrder(
  order: ProposalOrderDetailRow | null,
  workspaceId: string,
  proposalId: string,
  revisionId: string,
): CurrentRevisionOrderDetail | null {
  return sanitizeRevisionOrder(order, workspaceId, proposalId, revisionId);
}

function composeHistoryRevisionOrder(
  order: ProposalOrderDetailRow | null,
  workspaceId: string,
  proposalId: string,
  revisionId: string,
): HistoryRevisionOrderDetail | null {
  const scoped = sanitizeRevisionOrder(order, workspaceId, proposalId, revisionId);

  if (!scoped) {
    return null;
  }

  return {
    id: scoped.id,
    number: scoped.number,
    status: scoped.status,
    paymentStatus: scoped.paymentStatus,
  };
}

type ProposalPublicFields = Omit<
  Proposal,
  "companyId" | "contactId" | "createdById" | "updatedById"
> & {
  companyId: string | null;
  contactId: string | null;
  createdById: string | null;
  updatedById: string | null;
};

export type ProposalListCompany = {
  id: string;
  name: string;
  inn: string | null;
};

export type ProposalListContact = {
  id: string;
  name: string;
  email: string | null;
  phone: string | null;
};

export type ProposalListItem = ProposalPublicFields & {
  currentRevision: ProposalRevisionSummary | null;
  company: ProposalListCompany | null;
  contact: ProposalListContact | null;
  createdBy: ProposalActor | null;
};

export type ProposalListResult = {
  items: ProposalListItem[];
  pagination: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
};

export type ProposalActivityLog = Prisma.ActivityLogGetPayload<Record<string, never>> & {
  actor: ProposalActor | null;
};

const proposalCompanySelect = {
  id: true,
  workspaceId: true,
  name: true,
  legalName: true,
  inn: true,
  kpp: true,
  ogrn: true,
  email: true,
  phone: true,
  legalAddress: true,
  actualAddress: true,
  bankName: true,
  bik: true,
  checkingAccount: true,
  correspondentAccount: true,
} satisfies Prisma.CompanySelect;

const proposalContactSelect = {
  id: true,
  workspaceId: true,
  companyId: true,
  name: true,
  position: true,
  inn: true,
  address: true,
  email: true,
  phone: true,
} satisfies Prisma.ContactSelect;

export type ProposalDetailCompany = Omit<
  Prisma.CompanyGetPayload<{ select: typeof proposalCompanySelect }>,
  "workspaceId"
>;

export type ProposalDetailContact = Omit<
  Prisma.ContactGetPayload<{ select: typeof proposalContactSelect }>,
  "workspaceId"
>;

type ResolvedClient = {
  company: ProposalDetailCompany | null;
  contact: ProposalDetailContact | null;
  snapshot: ProposalClientSnapshot;
};

/**
 * Locks the client rows that will be frozen into a revision snapshot. Lock
 * order is fixed (Company → Contact) and matches every caller, so an issue or
 * draft edit never observes a contact in one company and writes a snapshot
 * validated against another. SHARE locks do not serialize concurrent readers,
 * but they block a concurrent Company/Contact update until the snapshot write
 * commits, which preserves the historical document exactly as it was issued.
 */
async function lockProposalClient(
  client: Prisma.TransactionClient,
  user: SessionUser,
  companyId: string | null,
  contactId: string | null,
): Promise<void> {
  if (companyId) {
    await client.$queryRaw`
      SELECT "id"
      FROM "Company"
      WHERE "id" = ${companyId}
        AND "workspaceId" = ${user.workspaceId}
      FOR SHARE
    `;
  }

  if (contactId) {
    await client.$queryRaw`
      SELECT "id"
      FROM "Contact"
      WHERE "id" = ${contactId}
        AND "workspaceId" = ${user.workspaceId}
      FOR SHARE
    `;
  }
}

/**
 * Resolves the selected client and builds the immutable snapshot written into a
 * revision. Every flow that (re)builds a snapshot must go through this helper so
 * a contact from a different organization can never be stored next to a company.
 * Callers inside a transaction must pass `lockClient` so the snapshot is taken
 * from a stable, workspace-scoped client pair.
 */
async function resolveProposalClient(
  user: SessionUser,
  companyId: string | null,
  contactId: string | null,
  client: Prisma.TransactionClient = prisma,
  lockClient = false,
): Promise<ResolvedClient> {
  if (!companyId && !contactId) {
    throw new AppError(
      "VALIDATION_ERROR",
      "Укажите организацию или контактное лицо",
    );
  }

  if (lockClient) {
    await lockProposalClient(client, user, companyId, contactId);
  }

  const [company, contact] = await Promise.all([
    companyId
      ? client.company.findFirst({
          where: { id: companyId, workspaceId: user.workspaceId },
          select: proposalCompanySelect,
        })
      : Promise.resolve(null),
    contactId
      ? client.contact.findFirst({
          where: { id: contactId, workspaceId: user.workspaceId },
          select: proposalContactSelect,
        })
      : Promise.resolve(null),
  ]);

  if (companyId && !company) {
    throw new AppError("NOT_FOUND", "Организация не найдена");
  }

  if (contactId && !contact) {
    throw new AppError("NOT_FOUND", "Контакт не найден");
  }

  if (companyId && contact && contact.companyId !== companyId) {
    throw new AppError(
      "VALIDATION_ERROR",
      "Контакт не относится к выбранной организации",
    );
  }

  return {
    company: company ? stripWorkspaceId(company) : null,
    contact: contact ? stripWorkspaceId(contact) : null,
    snapshot: buildProposalClientSnapshot(company, contact),
  };
}

function calculateTotals(input: {
  items: z.infer<typeof proposalItemSchema>[];
  discountType?: (typeof DISCOUNT_TYPES)[number];
  discountValue?: string | number;
  taxMode?: (typeof TAX_MODES)[number];
  taxRate?: string | number;
}): DocumentTotals {
  try {
    return calculateDocumentTotals({
      items: input.items,
      discountType: input.discountType,
      discountValue: input.discountValue,
      taxMode: input.taxMode,
      taxRate: input.taxRate,
    });
  } catch (error) {
    if (error instanceof RangeError) {
      throw new AppError(
        "VALIDATION_ERROR",
        "Некорректные суммы, скидки или ставка налога",
      );
    }

    throw error;
  }
}

type ProposalItemWrite = {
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

function buildItemWrites(
  items: z.infer<typeof proposalItemSchema>[],
  totals: DocumentTotals,
): ProposalItemWrite[] {
  return items.map((item, index) => {
    const calculated = totals.items[index];

    if (!calculated) {
      throw new AppError("INTERNAL_ERROR", "Не удалось рассчитать позицию");
    }

    return {
      position: index + 1,
      name: item.name,
      description: item.description ?? null,
      unit: item.unit,
      quantity: toQuantityDecimal(item.quantity),
      unitPrice: toMoneyDecimal(item.unitPrice),
      discountPercent: toMoneyDecimal(item.discountPercent ?? 0),
      lineSubtotal: calculated.lineSubtotal,
      lineDiscount: calculated.lineDiscount,
      lineTotal: calculated.lineTotal,
    };
  });
}

function calculateDiscountValue(value: string | number | undefined): Prisma.Decimal {
  try {
    return toMoneyDecimal(value ?? 0);
  } catch (error) {
    if (error instanceof RangeError) {
      throw new AppError("VALIDATION_ERROR", "Некорректная скидка");
    }

    throw error;
  }
}

function calculateTaxRate(value: string | number | undefined): Prisma.Decimal {
  try {
    return toMoneyDecimal(value ?? 0);
  } catch (error) {
    if (error instanceof RangeError) {
      throw new AppError("VALIDATION_ERROR", "Некорректная ставка налога");
    }

    throw error;
  }
}

/**
 * Generates the next sequential proposal number for the workspace, e.g.
 * `КП-2026-0001`. The final uniqueness guard is the (workspaceId, number)
 * database constraint.
 */
async function generateProposalNumber(
  tx: Prisma.TransactionClient,
  workspaceId: string,
  year: number,
): Promise<string> {
  const prefix = `КП-${year}-`;
  const rows = await tx.proposal.findMany({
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
    const existing = await tx.proposal.findUnique({
      where: { workspaceId_number: { workspaceId, number } },
      select: { id: true },
    });

    if (!existing) {
      return number;
    }

    candidate += 1;
  }

  throw new AppError("CONFLICT", "Не удалось сформировать номер предложения");
}

export async function listProposals(
  user: SessionUser,
  query: ProposalListQuery,
): Promise<ProposalListResult> {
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
  const sortSpec = parseSort(sort, PROPOSAL_SORT_ALLOW_LIST, {
    field: "createdAt",
    direction: "desc",
  });

  const where: Prisma.ProposalWhereInput = {
    workspaceId: user.workspaceId,
  };

  if (
    query.status &&
    PROPOSAL_STATUSES.includes(query.status as (typeof PROPOSAL_STATUSES)[number])
  ) {
    where.status = query.status as (typeof PROPOSAL_STATUSES)[number];
  }

  if (query.companyId) {
    where.companyId = query.companyId;
  }

  if (query.contactId) {
    where.contactId = query.contactId;
  }

  if (search) {
    where.OR = [
      { number: { contains: search, mode: "insensitive" } },
      { title: { contains: search, mode: "insensitive" } },
    ];
  }

  const [rows, total] = await Promise.all([
    prisma.proposal.findMany({
      where,
      orderBy: { [sortSpec.field]: sortSpec.direction },
      skip: (page - 1) * limit,
      take: limit,
    }),
    prisma.proposal.count({ where }),
  ]);

  const companyIds = [
    ...new Set(rows.map((row) => row.companyId).filter((id): id is string => Boolean(id))),
  ];
  const contactIds = [
    ...new Set(rows.map((row) => row.contactId).filter((id): id is string => Boolean(id))),
  ];
  const proposalIds = rows.map((row) => row.id);
  const createdByIds = [...new Set(rows.map((row) => row.createdById))];
  const updatedByIds = [...new Set(rows.map((row) => row.updatedById))];
  const actorIds = [...new Set([...createdByIds, ...updatedByIds])];
  const canReadOrders = canManageOrders(user.role);
  const currentRevisionIds = [
    ...new Set(
      rows
        .map((row) => row.currentRevisionId)
        .filter((revisionId): revisionId is string => Boolean(revisionId)),
    ),
  ];

  const [companies, contacts, currentRevisions, actorUsers] = await Promise.all([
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
    currentRevisionIds.length > 0
      ? prisma.proposalRevision.findMany({
          where: {
            workspaceId: user.workspaceId,
            proposalId: { in: proposalIds },
            id: { in: currentRevisionIds },
          },
          select: proposalRevisionSummarySelect,
        })
      : Promise.resolve([]),
    actorIds.length > 0
      ? prisma.user.findMany({
          where: {
            workspaceId: user.workspaceId,
            id: { in: actorIds },
          },
          select: proposalActorSelect,
        })
      : Promise.resolve([]),
  ]);

  const companiesById = new Map(
    companies
      .filter((company) => company.workspaceId === user.workspaceId)
      .map((company) => [company.id, stripWorkspaceId(company)]),
  );
  const contactsById = new Map(
    contacts
      .filter((contact) => contact.workspaceId === user.workspaceId)
      .map((contact) => [contact.id, stripWorkspaceId(contact)]),
  );
  const actorsById = new Map(
    actorUsers
      .filter((actor) => actor.workspaceId === user.workspaceId)
      .map((actor) => [actor.id, toPublicActor(actor)]),
  );
  const currentRevisionsById = new Map(
    currentRevisions.map((revision) => [revision.id, revision]),
  );
  const scopedCurrentRevisions = currentRevisions.filter(
    (revision) =>
      revision.workspaceId === user.workspaceId &&
      rows.some(
        (row) => row.id === revision.proposalId && row.currentRevisionId === revision.id,
      ),
  );
  const scopedRevisionIds = scopedCurrentRevisions.map((revision) => revision.id);

  const [acceptances, orders] = await Promise.all([
    scopedRevisionIds.length > 0
      ? prisma.proposalAcceptance.findMany({
          where: {
            workspaceId: user.workspaceId,
            revisionId: { in: scopedRevisionIds },
          },
          select: proposalAcceptanceSummarySelect,
        })
      : Promise.resolve([]),
    canReadOrders && scopedRevisionIds.length > 0
      ? prisma.order.findMany({
          where: {
            workspaceId: user.workspaceId,
            proposalId: { in: proposalIds },
            acceptedRevisionId: { in: scopedRevisionIds },
          },
          select: proposalOrderSummarySelect,
        })
      : Promise.resolve([]),
  ]);

  const acceptancesByRevisionId = new Map(
    acceptances
      .filter(
        (acceptance) =>
          acceptance.workspaceId === user.workspaceId &&
          scopedRevisionIds.includes(acceptance.revisionId),
      )
      .map((acceptance) => [acceptance.revisionId, acceptance]),
  );
  const ordersByRevisionId = new Map(
    orders
      .filter(
        (order) =>
          order.workspaceId === user.workspaceId &&
          proposalIds.includes(order.proposalId) &&
          scopedRevisionIds.includes(order.acceptedRevisionId),
      )
      .map((order) => [order.acceptedRevisionId, order]),
  );

  const items: ProposalListItem[] = rows.map((row) => {
    const matchedRevision = row.currentRevisionId
      ? currentRevisionsById.get(row.currentRevisionId) ?? null
      : null;
    const currentRevision =
      matchedRevision && matchedRevision.proposalId === row.id
        ? composeProposalRevisionSummary(
            matchedRevision,
            user.workspaceId,
            row.id,
            acceptancesByRevisionId.get(matchedRevision.id) ?? null,
            ordersByRevisionId.get(matchedRevision.id) ?? null,
            canReadOrders,
          )
        : null;
    const company = row.companyId ? companiesById.get(row.companyId) ?? null : null;
    const contact = row.contactId ? contactsById.get(row.contactId) ?? null : null;
    const createdBy = actorsById.get(row.createdById) ?? null;
    const updatedBy = actorsById.get(row.updatedById) ?? null;

    return {
      id: row.id,
      workspaceId: row.workspaceId,
      number: row.number,
      title: row.title,
      description: row.description,
      status: row.status,
      currency: row.currency,
      companyId: company?.id ?? null,
      contactId: contact?.id ?? null,
      currentRevisionId: currentRevision?.id ?? null,
      declineReason: row.declineReason,
      createdById: createdBy?.id ?? null,
      updatedById: updatedBy?.id ?? null,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      currentRevision,
      company,
      contact,
      createdBy,
    };
  });

  const totalPages = Math.ceil(total / limit) || 0;

  return { items, pagination: { page, limit, total, totalPages } };
}

export async function getProposal(user: SessionUser, id: string) {
  if (!id) {
    throw new AppError("VALIDATION_ERROR", "Не указан ID предложения");
  }

  const canReadOrders = canManageOrders(user.role);
  const proposal = await prisma.proposal.findFirst({
    where: { id, workspaceId: user.workspaceId },
    include: {
      revisions: {
        where: { workspaceId: user.workspaceId },
        orderBy: { revisionNumber: "desc" },
        include: {
          items: { orderBy: { position: "asc" } },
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

  if (!proposal) {
    return null;
  }

  const currentRevisionRow = proposal.currentRevisionId
    ? await prisma.proposalRevision.findFirst({
        where: {
          id: proposal.currentRevisionId,
          proposalId: proposal.id,
          workspaceId: user.workspaceId,
        },
        include: {
          items: { orderBy: { position: "asc" } },
        },
      })
    : null;

  const scopedRevisions = proposal.revisions.filter(
    (revision) =>
      revision.workspaceId === user.workspaceId &&
      revision.proposalId === proposal.id,
  );

  const scopedRevisionIds = [
    ...new Set(
      [currentRevisionRow?.id, ...scopedRevisions.map((revision) => revision.id)].filter(
        (revisionId): revisionId is string => Boolean(revisionId),
      ),
    ),
  ];

  const [acceptances, orders, company, contact, activityLogs] = await Promise.all([
    scopedRevisionIds.length > 0
      ? prisma.proposalAcceptance.findMany({
          where: {
            workspaceId: user.workspaceId,
            revisionId: { in: scopedRevisionIds },
          },
          select: proposalAcceptanceDetailSelect,
        })
      : Promise.resolve([]),
    canReadOrders && scopedRevisionIds.length > 0
      ? prisma.order.findMany({
          where: {
            workspaceId: user.workspaceId,
            proposalId: proposal.id,
            acceptedRevisionId: { in: scopedRevisionIds },
          },
          select: proposalOrderDetailSelect,
        })
      : Promise.resolve([]),
    proposal.companyId
      ? prisma.company.findFirst({
          where: { id: proposal.companyId, workspaceId: user.workspaceId },
          select: proposalCompanySelect,
        })
      : Promise.resolve(null),
    proposal.contactId
      ? prisma.contact.findFirst({
          where: { id: proposal.contactId, workspaceId: user.workspaceId },
          select: proposalContactSelect,
        })
      : Promise.resolve(null),
    prisma.activityLog.findMany({
      where: {
        workspaceId: user.workspaceId,
        entityType: "proposal",
        entityId: id,
      },
      orderBy: { createdAt: "desc" },
      take: 40,
    }),
  ]);

  const actorIds = [
    ...new Set([
      proposal.createdById,
      proposal.updatedById,
      ...(currentRevisionRow ? [currentRevisionRow.createdById] : []),
      ...scopedRevisions.map((revision) => revision.createdById),
      ...activityLogs
        .map((log) => log.actorId)
        .filter((actorId): actorId is string => Boolean(actorId)),
      ...acceptances
        .filter(
          (acceptance) =>
            acceptance.workspaceId === user.workspaceId &&
            scopedRevisionIds.includes(acceptance.revisionId),
        )
        .map((acceptance) => acceptance.acceptedById),
    ]),
  ];

  const actorRows =
    actorIds.length > 0
      ? await prisma.user.findMany({
          where: { workspaceId: user.workspaceId, id: { in: actorIds } },
          select: proposalActorSelect,
        })
      : [];

  const actorsById = new Map(
    actorRows
      .filter((actor) => actor.workspaceId === user.workspaceId)
      .map((actor) => [actor.id, toPublicActor(actor)]),
  );
  const acceptancesByRevisionId = new Map(
    acceptances
      .filter(
        (acceptance) =>
          acceptance.workspaceId === user.workspaceId &&
          scopedRevisionIds.includes(acceptance.revisionId),
      )
      .map((acceptance) => [acceptance.revisionId, acceptance]),
  );
  const ordersByRevisionId = new Map(
    orders
      .filter(
        (order) =>
          order.workspaceId === user.workspaceId &&
          order.proposalId === proposal.id &&
          scopedRevisionIds.includes(order.acceptedRevisionId),
      )
      .map((order) => [order.acceptedRevisionId, order]),
  );

  const currentRevisionCreatedBy = currentRevisionRow
    ? actorsById.get(currentRevisionRow.createdById) ?? null
    : null;
  const currentRevision = currentRevisionRow
    ? {
        ...toPublicRevisionFields(currentRevisionRow),
        createdById: currentRevisionCreatedBy?.id ?? null,
        items: currentRevisionRow.items,
        acceptance: composeRevisionAcceptance(
          acceptancesByRevisionId.get(currentRevisionRow.id) ?? null,
          user.workspaceId,
          currentRevisionRow.id,
          actorsById,
        ),
        ...(canReadOrders
          ? {
              order: composeCurrentRevisionOrder(
                ordersByRevisionId.get(currentRevisionRow.id) ?? null,
                user.workspaceId,
                proposal.id,
                currentRevisionRow.id,
              ),
            }
          : {}),
      }
    : null;

  const revisions = scopedRevisions.map((revision) => {
    const createdBy = actorsById.get(revision.createdById) ?? null;

    return {
      ...toPublicRevisionFields(revision),
      createdById: createdBy?.id ?? null,
      items: revision.items,
      acceptance: composeRevisionAcceptance(
        acceptancesByRevisionId.get(revision.id) ?? null,
        user.workspaceId,
        revision.id,
        actorsById,
      ),
      ...(canReadOrders
        ? {
            order: composeHistoryRevisionOrder(
              ordersByRevisionId.get(revision.id) ?? null,
              user.workspaceId,
              proposal.id,
              revision.id,
            ),
          }
        : {}),
      createdBy,
    };
  });

  const createdBy = actorsById.get(proposal.createdById) ?? null;
  const updatedBy = actorsById.get(proposal.updatedById) ?? null;
  const scopedCompany =
    company && company.workspaceId === user.workspaceId
      ? stripWorkspaceId(company)
      : null;
  const scopedContact =
    contact && contact.workspaceId === user.workspaceId
      ? stripWorkspaceId(contact)
      : null;

  return {
    id: proposal.id,
    workspaceId: proposal.workspaceId,
    number: proposal.number,
    title: proposal.title,
    description: proposal.description,
    status: proposal.status,
    currency: proposal.currency,
    companyId: scopedCompany?.id ?? null,
    contactId: scopedContact?.id ?? null,
    currentRevisionId: currentRevision?.id ?? null,
    declineReason: proposal.declineReason,
    createdById: createdBy?.id ?? null,
    updatedById: updatedBy?.id ?? null,
    createdAt: proposal.createdAt,
    updatedAt: proposal.updatedAt,
    createdBy,
    updatedBy,
    currentRevision,
    revisions,
    company: scopedCompany,
    contact: scopedContact,
    ...(canReadOrders && "orders" in proposal
      ? { orders: proposal.orders ?? [] }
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

export type ProposalClientOptionCompany = {
  id: string;
  name: string;
  inn: string | null;
  legalName: string | null;
  kpp: string | null;
  ogrn: string | null;
  legalAddress: string | null;
  actualAddress: string | null;
  email: string | null;
  phone: string | null;
};

export type ProposalClientOptionContact = {
  id: string;
  name: string;
  companyId: string | null;
  position: string | null;
  inn: string | null;
  address: string | null;
  email: string | null;
  phone: string | null;
};

export async function listProposalClientOptions(user: SessionUser): Promise<{
  companies: ProposalClientOptionCompany[];
  contacts: ProposalClientOptionContact[];
}> {
  const [companies, contacts] = await Promise.all([
    prisma.company.findMany({
      where: { workspaceId: user.workspaceId },
      orderBy: { name: "asc" },
      select: {
        id: true,
        name: true,
        inn: true,
        legalName: true,
        kpp: true,
        ogrn: true,
        legalAddress: true,
        actualAddress: true,
        email: true,
        phone: true,
      },
    }),
    prisma.contact.findMany({
      where: { workspaceId: user.workspaceId },
      orderBy: { name: "asc" },
      select: {
        id: true,
        name: true,
        companyId: true,
        position: true,
        inn: true,
        address: true,
        email: true,
        phone: true,
      },
    }),
  ]);

  const companyIds = [
    ...new Set(
      contacts
        .map((contact) => contact.companyId)
        .filter((companyId): companyId is string => Boolean(companyId)),
    ),
  ];
  const linkedCompanies =
    companyIds.length > 0
      ? await prisma.company.findMany({
          where: {
            workspaceId: user.workspaceId,
            id: { in: companyIds },
          },
          select: { id: true, workspaceId: true },
        })
      : [];
  const scopedCompanyIds = new Set(
    linkedCompanies
      .filter((company) => company.workspaceId === user.workspaceId)
      .map((company) => company.id),
  );

  return {
    companies,
    contacts: contacts.map((contact) => ({
      ...contact,
      companyId:
        contact.companyId && scopedCompanyIds.has(contact.companyId)
          ? contact.companyId
          : null,
    })),
  };
}

export async function createProposal(user: SessionUser, input: ProposalCreateInput) {
  const parsed = proposalCreateSchema.safeParse(input);

  if (!parsed.success) {
    throw new AppError("VALIDATION_ERROR", "Некорректные данные предложения", {
      details: parsed.error.issues,
    });
  }

  const data = parsed.data;
  const totals = calculateTotals(data);
  const items = buildItemWrites(data.items, totals);
  const currency = data.currency ?? user.workspaceDefaultCurrency ?? "RUB";
  const issueDate = data.issueDate ?? new Date();
  const discountType = data.discountType ?? "NONE";
  const taxMode = data.taxMode ?? "NONE";
  const discountValue = calculateDiscountValue(data.discountValue);
  const taxRate = calculateTaxRate(data.taxRate);

  return prisma.$transaction(async (tx) => {
    const client = await resolveProposalClient(
      user,
      data.companyId ?? null,
      data.contactId ?? null,
      tx,
      true,
    );

    const number =
      data.number?.trim() ||
      (await generateProposalNumber(tx, user.workspaceId, issueDate.getUTCFullYear()));

    const proposal = await tx.proposal.create({
      data: {
        workspaceId: user.workspaceId,
        number,
        title: data.title,
        description: data.description ?? null,
        status: "DRAFT",
        currency,
        companyId: data.companyId ?? null,
        contactId: data.contactId ?? null,
        createdById: user.id,
        updatedById: user.id,
      },
    });

    const revision = await tx.proposalRevision.create({
      data: {
        workspaceId: user.workspaceId,
        proposalId: proposal.id,
        revisionNumber: 1,
        status: "DRAFT",
        issueDate,
        validUntil: data.validUntil ?? null,
        currency,
        clientSnapshot: client.snapshot,
        title: data.title,
        description: data.description ?? null,
        paymentTerms: data.paymentTerms ?? null,
        notes: data.notes ?? null,
        discountType,
        discountValue,
        taxMode,
        taxRate,
        subtotalAmount: totals.subtotalAmount,
        discountAmount: totals.discountAmount,
        taxAmount: totals.taxAmount,
        totalAmount: totals.totalAmount,
        createdById: user.id,
        items: { create: items },
      },
    });

    const updated = await tx.proposal.update({
      where: { id: proposal.id },
      data: { currentRevisionId: revision.id },
    });

    await tx.activityLog.create({
      data: {
        workspaceId: user.workspaceId,
        entityType: "proposal",
        entityId: proposal.id,
        action: "proposal.created",
        actorId: user.id,
        metadata: {
          number,
          revisionNumber: 1,
          totalAmount: totals.totalAmount.toFixed(2),
          currency,
        },
      },
    });

    return { ...updated, currentRevision: revision };
  });
}

/**
 * Locks the Proposal row and re-reads it inside the current transaction.
 * Lock order for every proposal lifecycle transition is Proposal →
 * ProposalRevision; keep it aligned with accept/decline/expire, revision
 * creation and order conversion so competing transitions serialize instead of
 * observing and overwriting stale state.
 */
async function lockProposalForLifecycle(
  tx: Prisma.TransactionClient,
  user: SessionUser,
  proposalId: string,
) {
  const lockedRows = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT "id"
    FROM "Proposal"
    WHERE "id" = ${proposalId}
      AND "workspaceId" = ${user.workspaceId}
    FOR UPDATE
  `;

  if (lockedRows.length === 0) {
    throw new AppError("NOT_FOUND", "Предложение не найдено");
  }

  const proposal = await tx.proposal.findFirst({
    where: { id: proposalId, workspaceId: user.workspaceId },
    select: {
      id: true,
      number: true,
      status: true,
      currentRevisionId: true,
      companyId: true,
      contactId: true,
    },
  });

  if (!proposal) {
    throw new AppError("NOT_FOUND", "Предложение не найдено");
  }

  return proposal;
}

/**
 * Locks a ProposalRevision scoped to the Proposal and Workspace, then re-reads
 * it. Returns `null` when the row is missing or belongs to another parent or
 * Workspace, so callers keep their existing conflict/not-found semantics.
 */
async function lockProposalRevision(
  tx: Prisma.TransactionClient,
  user: SessionUser,
  proposalId: string,
  revisionId: string,
) {
  const lockedRows = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT "id"
    FROM "ProposalRevision"
    WHERE "id" = ${revisionId}
      AND "proposalId" = ${proposalId}
      AND "workspaceId" = ${user.workspaceId}
    FOR UPDATE
  `;

  if (lockedRows.length === 0) {
    return null;
  }

  return tx.proposalRevision.findFirst({
    where: {
      id: revisionId,
      proposalId,
      workspaceId: user.workspaceId,
    },
    include: { _count: { select: { items: true } } },
  });
}

export async function updateDraftRevision(
  user: SessionUser,
  proposalId: string,
  input: ProposalUpdateInput,
) {
  const parsed = proposalUpdateSchema.safeParse(input);

  if (!parsed.success) {
    throw new AppError("VALIDATION_ERROR", "Некорректные данные предложения", {
      details: parsed.error.issues,
    });
  }

  const data = parsed.data;

  return prisma.$transaction(async (tx) => {
    // Read and validate only after both locks are held: an issued revision can
    // never be overwritten back to DRAFT by a stale edit.
    const proposal = await lockProposalForLifecycle(tx, user, proposalId);
    const conflictMessage =
      "Редактировать можно только черновик КП. Создайте новую редакцию.";

    if (!proposal.currentRevisionId || proposal.status !== "DRAFT") {
      throw new AppError("CONFLICT", conflictMessage);
    }

    const revision = await lockProposalRevision(
      tx,
      user,
      proposal.id,
      proposal.currentRevisionId,
    );

    if (!revision || revision.status !== "DRAFT") {
      throw new AppError("CONFLICT", conflictMessage);
    }

    // Optimistic concurrency check. The comparison runs after the Proposal and
    // ProposalRevision row locks are acquired, so no concurrent edit or issue
    // can commit between this read and the writes below. A mismatch means the
    // revision the client rendered is stale; reject before touching any row.
    if (revision.updatedAt.getTime() !== data.expectedUpdatedAt.getTime()) {
      throw new AppError(
        "CONFLICT",
        "Черновик был изменён после открытия. Обновите страницу и повторите попытку.",
      );
    }

    // `updatedAt` doubles as the version marker. Force a strictly greater value
    // than the one the client held so two consecutive edits (even within the
    // same millisecond) always produce a distinct marker. No schema migration is
    // required: the explicit value is written to the existing `@updatedAt`
    // column.
    const nextVersion = new Date(
      Math.max(Date.now(), revision.updatedAt.getTime() + 1),
    );

    const client = await resolveProposalClient(
      user,
      data.companyId ?? null,
      data.contactId ?? null,
      tx,
      true,
    );
    const totals = calculateTotals(data);
    const items = buildItemWrites(data.items, totals);
    const currency = data.currency ?? revision.currency;
    const issueDate = data.issueDate ?? revision.issueDate;
    const discountType = data.discountType ?? "NONE";
    const taxMode = data.taxMode ?? "NONE";
    const discountValue = calculateDiscountValue(data.discountValue);
    const taxRate = calculateTaxRate(data.taxRate);

    await tx.proposal.update({
      where: { id: proposal.id },
      data: {
        title: data.title,
        description: data.description ?? null,
        companyId: data.companyId ?? null,
        contactId: data.contactId ?? null,
        currency,
        status: "DRAFT",
        updatedById: user.id,
      },
    });

    await tx.proposalItem.deleteMany({ where: { revisionId: revision.id } });
    await tx.proposalItem.createMany({
      data: items.map((item) => ({ ...item, revisionId: revision.id })),
    });

    const updatedRevision = await tx.proposalRevision.update({
      where: { id: revision.id },
      data: {
        status: "DRAFT",
        issueDate,
        validUntil: data.validUntil ?? null,
        currency,
        clientSnapshot: client.snapshot,
        title: data.title,
        description: data.description ?? null,
        paymentTerms: data.paymentTerms ?? null,
        notes: data.notes ?? null,
        discountType,
        discountValue,
        taxMode,
        taxRate,
        subtotalAmount: totals.subtotalAmount,
        discountAmount: totals.discountAmount,
        taxAmount: totals.taxAmount,
        totalAmount: totals.totalAmount,
        updatedAt: nextVersion,
      },
    });

    await tx.activityLog.create({
      data: {
        workspaceId: user.workspaceId,
        entityType: "proposal",
        entityId: proposal.id,
        action: "proposal.draft_updated",
        actorId: user.id,
        metadata: {
          number: proposal.number,
          revisionNumber: revision.revisionNumber,
          totalAmount: totals.totalAmount.toFixed(2),
          currency,
        },
      },
    });

    return updatedRevision;
  });
}

export async function issueProposalRevision(
  user: SessionUser,
  proposalId: string,
  revisionId?: string,
) {
  return prisma.$transaction(async (tx) => {
    // Same lock order as update/accept/decline/expire/revision creation/order
    // conversion: Proposal → ProposalRevision. Everything below is validated
    // against the locked rows, so a stale issue can never win a race with an
    // edit and publish mismatched items or a stale snapshot.
    const proposal = await lockProposalForLifecycle(tx, user, proposalId);
    const conflictMessage = "Выпустить можно только черновик КП";

    if (!proposal.currentRevisionId) {
      throw new AppError("CONFLICT", "У предложения нет редакции");
    }

    if (
      (revisionId !== undefined && revisionId !== proposal.currentRevisionId) ||
      proposal.status !== "DRAFT"
    ) {
      throw new AppError("CONFLICT", conflictMessage);
    }

    const revision = await lockProposalRevision(
      tx,
      user,
      proposal.id,
      proposal.currentRevisionId,
    );

    if (!revision) {
      throw new AppError("NOT_FOUND", "Редакция не найдена");
    }

    if (revision.status !== "DRAFT" || revision._count.items < 1) {
      throw new AppError("CONFLICT", conflictMessage);
    }

    const client = await resolveProposalClient(
      user,
      proposal.companyId,
      proposal.contactId,
      tx,
      true,
    );
    const issuedAt = new Date();

    const updatedRevision = await tx.proposalRevision.update({
      where: { id: revision.id },
      data: {
        status: "ISSUED",
        issuedAt,
        clientSnapshot: client.snapshot,
      },
    });

    await tx.proposal.update({
      where: { id: proposal.id },
      data: {
        status: "ISSUED",
        currentRevisionId: revision.id,
        declineReason: null,
        updatedById: user.id,
      },
    });

    await tx.activityLog.create({
      data: {
        workspaceId: user.workspaceId,
        entityType: "proposal",
        entityId: proposal.id,
        action: "proposal.issued",
        actorId: user.id,
        metadata: {
          number: proposal.number,
          revisionNumber: revision.revisionNumber,
          totalAmount: revision.totalAmount.toFixed(2),
          currency: revision.currency,
        },
      },
    });

    return updatedRevision;
  });
}

export async function createNewProposalRevision(
  user: SessionUser,
  proposalId: string,
) {
  return prisma.$transaction(async (tx) => {
    // Lock order matches createOrderFromAcceptedRevision: Proposal →
    // ProposalRevision → scoped Order lookup. Holding the Proposal lock makes
    // order conversion and revision creation serialize on the same row.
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
        currentRevisionId: true,
        companyId: true,
        contactId: true,
      },
    });

    if (!proposal) {
      throw new AppError("NOT_FOUND", "Предложение не найдено");
    }

    if (!proposal.currentRevisionId) {
      throw new AppError("CONFLICT", "У предложения нет редакции");
    }

    const revisionLock = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT "id"
      FROM "ProposalRevision"
      WHERE "id" = ${proposal.currentRevisionId}
        AND "proposalId" = ${proposal.id}
        AND "workspaceId" = ${user.workspaceId}
      FOR UPDATE
    `;

    if (revisionLock.length === 0) {
      throw new AppError("CONFLICT", "У предложения нет редакции");
    }

    const current = await tx.proposalRevision.findFirst({
      where: {
        id: proposal.currentRevisionId,
        proposalId: proposal.id,
        workspaceId: user.workspaceId,
      },
      include: { items: { orderBy: { position: "asc" } } },
    });

    if (!current) {
      throw new AppError("CONFLICT", "У предложения нет редакции");
    }

    if (current.status === "DRAFT") {
      throw new AppError(
        "CONFLICT",
        "У предложения уже есть активный черновик редакции",
      );
    }

    const revisions = await tx.proposalRevision.findMany({
      where: { proposalId: proposal.id, workspaceId: user.workspaceId },
      select: { id: true, revisionNumber: true },
    });
    const scopedRevisionIds = revisions.map((revision) => revision.id);
    const existingOrder =
      scopedRevisionIds.length > 0
        ? await tx.order.findFirst({
            where: {
              workspaceId: user.workspaceId,
              proposalId: proposal.id,
              acceptedRevisionId: { in: scopedRevisionIds },
            },
            select: {
              id: true,
              workspaceId: true,
              proposalId: true,
              acceptedRevisionId: true,
            },
          })
        : null;
    const hasWorkspaceOrder = Boolean(
      existingOrder &&
        existingOrder.workspaceId === user.workspaceId &&
        existingOrder.proposalId === proposal.id &&
        scopedRevisionIds.includes(existingOrder.acceptedRevisionId),
    );

    if (hasWorkspaceOrder) {
      throw new AppError(
        "CONFLICT",
        canManageOrders(user.role)
          ? "По данному КП уже создан заказ. Создание новой редакции запрещено."
          : "Создание новой редакции для этого КП невозможно.",
      );
    }

    const client = await resolveProposalClient(
      user,
      proposal.companyId,
      proposal.contactId,
      tx,
      true,
    );
    const issueDate = new Date();

    const aggregate = await tx.proposalRevision.aggregate({
      where: { proposalId: proposal.id, workspaceId: user.workspaceId },
      _max: { revisionNumber: true },
    });

    const nextRevisionNumber =
      (aggregate._max.revisionNumber ?? current.revisionNumber) + 1;

    const revision = await tx.proposalRevision.create({
      data: {
        workspaceId: user.workspaceId,
        proposalId: proposal.id,
        revisionNumber: nextRevisionNumber,
        status: "DRAFT",
        issueDate,
        validUntil: current.validUntil,
        currency: current.currency,
        clientSnapshot: client.snapshot,
        title: current.title,
        description: current.description,
        paymentTerms: current.paymentTerms,
        notes: current.notes,
        discountType: current.discountType,
        discountValue: current.discountValue,
        taxMode: current.taxMode,
        taxRate: current.taxRate,
        subtotalAmount: current.subtotalAmount,
        discountAmount: current.discountAmount,
        taxAmount: current.taxAmount,
        totalAmount: current.totalAmount,
        issuedAt: null,
        createdById: user.id,
        items: {
          create: current.items.map((item) => ({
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

    await tx.proposal.update({
      where: { id: proposal.id },
      data: {
        currentRevisionId: revision.id,
        status: "DRAFT",
        updatedById: user.id,
      },
    });

    await tx.activityLog.create({
      data: {
        workspaceId: user.workspaceId,
        entityType: "proposal",
        entityId: proposal.id,
        action: "proposal.revision_created",
        actorId: user.id,
        metadata: {
          revisionNumber: nextRevisionNumber,
          basedOnRevision: current.revisionNumber,
        },
      },
    });

    return revision;
  });
}

async function loadRevisionForTransition(
  tx: Prisma.TransactionClient,
  user: SessionUser,
  proposalId: string,
  revisionId: string | null,
  conflictMessage: string,
) {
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
      companyId: true,
      contactId: true,
    },
  });

  if (!proposal) {
    throw new AppError("NOT_FOUND", "Предложение не найдено");
  }

  if (
    !proposal.currentRevisionId ||
    (revisionId !== null && revisionId !== proposal.currentRevisionId)
  ) {
    throw new AppError("CONFLICT", conflictMessage);
  }

  if (proposal.status !== "ISSUED") {
    throw new AppError("CONFLICT", conflictMessage);
  }

  const targetRevisionId = proposal.currentRevisionId;

  const lockedRows = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT "id"
    FROM "ProposalRevision"
    WHERE "id" = ${targetRevisionId}
      AND "proposalId" = ${proposal.id}
      AND "workspaceId" = ${user.workspaceId}
    FOR UPDATE
  `;

  if (lockedRows.length === 0) {
    throw new AppError("NOT_FOUND", "Редакция не найдена");
  }

  const revision = await tx.proposalRevision.findFirst({
    where: {
      id: targetRevisionId,
      proposalId: proposal.id,
      workspaceId: user.workspaceId,
    },
  });

  if (!revision) {
    throw new AppError("NOT_FOUND", "Редакция не найдена");
  }

  const acceptance = await tx.proposalAcceptance.findFirst({
    where: {
      workspaceId: user.workspaceId,
      revisionId: revision.id,
    },
    select: { id: true, workspaceId: true, revisionId: true },
  });
  const hasAcceptance = Boolean(
    acceptance &&
      acceptance.workspaceId === user.workspaceId &&
      acceptance.revisionId === revision.id,
  );

  if (revision.status !== "ISSUED" || hasAcceptance) {
    throw new AppError("CONFLICT", conflictMessage);
  }

  return { proposal, revision };
}

export async function acceptProposalRevision(
  user: SessionUser,
  proposalId: string,
  input: ProposalAcceptInput,
) {
  requireRole(user, COMMERCIAL_ACCEPT_ROLES);

  const parsed = proposalAcceptSchema.safeParse(input);

  if (!parsed.success) {
    throw new AppError("VALIDATION_ERROR", "Некорректные данные принятия", {
      details: parsed.error.issues,
    });
  }

  const data = parsed.data;
  const acceptedAt = data.acceptedAt ?? new Date();

  return prisma.$transaction(async (tx) => {
    const { proposal, revision } = await loadRevisionForTransition(
      tx,
      user,
      proposalId,
      data.revisionId ?? null,
      "Принять можно только выпущенную редакцию КП, которая ещё не принята",
    );

    if (acceptedAt.getTime() > Date.now()) {
      throw new AppError(
        "CONFLICT",
        "Дата принятия не может быть в будущем",
      );
    }

    if (!isAcceptedWithinValidity(acceptedAt, revision.validUntil)) {
      throw new AppError(
        "CONFLICT",
        "Дата принятия позже срока действия предложения",
      );
    }

    const createdAcceptance = await tx.proposalAcceptance.create({
      data: {
        workspaceId: user.workspaceId,
        revisionId: revision.id,
        acceptedAt,
        method: data.method,
        comment: data.comment ?? null,
        confirmationUrl: data.confirmationUrl ?? null,
        acceptedById: user.id,
      },
    });

    await tx.proposalRevision.update({
      where: { id: revision.id },
      data: { status: "ACCEPTED" },
    });

    await tx.proposal.update({
      where: { id: proposal.id },
      data: {
        status: "ACCEPTED",
        currentRevisionId: revision.id,
        updatedById: user.id,
      },
    });

    await tx.activityLog.create({
      data: {
        workspaceId: user.workspaceId,
        entityType: "proposal",
        entityId: proposal.id,
        action: "proposal.accepted",
        actorId: user.id,
        metadata: {
          number: proposal.number,
          revisionNumber: revision.revisionNumber,
          method: data.method,
          acceptedAt: acceptedAt.toISOString(),
          comment: data.comment ?? null,
        },
      },
    });

    return createdAcceptance;
  });
}

export async function declineProposalRevision(
  user: SessionUser,
  proposalId: string,
  input: ProposalDeclineInput,
) {
  requireRole(user, COMMERCIAL_ACCEPT_ROLES);

  const parsed = proposalDeclineSchema.safeParse(input);

  if (!parsed.success) {
    throw new AppError("VALIDATION_ERROR", "Некорректные данные отклонения", {
      details: parsed.error.issues,
    });
  }

  const data = parsed.data;

  return prisma.$transaction(async (tx) => {
    const { proposal, revision } = await loadRevisionForTransition(
      tx,
      user,
      proposalId,
      data.revisionId ?? null,
      "Отклонить можно только выпущенную редакцию КП",
    );

    const updatedRevision = await tx.proposalRevision.update({
      where: { id: revision.id },
      data: { status: "DECLINED" },
    });

    await tx.proposal.update({
      where: { id: proposal.id },
      data: {
        status: "DECLINED",
        currentRevisionId: revision.id,
        declineReason: data.reason,
        updatedById: user.id,
      },
    });

    await tx.activityLog.create({
      data: {
        workspaceId: user.workspaceId,
        entityType: "proposal",
        entityId: proposal.id,
        action: "proposal.declined",
        actorId: user.id,
        metadata: {
          number: proposal.number,
          revisionNumber: revision.revisionNumber,
          reason: data.reason,
        },
      },
    });

    return updatedRevision;
  });
}

export async function expireProposalRevision(
  user: SessionUser,
  proposalId: string,
  input: ProposalExpireInput,
) {
  requireRole(user, COMMERCIAL_ACCEPT_ROLES);

  const parsed = proposalExpireSchema.safeParse(input);

  if (!parsed.success) {
    throw new AppError("VALIDATION_ERROR", "Некорректные данные", {
      details: parsed.error.issues,
    });
  }

  const data = parsed.data;

  return prisma.$transaction(async (tx) => {
    const { proposal, revision } = await loadRevisionForTransition(
      tx,
      user,
      proposalId,
      data.revisionId ?? null,
      "Истёкшим можно отметить только выпущенное КП",
    );

    if (!revision.validUntil) {
      throw new AppError(
        "CONFLICT",
        "Нельзя отметить истёкшим предложение без срока действия",
      );
    }

    if (!isValidityExpired(revision.validUntil, new Date())) {
      throw new AppError("CONFLICT", "Срок действия предложения ещё не истёк");
    }

    const updatedRevision = await tx.proposalRevision.update({
      where: { id: revision.id },
      data: { status: "EXPIRED" },
    });

    await tx.proposal.update({
      where: { id: proposal.id },
      data: {
        status: "EXPIRED",
        currentRevisionId: revision.id,
        updatedById: user.id,
      },
    });

    await tx.activityLog.create({
      data: {
        workspaceId: user.workspaceId,
        entityType: "proposal",
        entityId: proposal.id,
        action: "proposal.expired",
        actorId: user.id,
        metadata: {
          number: proposal.number,
          revisionNumber: revision.revisionNumber,
        },
      },
    });

    return updatedRevision;
  });
}
