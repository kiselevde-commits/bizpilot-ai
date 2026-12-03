import { beforeEach, describe, expect, it, vi } from "vitest";
import { Prisma } from "@prisma/client";
import type { SessionUser } from "@/lib/auth/session";

vi.mock("@/lib/auth/session", async () => {
  const { AppError } = await import("@/lib/errors");

  return {
    requireRole: (user: { role: string }, allowedRoles: readonly string[]) => {
      if (!allowedRoles.includes(user.role)) {
        throw new AppError("FORBIDDEN", "Insufficient permissions");
      }
    },
  };
});

vi.mock("@/lib/database/prisma", () => ({
  prisma: {
    order: {
      findFirst: vi.fn(),
      findUnique: vi.fn(),
      findMany: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      count: vi.fn(),
    },
    orderItem: {
      findMany: vi.fn(),
    },
    proposal: {
      findFirst: vi.fn(),
      findMany: vi.fn(),
    },
    proposalRevision: {
      findFirst: vi.fn(),
      findMany: vi.fn(),
    },
    proposalItem: {
      findMany: vi.fn(),
    },
    proposalAcceptance: {
      findFirst: vi.fn(),
    },
    company: {
      findFirst: vi.fn(),
    },
    contact: {
      findFirst: vi.fn(),
    },
    user: {
      findMany: vi.fn(),
    },
    activityLog: {
      create: vi.fn(),
    },
    $queryRaw: vi.fn(),
    $transaction: vi.fn(),
  },
}));

import { prisma } from "@/lib/database/prisma";
import { createOrderFromAcceptedRevision } from "@/services/order.service";

type MockFn = ReturnType<typeof vi.fn>;

function findUniqueCallsWithAcceptedRevision() {
  const findUnique = prisma.order.findUnique as unknown as MockFn;

  return findUnique.mock.calls.filter(([args]) =>
    Boolean(
      (args as { where?: Record<string, unknown> } | undefined)?.where
        ?.acceptedRevisionId,
    ),
  );
}

function decimal(value: string | number) {
  return new Prisma.Decimal(value);
}

const WORKSPACE_A = "workspace-a";
const USER_MANAGER_ID = "user-manager";
const COMPANY_A = "company-a";
const CONTACT_A = "contact-a";
const PROPOSAL_ID = "proposal-1";
const REVISION_ID = "revision-1";
const ORDER_ID = "order-1";
const NOW = new Date("2026-11-24T09:00:00.000Z");

const userManager: SessionUser = {
  id: USER_MANAGER_ID,
  name: "Manager A",
  email: "manager@example.test",
  role: "MANAGER",
  workspaceId: WORKSPACE_A,
  workspaceName: "Workspace A",
  workspaceDefaultCurrency: "RUB",
};

function proposalRow(overrides: Record<string, unknown> = {}) {
  return {
    id: PROPOSAL_ID,
    workspaceId: WORKSPACE_A,
    number: "КП-2026-0001",
    title: "Внедрение CRM",
    status: "ACCEPTED",
    currentRevisionId: REVISION_ID,
    companyId: COMPANY_A,
    contactId: CONTACT_A,
    ...overrides,
  };
}

function revisionRow(overrides: Record<string, unknown> = {}) {
  return {
    id: REVISION_ID,
    workspaceId: WORKSPACE_A,
    proposalId: PROPOSAL_ID,
    revisionNumber: 2,
    status: "ACCEPTED",
    issueDate: NOW,
    validUntil: null,
    currency: "RUB",
    clientSnapshot: {
      type: "B2B",
      company: { id: COMPANY_A, name: "Acme", inn: "7701234567" },
      contact: { id: CONTACT_A, name: "Иван Петров", email: "ivan@acme.test" },
    },
    title: "Внедрение CRM",
    description: "Описание работ",
    paymentTerms: "Оплата в течение 5 дней",
    notes: "Внутренние примечания",
    discountType: "PERCENT",
    discountValue: decimal("5"),
    taxMode: "EXCLUDED",
    taxRate: decimal("20"),
    subtotalAmount: decimal("1200"),
    discountAmount: decimal("60"),
    taxAmount: decimal("228"),
    totalAmount: decimal("1368"),
    issuedAt: NOW,
    createdById: USER_MANAGER_ID,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

function proposalItemRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "proposal-item-1",
    revisionId: REVISION_ID,
    position: 1,
    name: "Лицензия",
    description: "Годовая лицензия",
    unit: "шт.",
    quantity: decimal("2"),
    unitPrice: decimal("600"),
    discountPercent: decimal("5"),
    lineSubtotal: decimal("1200"),
    lineDiscount: decimal("60"),
    lineTotal: decimal("1140"),
    ...overrides,
  };
}

function orderRow(overrides: Record<string, unknown> = {}) {
  return {
    id: ORDER_ID,
    workspaceId: WORKSPACE_A,
    number: "ЗК-2026-0001",
    proposalId: PROPOSAL_ID,
    acceptedRevisionId: REVISION_ID,
    companyId: COMPANY_A,
    contactId: CONTACT_A,
    clientSnapshot: revisionRow().clientSnapshot,
    title: "Внедрение CRM",
    description: "Описание работ",
    paymentTerms: "Оплата в течение 5 дней",
    notes: "Внутренние примечания",
    status: "NEW",
    paymentStatus: "UNPAID",
    currency: "RUB",
    discountType: "PERCENT",
    discountValue: decimal("5"),
    taxMode: "EXCLUDED",
    taxRate: decimal("20"),
    subtotalAmount: decimal("1200"),
    discountAmount: decimal("60"),
    taxAmount: decimal("228"),
    totalAmount: decimal("1368"),
    paidAmount: decimal("0"),
    refundedAmount: decimal("0"),
    netPaidAmount: decimal("0"),
    outstandingAmount: decimal("1368"),
    dueDate: null,
    completedAt: null,
    createdById: USER_MANAGER_ID,
    updatedById: USER_MANAGER_ID,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

function acceptanceRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "acceptance-1",
    workspaceId: WORKSPACE_A,
    revisionId: REVISION_ID,
    acceptedAt: NOW,
    method: "EMAIL",
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();

  (prisma.$transaction as unknown as MockFn).mockImplementation(
    async (arg: unknown) => {
      if (typeof arg === "function") {
        return (arg as (tx: typeof prisma) => Promise<unknown>)(prisma);
      }

      if (Array.isArray(arg)) {
        return Promise.all(arg);
      }

      return arg;
    },
  );
  (prisma.$queryRaw as unknown as MockFn).mockResolvedValue([{ id: "locked" }]);

  (prisma.company.findFirst as unknown as MockFn).mockResolvedValue({
    id: COMPANY_A,
    workspaceId: WORKSPACE_A,
    name: "Acme",
  });
  (prisma.contact.findFirst as unknown as MockFn).mockResolvedValue({
    id: CONTACT_A,
    workspaceId: WORKSPACE_A,
    companyId: COMPANY_A,
    name: "Иван Петров",
  });

  (prisma.proposal.findFirst as unknown as MockFn).mockResolvedValue(proposalRow());
  (prisma.proposalRevision.findFirst as unknown as MockFn).mockResolvedValue(
    revisionRow(),
  );
  (prisma.proposalItem.findMany as unknown as MockFn).mockResolvedValue([
    proposalItemRow(),
  ]);
  (prisma.proposalAcceptance.findFirst as unknown as MockFn).mockResolvedValue(
    acceptanceRow(),
  );

  (prisma.order.findFirst as unknown as MockFn).mockResolvedValue(null);
  (prisma.order.findUnique as unknown as MockFn).mockResolvedValue(null);
  (prisma.order.findMany as unknown as MockFn).mockResolvedValue([]);
  (prisma.order.create as unknown as MockFn).mockImplementation(
    async ({ data }: { data: Record<string, unknown> }) =>
      orderRow({ ...data, id: ORDER_ID }),
  );

  (prisma.orderItem.findMany as unknown as MockFn).mockResolvedValue([]);
  (prisma.user.findMany as unknown as MockFn).mockResolvedValue([]);
  (prisma.activityLog.create as unknown as MockFn).mockResolvedValue({});
});

describe("createOrderFromAcceptedRevision: existing-order check is workspace-scoped", () => {
  it("looks up an existing order by acceptedRevisionId and the caller workspace, not by findUnique", async () => {
    await createOrderFromAcceptedRevision(userManager, { proposalId: PROPOSAL_ID });

    const findFirst = prisma.order.findFirst as unknown as MockFn;

    expect(findFirst).toHaveBeenCalledTimes(1);

    const args = findFirst.mock.calls[0]?.[0] as
      | { where?: Record<string, unknown>; select?: Record<string, unknown> }
      | undefined;

    expect(args?.where).toEqual({
      acceptedRevisionId: REVISION_ID,
      workspaceId: userManager.workspaceId,
    });
    expect(args?.select).toEqual({ id: true });

    expect(findUniqueCallsWithAcceptedRevision()).toHaveLength(0);
  });

  it("rejects creation with a CONFLICT when an order already exists for the accepted revision", async () => {
    (prisma.order.findFirst as unknown as MockFn).mockResolvedValue({
      id: ORDER_ID,
    });

    await expect(
      createOrderFromAcceptedRevision(userManager, { proposalId: PROPOSAL_ID }),
    ).rejects.toMatchObject({
      code: "CONFLICT",
      status: 409,
      message: "Заказ для этой принятой редакции уже создан",
    });

    expect(prisma.order.create).not.toHaveBeenCalled();
    expect(findUniqueCallsWithAcceptedRevision()).toHaveLength(0);
  });
});
