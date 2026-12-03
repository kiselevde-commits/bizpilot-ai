import { beforeEach, describe, expect, it, vi } from "vitest";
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
    company: {
      findMany: vi.fn(),
      findFirst: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
      count: vi.fn(),
    },
    contact: {
      findFirst: vi.fn(),
      findMany: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
      delete: vi.fn(),
      count: vi.fn(),
      groupBy: vi.fn(),
    },
    activityLog: {
      create: vi.fn(),
      findMany: vi.fn(),
    },
    proposal: {
      count: vi.fn(),
      groupBy: vi.fn(),
    },
    proposalRevision: {
      findMany: vi.fn(),
    },
    order: {
      count: vi.fn(),
      groupBy: vi.fn(),
    },
    lead: {
      count: vi.fn(),
      groupBy: vi.fn(),
    },
    task: {
      count: vi.fn(),
      groupBy: vi.fn(),
    },
    user: {
      findMany: vi.fn(),
    },
    $transaction: vi.fn(),
  },
}));

import { prisma } from "@/lib/database/prisma";
import {
  createCompany,
  deleteCompany,
  getCompany,
  listCompanies,
  updateCompany,
} from "@/services/company.service";
import {
  createContact,
  deleteContact,
  getContact,
  listContacts,
  updateContact,
} from "@/services/contact.service";

type MockFn = ReturnType<typeof vi.fn>;

type PrismaMock = {
  company: {
    findMany: MockFn;
    findFirst: MockFn;
    create: MockFn;
    update: MockFn;
    delete: MockFn;
    count: MockFn;
  };
  contact: {
    findFirst: MockFn;
    findMany: MockFn;
    create: MockFn;
    update: MockFn;
    updateMany: MockFn;
    delete: MockFn;
    count: MockFn;
    groupBy: MockFn;
  };
  activityLog: {
    create: MockFn;
    findMany: MockFn;
  };
  proposal: {
    count: MockFn;
    groupBy: MockFn;
  };
  proposalRevision: {
    findMany: MockFn;
  };
  order: {
    count: MockFn;
    groupBy: MockFn;
  };
  lead: {
    count: MockFn;
    groupBy: MockFn;
  };
  task: {
    count: MockFn;
    groupBy: MockFn;
  };
  user: {
    findMany: MockFn;
  };
  $transaction: MockFn;
};

const prismaMock = prisma as unknown as PrismaMock;

const WORKSPACE_A = "workspace-a";
const WORKSPACE_B = "workspace-b";
const USER_A = "user-a";
const COMPANY_A = "company-a";
const COMPANY_B = "company-b";
const CONTACT_A = "contact-a";

const userA: SessionUser = {
  id: USER_A,
  name: "User A",
  email: "user-a@example.test",
  role: "ADMIN",
  workspaceId: WORKSPACE_A,
  workspaceName: "Workspace A",
};

const userManager: SessionUser = {
  ...userA,
  id: "user-manager",
  name: "Manager A",
  email: "manager-a@example.test",
  role: "MANAGER",
};

const userOperator: SessionUser = {
  ...userA,
  id: "user-operator",
  name: "Operator A",
  email: "operator-a@example.test",
  role: "OPERATOR",
};

const NOW = new Date("2026-11-24T00:00:00.000Z");

function companyRow(
  id: string,
  workspaceId = WORKSPACE_A,
  overrides: Record<string, unknown> = {},
) {
  return {
    id,
    workspaceId,
    name: "Acme",
    legalName: null,
    inn: null,
    kpp: null,
    ogrn: null,
    email: null,
    phone: null,
    emailNormalized: null,
    phoneNormalized: null,
    website: null,
    legalAddress: null,
    actualAddress: null,
    bankName: null,
    bik: null,
    correspondentAccount: null,
    checkingAccount: null,
    notes: null,
    status: "ACTIVE",
    createdById: USER_A,
    updatedById: USER_A,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

function contactRow(
  id: string,
  workspaceId = WORKSPACE_A,
  overrides: Record<string, unknown> = {},
) {  return {
    id,
    workspaceId,
    name: "Client",
    company: null,
    position: null,
    inn: null,
    address: null,
    companyId: null,
    email: null,
    phone: null,
    emailNormalized: null,
    phoneNormalized: null,
    notes: null,
    status: "NEW",
    createdById: USER_A,
    updatedById: USER_A,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

function actorRow(
  id = USER_A,
  workspaceId = WORKSPACE_A,
  overrides: Record<string, unknown> = {},
) {
  return {
    id,
    name: "User A",
    email: "user-a@example.test",
    workspaceId,
    ...overrides,
  };
}

function lastWriteData(mock: MockFn): Record<string, unknown> {
  const call = mock.mock.calls.at(-1)?.[0] as { data?: Record<string, unknown> } | undefined;

  return call?.data ?? {};
}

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
      where.id === COMPANY_A && where.workspaceId === WORKSPACE_A
        ? companyRow(COMPANY_A)
        : null,
  );
  prismaMock.company.create.mockImplementation(
    async ({ data }: { data: Record<string, unknown> }) =>
      companyRow(COMPANY_A, WORKSPACE_A, data),
  );
  prismaMock.company.update.mockImplementation(
    async ({ data }: { data: Record<string, unknown> }) =>
      companyRow(COMPANY_A, WORKSPACE_A, data),
  );
  prismaMock.company.delete.mockResolvedValue({});
  prismaMock.company.count.mockResolvedValue(0);

  prismaMock.contact.findMany.mockResolvedValue([]);
  prismaMock.contact.create.mockImplementation(
    async ({ data }: { data: Record<string, unknown> }) =>
      contactRow(CONTACT_A, WORKSPACE_A, data),
  );
  prismaMock.contact.update.mockImplementation(
    async ({ data }: { data: Record<string, unknown> }) =>
      contactRow(CONTACT_A, WORKSPACE_A, data),
  );
  prismaMock.contact.updateMany.mockResolvedValue({ count: 0 });
  prismaMock.contact.delete.mockResolvedValue({});
  prismaMock.contact.count.mockResolvedValue(0);
  prismaMock.contact.groupBy.mockResolvedValue([]);

  prismaMock.activityLog.create.mockResolvedValue({});
  prismaMock.activityLog.findMany.mockResolvedValue([]);

  prismaMock.proposal.count.mockResolvedValue(0);
  prismaMock.proposal.groupBy.mockResolvedValue([]);
  prismaMock.proposalRevision.findMany.mockResolvedValue([]);
  prismaMock.order.count.mockResolvedValue(0);
  prismaMock.order.groupBy.mockResolvedValue([]);
  prismaMock.lead.count.mockResolvedValue(0);
  prismaMock.lead.groupBy.mockResolvedValue([]);
  prismaMock.task.count.mockResolvedValue(0);
  prismaMock.task.groupBy.mockResolvedValue([]);
  prismaMock.user.findMany.mockResolvedValue([]);
});

describe("Company service Workspace isolation", () => {
  it("creates a Company in the current Workspace with normalized contacts", async () => {
    const created = await createCompany(userA, {
      name: "  Acme  ",
      inn: "7701234567",
      email: "Info@Acme.RU",
      phone: "+7 (999) 123-45-67",
    });

    expect(created.id).toBe(COMPANY_A);

    expect(lastWriteData(prismaMock.company.create)).toMatchObject({
      name: "Acme",
      workspaceId: WORKSPACE_A,
      createdById: USER_A,
      updatedById: USER_A,
      status: "ACTIVE",
      emailNormalized: "info@acme.ru",
      phoneNormalized: "+79991234567",
    });

    expect(prismaMock.activityLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        workspaceId: WORKSPACE_A,
        entityType: "company",
        entityId: COMPANY_A,
        action: "company.created",
        actorId: USER_A,
      }),
    });
  });

  it("rejects an invalid INN before writing", async () => {
    await expect(
      createCompany(userA, { name: "Acme", inn: "123" }),
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR", status: 400 });

    expect(prismaMock.company.create).not.toHaveBeenCalled();
  });

  it("rejects a website with an unsafe scheme", async () => {
    await expect(
      createCompany(userA, { name: "Acme", website: "javascript:alert(1)" }),
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR", status: 400 });

    expect(prismaMock.company.create).not.toHaveBeenCalled();
  });

  it("reads a Company only inside the current Workspace", async () => {
    prismaMock.company.findFirst.mockImplementation(
      async ({ where }: { where: { id?: string; workspaceId?: string } }) =>
        where.id === COMPANY_A && where.workspaceId === WORKSPACE_A
          ? companyRow(COMPANY_A, WORKSPACE_A, {
              contacts: [],
              proposals: [],
              orders: [],
            })
          : null,
    );

    const found = await getCompany(userA, COMPANY_A);

    expect(found?.id).toBe(COMPANY_A);
    expect(prismaMock.company.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: COMPANY_A, workspaceId: WORKSPACE_A },
        include: expect.objectContaining({
          contacts: expect.objectContaining({ where: { workspaceId: WORKSPACE_A } }),
          proposals: expect.objectContaining({ where: { workspaceId: WORKSPACE_A } }),
          orders: expect.objectContaining({ where: { workspaceId: WORKSPACE_A } }),
        }),
      }),
    );
    expect(prismaMock.activityLog.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          workspaceId: WORKSPACE_A,
          entityType: "company",
          entityId: COMPANY_A,
        },
      }),
    );

    await expect(getCompany(userA, COMPANY_B)).resolves.toBeNull();
  });

  it("scopes Company list counters to the current Workspace", async () => {
    prismaMock.company.findMany.mockResolvedValueOnce([
      companyRow(COMPANY_A, WORKSPACE_A),
    ]);
    prismaMock.company.count.mockResolvedValueOnce(1);
    prismaMock.contact.groupBy.mockResolvedValueOnce([
      { companyId: COMPANY_A, _count: { _all: 2 } },
    ]);
    prismaMock.proposal.groupBy.mockResolvedValueOnce([
      { companyId: COMPANY_A, _count: { _all: 3 } },
    ]);
    prismaMock.order.groupBy.mockResolvedValueOnce([
      { companyId: COMPANY_A, _count: { _all: 4 } },
    ]);

    const result = await listCompanies(userA, {
      page: 1,
      limit: 20,
      search: "",
      sort: "createdAt:desc",
    });

    expect(prismaMock.contact.groupBy).toHaveBeenCalledWith(
      expect.objectContaining({
        by: ["companyId"],
        where: { workspaceId: WORKSPACE_A, companyId: { in: [COMPANY_A] } },
      }),
    );
    expect(prismaMock.proposal.groupBy).toHaveBeenCalledWith(
      expect.objectContaining({
        by: ["companyId"],
        where: { workspaceId: WORKSPACE_A, companyId: { in: [COMPANY_A] } },
      }),
    );
    expect(prismaMock.order.groupBy).toHaveBeenCalledWith(
      expect.objectContaining({
        by: ["companyId"],
        where: { workspaceId: WORKSPACE_A, companyId: { in: [COMPANY_A] } },
      }),
    );
    expect(result.items[0]?._count).toEqual({
      contacts: 2,
      proposals: 3,
      orders: 4,
    });
  });

  it("does not expose Company actors or scalar actor IDs from another Workspace", async () => {
    prismaMock.company.findMany.mockResolvedValueOnce([
      companyRow(COMPANY_A, WORKSPACE_A, {
        createdById: "user-b",
        updatedById: "user-b",
      }),
    ]);
    prismaMock.company.count.mockResolvedValueOnce(1);
    prismaMock.user.findMany.mockResolvedValueOnce([
      actorRow("user-b", WORKSPACE_B),
    ]);

    const result = await listCompanies(userA, {
      page: 1,
      limit: 20,
      search: "",
      sort: "createdAt:desc",
    });

    expect(prismaMock.user.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          workspaceId: WORKSPACE_A,
          id: { in: ["user-b"] },
        },
      }),
    );
    expect(result.items[0]?.createdBy).toBeNull();
    expect(result.items[0]?.updatedBy).toBeNull();
    expect(result.items[0]?.createdById).toBeNull();
    expect(result.items[0]?.updatedById).toBeNull();
    expect(JSON.stringify(result.items[0])).not.toContain("user-b");
  });

  it("composes Company proposal current revisions from scoped queries", async () => {
    prismaMock.company.findFirst.mockResolvedValueOnce(
      companyRow(COMPANY_A, WORKSPACE_A, {
        contacts: [],
        orders: [],
        proposals: [
          {
            id: "proposal-1",
            number: "КП-2026-0001",
            title: "CRM",
            status: "ISSUED",
            currency: "RUB",
            currentRevisionId: "revision-1",
            createdAt: NOW,
          },
        ],
      }),
    );
    prismaMock.proposalRevision.findMany.mockResolvedValueOnce([
      {
        id: "revision-1",
        workspaceId: WORKSPACE_A,
        proposalId: "proposal-1",
        totalAmount: 1000,
        revisionNumber: 2,
      },
    ]);

    const company = await getCompany(userA, COMPANY_A);

    expect(prismaMock.proposalRevision.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          workspaceId: WORKSPACE_A,
          proposalId: { in: ["proposal-1"] },
          id: { in: ["revision-1"] },
        },
      }),
    );
    expect(company?.proposals[0]?.currentRevision).toEqual({
      totalAmount: 1000,
      revisionNumber: 2,
    });
    expect(company?.proposals[0]).not.toHaveProperty("currentRevisionId");
  });

  it("does not expose a foreign current revision on a Company proposal", async () => {
    prismaMock.company.findFirst.mockResolvedValueOnce(
      companyRow(COMPANY_A, WORKSPACE_A, {
        contacts: [],
        orders: [],
        proposals: [
          {
            id: "proposal-1",
            number: "КП-2026-0001",
            title: "CRM",
            status: "ISSUED",
            currency: "RUB",
            currentRevisionId: "revision-b",
            createdAt: NOW,
          },
        ],
      }),
    );
    prismaMock.proposalRevision.findMany.mockResolvedValueOnce([
      {
        id: "revision-b",
        workspaceId: WORKSPACE_B,
        proposalId: "proposal-1",
        totalAmount: 1000,
        revisionNumber: 2,
      },
    ]);

    const company = await getCompany(userA, COMPANY_A);

    expect(company?.proposals[0]?.currentRevision).toBeNull();
  });

  it("does not expose Company actors or activity actors from another Workspace", async () => {
    prismaMock.company.findFirst.mockResolvedValueOnce(
      companyRow(COMPANY_A, WORKSPACE_A, {
        createdById: "user-b",
        updatedById: "user-b",
        contacts: [],
        proposals: [],
        orders: [],
      }),
    );
    prismaMock.activityLog.findMany.mockResolvedValueOnce([
      {
        id: "log-1",
        workspaceId: WORKSPACE_A,
        entityType: "company",
        entityId: COMPANY_A,
        action: "company.created",
        actorId: "user-b",
        metadata: null,
        createdAt: NOW,
      },
    ]);
    prismaMock.user.findMany.mockResolvedValueOnce([
      actorRow("user-b", WORKSPACE_B),
    ]);

    const company = await getCompany(userA, COMPANY_A);

    expect(prismaMock.user.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          workspaceId: WORKSPACE_A,
          id: { in: ["user-b"] },
        },
      }),
    );
    expect(company?.createdBy).toBeNull();
    expect(company?.updatedBy).toBeNull();
    expect(company?.createdById).toBeNull();
    expect(company?.updatedById).toBeNull();
    expect(company?.activityLogs[0]?.actor).toBeNull();
    expect(company?.activityLogs[0]?.actorId).toBeNull();
  });

  it("rejects updates for a Company from another Workspace", async () => {
    await expect(
      updateCompany(userA, COMPANY_B, { name: "Foreign rename" }),
    ).rejects.toMatchObject({ code: "NOT_FOUND", status: 404 });

    expect(prismaMock.company.update).not.toHaveBeenCalled();
    expect(prismaMock.activityLog.create).not.toHaveBeenCalled();
  });

  it("updates a Company and keeps linked contact text in sync", async () => {
    await updateCompany(userA, COMPANY_A, { name: "Acme New" });

    expect(lastWriteData(prismaMock.company.update)).toMatchObject({
      name: "Acme New",
      updatedById: USER_A,
    });
    expect(prismaMock.contact.updateMany).toHaveBeenCalledWith({
      where: { companyId: COMPANY_A, workspaceId: WORKSPACE_A },
      data: { company: "Acme New" },
    });
    expect(prismaMock.activityLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        workspaceId: WORKSPACE_A,
        entityType: "company",
        entityId: COMPANY_A,
        action: "company.updated",
      }),
    });
  });

  it("rejects deleting a Company from another Workspace", async () => {
    await expect(deleteCompany(userA, COMPANY_B)).rejects.toMatchObject({
      code: "NOT_FOUND",
      status: 404,
    });

    expect(prismaMock.company.delete).not.toHaveBeenCalled();
  });

  it("blocks deleting a Company that still has linked entities", async () => {
    prismaMock.company.findFirst.mockResolvedValueOnce(
      companyRow(COMPANY_A, WORKSPACE_A),
    );
    prismaMock.proposal.count.mockResolvedValueOnce(1);

    await expect(deleteCompany(userA, COMPANY_A)).rejects.toMatchObject({
      code: "ENTITY_IN_USE",
      status: 409,
    });

    expect(prismaMock.contact.count).toHaveBeenCalledWith({
      where: { workspaceId: WORKSPACE_A, companyId: COMPANY_A },
    });
    expect(prismaMock.proposal.count).toHaveBeenCalledWith({
      where: { workspaceId: WORKSPACE_A, companyId: COMPANY_A },
    });
    expect(prismaMock.order.count).toHaveBeenCalledWith({
      where: { workspaceId: WORKSPACE_A, companyId: COMPANY_A },
    });
    expect(prismaMock.company.delete).not.toHaveBeenCalled();
  });

  it("deletes an unused Company and records the activity log", async () => {
    prismaMock.company.findFirst.mockResolvedValueOnce(
      companyRow(COMPANY_A, WORKSPACE_A),
    );

    await deleteCompany(userA, COMPANY_A);

    expect(prismaMock.company.delete).toHaveBeenCalledWith({
      where: { id: COMPANY_A },
    });
    expect(prismaMock.activityLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        workspaceId: WORKSPACE_A,
        entityType: "company",
        entityId: COMPANY_A,
        action: "company.deleted",
      }),
    });
  });

  it("forbids OPERATOR from deleting a Company before any query", async () => {
    await expect(deleteCompany(userOperator, COMPANY_A)).rejects.toMatchObject({
      code: "FORBIDDEN",
      status: 403,
    });

    expect(prismaMock.company.findFirst).not.toHaveBeenCalled();
    expect(prismaMock.company.delete).not.toHaveBeenCalled();
    expect(prismaMock.activityLog.create).not.toHaveBeenCalled();
  });

  it("allows MANAGER to delete an unused Company", async () => {
    prismaMock.company.findFirst.mockResolvedValueOnce(
      companyRow(COMPANY_A, WORKSPACE_A),
    );

    await deleteCompany(userManager, COMPANY_A);

    expect(prismaMock.company.delete).toHaveBeenCalledWith({
      where: { id: COMPANY_A },
    });
  });
});

describe("Contact Company link Workspace isolation", () => {
  it("rejects linking a Contact to a Company from another Workspace on create", async () => {
    await expect(
      createContact(userA, {
        name: "Client",
        companyId: COMPANY_B,
        phone: "+79990000000",
      }),
    ).rejects.toMatchObject({ code: "NOT_FOUND", status: 404 });

    expect(prismaMock.company.findFirst).toHaveBeenCalledWith({
      where: { id: COMPANY_B, workspaceId: WORKSPACE_A },
      select: { id: true, name: true },
    });
    expect(prismaMock.contact.create).not.toHaveBeenCalled();
    expect(prismaMock.activityLog.create).not.toHaveBeenCalled();
  });

  it("links a Contact to a Company in the same Workspace and mirrors its name", async () => {
    const { contact } = await createContact(userA, {
      name: "Client",
      companyId: COMPANY_A,
      phone: "+79990000000",
    });

    expect(contact.id).toBe(CONTACT_A);
    expect(lastWriteData(prismaMock.contact.create)).toMatchObject({
      workspaceId: WORKSPACE_A,
      companyId: COMPANY_A,
      company: "Acme",
    });
  });

  it("rejects linking a Contact to a foreign Company on update", async () => {
    prismaMock.contact.findFirst.mockResolvedValueOnce(contactRow(CONTACT_A));

    await expect(
      updateContact(userA, CONTACT_A, { companyId: COMPANY_B }),
    ).rejects.toMatchObject({ code: "NOT_FOUND", status: 404 });

    expect(prismaMock.company.findFirst).toHaveBeenCalledWith({
      where: { id: COMPANY_B, workspaceId: WORKSPACE_A },
      select: { id: true, name: true },
    });
    expect(prismaMock.contact.update).not.toHaveBeenCalled();
    expect(prismaMock.activityLog.create).not.toHaveBeenCalled();
  });

  it("clears the Company link with an explicit null", async () => {
    prismaMock.contact.findFirst.mockResolvedValueOnce(contactRow(CONTACT_A));

    await updateContact(userA, CONTACT_A, { companyId: null });

    expect(lastWriteData(prismaMock.contact.update)).toMatchObject({
      companyId: null,
      updatedById: USER_A,
    });
  });

  it("rejects deleting a Contact that has proposals or orders", async () => {
    prismaMock.contact.findFirst.mockResolvedValueOnce(
      contactRow(CONTACT_A, WORKSPACE_A),
    );
    prismaMock.proposal.count.mockResolvedValueOnce(1);

    await expect(deleteContact(userA, CONTACT_A)).rejects.toMatchObject({
      code: "ENTITY_IN_USE",
      status: 409,
    });

    expect(prismaMock.lead.count).toHaveBeenCalledWith({
      where: { workspaceId: WORKSPACE_A, contactId: CONTACT_A },
    });
    expect(prismaMock.task.count).toHaveBeenCalledWith({
      where: { workspaceId: WORKSPACE_A, contactId: CONTACT_A },
    });
    expect(prismaMock.proposal.count).toHaveBeenCalledWith({
      where: { workspaceId: WORKSPACE_A, contactId: CONTACT_A },
    });
    expect(prismaMock.order.count).toHaveBeenCalledWith({
      where: { workspaceId: WORKSPACE_A, contactId: CONTACT_A },
    });
    expect(prismaMock.contact.delete).not.toHaveBeenCalled();
  });

  it("deletes an unused Contact and records the activity log", async () => {
    prismaMock.contact.findFirst.mockResolvedValueOnce(
      contactRow(CONTACT_A, WORKSPACE_A),
    );

    await deleteContact(userA, CONTACT_A);

    expect(prismaMock.contact.delete).toHaveBeenCalledWith({
      where: { id: CONTACT_A },
    });
    expect(prismaMock.activityLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        workspaceId: WORKSPACE_A,
        entityType: "contact",
        entityId: CONTACT_A,
        action: "contact.deleted",
      }),
    });
  });

  it("forbids OPERATOR from deleting a Contact before any query", async () => {
    await expect(deleteContact(userOperator, CONTACT_A)).rejects.toMatchObject({
      code: "FORBIDDEN",
      status: 403,
    });

    expect(prismaMock.contact.findFirst).not.toHaveBeenCalled();
    expect(prismaMock.contact.delete).not.toHaveBeenCalled();
    expect(prismaMock.activityLog.create).not.toHaveBeenCalled();
  });

  it("allows MANAGER to delete an unused Contact", async () => {
    prismaMock.contact.findFirst.mockResolvedValueOnce(
      contactRow(CONTACT_A, WORKSPACE_A),
    );

    await deleteContact(userManager, CONTACT_A);

    expect(prismaMock.contact.delete).toHaveBeenCalledWith({
      where: { id: CONTACT_A },
    });
  });
});

describe("Contact relation reads", () => {
  it("includes company and commercial counters in the list query", async () => {
    prismaMock.contact.findMany.mockResolvedValueOnce([
      contactRow(CONTACT_A, WORKSPACE_A, {
        companyId: COMPANY_A,
      }),
    ]);
    prismaMock.contact.count.mockResolvedValueOnce(1);
    prismaMock.company.findMany.mockResolvedValueOnce([
      {
        id: COMPANY_A,
        name: "Acme",
        inn: null,
        workspaceId: WORKSPACE_A,
      },
    ]);
    prismaMock.lead.groupBy.mockResolvedValueOnce([
      { contactId: CONTACT_A, _count: { _all: 1 } },
    ]);
    prismaMock.task.groupBy.mockResolvedValueOnce([
      { contactId: CONTACT_A, _count: { _all: 2 } },
    ]);
    prismaMock.proposal.groupBy.mockResolvedValueOnce([
      { contactId: CONTACT_A, _count: { _all: 3 } },
    ]);
    prismaMock.order.groupBy.mockResolvedValueOnce([
      { contactId: CONTACT_A, _count: { _all: 4 } },
    ]);

    const result = await listContacts(userA, {
      page: 1,
      limit: 20,
      search: "",
      sort: "createdAt:desc",
    });

    expect(prismaMock.contact.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { workspaceId: WORKSPACE_A },
      }),
    );
    expect(prismaMock.contact.findMany).toHaveBeenCalledWith(
      expect.not.objectContaining({
        include: expect.anything(),
      }),
    );
    expect(prismaMock.company.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          workspaceId: WORKSPACE_A,
          id: { in: [COMPANY_A] },
        },
      }),
    );
    expect(prismaMock.lead.groupBy).toHaveBeenCalledWith(
      expect.objectContaining({
        by: ["contactId"],
        where: { workspaceId: WORKSPACE_A, contactId: { in: [CONTACT_A] } },
      }),
    );
    expect(prismaMock.task.groupBy).toHaveBeenCalledWith(
      expect.objectContaining({
        by: ["contactId"],
        where: { workspaceId: WORKSPACE_A, contactId: { in: [CONTACT_A] } },
      }),
    );
    expect(prismaMock.proposal.groupBy).toHaveBeenCalledWith(
      expect.objectContaining({
        by: ["contactId"],
        where: { workspaceId: WORKSPACE_A, contactId: { in: [CONTACT_A] } },
      }),
    );
    expect(prismaMock.order.groupBy).toHaveBeenCalledWith(
      expect.objectContaining({
        by: ["contactId"],
        where: { workspaceId: WORKSPACE_A, contactId: { in: [CONTACT_A] } },
      }),
    );
    expect(result.items[0]?.companyEntity).toEqual({
      id: COMPANY_A,
      name: "Acme",
      inn: null,
    });
    expect(result.items[0]?.companyId).toBe(COMPANY_A);
    expect(result.items[0]?._count).toEqual({
      leads: 1,
      tasks: 2,
      proposals: 3,
      orders: 4,
    });
  });

  it("never exposes a foreign company on a contact row", async () => {
    prismaMock.contact.findMany.mockResolvedValueOnce([
      contactRow(CONTACT_A, WORKSPACE_A, {
        companyId: COMPANY_B,
      }),
    ]);
    prismaMock.contact.count.mockResolvedValueOnce(1);
    prismaMock.company.findMany.mockResolvedValueOnce([
      {
        id: COMPANY_B,
        name: "Foreign",
        inn: null,
        workspaceId: WORKSPACE_B,
      },
    ]);

    const result = await listContacts(userA, {
      page: 1,
      limit: 20,
      search: "",
      sort: "createdAt:desc",
    });

    expect(result.items[0]?.companyEntity).toBeNull();
    expect(result.items[0]?.companyId).toBeNull();
  });

  it("does not expose Contact actors or scalar actor IDs from another Workspace", async () => {
    prismaMock.contact.findMany.mockResolvedValueOnce([
      contactRow(CONTACT_A, WORKSPACE_A, {
        createdById: "user-b",
        updatedById: "user-b",
      }),
    ]);
    prismaMock.contact.count.mockResolvedValueOnce(1);
    prismaMock.user.findMany.mockResolvedValueOnce([
      actorRow("user-b", WORKSPACE_B),
    ]);

    const result = await listContacts(userA, {
      page: 1,
      limit: 20,
      search: "",
      sort: "createdAt:desc",
    });

    expect(prismaMock.user.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          workspaceId: WORKSPACE_A,
          id: { in: ["user-b"] },
        },
      }),
    );
    expect(result.items[0]?.createdBy).toBeNull();
    expect(result.items[0]?.updatedBy).toBeNull();
    expect(result.items[0]?.createdById).toBeNull();
    expect(result.items[0]?.updatedById).toBeNull();
    expect(JSON.stringify(result.items[0])).not.toContain("user-b");
  });

  it("loads contact detail relations and activity history", async () => {
    prismaMock.contact.findFirst.mockResolvedValueOnce(
      contactRow(CONTACT_A, WORKSPACE_A, {
        companyId: COMPANY_A,
        leads: [],
        tasks: [],
        proposals: [],
        orders: [],
      }),
    );

    const contact = await getContact(userA, CONTACT_A);

    expect(contact?.companyEntity).toEqual({
      id: COMPANY_A,
      name: "Acme",
      inn: null,
    });
    expect(prismaMock.contact.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: CONTACT_A, workspaceId: WORKSPACE_A },
        include: expect.objectContaining({
          proposals: expect.objectContaining({
            where: { workspaceId: WORKSPACE_A },
          }),
          orders: expect.objectContaining({
            where: { workspaceId: WORKSPACE_A },
          }),
        }),
      }),
    );
    expect(prismaMock.activityLog.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          workspaceId: WORKSPACE_A,
          entityType: "contact",
          entityId: CONTACT_A,
        },
      }),
    );
  });

  it("composes Contact proposal current revisions from scoped queries", async () => {
    prismaMock.contact.findFirst.mockResolvedValueOnce(
      contactRow(CONTACT_A, WORKSPACE_A, {
        companyEntity: null,
        leads: [],
        tasks: [],
        orders: [],
        proposals: [
          {
            id: "proposal-1",
            number: "КП-2026-0001",
            title: "CRM",
            status: "ISSUED",
            currency: "RUB",
            currentRevisionId: "revision-1",
            createdAt: NOW,
          },
        ],
      }),
    );
    prismaMock.proposalRevision.findMany.mockResolvedValueOnce([
      {
        id: "revision-1",
        workspaceId: WORKSPACE_A,
        proposalId: "proposal-1",
        totalAmount: 1000,
        revisionNumber: 2,
      },
    ]);

    const contact = await getContact(userA, CONTACT_A);

    expect(prismaMock.proposalRevision.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          workspaceId: WORKSPACE_A,
          proposalId: { in: ["proposal-1"] },
          id: { in: ["revision-1"] },
        },
      }),
    );
    expect(contact?.proposals[0]?.currentRevision).toEqual({
      totalAmount: 1000,
      revisionNumber: 2,
    });
    expect(contact?.proposals[0]).not.toHaveProperty("currentRevisionId");
  });

  it("does not expose a foreign current revision on a Contact proposal", async () => {
    prismaMock.contact.findFirst.mockResolvedValueOnce(
      contactRow(CONTACT_A, WORKSPACE_A, {
        leads: [],
        tasks: [],
        orders: [],
        proposals: [
          {
            id: "proposal-1",
            number: "КП-2026-0001",
            title: "CRM",
            status: "ISSUED",
            currency: "RUB",
            currentRevisionId: "revision-b",
            createdAt: NOW,
          },
        ],
      }),
    );
    prismaMock.proposalRevision.findMany.mockResolvedValueOnce([
      {
        id: "revision-b",
        workspaceId: WORKSPACE_B,
        proposalId: "proposal-1",
        totalAmount: 1000,
        revisionNumber: 2,
      },
    ]);

    const contact = await getContact(userA, CONTACT_A);

    expect(contact?.proposals[0]?.currentRevision).toBeNull();
  });

  it("does not expose foreign Contact actors, company or activity actors", async () => {
    prismaMock.contact.findFirst.mockResolvedValueOnce(
      contactRow(CONTACT_A, WORKSPACE_A, {
        companyId: COMPANY_B,
        createdById: "user-b",
        updatedById: "user-b",
        leads: [],
        tasks: [],
        proposals: [],
        orders: [],
      }),
    );
    prismaMock.company.findFirst.mockResolvedValueOnce(
      companyRow(COMPANY_B, WORKSPACE_B),
    );
    prismaMock.activityLog.findMany.mockResolvedValueOnce([
      {
        id: "log-1",
        workspaceId: WORKSPACE_A,
        entityType: "contact",
        entityId: CONTACT_A,
        action: "contact.created",
        actorId: "user-b",
        metadata: null,
        createdAt: NOW,
      },
    ]);
    prismaMock.user.findMany.mockResolvedValue([
      actorRow("user-b", WORKSPACE_B),
    ]);

    const contact = await getContact(userA, CONTACT_A);

    expect(prismaMock.user.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          workspaceId: WORKSPACE_A,
          id: { in: ["user-b"] },
        },
      }),
    );
    expect(contact?.companyId).toBeNull();
    expect(contact?.companyEntity).toBeNull();
    expect(contact?.createdBy).toBeNull();
    expect(contact?.updatedBy).toBeNull();
    expect(contact?.createdById).toBeNull();
    expect(contact?.updatedById).toBeNull();
    expect(contact?.activityLogs[0]?.actor).toBeNull();
    expect(contact?.activityLogs[0]?.actorId).toBeNull();
  });
});

describe("Order relation visibility by role", () => {
  it("omits Company order counters for OPERATOR without querying orders", async () => {
    prismaMock.company.findMany.mockResolvedValueOnce([
      companyRow(COMPANY_A, WORKSPACE_A),
    ]);
    prismaMock.company.count.mockResolvedValueOnce(1);

    const result = await listCompanies(userOperator, {
      page: 1,
      limit: 20,
      search: "",
      sort: "createdAt:desc",
    });

    expect(prismaMock.order.groupBy).not.toHaveBeenCalled();
    expect(result.items[0]?._count).toEqual({ contacts: 0, proposals: 0 });
    expect(result.items[0]?._count).not.toHaveProperty("orders");
  });

  it("omits Company orders for OPERATOR without including the relation", async () => {
    prismaMock.company.findFirst.mockResolvedValueOnce(
      companyRow(COMPANY_A, WORKSPACE_A, {
        contacts: [],
        proposals: [],
      }),
    );

    const company = await getCompany(userOperator, COMPANY_A);

    const call = prismaMock.company.findFirst.mock.calls.at(-1)?.[0] as {
      include?: Record<string, unknown>;
    };

    expect(call.include).not.toHaveProperty("orders");
    expect(company).not.toBeNull();
    expect(company).not.toHaveProperty("orders");
    expect(JSON.stringify(company)).not.toContain("order");
  });

  it("omits Contact order counters for OPERATOR without querying orders", async () => {
    prismaMock.contact.findMany.mockResolvedValueOnce([
      contactRow(CONTACT_A, WORKSPACE_A),
    ]);
    prismaMock.contact.count.mockResolvedValueOnce(1);

    const result = await listContacts(userOperator, {
      page: 1,
      limit: 20,
      search: "",
      sort: "createdAt:desc",
    });

    expect(prismaMock.order.groupBy).not.toHaveBeenCalled();
    expect(result.items[0]?._count).toEqual({
      leads: 0,
      tasks: 0,
      proposals: 0,
    });
    expect(result.items[0]?._count).not.toHaveProperty("orders");
  });

  it("omits Contact orders for OPERATOR without including the relation", async () => {
    prismaMock.contact.findFirst.mockResolvedValueOnce(
      contactRow(CONTACT_A, WORKSPACE_A, {
        leads: [],
        tasks: [],
        proposals: [],
      }),
    );

    const contact = await getContact(userOperator, CONTACT_A);

    const call = prismaMock.contact.findFirst.mock.calls.at(-1)?.[0] as {
      include?: Record<string, unknown>;
    };

    expect(call.include).not.toHaveProperty("orders");
    expect(contact).not.toBeNull();
    expect(contact).not.toHaveProperty("orders");
    expect(JSON.stringify(contact)).not.toContain("order");
  });
});
