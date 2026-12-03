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
    proposal: {
      findFirst: vi.fn(),
      findMany: vi.fn(),
      findUnique: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      count: vi.fn(),
    },
    proposalRevision: {
      findFirst: vi.fn(),
      findMany: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      aggregate: vi.fn(),
    },
    proposalItem: {
      deleteMany: vi.fn(),
      createMany: vi.fn(),
    },
    proposalAcceptance: {
      create: vi.fn(),
      findFirst: vi.fn(),
      findMany: vi.fn(),
    },
    order: {
      findFirst: vi.fn(),
      findMany: vi.fn(),
    },
    user: {
      findMany: vi.fn(),
    },
    company: {
      findFirst: vi.fn(),
      findMany: vi.fn(),
    },
    contact: {
      findFirst: vi.fn(),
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
  acceptProposalRevision,
  createNewProposalRevision,
  createProposal,
  declineProposalRevision,
  expireProposalRevision,
  getProposal,
  issueProposalRevision,
  listProposalClientOptions,
  listProposals,
  updateDraftRevision,
  type ProposalUpdateInput,
} from "@/services/proposal.service";

type MockFn = ReturnType<typeof vi.fn>;

type PrismaMock = {
  proposal: {
    findFirst: MockFn;
    findMany: MockFn;
    findUnique: MockFn;
    create: MockFn;
    update: MockFn;
    count: MockFn;
  };
  proposalRevision: {
    findFirst: MockFn;
    findMany: MockFn;
    create: MockFn;
    update: MockFn;
    aggregate: MockFn;
  };
  proposalItem: {
    deleteMany: MockFn;
    createMany: MockFn;
  };
  proposalAcceptance: {
    create: MockFn;
    findFirst: MockFn;
    findMany: MockFn;
  };
  order: {
    findFirst: MockFn;
    findMany: MockFn;
  };
  user: {
    findMany: MockFn;
  };
  company: {
    findFirst: MockFn;
    findMany: MockFn;
  };
  contact: {
    findFirst: MockFn;
    findMany: MockFn;
  };
  activityLog: {
    create: MockFn;
    findMany: MockFn;
  };
  $queryRaw: MockFn;
  $transaction: MockFn;
};

const prismaMock = prisma as unknown as PrismaMock;

const WORKSPACE_A = "workspace-a";
const WORKSPACE_B = "workspace-b";
const USER_ADMIN_ID = "user-admin";
const COMPANY_A = "company-a";
const CONTACT_A = "contact-a";
const COMPANY_B = "company-b";
const CONTACT_B = "contact-b";
const PROPOSAL_ID = "proposal-1";
const REVISION_ID = "revision-1";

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
  id: "user-manager",
  name: "Manager A",
  email: "manager@example.test",
  role: "MANAGER",
};

const userOperator: SessionUser = {
  ...userAdmin,
  id: "user-operator",
  name: "Operator A",
  email: "operator@example.test",
  role: "OPERATOR",
};

function companyRow(id: string, workspaceId = WORKSPACE_A, overrides: Record<string, unknown> = {}) {
  return {
    id,
    workspaceId,
    name: "Acme",
    legalName: "ООО Acme",
    inn: "7701234567",
    kpp: "770101001",
    ogrn: "1027700123456",
    email: "info@acme.test",
    phone: "+7 495 000-00-00",
    legalAddress: "Москва",
    actualAddress: "Москва",
    bankName: "Банк",
    bik: "044525225",
    checkingAccount: "40702810000000000001",
    correspondentAccount: "30101810400000000225",
    ...overrides,
  };
}

function contactRow(id: string, workspaceId = WORKSPACE_A, overrides: Record<string, unknown> = {}) {
  return {
    id,
    workspaceId,
    name: "Иван Петров",
    position: "Директор",
    inn: null,
    address: "Москва",
    email: "ivan@acme.test",
    phone: "+7 916 000-00-00",
    ...overrides,
  };
}

function decimal(value: string | number): Prisma.Decimal {
  return new Prisma.Decimal(value);
}

function proposalRow(overrides: Record<string, unknown> = {}) {
  return {
    id: PROPOSAL_ID,
    workspaceId: WORKSPACE_A,
    number: "КП-2026-0001",
    title: "Внедрение CRM",
    description: null,
    status: "DRAFT",
    currency: "RUB",
    companyId: COMPANY_A,
    contactId: CONTACT_A,
    currentRevisionId: REVISION_ID,
    declineReason: null,
    createdById: USER_ADMIN_ID,
    updatedById: USER_ADMIN_ID,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

function itemRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "item-1",
    revisionId: REVISION_ID,
    position: 1,
    name: "Настройка CRM",
    description: null,
    unit: "шт.",
    quantity: decimal(1),
    unitPrice: decimal(1000),
    discountPercent: decimal(0),
    lineSubtotal: decimal(1000),
    lineDiscount: decimal(0),
    lineTotal: decimal(1000),
    ...overrides,
  };
}

function revisionRow(overrides: Record<string, unknown> = {}) {
  return {
    id: REVISION_ID,
    workspaceId: WORKSPACE_A,
    proposalId: PROPOSAL_ID,
    revisionNumber: 1,
    status: "DRAFT",
    issueDate: NOW,
    validUntil: null,
    currency: "RUB",
    clientSnapshot: { type: "B2B", company: { id: COMPANY_A, name: "Acme" }, contact: null },
    title: "Внедрение CRM",
    description: null,
    paymentTerms: null,
    notes: null,
    discountType: "NONE",
    discountValue: decimal(0),
    taxMode: "NONE",
    taxRate: decimal(0),
    subtotalAmount: decimal(1000),
    discountAmount: decimal(0),
    taxAmount: decimal(0),
    totalAmount: decimal(1000),
    issuedAt: null,
    createdById: USER_ADMIN_ID,
    createdAt: NOW,
    updatedAt: NOW,
    items: [itemRow()],
    acceptance: null,
    ...overrides,
  };
}

function revisionSummaryRow(overrides: Record<string, unknown> = {}) {
  return {
    id: REVISION_ID,
    proposalId: PROPOSAL_ID,
    workspaceId: WORKSPACE_A,
    revisionNumber: 1,
    status: "ISSUED",
    totalAmount: decimal(1000),
    currency: "RUB",
    validUntil: null,
    issuedAt: NOW,
    acceptance: null,
    order: null,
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
    comment: null,
    confirmationUrl: null,
    acceptedById: USER_ADMIN_ID,
    createdAt: NOW,
    ...overrides,
  };
}

function orderRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "order-1",
    number: "ЗК-2026-0001",
    status: "NEW",
    paymentStatus: "UNPAID",
    totalAmount: decimal(1000),
    paidAmount: decimal(0),
    outstandingAmount: decimal(1000),
    currency: "RUB",
    workspaceId: WORKSPACE_A,
    proposalId: PROPOSAL_ID,
    acceptedRevisionId: REVISION_ID,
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

const validCreateInput = {
  number: "КП-2026-0001",
  title: "Внедрение CRM",
  companyId: COMPANY_A,
  currency: "RUB" as const,
  discountType: "PERCENT" as const,
  discountValue: 5,
  taxMode: "EXCLUDED" as const,
  taxRate: 20,
  items: [
    {
      name: "Настройка CRM",
      unit: "шт.",
      quantity: "2",
      unitPrice: "1000.50",
      discountPercent: "10",
    },
  ],
};

const validUpdateInput: ProposalUpdateInput = {
  title: "Внедрение CRM и обучение",
  companyId: COMPANY_A,
  currency: "RUB",
  expectedUpdatedAt: NOW,
  items: [
    {
      name: "Настройка CRM",
      unit: "шт.",
      quantity: "1",
      unitPrice: "1000",
      discountPercent: "0",
    },
  ],
};

beforeEach(() => {
  vi.clearAllMocks();

  prismaMock.$transaction.mockImplementation(async (arg: unknown) => {
    if (typeof arg === "function") {
      return (arg as (tx: PrismaMock) => Promise<unknown>)(prismaMock);
    }

    if (Array.isArray(arg)) {
      return Promise.all(arg);
    }

    return arg;
  });

  prismaMock.company.findFirst.mockImplementation(
    async ({ where }: { where: { id?: string; workspaceId?: string } }) =>
      where.workspaceId === WORKSPACE_A && where.id === COMPANY_A
        ? companyRow(COMPANY_A)
        : null,
  );
  prismaMock.company.findMany.mockResolvedValue([]);

  prismaMock.contact.findFirst.mockImplementation(
    async ({ where }: { where: { id?: string; workspaceId?: string } }) =>
      where.workspaceId === WORKSPACE_A && where.id === CONTACT_A
        ? contactRow(CONTACT_A, WORKSPACE_A, { companyId: COMPANY_A })
        : null,
  );
  prismaMock.contact.findMany.mockResolvedValue([]);

  prismaMock.proposal.findFirst.mockResolvedValue(null);
  prismaMock.proposal.findMany.mockResolvedValue([]);
  prismaMock.proposal.findUnique.mockResolvedValue(null);
  prismaMock.proposal.count.mockResolvedValue(0);
  prismaMock.proposal.create.mockImplementation(
    async ({ data }: { data: Record<string, unknown> }) => proposalRow(data),
  );
  prismaMock.proposal.update.mockImplementation(
    async ({ data }: { data: Record<string, unknown> }) => proposalRow(data),
  );

  prismaMock.proposalRevision.findFirst.mockResolvedValue(null);
  prismaMock.proposalRevision.findMany.mockResolvedValue([]);
  prismaMock.proposalRevision.create.mockImplementation(
    async ({ data }: { data: Record<string, unknown> }) => revisionRow(data),
  );
  prismaMock.proposalRevision.update.mockImplementation(
    async ({ data }: { data: Record<string, unknown> }) => revisionRow(data),
  );
  prismaMock.proposalRevision.aggregate.mockResolvedValue({
    _max: { revisionNumber: 1 },
  });

  prismaMock.proposalItem.deleteMany.mockResolvedValue({ count: 1 });
  prismaMock.proposalItem.createMany.mockResolvedValue({ count: 1 });

  prismaMock.proposalAcceptance.create.mockImplementation(
    async ({ data }: { data: Record<string, unknown> }) => ({
      id: "acceptance-1",
      createdAt: NOW,
      ...data,
    }),
  );
  prismaMock.proposalAcceptance.findMany.mockResolvedValue([]);
  prismaMock.proposalAcceptance.findFirst.mockResolvedValue(null);

  prismaMock.order.findMany.mockResolvedValue([]);
  prismaMock.order.findFirst.mockResolvedValue(null);
  prismaMock.user.findMany.mockResolvedValue([]);

  prismaMock.activityLog.create.mockResolvedValue({});
  prismaMock.activityLog.findMany.mockResolvedValue([]);
  prismaMock.$queryRaw.mockResolvedValue([{ id: REVISION_ID }]);
});

describe("Proposal service: creation and Workspace isolation", () => {
  it("creates a proposal with exact totals and an immutable client snapshot", async () => {
    const result = await createProposal(userAdmin, validCreateInput);

    expect(result.id).toBe(PROPOSAL_ID);

    const proposalData = lastCallData(prismaMock.proposal.create);
    expect(proposalData).toMatchObject({
      workspaceId: WORKSPACE_A,
      number: "КП-2026-0001",
      title: "Внедрение CRM",
      status: "DRAFT",
      currency: "RUB",
      companyId: COMPANY_A,
      createdById: USER_ADMIN_ID,
    });

    const revisionData = lastCallData(prismaMock.proposalRevision.create);
    expect(revisionData).toMatchObject({
      workspaceId: WORKSPACE_A,
      revisionNumber: 1,
      status: "DRAFT",
      currency: "RUB",
      createdById: USER_ADMIN_ID,
    });

    const snapshot = revisionData.clientSnapshot as {
      type?: string;
      company?: { id?: string } | null;
      contact?: unknown;
    };
    expect(snapshot.type).toBe("B2B");
    expect(snapshot.company?.id).toBe(COMPANY_A);
    expect(snapshot.contact).toBeNull();

    const items = createdItems(revisionData);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ position: 1, name: "Настройка CRM", unit: "шт." });
    expect((items[0]?.lineSubtotal as Prisma.Decimal).toFixed(2)).toBe("2001.00");
    expect((items[0]?.lineDiscount as Prisma.Decimal).toFixed(2)).toBe("200.10");
    expect((items[0]?.lineTotal as Prisma.Decimal).toFixed(2)).toBe("1800.90");

    expect((revisionData.subtotalAmount as Prisma.Decimal).toFixed(2)).toBe("1800.90");
    expect((revisionData.discountAmount as Prisma.Decimal).toFixed(2)).toBe("90.05");
    expect((revisionData.taxAmount as Prisma.Decimal).toFixed(2)).toBe("342.17");
    expect((revisionData.totalAmount as Prisma.Decimal).toFixed(2)).toBe("2053.02");

    expect(prismaMock.proposal.update).toHaveBeenCalledWith({
      where: { id: PROPOSAL_ID },
      data: { currentRevisionId: REVISION_ID },
    });

    expect(prismaMock.activityLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        workspaceId: WORKSPACE_A,
        entityType: "proposal",
        entityId: PROPOSAL_ID,
        action: "proposal.created",
        actorId: USER_ADMIN_ID,
        metadata: expect.objectContaining({
          number: "КП-2026-0001",
          revisionNumber: 1,
          totalAmount: "2053.02",
          currency: "RUB",
        }),
      }),
    });
  });

  it("rejects a company from another Workspace with NOT_FOUND", async () => {
    await expect(
      createProposal(userAdmin, { ...validCreateInput, companyId: COMPANY_B }),
    ).rejects.toMatchObject({
      code: "NOT_FOUND",
      status: 404,
      message: "Организация не найдена",
    });

    expect(prismaMock.proposal.create).not.toHaveBeenCalled();
  });

  it("rejects a contact from another Workspace with NOT_FOUND", async () => {
    await expect(
      createProposal(userAdmin, {
        ...validCreateInput,
        companyId: null,
        contactId: CONTACT_B,
      }),
    ).rejects.toMatchObject({
      code: "NOT_FOUND",
      status: 404,
      message: "Контакт не найден",
    });

    expect(prismaMock.proposal.create).not.toHaveBeenCalled();
  });

  it("rejects a missing contact with NOT_FOUND", async () => {
    await expect(
      createProposal(userAdmin, {
        ...validCreateInput,
        companyId: null,
        contactId: "contact-missing",
      }),
    ).rejects.toMatchObject({
      code: "NOT_FOUND",
      status: 404,
      message: "Контакт не найден",
    });

    expect(lastCallWhere(prismaMock.contact.findFirst)).toMatchObject({
      id: "contact-missing",
      workspaceId: WORKSPACE_A,
    });
    expect(prismaMock.proposal.create).not.toHaveBeenCalled();
  });

  it("rejects a malformed contact ID with NOT_FOUND and keeps it workspace-scoped", async () => {
    await expect(
      createProposal(userAdmin, {
        ...validCreateInput,
        companyId: null,
        contactId: "not-a-uuid",
      }),
    ).rejects.toMatchObject({ code: "NOT_FOUND", status: 404 });

    expect(lastCallWhere(prismaMock.contact.findFirst)).toMatchObject({
      id: "not-a-uuid",
      workspaceId: WORKSPACE_A,
    });
    expect(prismaMock.proposal.create).not.toHaveBeenCalled();
  });

  it("rejects an over-long contact ID as VALIDATION_ERROR before querying", async () => {
    await expect(
      createProposal(userAdmin, {
        ...validCreateInput,
        companyId: null,
        contactId: "x".repeat(65),
      }),
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR", status: 400 });

    expect(prismaMock.contact.findFirst).not.toHaveBeenCalled();
    expect(prismaMock.proposal.create).not.toHaveBeenCalled();
  });

  it("does not mask an unexpected contact lookup failure as NOT_FOUND", async () => {
    prismaMock.contact.findFirst.mockRejectedValueOnce(new Error("database offline"));

    await expect(
      createProposal(userAdmin, {
        ...validCreateInput,
        companyId: null,
        contactId: CONTACT_A,
      }),
    ).rejects.toThrow("database offline");

    expect(prismaMock.proposal.create).not.toHaveBeenCalled();
  });

  it("accepts a contact that belongs to the selected company", async () => {
    prismaMock.contact.findFirst.mockResolvedValueOnce(
      contactRow(CONTACT_A, WORKSPACE_A, { companyId: COMPANY_A }),
    );

    await createProposal(userAdmin, {
      ...validCreateInput,
      companyId: COMPANY_A,
      contactId: CONTACT_A,
    });

    expect(prismaMock.proposal.create).toHaveBeenCalled();
  });

  it("rejects a contact linked to a different company before writing", async () => {
    prismaMock.contact.findFirst.mockResolvedValueOnce(
      contactRow(CONTACT_A, WORKSPACE_A, { companyId: COMPANY_B }),
    );

    await expect(
      createProposal(userAdmin, {
        ...validCreateInput,
        companyId: COMPANY_A,
        contactId: CONTACT_A,
      }),
    ).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
      status: 400,
      message: "Контакт не относится к выбранной организации",
    });

    expect(prismaMock.proposal.create).not.toHaveBeenCalled();
  });

  it("rejects an unlinked contact when a company is selected", async () => {
    prismaMock.contact.findFirst.mockResolvedValueOnce(
      contactRow(CONTACT_A, WORKSPACE_A, { companyId: null }),
    );

    await expect(
      createProposal(userAdmin, {
        ...validCreateInput,
        companyId: COMPANY_A,
        contactId: CONTACT_A,
      }),
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR", status: 400 });

    expect(prismaMock.proposal.create).not.toHaveBeenCalled();
  });

  it("keeps contact-only B2C proposals valid", async () => {
    await createProposal(userAdmin, {
      ...validCreateInput,
      companyId: null,
      contactId: CONTACT_A,
    });

    expect(prismaMock.proposal.create).toHaveBeenCalled();
  });

  it("requires at least one client reference", async () => {
    await expect(
      createProposal(userAdmin, {
        ...validCreateInput,
        companyId: null,
        contactId: null,
      }),
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR", status: 400 });

    expect(prismaMock.proposal.create).not.toHaveBeenCalled();
  });
});

describe("Proposal service: immutable revisions", () => {
  it("rejects editing an issued revision with CONFLICT", async () => {
    prismaMock.proposal.findFirst.mockResolvedValue(proposalRow());
    prismaMock.proposalRevision.findFirst.mockResolvedValue(
      revisionRow({ status: "ISSUED" }),
    );

    await expect(
      updateDraftRevision(userAdmin, PROPOSAL_ID, validUpdateInput),
    ).rejects.toMatchObject({
      code: "CONFLICT",
      status: 409,
      message: "Редактировать можно только черновик КП. Создайте новую редакцию.",
    });

    expect(prismaMock.proposalItem.deleteMany).not.toHaveBeenCalled();
    expect(prismaMock.proposalRevision.update).not.toHaveBeenCalled();
  });

  it("rejects editing an accepted revision with CONFLICT", async () => {
    prismaMock.proposal.findFirst.mockResolvedValue(proposalRow());
    prismaMock.proposalRevision.findFirst.mockResolvedValue(
      revisionRow({ status: "ACCEPTED" }),
    );

    await expect(
      updateDraftRevision(userAdmin, PROPOSAL_ID, validUpdateInput),
    ).rejects.toMatchObject({ code: "CONFLICT", status: 409 });

    expect(prismaMock.proposal.update).not.toHaveBeenCalled();
  });

  it("rejects a draft update when the contact belongs to another company", async () => {
    prismaMock.proposal.findFirst.mockResolvedValue(proposalRow());
    prismaMock.proposalRevision.findFirst.mockResolvedValue(
      revisionRow({ status: "DRAFT" }),
    );
    prismaMock.contact.findFirst.mockResolvedValueOnce(
      contactRow(CONTACT_A, WORKSPACE_A, { companyId: COMPANY_B }),
    );

    await expect(
      updateDraftRevision(userAdmin, PROPOSAL_ID, {
        ...validUpdateInput,
        companyId: COMPANY_A,
        contactId: CONTACT_A,
      }),
    ).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
      status: 400,
      message: "Контакт не относится к выбранной организации",
    });

    expect(prismaMock.proposalItem.deleteMany).not.toHaveBeenCalled();
    expect(prismaMock.proposalRevision.update).not.toHaveBeenCalled();
  });

  it("does not edit a malformed current revision from another Workspace", async () => {
    prismaMock.proposal.findFirst.mockResolvedValue(proposalRow());
    prismaMock.proposalRevision.findFirst.mockResolvedValue(null);

    await expect(
      updateDraftRevision(userAdmin, PROPOSAL_ID, validUpdateInput),
    ).rejects.toMatchObject({ code: "CONFLICT", status: 409 });

    expect(lastCallWhere(prismaMock.proposalRevision.findFirst)).toMatchObject({
      id: REVISION_ID,
      proposalId: PROPOSAL_ID,
      workspaceId: WORKSPACE_A,
    });
    expect(prismaMock.proposalItem.deleteMany).not.toHaveBeenCalled();
    expect(prismaMock.proposalItem.createMany).not.toHaveBeenCalled();
    expect(prismaMock.proposalRevision.update).not.toHaveBeenCalled();
  });

  it("locks Proposal, then ProposalRevision, then writes a draft edit", async () => {
    prismaMock.proposal.findFirst.mockResolvedValue(
      proposalRow({ status: "DRAFT", currentRevisionId: REVISION_ID }),
    );
    prismaMock.proposalRevision.findFirst.mockResolvedValue(
      revisionRow({ status: "DRAFT" }),
    );

    await updateDraftRevision(userAdmin, PROPOSAL_ID, validUpdateInput);

    expect(prismaMock.$queryRaw).toHaveBeenCalledTimes(3);

    const rawStatements = prismaMock.$queryRaw.mock.calls.map((call) =>
      String((call[0] as TemplateStringsArray).join("?")),
    );
    expect(rawStatements[0]).toContain('FROM "Proposal"');
    expect(rawStatements[1]).toContain('FROM "ProposalRevision"');
    expect(rawStatements[2]).toContain('FROM "Company"');
    expect(rawStatements[2]).toContain("FOR SHARE");

    expect((prismaMock.$queryRaw.mock.calls[0] as unknown[]).slice(1)).toEqual([
      PROPOSAL_ID,
      WORKSPACE_A,
    ]);
    expect((prismaMock.$queryRaw.mock.calls[1] as unknown[]).slice(1)).toEqual([
      REVISION_ID,
      PROPOSAL_ID,
      WORKSPACE_A,
    ]);

    const proposalLockOrder = prismaMock.$queryRaw.mock.invocationCallOrder[0];
    const revisionLockOrder = prismaMock.$queryRaw.mock.invocationCallOrder[1];
    const itemWriteOrder =
      prismaMock.proposalItem.deleteMany.mock.invocationCallOrder[0];
    const revisionUpdateOrder =
      prismaMock.proposalRevision.update.mock.invocationCallOrder[0];

    expect(proposalLockOrder).toBeDefined();
    expect(revisionLockOrder).toBeDefined();
    expect(itemWriteOrder).toBeDefined();
    expect(revisionUpdateOrder).toBeDefined();

    expect(proposalLockOrder!).toBeLessThan(revisionLockOrder!);
    expect(revisionLockOrder!).toBeLessThan(itemWriteOrder!);
    expect(itemWriteOrder!).toBeLessThan(revisionUpdateOrder!);
  });

  it("rejects a draft edit without an expected version before any write", async () => {
    const inputWithoutVersion: Record<string, unknown> = { ...validUpdateInput };
    delete inputWithoutVersion.expectedUpdatedAt;

    await expect(
      updateDraftRevision(
        userAdmin,
        PROPOSAL_ID,
        inputWithoutVersion as unknown as ProposalUpdateInput,
      ),
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR", status: 400 });

    expect(prismaMock.$transaction).not.toHaveBeenCalled();
    expect(prismaMock.proposalItem.deleteMany).not.toHaveBeenCalled();
    expect(prismaMock.proposalRevision.update).not.toHaveBeenCalled();
    expect(prismaMock.proposal.update).not.toHaveBeenCalled();
  });

  it("rejects an invalid expected version before any write", async () => {
    await expect(
      updateDraftRevision(userAdmin, PROPOSAL_ID, {
        ...validUpdateInput,
        expectedUpdatedAt: "not-a-date" as unknown as Date,
      }),
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR", status: 400 });

    expect(prismaMock.$transaction).not.toHaveBeenCalled();
    expect(prismaMock.proposalItem.deleteMany).not.toHaveBeenCalled();
    expect(prismaMock.proposalRevision.update).not.toHaveBeenCalled();
  });

  it("rejects a stale expected version after both locks without writes", async () => {
    prismaMock.proposal.findFirst.mockResolvedValue(
      proposalRow({ status: "DRAFT", currentRevisionId: REVISION_ID }),
    );
    prismaMock.proposalRevision.findFirst.mockResolvedValue(
      revisionRow({ status: "DRAFT", updatedAt: NOW }),
    );

    await expect(
      updateDraftRevision(userAdmin, PROPOSAL_ID, {
        ...validUpdateInput,
        expectedUpdatedAt: new Date(NOW.getTime() - 1000),
      }),
    ).rejects.toMatchObject({
      code: "CONFLICT",
      status: 409,
      message:
        "Черновик был изменён после открытия. Обновите страницу и повторите попытку.",
    });

    // Both row locks are taken before the version comparison; only then is the
    // transaction rejected with no writes and no activity log.
    expect(prismaMock.$queryRaw).toHaveBeenCalledTimes(2);
    expect(prismaMock.proposalItem.deleteMany).not.toHaveBeenCalled();
    expect(prismaMock.proposalItem.createMany).not.toHaveBeenCalled();
    expect(prismaMock.proposalRevision.update).not.toHaveBeenCalled();
    expect(prismaMock.proposal.update).not.toHaveBeenCalled();
    expect(prismaMock.activityLog.create).not.toHaveBeenCalled();
  });

  it("accepts a matching expected version and writes a strictly greater one", async () => {
    prismaMock.proposal.findFirst.mockResolvedValue(
      proposalRow({ status: "DRAFT", currentRevisionId: REVISION_ID }),
    );
    prismaMock.proposalRevision.findFirst.mockResolvedValue(
      revisionRow({ status: "DRAFT", updatedAt: NOW }),
    );

    const result = await updateDraftRevision(
      userAdmin,
      PROPOSAL_ID,
      validUpdateInput,
    );
    const revisionData = lastCallData(prismaMock.proposalRevision.update);
    const nextVersion = revisionData.updatedAt as Date;

    expect(nextVersion).toBeInstanceOf(Date);
    expect(nextVersion.getTime()).toBeGreaterThan(NOW.getTime());
    expect(result.updatedAt.getTime()).toBe(nextVersion.getTime());
    expect(prismaMock.proposalItem.deleteMany).toHaveBeenCalled();
    expect(prismaMock.proposalItem.createMany).toHaveBeenCalled();
  });

  it("returns a strictly increasing version for consecutive edits in one millisecond", async () => {
    prismaMock.proposal.findFirst.mockResolvedValue(
      proposalRow({ status: "DRAFT", currentRevisionId: REVISION_ID }),
    );
    prismaMock.proposalRevision.findFirst.mockResolvedValue(
      revisionRow({ status: "DRAFT", updatedAt: NOW }),
    );

    const first = await updateDraftRevision(
      userAdmin,
      PROPOSAL_ID,
      validUpdateInput,
    );
    const firstVersion = first.updatedAt;

    expect(firstVersion.getTime()).toBeGreaterThan(NOW.getTime());

    prismaMock.proposalRevision.findFirst.mockResolvedValueOnce(
      revisionRow({ status: "DRAFT", updatedAt: firstVersion }),
    );

    const second = await updateDraftRevision(userAdmin, PROPOSAL_ID, {
      ...validUpdateInput,
      expectedUpdatedAt: firstVersion,
    });

    expect(second.updatedAt.getTime()).toBeGreaterThan(firstVersion.getTime());
  });

  it("does not edit when the locked Proposal aggregate is no longer DRAFT", async () => {
    prismaMock.proposal.findFirst.mockResolvedValue(
      proposalRow({ status: "ISSUED", currentRevisionId: REVISION_ID }),
    );
    prismaMock.proposalRevision.findFirst.mockResolvedValue(
      revisionRow({ status: "DRAFT" }),
    );

    await expect(
      updateDraftRevision(userAdmin, PROPOSAL_ID, validUpdateInput),
    ).rejects.toMatchObject({ code: "CONFLICT", status: 409 });

    // A stale DRAFT revision row must not even be locked once the aggregate
    // has moved on, otherwise the edit could resurrect it.
    expect(prismaMock.$queryRaw).toHaveBeenCalledTimes(1);
    expect(prismaMock.proposalItem.deleteMany).not.toHaveBeenCalled();
    expect(prismaMock.proposalItem.createMany).not.toHaveBeenCalled();
    expect(prismaMock.proposalRevision.update).not.toHaveBeenCalled();
    expect(prismaMock.proposal.update).not.toHaveBeenCalled();
    expect(prismaMock.activityLog.create).not.toHaveBeenCalled();
  });

  it("issues a draft revision and locks issuedAt and the client snapshot", async () => {
    prismaMock.proposal.findFirst.mockResolvedValue(
      proposalRow({ status: "DRAFT", currentRevisionId: REVISION_ID }),
    );
    prismaMock.proposalRevision.findFirst.mockResolvedValue(
      revisionRow({ status: "DRAFT", _count: { items: 2 } }),
    );

    await issueProposalRevision(userAdmin, PROPOSAL_ID);

    const revisionData = lastCallData(prismaMock.proposalRevision.update);
    expect(revisionData.status).toBe("ISSUED");
    expect(revisionData.issuedAt).toBeInstanceOf(Date);

    const snapshot = revisionData.clientSnapshot as {
      type?: string;
      company?: { id?: string } | null;
    };
    expect(snapshot.type).toBe("B2B");
    expect(snapshot.company?.id).toBe(COMPANY_A);

    expect(prismaMock.proposal.update).toHaveBeenCalledWith({
      where: { id: PROPOSAL_ID },
      data: expect.objectContaining({
        status: "ISSUED",
        currentRevisionId: REVISION_ID,
        declineReason: null,
      }),
    });

    expect(prismaMock.activityLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: "proposal.issued",
        metadata: expect.objectContaining({
          number: "КП-2026-0001",
          revisionNumber: 1,
        }),
      }),
    });
  });

  it("refuses to issue a revision that is not a draft", async () => {
    prismaMock.proposal.findFirst.mockResolvedValue(proposalRow());
    prismaMock.proposalRevision.findFirst.mockResolvedValue(
      revisionRow({ status: "ISSUED", _count: { items: 1 } }),
    );

    await expect(
      issueProposalRevision(userAdmin, PROPOSAL_ID),
    ).rejects.toMatchObject({
      code: "CONFLICT",
      status: 409,
      message: "Выпустить можно только черновик КП",
    });

    expect(prismaMock.proposalRevision.update).not.toHaveBeenCalled();
  });

  it("locks Proposal, then ProposalRevision, then issues atomically", async () => {
    prismaMock.proposal.findFirst.mockResolvedValue(
      proposalRow({ status: "DRAFT", currentRevisionId: REVISION_ID }),
    );
    prismaMock.proposalRevision.findFirst.mockResolvedValue(
      revisionRow({ status: "DRAFT", _count: { items: 1 } }),
    );

    await issueProposalRevision(userAdmin, PROPOSAL_ID);

    expect(prismaMock.$queryRaw).toHaveBeenCalledTimes(4);
    const rawStatements = prismaMock.$queryRaw.mock.calls.map((call) =>
      String((call[0] as TemplateStringsArray).join("?")),
    );
    expect(rawStatements[2]).toContain('FROM "Company"');
    expect(rawStatements[2]).toContain("FOR SHARE");
    expect(rawStatements[3]).toContain('FROM "Contact"');
    expect(rawStatements[3]).toContain("FOR SHARE");

    expect((prismaMock.$queryRaw.mock.calls[0] as unknown[]).slice(1)).toEqual([
      PROPOSAL_ID,
      WORKSPACE_A,
    ]);
    expect((prismaMock.$queryRaw.mock.calls[1] as unknown[]).slice(1)).toEqual([
      REVISION_ID,
      PROPOSAL_ID,
      WORKSPACE_A,
    ]);

    const proposalLockOrder = prismaMock.$queryRaw.mock.invocationCallOrder[0];
    const revisionLockOrder = prismaMock.$queryRaw.mock.invocationCallOrder[1];
    const revisionUpdateOrder =
      prismaMock.proposalRevision.update.mock.invocationCallOrder[0];
    const proposalUpdateOrder =
      prismaMock.proposal.update.mock.invocationCallOrder[0];
    const activityOrder = prismaMock.activityLog.create.mock.invocationCallOrder[0];

    expect(proposalLockOrder!).toBeLessThan(revisionLockOrder!);
    expect(revisionLockOrder!).toBeLessThan(revisionUpdateOrder!);
    expect(revisionUpdateOrder!).toBeLessThan(proposalUpdateOrder!);
    expect(proposalUpdateOrder!).toBeLessThan(activityOrder!);
  });

  it("refuses to issue a stale revision that is not the locked current revision", async () => {
    prismaMock.proposal.findFirst.mockResolvedValue(
      proposalRow({ status: "DRAFT", currentRevisionId: "revision-current" }),
    );
    prismaMock.proposalRevision.findFirst.mockResolvedValue(
      revisionRow({ status: "DRAFT", _count: { items: 1 } }),
    );

    await expect(
      issueProposalRevision(userAdmin, PROPOSAL_ID, REVISION_ID),
    ).rejects.toMatchObject({ code: "CONFLICT", status: 409 });

    // Only the Proposal lock may be taken; the stale revision is never touched.
    expect(prismaMock.$queryRaw).toHaveBeenCalledTimes(1);
    expect(prismaMock.proposalRevision.findFirst).not.toHaveBeenCalled();
    expect(prismaMock.proposalRevision.update).not.toHaveBeenCalled();
    expect(prismaMock.proposal.update).not.toHaveBeenCalled();
    expect(prismaMock.activityLog.create).not.toHaveBeenCalled();
  });

  it("refuses to issue when the locked Proposal aggregate is not DRAFT", async () => {
    prismaMock.proposal.findFirst.mockResolvedValue(
      proposalRow({ status: "ISSUED", currentRevisionId: REVISION_ID }),
    );
    prismaMock.proposalRevision.findFirst.mockResolvedValue(
      revisionRow({ status: "DRAFT", _count: { items: 1 } }),
    );

    await expect(
      issueProposalRevision(userAdmin, PROPOSAL_ID),
    ).rejects.toMatchObject({ code: "CONFLICT", status: 409 });

    // The revision is not even locked once the aggregate has moved on.
    expect(prismaMock.$queryRaw).toHaveBeenCalledTimes(1);
    expect(prismaMock.proposalRevision.findFirst).not.toHaveBeenCalled();
    expect(prismaMock.proposalRevision.update).not.toHaveBeenCalled();
    expect(prismaMock.proposal.update).not.toHaveBeenCalled();
    expect(prismaMock.activityLog.create).not.toHaveBeenCalled();
  });

  it("refuses to issue a locked revision without items", async () => {
    prismaMock.proposal.findFirst.mockResolvedValue(
      proposalRow({ status: "DRAFT", currentRevisionId: REVISION_ID }),
    );
    prismaMock.proposalRevision.findFirst.mockResolvedValue(
      revisionRow({ status: "DRAFT", _count: { items: 0 } }),
    );

    await expect(
      issueProposalRevision(userAdmin, PROPOSAL_ID),
    ).rejects.toMatchObject({
      code: "CONFLICT",
      status: 409,
      message: "Выпустить можно только черновик КП",
    });

    expect(prismaMock.proposalRevision.update).not.toHaveBeenCalled();
    expect(prismaMock.proposal.update).not.toHaveBeenCalled();
    expect(prismaMock.activityLog.create).not.toHaveBeenCalled();
  });

  it("issues a contact-only revision without requiring a company", async () => {
    prismaMock.proposal.findFirst.mockResolvedValue(
      proposalRow({ companyId: null, contactId: CONTACT_A }),
    );
    prismaMock.proposalRevision.findFirst.mockResolvedValue(
      revisionRow({ status: "DRAFT", _count: { items: 1 } }),
    );

    await issueProposalRevision(userAdmin, PROPOSAL_ID);

    const snapshot = lastCallData(prismaMock.proposalRevision.update)
      .clientSnapshot as {
      type?: string;
      company?: unknown;
      contact?: { id?: string } | null;
    };
    expect(snapshot.type).toBe("B2C");
    expect(snapshot.company).toBeNull();
    expect(snapshot.contact?.id).toBe(CONTACT_A);
  });

  it("refuses to issue when the contact belongs to another company", async () => {
    prismaMock.proposal.findFirst.mockResolvedValue(
      proposalRow({ companyId: COMPANY_A, contactId: CONTACT_A }),
    );
    prismaMock.proposalRevision.findFirst.mockResolvedValue(
      revisionRow({ status: "DRAFT", _count: { items: 2 } }),
    );
    prismaMock.contact.findFirst.mockResolvedValueOnce(
      contactRow(CONTACT_A, WORKSPACE_A, { companyId: COMPANY_B }),
    );

    await expect(
      issueProposalRevision(userAdmin, PROPOSAL_ID),
    ).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
      status: 400,
      message: "Контакт не относится к выбранной организации",
    });

    expect(prismaMock.$transaction).toHaveBeenCalledTimes(1);
    expect(prismaMock.proposalRevision.update).not.toHaveBeenCalled();
    expect(prismaMock.proposal.update).not.toHaveBeenCalled();
    expect(prismaMock.activityLog.create).not.toHaveBeenCalled();
  });

  it("refuses to issue when the contact is not linked to any company", async () => {
    prismaMock.proposal.findFirst.mockResolvedValue(
      proposalRow({ companyId: COMPANY_A, contactId: CONTACT_A }),
    );
    prismaMock.proposalRevision.findFirst.mockResolvedValue(
      revisionRow({ status: "DRAFT", _count: { items: 2 } }),
    );
    prismaMock.contact.findFirst.mockResolvedValueOnce(
      contactRow(CONTACT_A, WORKSPACE_A, { companyId: null }),
    );

    await expect(
      issueProposalRevision(userAdmin, PROPOSAL_ID),
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR", status: 400 });

    expect(prismaMock.proposalRevision.update).not.toHaveBeenCalled();
  });

  it("creates the next draft revision from an issued revision", async () => {
    prismaMock.proposal.findFirst.mockResolvedValue(
      proposalRow({
        currentRevisionId: REVISION_ID,
        revisions: [{ id: REVISION_ID, revisionNumber: 1 }],
      }),
    );
    prismaMock.proposalRevision.findFirst.mockResolvedValue(
      revisionRow({ status: "ISSUED", items: [itemRow()] }),
    );

    const result = await createNewProposalRevision(userAdmin, PROPOSAL_ID);

    expect(result.id).toBe(REVISION_ID);

    const revisionData = lastCallData(prismaMock.proposalRevision.create);
    expect(revisionData).toMatchObject({
      workspaceId: WORKSPACE_A,
      proposalId: PROPOSAL_ID,
      revisionNumber: 2,
      status: "DRAFT",
      issuedAt: null,
      createdById: USER_ADMIN_ID,
    });

    expect(createdItems(revisionData)).toHaveLength(1);
    expect((revisionData.totalAmount as Prisma.Decimal).toFixed(2)).toBe("1000.00");

    expect(prismaMock.proposal.update).toHaveBeenCalledWith({
      where: { id: PROPOSAL_ID },
      data: expect.objectContaining({ status: "DRAFT" }),
    });

    expect(prismaMock.activityLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: "proposal.revision_created",
        metadata: expect.objectContaining({
          revisionNumber: 2,
          basedOnRevision: 1,
        }),
      }),
    });
  });

  it("does not clone a malformed current revision from another Workspace", async () => {
    prismaMock.proposal.findFirst.mockResolvedValue(
      proposalRow({ currentRevisionId: REVISION_ID, revisions: [] }),
    );
    prismaMock.proposalRevision.findFirst.mockResolvedValue(null);

    await expect(
      createNewProposalRevision(userAdmin, PROPOSAL_ID),
    ).rejects.toMatchObject({
      code: "CONFLICT",
      status: 409,
      message: "У предложения нет редакции",
    });

    expect(lastCallWhere(prismaMock.proposalRevision.findFirst)).toMatchObject({
      id: REVISION_ID,
      proposalId: PROPOSAL_ID,
      workspaceId: WORKSPACE_A,
    });
    expect(prismaMock.proposalRevision.create).not.toHaveBeenCalled();
    expect(prismaMock.proposalRevision.aggregate).not.toHaveBeenCalled();
  });

  it("refuses to clone a revision when the contact belongs to another company", async () => {
    prismaMock.proposal.findFirst.mockResolvedValue(
      proposalRow({
        companyId: COMPANY_A,
        contactId: CONTACT_A,
        currentRevisionId: REVISION_ID,
        revisions: [{ id: REVISION_ID, revisionNumber: 1 }],
      }),
    );
    prismaMock.proposalRevision.findFirst.mockResolvedValue(
      revisionRow({ status: "ISSUED" }),
    );
    prismaMock.contact.findFirst.mockResolvedValueOnce(
      contactRow(CONTACT_A, WORKSPACE_A, { companyId: COMPANY_B }),
    );

    await expect(
      createNewProposalRevision(userAdmin, PROPOSAL_ID),
    ).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
      status: 400,
      message: "Контакт не относится к выбранной организации",
    });

    expect(prismaMock.$transaction).toHaveBeenCalled();
    expect(prismaMock.proposalRevision.aggregate).not.toHaveBeenCalled();
    expect(prismaMock.proposalRevision.create).not.toHaveBeenCalled();
    expect(prismaMock.proposal.update).not.toHaveBeenCalled();
    expect(prismaMock.activityLog.create).not.toHaveBeenCalled();
  });

  it("clones a company-only revision without a contact", async () => {
    prismaMock.proposal.findFirst.mockResolvedValue(
      proposalRow({
        companyId: COMPANY_A,
        contactId: null,
        currentRevisionId: REVISION_ID,
        revisions: [{ id: REVISION_ID, revisionNumber: 1 }],
      }),
    );
    prismaMock.proposalRevision.findFirst.mockResolvedValue(
      revisionRow({ status: "ISSUED" }),
    );

    await createNewProposalRevision(userAdmin, PROPOSAL_ID);

    const snapshot = lastCallData(prismaMock.proposalRevision.create)
      .clientSnapshot as {
      type?: string;
      company?: { id?: string } | null;
      contact?: unknown;
    };
    expect(snapshot.type).toBe("B2B");
    expect(snapshot.company?.id).toBe(COMPANY_A);
    expect(snapshot.contact).toBeNull();
  });

  it("blocks a new revision when an order already exists for the proposal", async () => {
    prismaMock.proposal.findFirst.mockResolvedValue(
      proposalRow({
        currentRevisionId: REVISION_ID,
        revisions: [{ id: REVISION_ID, revisionNumber: 1 }],
      }),
    );
    prismaMock.proposalRevision.findFirst.mockResolvedValue(
      revisionRow({ status: "ISSUED" }),
    );
    prismaMock.proposalRevision.findMany.mockResolvedValueOnce([
      { id: REVISION_ID, revisionNumber: 1 },
    ]);
    prismaMock.order.findFirst.mockResolvedValueOnce({
      id: "order-1",
      workspaceId: WORKSPACE_A,
      proposalId: PROPOSAL_ID,
      acceptedRevisionId: REVISION_ID,
    });

    await expect(
      createNewProposalRevision(userAdmin, PROPOSAL_ID),
    ).rejects.toMatchObject({
      code: "CONFLICT",
      status: 409,
      message: "По данному КП уже создан заказ. Создание новой редакции запрещено.",
    });

    expect(lastCallWhere(prismaMock.order.findFirst)).toEqual({
      workspaceId: WORKSPACE_A,
      proposalId: PROPOSAL_ID,
      acceptedRevisionId: { in: [REVISION_ID] },
    });
    expect(prismaMock.proposalRevision.aggregate).not.toHaveBeenCalled();
  });

  it("does not treat a foreign order row as a valid proposal order", async () => {
    prismaMock.proposal.findFirst.mockResolvedValue(
      proposalRow({
        currentRevisionId: REVISION_ID,
        revisions: [{ id: REVISION_ID, revisionNumber: 1 }],
      }),
    );
    prismaMock.proposalRevision.findFirst.mockResolvedValue(
      revisionRow({ status: "ISSUED" }),
    );
    prismaMock.proposalRevision.findMany.mockResolvedValueOnce([
      { id: REVISION_ID, revisionNumber: 1 },
    ]);
    prismaMock.order.findFirst.mockResolvedValueOnce({
      id: "order-b",
      workspaceId: WORKSPACE_B,
      proposalId: PROPOSAL_ID,
      acceptedRevisionId: REVISION_ID,
    });

    await createNewProposalRevision(userAdmin, PROPOSAL_ID);

    expect(lastCallWhere(prismaMock.order.findFirst)).toEqual({
      workspaceId: WORKSPACE_A,
      proposalId: PROPOSAL_ID,
      acceptedRevisionId: { in: [REVISION_ID] },
    });
    expect(prismaMock.proposalRevision.create).toHaveBeenCalled();
    expect(prismaMock.proposalRevision.aggregate).toHaveBeenCalled();
  });

  it("blocks a new revision when a draft already exists", async () => {
    prismaMock.proposal.findFirst.mockResolvedValue(
      proposalRow({
        currentRevisionId: REVISION_ID,
        revisions: [{ id: REVISION_ID, revisionNumber: 1 }],
      }),
    );
    prismaMock.proposalRevision.findFirst.mockResolvedValue(
      revisionRow({ status: "DRAFT" }),
    );

    await expect(
      createNewProposalRevision(userAdmin, PROPOSAL_ID),
    ).rejects.toMatchObject({
      code: "CONFLICT",
      status: 409,
      message: "У предложения уже есть активный черновик редакции",
    });
  });
});

describe("Proposal service: relation reads are Workspace-scoped", () => {
  const listQuery = {
    page: 1,
    limit: 20,
    search: "",
    sort: "createdAt:desc",
  };

  it("loads list current revisions through a Workspace-scoped batch query", async () => {
    prismaMock.proposal.findMany.mockResolvedValueOnce([
      proposalRow({ currentRevisionId: REVISION_ID }),
    ]);
    prismaMock.proposal.count.mockResolvedValueOnce(1);
    prismaMock.proposalRevision.findMany.mockResolvedValueOnce([
      revisionSummaryRow(),
    ]);

    const result = await listProposals(userAdmin, listQuery);

    expect(lastCallWhere(prismaMock.proposalRevision.findMany)).toEqual({
      workspaceId: WORKSPACE_A,
      proposalId: { in: [PROPOSAL_ID] },
      id: { in: [REVISION_ID] },
    });
    expect(result.items[0]?.currentRevisionId).toBe(REVISION_ID);
    expect(result.items[0]?.currentRevision?.id).toBe(REVISION_ID);
    expect(result.items[0]?.currentRevision).not.toHaveProperty("workspaceId");
  });

  it("loads list creators through a Workspace-scoped user query", async () => {
    prismaMock.proposal.findMany.mockResolvedValueOnce([proposalRow()]);
    prismaMock.proposal.count.mockResolvedValueOnce(1);
    prismaMock.proposalRevision.findMany.mockResolvedValueOnce([]);
    prismaMock.user.findMany.mockResolvedValueOnce([actorRow()]);

    const result = await listProposals(userAdmin, listQuery);

    expect(lastCallWhere(prismaMock.user.findMany)).toEqual({
      workspaceId: WORKSPACE_A,
      id: { in: [USER_ADMIN_ID] },
    });
    expect(result.items[0]?.createdBy).toEqual({
      id: USER_ADMIN_ID,
      name: "Admin A",
      email: "admin@example.test",
    });
    expect(result.items[0]?.createdById).toBe(USER_ADMIN_ID);
    expect(result.items[0]?.updatedById).toBe(USER_ADMIN_ID);
  });

  it("does not expose a list creator returned from another Workspace", async () => {
    prismaMock.proposal.findMany.mockResolvedValueOnce([proposalRow()]);
    prismaMock.proposal.count.mockResolvedValueOnce(1);
    prismaMock.proposalRevision.findMany.mockResolvedValueOnce([]);
    prismaMock.user.findMany.mockResolvedValueOnce([
      actorRow({ workspaceId: WORKSPACE_B }),
    ]);

    const result = await listProposals(userAdmin, listQuery);

    expect(lastCallWhere(prismaMock.user.findMany)).toEqual({
      workspaceId: WORKSPACE_A,
      id: { in: [USER_ADMIN_ID] },
    });
    expect(result.items[0]?.createdBy).toBeNull();
  });

  it("does not expose foreign scalar relation IDs in the list", async () => {
    prismaMock.proposal.findMany.mockResolvedValueOnce([
      proposalRow({
        companyId: COMPANY_B,
        contactId: CONTACT_B,
        createdById: USER_ADMIN_ID,
        updatedById: "user-b",
      }),
    ]);
    prismaMock.proposal.count.mockResolvedValueOnce(1);
    prismaMock.proposalRevision.findMany.mockResolvedValueOnce([]);
    prismaMock.company.findMany.mockResolvedValueOnce([
      companyRow(COMPANY_B, WORKSPACE_B),
    ]);
    prismaMock.contact.findMany.mockResolvedValueOnce([
      contactRow(CONTACT_B, WORKSPACE_B),
    ]);
    prismaMock.user.findMany.mockResolvedValueOnce([actorRow()]);

    const result = await listProposals(userAdmin, listQuery);

    expect(result.items[0]?.companyId).toBeNull();
    expect(result.items[0]?.contactId).toBeNull();
    expect(result.items[0]?.createdById).toBe(USER_ADMIN_ID);
    expect(result.items[0]?.updatedById).toBeNull();

    const serialized = JSON.stringify(result.items[0]);
    expect(serialized).not.toContain(COMPANY_B);
    expect(serialized).not.toContain(CONTACT_B);
    expect(serialized).not.toContain("user-b");
  });

  it("composes list acceptance and order from Workspace-scoped relation queries", async () => {
    prismaMock.proposal.findMany.mockResolvedValueOnce([
      proposalRow({ currentRevisionId: REVISION_ID }),
    ]);
    prismaMock.proposal.count.mockResolvedValueOnce(1);
    prismaMock.proposalRevision.findMany.mockResolvedValueOnce([
      revisionSummaryRow(),
    ]);
    prismaMock.proposalAcceptance.findMany.mockResolvedValueOnce([
      acceptanceRow(),
    ]);
    prismaMock.order.findMany.mockResolvedValueOnce([orderRow()]);

    const result = await listProposals(userAdmin, listQuery);

    expect(lastCallWhere(prismaMock.proposalAcceptance.findMany)).toEqual({
      workspaceId: WORKSPACE_A,
      revisionId: { in: [REVISION_ID] },
    });
    expect(lastCallWhere(prismaMock.order.findMany)).toEqual({
      workspaceId: WORKSPACE_A,
      proposalId: { in: [PROPOSAL_ID] },
      acceptedRevisionId: { in: [REVISION_ID] },
    });
    expect(result.items[0]?.currentRevision?.acceptance).toEqual({
      id: "acceptance-1",
      acceptedAt: NOW,
      method: "EMAIL",
    });
    expect(result.items[0]?.currentRevision?.order).toEqual({
      id: "order-1",
      number: "ЗК-2026-0001",
      status: "NEW",
      paymentStatus: "UNPAID",
    });
  });

  it("does not retrieve or return a foreign current revision in the list", async () => {
    prismaMock.proposal.findMany.mockResolvedValueOnce([
      proposalRow({ currentRevisionId: "revision-b" }),
    ]);
    prismaMock.proposal.count.mockResolvedValueOnce(1);
    prismaMock.proposalRevision.findMany.mockResolvedValueOnce([]);

    const result = await listProposals(userAdmin, listQuery);

    expect(lastCallWhere(prismaMock.proposalRevision.findMany)).toEqual({
      workspaceId: WORKSPACE_A,
      proposalId: { in: [PROPOSAL_ID] },
      id: { in: ["revision-b"] },
    });
    expect(result.items[0]?.currentRevision).toBeNull();
    expect(result.items[0]?.currentRevisionId).toBeNull();
  });

  it("does not map a revision owned by another proposal in the list", async () => {
    prismaMock.proposal.findMany.mockResolvedValueOnce([
      proposalRow({ currentRevisionId: "revision-other" }),
    ]);
    prismaMock.proposal.count.mockResolvedValueOnce(1);
    prismaMock.proposalRevision.findMany.mockResolvedValueOnce([
      revisionSummaryRow({ id: "revision-other", proposalId: "proposal-2" }),
    ]);

    const result = await listProposals(userAdmin, listQuery);

    expect(result.items[0]?.currentRevision).toBeNull();
    expect(result.items[0]?.currentRevisionId).toBeNull();
  });

  it("does not expose acceptance or order returned across Workspaces", async () => {
    prismaMock.proposal.findMany.mockResolvedValueOnce([
      proposalRow({ currentRevisionId: REVISION_ID }),
    ]);
    prismaMock.proposal.count.mockResolvedValueOnce(1);
    prismaMock.proposalRevision.findMany.mockResolvedValueOnce([
      revisionSummaryRow(),
    ]);
    prismaMock.proposalAcceptance.findMany.mockResolvedValueOnce([
      acceptanceRow({ workspaceId: WORKSPACE_B }),
    ]);
    prismaMock.order.findMany.mockResolvedValueOnce([
      orderRow({ workspaceId: WORKSPACE_B }),
    ]);

    const result = await listProposals(userAdmin, listQuery);

    expect(result.items[0]?.currentRevision?.id).toBe(REVISION_ID);
    expect(result.items[0]?.currentRevision?.acceptance).toBeNull();
    expect(result.items[0]?.currentRevision?.order).toBeNull();
  });

  it("loads the detail current revision with scoped acceptance and order", async () => {
    prismaMock.proposal.findFirst.mockResolvedValue(
      proposalRow({ revisions: [] }),
    );
    prismaMock.proposalRevision.findFirst.mockResolvedValueOnce(revisionRow());
    prismaMock.proposalAcceptance.findMany.mockResolvedValueOnce([
      acceptanceRow(),
    ]);
    prismaMock.order.findMany.mockResolvedValueOnce([orderRow()]);
    prismaMock.user.findMany.mockResolvedValueOnce([actorRow()]);

    const proposal = await getProposal(userAdmin, PROPOSAL_ID);

    expect(lastCallWhere(prismaMock.proposalRevision.findFirst)).toEqual({
      id: REVISION_ID,
      proposalId: PROPOSAL_ID,
      workspaceId: WORKSPACE_A,
    });
    expect(lastCallWhere(prismaMock.proposalAcceptance.findMany)).toEqual({
      workspaceId: WORKSPACE_A,
      revisionId: { in: [REVISION_ID] },
    });
    expect(lastCallWhere(prismaMock.order.findMany)).toEqual({
      workspaceId: WORKSPACE_A,
      proposalId: PROPOSAL_ID,
      acceptedRevisionId: { in: [REVISION_ID] },
    });
    expect(lastCallWhere(prismaMock.user.findMany)).toEqual({
      workspaceId: WORKSPACE_A,
      id: { in: [USER_ADMIN_ID] },
    });
    expect(proposal?.currentRevisionId).toBe(REVISION_ID);
    expect(proposal?.currentRevision?.id).toBe(REVISION_ID);
    expect(proposal?.currentRevision?.items).toHaveLength(1);
    expect(proposal?.revisions).toEqual([]);
    expect(proposal?.currentRevision?.acceptance).toMatchObject({
      id: "acceptance-1",
      method: "EMAIL",
      acceptedById: USER_ADMIN_ID,
      acceptedBy: {
        id: USER_ADMIN_ID,
        name: "Admin A",
        email: "admin@example.test",
      },
    });
    expect(proposal?.currentRevision?.acceptance).not.toHaveProperty(
      "acceptedBy.workspaceId",
    );
    expect(proposal?.currentRevision?.order).toMatchObject({
      id: "order-1",
      number: "ЗК-2026-0001",
      status: "NEW",
      paymentStatus: "UNPAID",
      currency: "RUB",
    });
    expect(proposal?.currentRevision?.order).not.toHaveProperty("workspaceId");
    expect(proposal?.currentRevision?.order).not.toHaveProperty("proposalId");
    expect(proposal?.currentRevision?.order).not.toHaveProperty("acceptedRevisionId");
  });

  it("composes history revision acceptance and order from scoped relations", async () => {
    const historyRevisionId = "revision-history";

    prismaMock.proposal.findFirst.mockResolvedValue(
      proposalRow({
        currentRevisionId: null,
        revisions: [
          revisionRow({ id: historyRevisionId, revisionNumber: 2 }),
        ],
      }),
    );
    prismaMock.proposalAcceptance.findMany.mockResolvedValueOnce([
      acceptanceRow({ revisionId: historyRevisionId }),
    ]);
    prismaMock.order.findMany.mockResolvedValueOnce([
      orderRow({ acceptedRevisionId: historyRevisionId }),
    ]);
    prismaMock.user.findMany.mockResolvedValueOnce([actorRow()]);

    const proposal = await getProposal(userAdmin, PROPOSAL_ID);

    expect(lastCallWhere(prismaMock.proposalAcceptance.findMany)).toEqual({
      workspaceId: WORKSPACE_A,
      revisionId: { in: [historyRevisionId] },
    });
    expect(lastCallWhere(prismaMock.order.findMany)).toEqual({
      workspaceId: WORKSPACE_A,
      proposalId: PROPOSAL_ID,
      acceptedRevisionId: { in: [historyRevisionId] },
    });
    expect(proposal?.currentRevision).toBeNull();
    expect(proposal?.revisions[0]?.acceptance).toMatchObject({
      revisionId: historyRevisionId,
      acceptedBy: { id: USER_ADMIN_ID },
    });
    expect(proposal?.revisions[0]?.order).toMatchObject({
      id: "order-1",
      number: "ЗК-2026-0001",
      status: "NEW",
      paymentStatus: "UNPAID",
    });
    expect(proposal?.revisions[0]?.order).not.toHaveProperty("totalAmount");
  });

  it("does not retrieve or return a foreign current revision from the detail read", async () => {
    prismaMock.proposal.findFirst.mockResolvedValue(
      proposalRow({ currentRevisionId: "revision-b", revisions: [] }),
    );
    prismaMock.proposalRevision.findFirst.mockResolvedValueOnce(null);

    const proposal = await getProposal(userAdmin, PROPOSAL_ID);

    expect(lastCallWhere(prismaMock.proposalRevision.findFirst)).toEqual({
      id: "revision-b",
      proposalId: PROPOSAL_ID,
      workspaceId: WORKSPACE_A,
    });
    expect(proposal?.currentRevision).toBeNull();
    expect(proposal?.currentRevisionId).toBeNull();
    expect(proposal?.revisions).toEqual([]);
    expect(prismaMock.proposalAcceptance.findMany).not.toHaveBeenCalled();
    expect(prismaMock.order.findMany).not.toHaveBeenCalled();
  });

  it("hides foreign acceptance and order on a same-Workspace revision", async () => {
    prismaMock.proposal.findFirst.mockResolvedValue(
      proposalRow({ revisions: [] }),
    );
    prismaMock.proposalRevision.findFirst.mockResolvedValueOnce(revisionRow());
    prismaMock.proposalAcceptance.findMany.mockResolvedValueOnce([
      acceptanceRow({ workspaceId: WORKSPACE_B }),
    ]);
    prismaMock.order.findMany.mockResolvedValueOnce([
      orderRow({ workspaceId: WORKSPACE_B }),
    ]);

    const proposal = await getProposal(userAdmin, PROPOSAL_ID);

    expect(proposal?.currentRevision?.id).toBe(REVISION_ID);
    expect(proposal?.currentRevision?.acceptance).toBeNull();
    expect(proposal?.currentRevision?.order).toBeNull();
  });

  it("hides acceptance when the accepting user is outside the Workspace", async () => {
    prismaMock.proposal.findFirst.mockResolvedValue(
      proposalRow({ revisions: [] }),
    );
    prismaMock.proposalRevision.findFirst.mockResolvedValueOnce(revisionRow());
    prismaMock.proposalAcceptance.findMany.mockResolvedValueOnce([
      acceptanceRow({ acceptedById: "user-b" }),
    ]);
    prismaMock.user.findMany.mockResolvedValueOnce([
      actorRow({
        id: "user-b",
        workspaceId: WORKSPACE_B,
        name: "User B",
        email: "b@example.test",
      }),
    ]);

    const proposal = await getProposal(userAdmin, PROPOSAL_ID);

    expect(lastCallWhere(prismaMock.user.findMany)).toEqual({
      workspaceId: WORKSPACE_A,
      id: { in: [USER_ADMIN_ID, "user-b"] },
    });
    expect(proposal?.currentRevision?.acceptance).toBeNull();
    expect(JSON.stringify(proposal)).not.toContain("user-b");
  });

  it("loads proposal, revision and activity actors from the current Workspace", async () => {
    prismaMock.proposal.findFirst.mockResolvedValue(
      proposalRow({
        currentRevisionId: null,
        revisions: [{ ...revisionRow({ revisionNumber: 2 }), id: "revision-history" }],
      }),
    );
    prismaMock.activityLog.findMany.mockResolvedValueOnce([
      {
        id: "log-1",
        workspaceId: WORKSPACE_A,
        entityType: "proposal",
        entityId: PROPOSAL_ID,
        action: "proposal.created",
        actorId: "user-actor",
        metadata: null,
        createdAt: NOW,
      },
    ]);
    prismaMock.user.findMany.mockResolvedValueOnce([
      actorRow(),
      actorRow({
        id: "user-actor",
        name: "Actor A",
        email: "actor@example.test",
      }),
    ]);

    const proposal = await getProposal(userAdmin, PROPOSAL_ID);

    expect(lastCallWhere(prismaMock.user.findMany)).toEqual({
      workspaceId: WORKSPACE_A,
      id: { in: [USER_ADMIN_ID, "user-actor"] },
    });
    expect(proposal?.createdBy).toEqual({
      id: USER_ADMIN_ID,
      name: "Admin A",
      email: "admin@example.test",
    });
    expect(proposal?.updatedBy).toEqual({
      id: USER_ADMIN_ID,
      name: "Admin A",
      email: "admin@example.test",
    });
    expect(proposal?.revisions[0]?.createdBy).toEqual({
      id: USER_ADMIN_ID,
      name: "Admin A",
      email: "admin@example.test",
    });
    expect(proposal?.revisions[0]?.createdById).toBe(USER_ADMIN_ID);
    expect(proposal?.activityLogs[0]?.actor).toEqual({
      id: "user-actor",
      name: "Actor A",
      email: "actor@example.test",
    });
    expect(proposal?.activityLogs[0]?.actorId).toBe("user-actor");
  });

  it("does not expose actors returned from another Workspace", async () => {
    prismaMock.proposal.findFirst.mockResolvedValue(
      proposalRow({
        currentRevisionId: null,
        revisions: [revisionRow()],
      }),
    );
    prismaMock.activityLog.findMany.mockResolvedValueOnce([
      {
        id: "log-1",
        workspaceId: WORKSPACE_A,
        entityType: "proposal",
        entityId: PROPOSAL_ID,
        action: "proposal.created",
        actorId: USER_ADMIN_ID,
        metadata: null,
        createdAt: NOW,
      },
    ]);
    prismaMock.user.findMany.mockResolvedValueOnce([
      actorRow({ workspaceId: WORKSPACE_B }),
    ]);

    const proposal = await getProposal(userAdmin, PROPOSAL_ID);

    expect(proposal?.createdBy).toBeNull();
    expect(proposal?.updatedBy).toBeNull();
    expect(proposal?.revisions[0]?.createdBy).toBeNull();
    expect(proposal?.activityLogs[0]?.actor).toBeNull();
    expect(proposal?.createdById).toBeNull();
    expect(proposal?.updatedById).toBeNull();
    expect(proposal?.revisions[0]?.createdById).toBeNull();
    expect(proposal?.activityLogs[0]?.actorId).toBeNull();
  });

  it("does not expose foreign scalar relation IDs in the detail read", async () => {
    prismaMock.proposal.findFirst.mockResolvedValue(
      proposalRow({
        companyId: COMPANY_B,
        contactId: CONTACT_B,
        createdById: "user-b",
        updatedById: "user-b",
        currentRevisionId: null,
        revisions: [revisionRow({ createdById: "user-b" })],
      }),
    );
    prismaMock.activityLog.findMany.mockResolvedValueOnce([
      {
        id: "log-1",
        workspaceId: WORKSPACE_A,
        entityType: "proposal",
        entityId: PROPOSAL_ID,
        action: "proposal.created",
        actorId: "user-b",
        metadata: null,
        createdAt: NOW,
      },
    ]);
    prismaMock.company.findFirst.mockResolvedValueOnce(
      companyRow(COMPANY_B, WORKSPACE_B),
    );
    prismaMock.contact.findFirst.mockResolvedValueOnce(
      contactRow(CONTACT_B, WORKSPACE_B),
    );
    prismaMock.user.findMany.mockResolvedValueOnce([
      actorRow({ id: "user-b", workspaceId: WORKSPACE_B }),
    ]);

    const proposal = await getProposal(userAdmin, PROPOSAL_ID);

    expect(proposal?.companyId).toBeNull();
    expect(proposal?.contactId).toBeNull();
    expect(proposal?.createdById).toBeNull();
    expect(proposal?.updatedById).toBeNull();
    expect(proposal?.revisions[0]?.createdById).toBeNull();
    expect(proposal?.activityLogs[0]?.actorId).toBeNull();

    const serialized = JSON.stringify(proposal);
    expect(serialized).not.toContain(COMPANY_B);
    expect(serialized).not.toContain(CONTACT_B);
    expect(serialized).not.toContain("user-b");
  });
});

describe("Proposal service: acceptance recording", () => {
  const acceptedAt = new Date("2026-11-20T12:30:00.000Z");

  it.each([
    ["ADMIN", userAdmin],
    ["MANAGER", userManager],
  ])("records acceptance as %s", async (_role, user) => {
    prismaMock.proposal.findFirst.mockResolvedValue(
      proposalRow({ status: "ISSUED" }),
    );
    prismaMock.proposalRevision.findFirst.mockResolvedValue(
      revisionRow({ status: "ISSUED", acceptance: null }),
    );

    await acceptProposalRevision(user, PROPOSAL_ID, {
      method: "EMAIL",
      acceptedAt,
      comment: "Согласовано письмом",
    });

    expect(lastCallWhere(prismaMock.proposalAcceptance.findFirst)).toEqual({
      workspaceId: WORKSPACE_A,
      revisionId: REVISION_ID,
    });
    expect(prismaMock.$queryRaw).toHaveBeenCalled();
    expect(
      (prismaMock.$queryRaw.mock.calls[0] as unknown[]).slice(1),
    ).toEqual([PROPOSAL_ID, WORKSPACE_A]);
    expect(
      (prismaMock.$queryRaw.mock.calls[1] as unknown[]).slice(1),
    ).toEqual([REVISION_ID, PROPOSAL_ID, WORKSPACE_A]);

    expect(prismaMock.proposalAcceptance.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        workspaceId: WORKSPACE_A,
        revisionId: REVISION_ID,
        acceptedAt,
        method: "EMAIL",
        comment: "Согласовано письмом",
        acceptedById: user.id,
      }),
    });

    expect(prismaMock.proposalRevision.update).toHaveBeenCalledWith({
      where: { id: REVISION_ID },
      data: { status: "ACCEPTED" },
    });

    expect(prismaMock.proposal.update).toHaveBeenCalledWith({
      where: { id: PROPOSAL_ID },
      data: expect.objectContaining({
        status: "ACCEPTED",
        currentRevisionId: REVISION_ID,
      }),
    });

    expect(prismaMock.activityLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: "proposal.accepted",
        metadata: expect.objectContaining({
          method: "EMAIL",
          acceptedAt: acceptedAt.toISOString(),
          comment: "Согласовано письмом",
        }),
      }),
    });
  });

  it("forbids OPERATOR from recording acceptance with 403", async () => {
    await expect(
      acceptProposalRevision(userOperator, PROPOSAL_ID, {
        method: "PHONE",
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN", status: 403 });

    expect(prismaMock.proposal.findFirst).not.toHaveBeenCalled();
    expect(prismaMock.proposalAcceptance.create).not.toHaveBeenCalled();
  });

  it("forbids OPERATOR from declining and expiring a proposal", async () => {
    await expect(
      declineProposalRevision(userOperator, PROPOSAL_ID, { reason: "Дорого" }),
    ).rejects.toMatchObject({ code: "FORBIDDEN", status: 403 });

    await expect(
      expireProposalRevision(userOperator, PROPOSAL_ID, {}),
    ).rejects.toMatchObject({ code: "FORBIDDEN", status: 403 });
  });

  it("refuses to accept a draft revision", async () => {
    prismaMock.proposal.findFirst.mockResolvedValue(
      proposalRow({ status: "ISSUED" }),
    );
    prismaMock.proposalRevision.findFirst.mockResolvedValue(
      revisionRow({ status: "DRAFT", acceptance: null }),
    );

    await expect(
      acceptProposalRevision(userAdmin, PROPOSAL_ID, { method: "EMAIL" }),
    ).rejects.toMatchObject({
      code: "CONFLICT",
      status: 409,
      message: "Принять можно только выпущенную редакцию КП, которая ещё не принята",
    });

    expect(prismaMock.proposalAcceptance.create).not.toHaveBeenCalled();
  });

  it("refuses to accept an already accepted revision", async () => {
    prismaMock.proposal.findFirst.mockResolvedValue(
      proposalRow({ status: "ISSUED" }),
    );
    prismaMock.proposalRevision.findFirst.mockResolvedValue(
      revisionRow({ status: "ISSUED" }),
    );
    prismaMock.proposalAcceptance.findFirst.mockResolvedValueOnce({
      id: "acceptance-1",
      workspaceId: WORKSPACE_A,
      revisionId: REVISION_ID,
    });

    await expect(
      acceptProposalRevision(userAdmin, PROPOSAL_ID, { method: "EMAIL" }),
    ).rejects.toMatchObject({ code: "CONFLICT", status: 409 });

    expect(lastCallWhere(prismaMock.proposalAcceptance.findFirst)).toEqual({
      workspaceId: WORKSPACE_A,
      revisionId: REVISION_ID,
    });
    expect(prismaMock.proposalAcceptance.create).not.toHaveBeenCalled();
  });

  it("does not treat a foreign acceptance row as an existing acceptance", async () => {
    prismaMock.proposal.findFirst.mockResolvedValue(
      proposalRow({ status: "ISSUED" }),
    );
    prismaMock.proposalRevision.findFirst.mockResolvedValue(
      revisionRow({ status: "ISSUED" }),
    );
    prismaMock.proposalAcceptance.findFirst.mockResolvedValueOnce({
      id: "acceptance-b",
      workspaceId: WORKSPACE_B,
      revisionId: REVISION_ID,
    });

    await acceptProposalRevision(userAdmin, PROPOSAL_ID, { method: "EMAIL" });

    expect(lastCallWhere(prismaMock.proposalAcceptance.findFirst)).toEqual({
      workspaceId: WORKSPACE_A,
      revisionId: REVISION_ID,
    });
    expect(prismaMock.proposalAcceptance.create).toHaveBeenCalled();
  });

  it("rejects decline when an acceptance exists inside the transaction", async () => {
    prismaMock.proposal.findFirst.mockResolvedValue(
      proposalRow({ status: "ISSUED" }),
    );
    prismaMock.proposalRevision.findFirst.mockResolvedValue(
      revisionRow({ status: "ISSUED" }),
    );
    prismaMock.proposalAcceptance.findFirst.mockResolvedValueOnce({
      id: "acceptance-1",
      workspaceId: WORKSPACE_A,
      revisionId: REVISION_ID,
    });

    await expect(
      declineProposalRevision(userAdmin, PROPOSAL_ID, { reason: "Дорого" }),
    ).rejects.toMatchObject({ code: "CONFLICT", status: 409 });

    expect(prismaMock.$queryRaw).toHaveBeenCalled();
    expect(prismaMock.proposalRevision.update).not.toHaveBeenCalled();
    expect(prismaMock.activityLog.create).not.toHaveBeenCalled();
  });

  it("rejects expire when the revision status changed inside the transaction", async () => {
    prismaMock.proposal.findFirst.mockResolvedValue(
      proposalRow({ status: "ISSUED" }),
    );
    prismaMock.proposalRevision.findFirst.mockResolvedValue(
      revisionRow({ status: "DECLINED" }),
    );

    await expect(
      expireProposalRevision(userAdmin, PROPOSAL_ID, {}),
    ).rejects.toMatchObject({ code: "CONFLICT", status: 409 });

    expect(prismaMock.$queryRaw).toHaveBeenCalled();
    expect(prismaMock.proposalRevision.update).not.toHaveBeenCalled();
    expect(prismaMock.activityLog.create).not.toHaveBeenCalled();
  });

  it("reads the revision only inside the current Workspace", async () => {
    prismaMock.proposal.findFirst.mockResolvedValue(
      proposalRow({ status: "ISSUED" }),
    );
    prismaMock.proposalRevision.findFirst.mockResolvedValue(null);

    await expect(
      acceptProposalRevision(userAdmin, PROPOSAL_ID, { method: "EMAIL" }),
    ).rejects.toMatchObject({ code: "NOT_FOUND", status: 404 });

    expect(lastCallWhere(prismaMock.proposalRevision.findFirst)).toMatchObject({
      workspaceId: WORKSPACE_A,
      proposalId: PROPOSAL_ID,
    });
    expect(prismaMock.proposalAcceptance.findFirst).not.toHaveBeenCalled();
  });
});

describe("Proposal service: validity decisions", () => {
  function issuedProposal() {
    return proposalRow({ status: "ISSUED", currentRevisionId: REVISION_ID });
  }

  it("accepts a backdated acceptance within the validUntil UTC date", async () => {
    prismaMock.proposal.findFirst.mockResolvedValue(issuedProposal());
    prismaMock.proposalRevision.findFirst.mockResolvedValue(
      revisionRow({
        status: "ISSUED",
        validUntil: new Date("2026-11-20T00:00:00.000Z"),
      }),
    );

    await acceptProposalRevision(userAdmin, PROPOSAL_ID, {
      method: "EMAIL",
      acceptedAt: new Date("2026-11-20T23:59:59.000Z"),
    });

    expect(prismaMock.proposalAcceptance.create).toHaveBeenCalled();
  });

  it("rejects acceptance at 00:00 UTC the day after validUntil", async () => {
    prismaMock.proposal.findFirst.mockResolvedValue(issuedProposal());
    prismaMock.proposalRevision.findFirst.mockResolvedValue(
      revisionRow({
        status: "ISSUED",
        validUntil: new Date("2026-11-20T00:00:00.000Z"),
      }),
    );

    await expect(
      acceptProposalRevision(userAdmin, PROPOSAL_ID, {
        method: "EMAIL",
        acceptedAt: new Date("2026-11-21T00:00:00.000Z"),
      }),
    ).rejects.toMatchObject({ code: "CONFLICT", status: 409 });

    expect(prismaMock.proposalAcceptance.create).not.toHaveBeenCalled();
  });

  it("accepts without validUntil", async () => {
    prismaMock.proposal.findFirst.mockResolvedValue(issuedProposal());
    prismaMock.proposalRevision.findFirst.mockResolvedValue(
      revisionRow({ status: "ISSUED", validUntil: null }),
    );

    await acceptProposalRevision(userAdmin, PROPOSAL_ID, {
      method: "EMAIL",
      acceptedAt: new Date("2026-11-20T12:30:00.000Z"),
    });

    expect(prismaMock.proposalAcceptance.create).toHaveBeenCalled();
  });

  it("rejects a future acceptance timestamp", async () => {
    prismaMock.proposal.findFirst.mockResolvedValue(issuedProposal());
    prismaMock.proposalRevision.findFirst.mockResolvedValue(
      revisionRow({ status: "ISSUED", validUntil: null }),
    );

    await expect(
      acceptProposalRevision(userAdmin, PROPOSAL_ID, {
        method: "EMAIL",
        acceptedAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
      }),
    ).rejects.toMatchObject({ code: "CONFLICT", status: 409 });

    expect(prismaMock.proposalAcceptance.create).not.toHaveBeenCalled();
  });

  it("rejects expire without validUntil", async () => {
    prismaMock.proposal.findFirst.mockResolvedValue(issuedProposal());
    prismaMock.proposalRevision.findFirst.mockResolvedValue(
      revisionRow({ status: "ISSUED", validUntil: null }),
    );

    await expect(
      expireProposalRevision(userAdmin, PROPOSAL_ID, {}),
    ).rejects.toMatchObject({ code: "CONFLICT", status: 409 });

    expect(prismaMock.proposalRevision.update).not.toHaveBeenCalled();
  });

  it("rejects expire before 00:00 UTC the day after validUntil", async () => {
    prismaMock.proposal.findFirst.mockResolvedValue(issuedProposal());
    prismaMock.proposalRevision.findFirst.mockResolvedValue(
      revisionRow({
        status: "ISSUED",
        validUntil: new Date("2099-01-01T00:00:00.000Z"),
      }),
    );

    await expect(
      expireProposalRevision(userAdmin, PROPOSAL_ID, {}),
    ).rejects.toMatchObject({ code: "CONFLICT", status: 409 });

    expect(prismaMock.proposalRevision.update).not.toHaveBeenCalled();
  });

  it("allows expire after the validUntil UTC date has ended", async () => {
    prismaMock.proposal.findFirst.mockResolvedValue(issuedProposal());
    prismaMock.proposalRevision.findFirst.mockResolvedValue(
      revisionRow({
        status: "ISSUED",
        validUntil: new Date("2026-11-20T00:00:00.000Z"),
      }),
    );

    await expireProposalRevision(userAdmin, PROPOSAL_ID, {});

    expect(prismaMock.proposalRevision.update).toHaveBeenCalledWith({
      where: { id: REVISION_ID },
      data: { status: "EXPIRED" },
    });
  });
});

describe("Proposal service: aggregate transition guards", () => {
  it("rejects a stale target revision before locking the revision", async () => {
    prismaMock.proposal.findFirst.mockResolvedValue(
      proposalRow({ status: "ISSUED", currentRevisionId: REVISION_ID }),
    );

    await expect(
      declineProposalRevision(userAdmin, PROPOSAL_ID, {
        revisionId: "revision-old",
        reason: "Дорого",
      }),
    ).rejects.toMatchObject({ code: "CONFLICT", status: 409 });

    expect(prismaMock.proposalRevision.findFirst).not.toHaveBeenCalled();
    expect(prismaMock.proposalRevision.update).not.toHaveBeenCalled();
  });

  it("rejects a transition when the proposal aggregate is not ISSUED", async () => {
    prismaMock.proposal.findFirst.mockResolvedValue(
      proposalRow({ status: "ACCEPTED", currentRevisionId: REVISION_ID }),
    );

    await expect(
      declineProposalRevision(userAdmin, PROPOSAL_ID, { reason: "Дорого" }),
    ).rejects.toMatchObject({ code: "CONFLICT", status: 409 });

    expect(prismaMock.proposalRevision.findFirst).not.toHaveBeenCalled();
    expect(prismaMock.proposalRevision.update).not.toHaveBeenCalled();
  });
});

describe("Proposal service: client options", () => {
  it("sanitizes foreign Contact.companyId using a workspace-scoped company query", async () => {
    prismaMock.company.findMany.mockResolvedValueOnce([]);
    prismaMock.contact.findMany.mockResolvedValueOnce([
      {
        id: CONTACT_A,
        name: "Client A",
        companyId: COMPANY_A,
        position: null,
        inn: null,
        address: null,
        email: null,
        phone: null,
      },
      {
        id: "contact-b",
        name: "Client B",
        companyId: COMPANY_B,
        position: null,
        inn: null,
        address: null,
        email: null,
        phone: null,
      },
    ]);
    prismaMock.company.findMany.mockResolvedValueOnce([
      { id: COMPANY_A, workspaceId: WORKSPACE_A },
      { id: COMPANY_B, workspaceId: WORKSPACE_B },
    ]);

    const result = await listProposalClientOptions(userAdmin);

    expect(prismaMock.company.findMany).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        where: {
          workspaceId: WORKSPACE_A,
          id: { in: [COMPANY_A, COMPANY_B] },
        },
      }),
    );
    expect(result.contacts[0]?.companyId).toBe(COMPANY_A);
    expect(result.contacts[1]?.companyId).toBeNull();
  });
});

describe("Proposal service: Order relation visibility by role", () => {
  const listQuery = {
    page: 1,
    limit: 20,
    search: "",
    sort: "createdAt:desc",
  };

  it("omits list Order summaries for OPERATOR without querying orders", async () => {
    prismaMock.proposal.findMany.mockResolvedValueOnce([
      proposalRow({ currentRevisionId: REVISION_ID }),
    ]);
    prismaMock.proposal.count.mockResolvedValueOnce(1);
    prismaMock.proposalRevision.findMany.mockResolvedValueOnce([
      revisionSummaryRow(),
    ]);

    const result = await listProposals(userOperator, listQuery);

    expect(prismaMock.order.findMany).not.toHaveBeenCalled();
    expect(result.items[0]?.currentRevision).not.toHaveProperty("order");
    expect(JSON.stringify(result)).not.toContain("order");
  });

  it("omits detail Orders and revision Order summaries for OPERATOR", async () => {
    prismaMock.proposal.findFirst.mockResolvedValueOnce(
      proposalRow({ revisions: [] }),
    );
    prismaMock.proposalRevision.findFirst.mockResolvedValueOnce(revisionRow());

    const proposal = await getProposal(userOperator, PROPOSAL_ID);

    const call = prismaMock.proposal.findFirst.mock.calls.at(-1)?.[0] as {
      include?: Record<string, unknown>;
    };

    expect(call.include).not.toHaveProperty("orders");
    expect(prismaMock.order.findMany).not.toHaveBeenCalled();
    expect(proposal).not.toBeNull();
    expect(proposal).not.toHaveProperty("orders");
    expect(proposal?.currentRevision).not.toHaveProperty("order");
  });

  it("does not reveal Order existence when OPERATOR cannot create a revision", async () => {
    prismaMock.proposal.findFirst.mockResolvedValue(
      proposalRow({ currentRevisionId: REVISION_ID }),
    );
    prismaMock.proposalRevision.findFirst.mockResolvedValue(
      revisionRow({ status: "ISSUED" }),
    );
    prismaMock.proposalRevision.findMany.mockResolvedValueOnce([
      { id: REVISION_ID, revisionNumber: 1 },
    ]);
    prismaMock.order.findFirst.mockResolvedValueOnce({
      id: "order-1",
      workspaceId: WORKSPACE_A,
      proposalId: PROPOSAL_ID,
      acceptedRevisionId: REVISION_ID,
    });

    const error = await createNewProposalRevision(userOperator, PROPOSAL_ID).catch(
      (caught: unknown) => caught,
    );

    expect(error).toMatchObject({
      code: "CONFLICT",
      status: 409,
      message: "Создание новой редакции для этого КП невозможно.",
    });
    expect(JSON.stringify(error)).not.toContain("заказ");
    expect(prismaMock.proposalRevision.create).not.toHaveBeenCalled();
  });

  it("locks Proposal, then ProposalRevision, then checks scoped Orders inside one transaction", async () => {
    prismaMock.proposal.findFirst.mockResolvedValue(
      proposalRow({ currentRevisionId: REVISION_ID }),
    );
    prismaMock.proposalRevision.findFirst.mockResolvedValue(
      revisionRow({ status: "ISSUED", items: [itemRow()] }),
    );
    prismaMock.proposalRevision.findMany.mockResolvedValueOnce([
      { id: REVISION_ID, revisionNumber: 1 },
    ]);

    await createNewProposalRevision(userAdmin, PROPOSAL_ID);

    const rawStatements = prismaMock.$queryRaw.mock.calls.map((call) =>
      String((call[0] as TemplateStringsArray).join("?")),
    );

    expect(rawStatements[0]).toContain('FROM "Proposal"');
    expect(rawStatements[1]).toContain('FROM "ProposalRevision"');

    const proposalLockOrder = prismaMock.$queryRaw.mock.invocationCallOrder[0];
    const revisionLockOrder = prismaMock.$queryRaw.mock.invocationCallOrder[1];
    const orderLookupOrder =
      prismaMock.order.findFirst.mock.invocationCallOrder[0];
    const revisionCreateOrder =
      prismaMock.proposalRevision.create.mock.invocationCallOrder[0];

    expect(proposalLockOrder).toBeDefined();
    expect(revisionLockOrder).toBeDefined();
    expect(orderLookupOrder).toBeDefined();
    expect(revisionCreateOrder).toBeDefined();

    expect(proposalLockOrder!).toBeLessThan(revisionLockOrder!);
    expect(revisionLockOrder!).toBeLessThan(orderLookupOrder!);
    expect(orderLookupOrder!).toBeLessThan(revisionCreateOrder!);
    expect(prismaMock.proposalRevision.create).toHaveBeenCalled();
  });
});
