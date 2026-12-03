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
      findMany: vi.fn(),
      findUnique: vi.fn(),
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
      findMany: vi.fn(),
    },
    contact: {
      findFirst: vi.fn(),
      findMany: vi.fn(),
    },
    user: {
      findMany: vi.fn(),
    },
    activityLog: {
      create: vi.fn(),
      findMany: vi.fn(),
    },
    $queryRaw: vi.fn(),
    $transaction: vi.fn(),
  },
}));

import { prisma } from "@/lib/database/prisma";
import {
  createOrderFromAcceptedRevision,
  getOrder,
  listOrders,
  updateOrder,
  type OrderListQuery,
} from "@/services/order.service";

type MockFn = ReturnType<typeof vi.fn>;

function decimal(value: string | number) {
  return new Prisma.Decimal(value);
}

const WORKSPACE_A = "workspace-a";
const WORKSPACE_B = "workspace-b";
const USER_ADMIN_ID = "user-admin";
const USER_MANAGER_ID = "user-manager";
const USER_OPERATOR_ID = "user-operator";
const COMPANY_A = "company-a";
const CONTACT_A = "contact-a";
const COMPANY_B = "company-b";
const CONTACT_B = "contact-b";
const PROPOSAL_ID = "proposal-1";
const REVISION_ID = "revision-1";
const ORDER_ID = "order-1";
const NOW = new Date("2026-11-24T09:00:00.000Z");

const userAdmin: SessionUser = {
  id: USER_ADMIN_ID,
  name: "Admin A",
  email: "admin@example.test",
  role: "ADMIN",
  workspaceId: WORKSPACE_A,
  workspaceName: "Workspace A",
  workspaceDefaultCurrency: "RUB",
};

const userManager: SessionUser = {
  ...userAdmin,
  id: USER_MANAGER_ID,
  name: "Manager A",
  email: "manager@example.test",
  role: "MANAGER",
};

const userOperator: SessionUser = {
  ...userAdmin,
  id: USER_OPERATOR_ID,
  name: "Operator A",
  email: "operator@example.test",
  role: "OPERATOR",
};

function companyRow(overrides: Record<string, unknown> = {}) {
  return {
    id: COMPANY_A,
    workspaceId: WORKSPACE_A,
    name: "Acme",
    inn: "7701234567",
    ...overrides,
  };
}

function contactRow(overrides: Record<string, unknown> = {}) {
  return {
    id: CONTACT_A,
    workspaceId: WORKSPACE_A,
    companyId: COMPANY_A,
    name: "Иван Петров",
    email: "ivan@acme.test",
    phone: "+7 495 000-00-00",
    ...overrides,
  };
}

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
    createdById: USER_ADMIN_ID,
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
    createdById: USER_ADMIN_ID,
    updatedById: USER_ADMIN_ID,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

function actorRow(overrides: Record<string, unknown> = {}) {
  return {
    id: USER_ADMIN_ID,
    name: "Admin A",
    email: "admin@example.test",
    workspaceId: WORKSPACE_A,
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

function lastCallData(mock: MockFn): Record<string, unknown> {
  const call = mock.mock.calls.at(-1)?.[0] as { data?: Record<string, unknown> } | undefined;

  return call?.data ?? {};
}

function lastCallWhere(mock: MockFn): Record<string, unknown> {
  const call = mock.mock.calls.at(-1)?.[0] as { where?: Record<string, unknown> } | undefined;

  return call?.where ?? {};
}

function createdItems(data: Record<string, unknown>): Array<Record<string, unknown>> {
  const items = data.items as { create?: Array<Record<string, unknown>> } | undefined;

  return items?.create ?? [];
}

const baseListQuery: OrderListQuery = {
  page: 1,
  limit: 20,
  search: "",
  sort: "createdAt:desc",
};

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

  (prisma.company.findFirst as unknown as MockFn).mockImplementation(
    async ({ where }: { where: { id?: string; workspaceId?: string } }) =>
      where.workspaceId === WORKSPACE_A && where.id === COMPANY_A
        ? companyRow()
        : null,
  );
  (prisma.company.findMany as unknown as MockFn).mockResolvedValue([]);

  (prisma.contact.findFirst as unknown as MockFn).mockImplementation(
    async ({ where }: { where: { id?: string; workspaceId?: string } }) =>
      where.workspaceId === WORKSPACE_A && where.id === CONTACT_A
        ? contactRow()
        : null,
  );
  (prisma.contact.findMany as unknown as MockFn).mockResolvedValue([]);

  (prisma.proposal.findFirst as unknown as MockFn).mockResolvedValue(proposalRow());
  (prisma.proposal.findMany as unknown as MockFn).mockResolvedValue([]);

  (prisma.proposalRevision.findFirst as unknown as MockFn).mockResolvedValue(
    revisionRow(),
  );
  (prisma.proposalRevision.findMany as unknown as MockFn).mockResolvedValue([]);

  (prisma.proposalItem.findMany as unknown as MockFn).mockResolvedValue([
    proposalItemRow(),
  ]);
  (prisma.proposalAcceptance.findFirst as unknown as MockFn).mockResolvedValue(
    acceptanceRow(),
  );

  (prisma.order.findFirst as unknown as MockFn).mockResolvedValue(null);
  (prisma.order.findMany as unknown as MockFn).mockResolvedValue([]);
  (prisma.order.findUnique as unknown as MockFn).mockResolvedValue(null);
  (prisma.order.count as unknown as MockFn).mockResolvedValue(0);
  (prisma.order.create as unknown as MockFn).mockImplementation(
    async ({ data }: { data: Record<string, unknown> }) =>
      orderRow({ ...data, id: ORDER_ID }),
  );
  (prisma.order.update as unknown as MockFn).mockImplementation(
    async ({ data }: { data: Record<string, unknown> }) =>
      orderRow({ ...data, id: ORDER_ID }),
  );

  (prisma.orderItem.findMany as unknown as MockFn).mockResolvedValue([]);

  (prisma.user.findMany as unknown as MockFn).mockResolvedValue([]);
  (prisma.activityLog.create as unknown as MockFn).mockResolvedValue({});
  (prisma.activityLog.findMany as unknown as MockFn).mockResolvedValue([]);
});

describe("Order service: creation from an accepted revision", () => {
  it("copies the immutable accepted revision snapshot and totals exactly", async () => {
    const revision = revisionRow();
    (prisma.proposalRevision.findFirst as unknown as MockFn).mockResolvedValue(
      revision,
    );

    const result = await createOrderFromAcceptedRevision(userAdmin, {
      proposalId: PROPOSAL_ID,
    });

    const year = new Date().getFullYear();
    expect(result).toMatchObject({
      id: ORDER_ID,
      number: `ЗК-${year}-0001`,
      status: "NEW",
      paymentStatus: "UNPAID",
      currency: "RUB",
    });

    const data = lastCallData(prisma.order.create as unknown as MockFn);
    expect(data).toMatchObject({
      workspaceId: WORKSPACE_A,
      number: `ЗК-${year}-0001`,
      proposalId: PROPOSAL_ID,
      acceptedRevisionId: REVISION_ID,
      companyId: COMPANY_A,
      contactId: CONTACT_A,
      title: revision.title,
      description: revision.description,
      paymentTerms: revision.paymentTerms,
      notes: revision.notes,
      status: "NEW",
      paymentStatus: "UNPAID",
      currency: revision.currency,
      discountType: revision.discountType,
      taxMode: revision.taxMode,
      createdById: USER_ADMIN_ID,
      updatedById: USER_ADMIN_ID,
    });
    expect(data.clientSnapshot).toBe(revision.clientSnapshot);
    expect((data.discountValue as Prisma.Decimal).toString()).toBe("5");
    expect((data.taxRate as Prisma.Decimal).toString()).toBe("20");
    expect((data.subtotalAmount as Prisma.Decimal).toString()).toBe("1200");
    expect((data.discountAmount as Prisma.Decimal).toString()).toBe("60");
    expect((data.taxAmount as Prisma.Decimal).toString()).toBe("228");
    expect((data.totalAmount as Prisma.Decimal).toString()).toBe("1368");
    expect((data.paidAmount as Prisma.Decimal).toString()).toBe("0");
    expect((data.refundedAmount as Prisma.Decimal).toString()).toBe("0");
    expect((data.netPaidAmount as Prisma.Decimal).toString()).toBe("0");
    expect((data.outstandingAmount as Prisma.Decimal).toString()).toBe("1368");

    const items = createdItems(data);
    expect(items).toHaveLength(1);
    const item = items[0] as Record<string, unknown>;
    expect(item).toMatchObject({
      workspaceId: WORKSPACE_A,
      position: 1,
      name: "Лицензия",
      description: "Годовая лицензия",
      unit: "шт.",
    });
    expect((item.quantity as Prisma.Decimal).toString()).toBe("2");
    expect((item.unitPrice as Prisma.Decimal).toString()).toBe("600");
    expect((item.discountPercent as Prisma.Decimal).toString()).toBe("5");
    expect((item.lineSubtotal as Prisma.Decimal).toString()).toBe("1200");
    expect((item.lineDiscount as Prisma.Decimal).toString()).toBe("60");
    expect((item.lineTotal as Prisma.Decimal).toString()).toBe("1140");

    expect(prisma.activityLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        workspaceId: WORKSPACE_A,
        entityType: "order",
        entityId: ORDER_ID,
        action: "order.created_from_proposal",
        actorId: USER_ADMIN_ID,
        metadata: expect.objectContaining({
          proposalId: PROPOSAL_ID,
          revisionId: REVISION_ID,
          number: `ЗК-${year}-0001`,
        }),
      }),
    });
  });

  it("locks Proposal, then ProposalRevision, then Workspace before allocating a number", async () => {
    await createOrderFromAcceptedRevision(userManager, { proposalId: PROPOSAL_ID });

    const calls = (prisma.$queryRaw as unknown as MockFn).mock.calls;
    expect(calls[0]?.slice(1)).toEqual([PROPOSAL_ID, WORKSPACE_A]);
    expect(calls[1]?.slice(1)).toEqual([REVISION_ID, PROPOSAL_ID, WORKSPACE_A]);
    expect(calls[2]?.slice(1)).toEqual([WORKSPACE_A]);
  });

  it("resolves the current revision when revisionId is omitted", async () => {
    await createOrderFromAcceptedRevision(userAdmin, { proposalId: PROPOSAL_ID });

    expect(lastCallWhere(prisma.proposalRevision.findFirst as unknown as MockFn)).toMatchObject({
      id: REVISION_ID,
      proposalId: PROPOSAL_ID,
      workspaceId: WORKSPACE_A,
    });
  });

  it("rejects conversion from a revision that is not ACCEPTED", async () => {
    (prisma.proposalRevision.findFirst as unknown as MockFn).mockResolvedValue(
      revisionRow({ status: "ISSUED" }),
    );

    await expect(
      createOrderFromAcceptedRevision(userAdmin, { proposalId: PROPOSAL_ID }),
    ).rejects.toMatchObject({
      code: "CONFLICT",
      status: 409,
      message: "Заказ можно создать только из принятой редакции предложения",
    });

    expect(prisma.order.create).not.toHaveBeenCalled();
  });

  it("rejects conversion when the acceptance is missing", async () => {
    (prisma.proposalAcceptance.findFirst as unknown as MockFn).mockResolvedValue(
      null,
    );

    await expect(
      createOrderFromAcceptedRevision(userAdmin, { proposalId: PROPOSAL_ID }),
    ).rejects.toMatchObject({ code: "CONFLICT", status: 409 });

    expect(prisma.order.create).not.toHaveBeenCalled();
  });

  it("rejects an acceptance row from another Workspace", async () => {
    (prisma.proposalAcceptance.findFirst as unknown as MockFn).mockResolvedValue(
      acceptanceRow({ workspaceId: WORKSPACE_B }),
    );

    await expect(
      createOrderFromAcceptedRevision(userAdmin, { proposalId: PROPOSAL_ID }),
    ).rejects.toMatchObject({ code: "CONFLICT", status: 409 });

    expect(prisma.order.create).not.toHaveBeenCalled();
  });

  it("rejects a second order for the same accepted revision", async () => {
    (prisma.order.findFirst as unknown as MockFn).mockResolvedValue({
      id: "existing-order",
    });

    await expect(
      createOrderFromAcceptedRevision(userAdmin, { proposalId: PROPOSAL_ID }),
    ).rejects.toMatchObject({
      code: "CONFLICT",
      status: 409,
      message: "Заказ для этой принятой редакции уже создан",
    });

    expect(prisma.order.create).not.toHaveBeenCalled();
  });

  it("translates a unique-constraint race into a safe 409", async () => {
    (prisma.order.create as unknown as MockFn).mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError("Unique constraint failed", {
        code: "P2002",
        clientVersion: "6.19.3",
      }),
    );

    await expect(
      createOrderFromAcceptedRevision(userAdmin, { proposalId: PROPOSAL_ID }),
    ).rejects.toMatchObject({
      code: "CONFLICT",
      status: 409,
      message: "Заказ для этой принятой редакции уже создан",
    });
  });

  it("rejects a snapshot company from another Workspace", async () => {
    (prisma.proposalRevision.findFirst as unknown as MockFn).mockResolvedValue(
      revisionRow({
        clientSnapshot: {
          type: "B2B",
          company: { id: "company-b", name: "Foreign" },
          contact: null,
        },
      }),
    );
    (prisma.company.findFirst as unknown as MockFn).mockResolvedValue(null);

    await expect(
      createOrderFromAcceptedRevision(userAdmin, { proposalId: PROPOSAL_ID }),
    ).rejects.toMatchObject({ code: "CONFLICT", status: 409 });

    expect(prisma.order.create).not.toHaveBeenCalled();
  });

  it("rejects a snapshot contact that cannot be resolved inside the Workspace", async () => {
    (prisma.proposalRevision.findFirst as unknown as MockFn).mockResolvedValue(
      revisionRow({
        clientSnapshot: {
          type: "B2C",
          company: null,
          contact: { id: "contact-b", name: "Foreign" },
        },
      }),
    );
    (prisma.proposal.findFirst as unknown as MockFn).mockResolvedValue(
      proposalRow({ contactId: null }),
    );
    (prisma.contact.findFirst as unknown as MockFn).mockResolvedValue(null);

    await expect(
      createOrderFromAcceptedRevision(userAdmin, { proposalId: PROPOSAL_ID }),
    ).rejects.toMatchObject({
      code: "CONFLICT",
      status: 409,
      message:
        "Контакт из принятой редакции недоступен в текущем рабочем пространстве",
    });

    expect(prisma.order.create).not.toHaveBeenCalled();
  });

  it("creates the order from the snapshot client even when proposal links moved", async () => {
    const revision = revisionRow();
    (prisma.proposalRevision.findFirst as unknown as MockFn).mockResolvedValue(
      revision,
    );
    (prisma.proposal.findFirst as unknown as MockFn).mockResolvedValue(
      proposalRow({ companyId: COMPANY_B, contactId: CONTACT_B }),
    );
    (prisma.company.findFirst as unknown as MockFn).mockImplementation(
      async ({ where }: { where: { id?: string; workspaceId?: string } }) => {
        if (where.workspaceId !== WORKSPACE_A) {
          return null;
        }

        if (where.id === COMPANY_A) {
          return companyRow();
        }

        if (where.id === COMPANY_B) {
          return companyRow({ id: COMPANY_B, name: "Beta" });
        }

        return null;
      },
    );
    (prisma.contact.findFirst as unknown as MockFn).mockImplementation(
      async ({ where }: { where: { id?: string; workspaceId?: string } }) => {
        if (where.workspaceId !== WORKSPACE_A) {
          return null;
        }

        if (where.id === CONTACT_A) {
          return contactRow();
        }

        if (where.id === CONTACT_B) {
          return contactRow({
            id: CONTACT_B,
            companyId: COMPANY_B,
            name: "Пётр Сидоров",
          });
        }

        return null;
      },
    );

    await createOrderFromAcceptedRevision(userAdmin, {
      proposalId: PROPOSAL_ID,
    });

    expect(lastCallWhere(prisma.company.findFirst as unknown as MockFn)).toEqual({
      id: COMPANY_A,
      workspaceId: WORKSPACE_A,
    });
    expect(lastCallWhere(prisma.contact.findFirst as unknown as MockFn)).toEqual({
      id: CONTACT_A,
      workspaceId: WORKSPACE_A,
    });

    const data = lastCallData(prisma.order.create as unknown as MockFn);
    expect(data).toMatchObject({
      companyId: COMPANY_A,
      contactId: CONTACT_A,
      acceptedRevisionId: REVISION_ID,
    });
    expect(data.clientSnapshot).toBe(revision.clientSnapshot);
  });

  it("rejects a snapshot company that resolves only in another Workspace", async () => {
    (prisma.proposalRevision.findFirst as unknown as MockFn).mockResolvedValue(
      revisionRow({
        clientSnapshot: {
          type: "B2B",
          company: { id: COMPANY_B, name: "Foreign" },
          contact: null,
        },
      }),
    );
    (prisma.company.findFirst as unknown as MockFn).mockResolvedValue(
      companyRow({ id: COMPANY_B, workspaceId: WORKSPACE_B, name: "Foreign" }),
    );

    await expect(
      createOrderFromAcceptedRevision(userAdmin, { proposalId: PROPOSAL_ID }),
    ).rejects.toMatchObject({
      code: "CONFLICT",
      status: 409,
      message:
        "Клиент из принятой редакции недоступен в текущем рабочем пространстве",
    });

    expect(prisma.order.create).not.toHaveBeenCalled();
  });

  it("rejects a proposal that is not visible in the Workspace", async () => {
    (prisma.proposal.findFirst as unknown as MockFn).mockResolvedValue(null);

    await expect(
      createOrderFromAcceptedRevision(userAdmin, { proposalId: PROPOSAL_ID }),
    ).rejects.toMatchObject({ code: "NOT_FOUND", status: 404 });

    expect(prisma.order.create).not.toHaveBeenCalled();
  });

  it("denies OPERATOR before any database query", async () => {
    await expect(
      listOrders(userOperator, baseListQuery),
    ).rejects.toMatchObject({ code: "FORBIDDEN", status: 403 });
    await expect(getOrder(userOperator, ORDER_ID)).rejects.toMatchObject({
      code: "FORBIDDEN",
      status: 403,
    });
    await expect(
      createOrderFromAcceptedRevision(userOperator, { proposalId: PROPOSAL_ID }),
    ).rejects.toMatchObject({ code: "FORBIDDEN", status: 403 });
    await expect(
      updateOrder(userOperator, ORDER_ID, { status: "IN_PROGRESS" }),
    ).rejects.toMatchObject({ code: "FORBIDDEN", status: 403 });

    expect(prisma.order.findMany).not.toHaveBeenCalled();
    expect(prisma.order.findFirst).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
  });
});

describe("Order service: scoped reads", () => {
  it("list queries are Workspace-scoped and drop foreign relation IDs", async () => {
    (prisma.order.findMany as unknown as MockFn).mockResolvedValue([
      orderRow({
        companyId: "company-b",
        contactId: "contact-b",
        proposalId: "proposal-b",
        clientSnapshot: {
          type: "B2B",
          company: { id: "company-b", name: "Foreign" },
          contact: null,
        },
      }),
    ]);
    (prisma.company.findMany as unknown as MockFn).mockResolvedValue([]);
    (prisma.contact.findMany as unknown as MockFn).mockResolvedValue([]);
    (prisma.proposal.findMany as unknown as MockFn).mockResolvedValue([]);
    (prisma.order.count as unknown as MockFn).mockResolvedValue(1);

    const result = await listOrders(userAdmin, {
      ...baseListQuery,
      search: "ЗК",
    });

    expect(lastCallWhere(prisma.order.findMany as unknown as MockFn)).toMatchObject({
      workspaceId: WORKSPACE_A,
    });
    expect(
      lastCallWhere(prisma.company.findMany as unknown as MockFn),
    ).toMatchObject({ workspaceId: WORKSPACE_A });
    expect(
      lastCallWhere(prisma.proposal.findMany as unknown as MockFn),
    ).toMatchObject({ workspaceId: WORKSPACE_A });

    expect(result.items).toHaveLength(1);
    const item = result.items[0] as (typeof result.items)[number];
    expect(item.companyId).toBeNull();
    expect(item.contactId).toBeNull();
    expect(item.proposal).toBeNull();
    expect(item.clientSnapshot.company).toMatchObject({ name: "Foreign" });
    expect(JSON.stringify(item)).not.toContain("company-b");
    expect(JSON.stringify(item)).not.toContain("contact-b");
  });

  it("returns null for an order from another Workspace without revealing it", async () => {
    (prisma.order.findFirst as unknown as MockFn).mockResolvedValue(null);

    await expect(getOrder(userAdmin, ORDER_ID)).resolves.toBeNull();
    expect(lastCallWhere(prisma.order.findFirst as unknown as MockFn)).toEqual({
      id: ORDER_ID,
      workspaceId: WORKSPACE_A,
    });
  });

  it("composes detail relations only when every link matches the Workspace and proposal", async () => {
    (prisma.order.findFirst as unknown as MockFn).mockResolvedValue(orderRow());
    (prisma.proposal.findFirst as unknown as MockFn).mockResolvedValue(
      proposalRow(),
    );
    (prisma.proposalRevision.findFirst as unknown as MockFn).mockResolvedValue(
      revisionRow(),
    );
    (prisma.proposalAcceptance.findFirst as unknown as MockFn).mockResolvedValue(
      acceptanceRow(),
    );
    (prisma.company.findFirst as unknown as MockFn).mockResolvedValue(companyRow());
    (prisma.contact.findFirst as unknown as MockFn).mockResolvedValue(contactRow());
    (prisma.orderItem.findMany as unknown as MockFn).mockResolvedValue([
      {
        id: "order-item-1",
        workspaceId: WORKSPACE_A,
        orderId: ORDER_ID,
        position: 1,
        name: "Лицензия",
        description: null,
        unit: "шт.",
        quantity: decimal("2"),
        unitPrice: decimal("600"),
        discountPercent: decimal("0"),
        lineSubtotal: decimal("1200"),
        lineDiscount: decimal("0"),
        lineTotal: decimal("1200"),
      },
    ]);
    (prisma.activityLog.findMany as unknown as MockFn).mockResolvedValue([]);
    (prisma.user.findMany as unknown as MockFn).mockResolvedValue([actorRow()]);

    const detail = await getOrder(userAdmin, ORDER_ID);

    expect(detail).not.toBeNull();
    expect(detail?.proposal).toMatchObject({
      id: PROPOSAL_ID,
      number: "КП-2026-0001",
    });
    expect(detail?.revision).toMatchObject({
      id: REVISION_ID,
      revisionNumber: 2,
    });
    expect(detail?.acceptance).toMatchObject({ id: "acceptance-1" });
    expect(detail?.items).toHaveLength(1);
    expect(detail?.clientSnapshot.company).toMatchObject({ name: "Acme" });
    expect(detail?.clientSnapshot.company).not.toHaveProperty("id");
  });

  it("suppresses a foreign proposal link on a legacy bad order", async () => {
    (prisma.order.findFirst as unknown as MockFn).mockResolvedValue(orderRow());
    (prisma.proposal.findFirst as unknown as MockFn).mockResolvedValue(
      proposalRow({ workspaceId: WORKSPACE_B }),
    );
    (prisma.proposalRevision.findFirst as unknown as MockFn).mockResolvedValue(
      revisionRow({ workspaceId: WORKSPACE_B }),
    );
    (prisma.proposalAcceptance.findFirst as unknown as MockFn).mockResolvedValue(
      null,
    );
    (prisma.company.findFirst as unknown as MockFn).mockResolvedValue(null);
    (prisma.contact.findFirst as unknown as MockFn).mockResolvedValue(null);
    (prisma.orderItem.findMany as unknown as MockFn).mockResolvedValue([]);
    (prisma.activityLog.findMany as unknown as MockFn).mockResolvedValue([]);

    const detail = await getOrder(userAdmin, ORDER_ID);

    expect(detail?.proposal).toBeNull();
    expect(detail?.revision).toBeNull();
    expect(detail?.acceptance).toBeNull();
    expect(detail?.companyId).toBeNull();
    expect(detail?.contactId).toBeNull();
  });
});

describe("Order service: status and dueDate transitions", () => {
  const transitionCases: Array<[string, string, boolean]> = [
    ["NEW", "IN_PROGRESS", true],
    ["NEW", "CANCELLED", true],
    ["IN_PROGRESS", "COMPLETED", true],
    ["IN_PROGRESS", "CANCELLED", true],
    ["NEW", "COMPLETED", false],
    ["NEW", "NEW", false],
    ["COMPLETED", "IN_PROGRESS", false],
    ["COMPLETED", "CANCELLED", false],
    ["CANCELLED", "IN_PROGRESS", false],
    ["CANCELLED", "COMPLETED", false],
  ];

  it.each(transitionCases)(
    "moves %s → %s only when forward-only (allowed=%s)",
    async (from, to, allowed) => {
      (prisma.order.findFirst as unknown as MockFn).mockResolvedValue(
        orderRow({ status: from, completedAt: null }),
      );

      const promise = updateOrder(userAdmin, ORDER_ID, {
        status: to as "IN_PROGRESS",
      });

      if (!allowed) {
        await expect(promise).rejects.toMatchObject({
          code: "CONFLICT",
          status: 409,
        });
        expect(prisma.order.update).not.toHaveBeenCalled();
        return;
      }

      const result = await promise;
      expect(result.status).toBe(to);

      const data = lastCallData(prisma.order.update as unknown as MockFn);
      expect(data.status).toBe(to);
      expect(data.updatedById).toBe(USER_ADMIN_ID);

      if (to === "COMPLETED") {
        expect(data.completedAt).toBeInstanceOf(Date);
      } else {
        expect(data.completedAt).toBeUndefined();
      }

      expect(prisma.activityLog.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          action: "order.status_changed",
          metadata: expect.objectContaining({
            fromStatus: from,
            toStatus: to,
          }),
        }),
      });
    },
  );

  it("updates dueDate without touching status or commercial totals", async () => {
    (prisma.order.findFirst as unknown as MockFn).mockResolvedValue(
      orderRow({ status: "IN_PROGRESS", dueDate: null }),
    );
    const dueDate = new Date("2026-12-15T00:00:00.000Z");

    const result = await updateOrder(userManager, ORDER_ID, { dueDate });

    expect(result.dueDate).toEqual(dueDate);

    const data = lastCallData(prisma.order.update as unknown as MockFn);
    expect(data.dueDate).toEqual(dueDate);
    expect(data.status).toBeUndefined();
    expect(data.totalAmount).toBeUndefined();
    expect(data.paidAmount).toBeUndefined();
    expect(data.outstandingAmount).toBeUndefined();
    expect(data.updatedById).toBe(USER_MANAGER_ID);

    expect(prisma.activityLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: "order.due_date_changed",
        metadata: expect.objectContaining({
          previousDueDate: null,
          dueDate: dueDate.toISOString(),
        }),
      }),
    });
  });

  it("clears dueDate and records the audit entry", async () => {
    (prisma.order.findFirst as unknown as MockFn).mockResolvedValue(
      orderRow({ dueDate: new Date("2026-12-15T00:00:00.000Z") }),
    );

    await updateOrder(userAdmin, ORDER_ID, { dueDate: null });

    const data = lastCallData(prisma.order.update as unknown as MockFn);
    expect(data.dueDate).toBeNull();

    expect(prisma.activityLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: "order.due_date_changed",
        metadata: expect.objectContaining({
          previousDueDate: "2026-12-15T00:00:00.000Z",
          dueDate: null,
        }),
      }),
    });
  });

  it("does not write an audit entry when dueDate is unchanged", async () => {
    const dueDate = new Date("2026-12-15T00:00:00.000Z");
    (prisma.order.findFirst as unknown as MockFn).mockResolvedValue(
      orderRow({ dueDate }),
    );

    await updateOrder(userAdmin, ORDER_ID, { dueDate });

    expect(prisma.order.update).not.toHaveBeenCalled();
    expect(prisma.activityLog.create).not.toHaveBeenCalled();
  });

  it("rejects a status update for an order outside the Workspace", async () => {
    (prisma.order.findFirst as unknown as MockFn).mockResolvedValue(null);

    await expect(
      updateOrder(userAdmin, ORDER_ID, { status: "IN_PROGRESS" }),
    ).rejects.toMatchObject({ code: "NOT_FOUND", status: 404 });

    expect(prisma.order.update).not.toHaveBeenCalled();
  });

  it("requires at least one mutable field", async () => {
    await expect(
      updateOrder(userAdmin, ORDER_ID, {}),
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR", status: 400 });

    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
});
