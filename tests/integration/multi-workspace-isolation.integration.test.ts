// Must stay first: it refuses an unsafe target before Prisma is imported.
import "./helpers/enforce-test-database";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Prisma, PrismaClient } from "@prisma/client";
import { prisma } from "@/lib/database/prisma";
import type { SessionUser } from "@/lib/auth/session";
import {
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
import {
  deleteLead,
  getLead,
  listLeads,
  updateLead,
} from "@/services/lead.service";
import {
  createTask,
  deleteTask,
  getTask,
  listTasks,
  updateTask,
} from "@/services/task.service";
import {
  acceptProposalRevision,
  createNewProposalRevision,
  createProposal,
  declineProposalRevision,
  expireProposalRevision,
  getProposal,
  issueProposalRevision,
  listProposals,
  updateDraftRevision,
} from "@/services/proposal.service";
import {
  createOrderFromAcceptedRevision,
  getOrder,
  listOrders,
  updateOrder,
} from "@/services/order.service";
import { getDashboardData } from "@/services/dashboard.service";
import {
  getAutomationEvent,
  listAutomationEvents,
} from "@/services/automation.service";
import { listActivityLogs } from "@/services/activity.service";
import {
  cleanupFixtureScope,
  createFixtureScope,
  ensureLiveTestDatabase,
  purgeStaleFixtures,
  registerFixtureWorkspace,
  type FixtureScope,
} from "../helpers/test-fixtures";

/**
 * Cross-Workspace isolation across the whole commercial core, on real
 * PostgreSQL and through the real service layer.
 *
 * Two workspaces hold deliberately similar data ("Acme"), so the only thing
 * that can keep them apart is the workspace predicate in each query. Every
 * assertion below checks membership, never name equality.
 *
 * Fixture writes are sequential on purpose: concurrent inserts against a cold
 * Prisma pool surface as spurious "Can't reach database server" errors.
 */
const suffix = randomUUID();

// Only used to prove that the foreign call is rejected without waiting on a
// row lock; it never touches fixture data.
const probePrisma = new PrismaClient();

type Fixture = {
  workspaceId: string;
  user: SessionUser;
  adminId: string;
  companyId: string;
  contactId: string;
  leadId: string;
  taskId: string;
  proposalId: string;
  revisionId: string;
  acceptanceId: string;
  orderId: string;
  automationEventId: string;
};

let scope: FixtureScope;
let fixtureA: Fixture;
let fixtureB: Fixture;

/**
 * Shared list query. No `search` term: a workspace-scoped list is exactly what
 * the isolation assertions cover, and the fixtures deliberately share names
 * across both workspaces.
 */
const listQuery = { page: 1, limit: 100, search: "", sort: "createdAt:desc" };

const ids = (fixture: Fixture) => [
  fixture.companyId,
  fixture.contactId,
  fixture.leadId,
  fixture.taskId,
  fixture.proposalId,
  fixture.revisionId,
  fixture.acceptanceId,
  fixture.orderId,
  fixture.automationEventId,
];

async function createWorkspaceFixture(tag: "a" | "b"): Promise<Fixture> {
  const workspace = await prisma.workspace.create({
    data: {
      name: `Multi isolation ${tag.toUpperCase()} ${suffix}`,
      slug: `mwis-${tag}-${suffix}`,
    },
  });
  registerFixtureWorkspace(scope, workspace.id);

  const admin = await prisma.user.create({
    data: {
      workspaceId: workspace.id,
      name: `Admin ${tag.toUpperCase()}`,
      email: `mwis-admin-${tag}-${suffix}@example.test`,
      passwordHash: "not-used-in-this-test",
      role: "ADMIN",
    },
  });

  const user: SessionUser = {
    id: admin.id,
    name: admin.name,
    email: admin.email,
    role: "ADMIN",
    workspaceId: workspace.id,
    workspaceName: workspace.name,
  };

  const company = await prisma.company.create({
    data: {
      workspaceId: workspace.id,
      name: "Acme",
      legalName: `Acme OLDSCHOOL ${tag}`,
      createdById: admin.id,
      updatedById: admin.id,
    },
  });

  const contact = await prisma.contact.create({
    data: {
      workspaceId: workspace.id,
      name: "Acme Client",
      companyId: company.id,
      company: company.name,
      email: `acme-${tag}-${suffix}@example.test`,
      createdById: admin.id,
      updatedById: admin.id,
    },
  });

  const lead = await prisma.lead.create({
    data: {
      workspaceId: workspace.id,
      title: "Acme request",
      message: "Acme request body",
      contactId: contact.id,
      createdById: admin.id,
      updatedById: admin.id,
    },
  });

  const task = await prisma.task.create({
    data: {
      workspaceId: workspace.id,
      title: "Acme follow-up",
      leadId: lead.id,
      contactId: contact.id,
      createdById: admin.id,
      updatedById: admin.id,
    },
  });

  const clientSnapshot = {
    type: "B2B",
    company: {
      id: company.id,
      name: company.name,
      inn: "7701234567",
      legalName: company.legalName,
    },
    contact: {
      id: contact.id,
      name: contact.name,
      email: contact.email,
    },
  };

  const totalAmount = "1000.00";

  const proposal = await prisma.proposal.create({
    data: {
      workspaceId: workspace.id,
      number: `PR-${tag}-${suffix}`,
      title: "Acme proposal",
      status: "ISSUED",
      currency: "RUB",
      companyId: company.id,
      contactId: contact.id,
      createdById: admin.id,
      updatedById: admin.id,
    },
  });

  const revision = await prisma.proposalRevision.create({
    data: {
      workspaceId: workspace.id,
      proposalId: proposal.id,
      revisionNumber: 1,
      status: "ISSUED",
      currency: "RUB",
      clientSnapshot,
      title: "Acme proposal",
      description: "Immutable description",
      paymentTerms: "Payment within 5 days",
      notes: "Internal notes",
      discountType: "PERCENT",
      discountValue: new Prisma.Decimal("0"),
      taxMode: "EXCLUDED",
      taxRate: new Prisma.Decimal("0"),
      subtotalAmount: new Prisma.Decimal(totalAmount),
      discountAmount: new Prisma.Decimal("0"),
      taxAmount: new Prisma.Decimal("0"),
      totalAmount: new Prisma.Decimal(totalAmount),
      issuedAt: new Date(),
      createdById: admin.id,
      items: {
        create: [
          {
            position: 1,
            name: "Licence",
            description: "Annual licence",
            unit: "piece",
            quantity: new Prisma.Decimal("1"),
            unitPrice: new Prisma.Decimal(totalAmount),
            discountPercent: new Prisma.Decimal("0"),
            lineSubtotal: new Prisma.Decimal(totalAmount),
            lineDiscount: new Prisma.Decimal("0"),
            lineTotal: new Prisma.Decimal(totalAmount),
          },
        ],
      },
    },
  });

  const acceptance = await prisma.proposalAcceptance.create({
    data: {
      workspaceId: workspace.id,
      revisionId: revision.id,
      acceptedAt: new Date(),
      method: "EMAIL",
      acceptedById: admin.id,
    },
  });

  await prisma.proposal.update({
    where: { id: proposal.id },
    data: {
      status: "ACCEPTED",
      currentRevisionId: revision.id,
      updatedById: admin.id,
    },
  });

  await prisma.proposalRevision.update({
    where: { id: revision.id },
    data: { status: "ACCEPTED" },
  });

  const order = await createOrderFromAcceptedRevision(user, {
    proposalId: proposal.id,
  });

  const automationEvent = await prisma.automationEvent.create({
    data: {
      workspaceId: workspace.id,
      eventType: "lead.created",
      entityId: lead.id,
      payload: { leadId: lead.id, title: lead.title },
      idempotencyKey: `mwis-${tag}-${suffix}`,
    },
  });

  return {
    workspaceId: workspace.id,
    user,
    adminId: admin.id,
    companyId: company.id,
    contactId: contact.id,
    leadId: lead.id,
    taskId: task.id,
    proposalId: proposal.id,
    revisionId: revision.id,
    acceptanceId: acceptance.id,
    orderId: order.id,
    automationEventId: automationEvent.id,
  };
}

/**
 * Counts backends in the PostgreSQL wait graph blocked by `holderPid`,
 * directly or transitively, reusing the traversal shape of
 * order-conversion.integration.test.ts.
 */
async function countLockWaiters(holderPid: number): Promise<number> {
  const rows = await probePrisma.$queryRaw<Array<{ waiting: number }>>`
    WITH RECURSIVE blocked AS (
      SELECT a.pid
      FROM pg_stat_activity a
      WHERE a.datname = current_database()
        AND a.wait_event_type = 'Lock'
        AND a.pid <> ${holderPid}::int
        AND ${holderPid}::int = ANY(pg_blocking_pids(a.pid))
      UNION
      SELECT a.pid
      FROM pg_stat_activity a
      JOIN blocked b ON b.pid = ANY(pg_blocking_pids(a.pid))
      WHERE a.datname = current_database()
        AND a.wait_event_type = 'Lock'
        AND a.pid <> ${holderPid}::int
    )
    SELECT COUNT(*)::int AS waiting
    FROM blocked
  `;

  return Number(rows[0]?.waiting ?? 0);
}

beforeAll(async () => {
  await ensureLiveTestDatabase();
  await purgeStaleFixtures([
    "Multi isolation A",
    "Multi isolation B",
    "mwis-a-",
    "mwis-b-",
  ]);
  scope = await createFixtureScope("multi-workspace-isolation");

  try {
    fixtureA = await createWorkspaceFixture("a");
    fixtureB = await createWorkspaceFixture("b");
  } catch (error) {
    await cleanupFixtureScope(scope);
    throw error;
  }
}, 60_000);

afterAll(async () => {
  try {
    await cleanupFixtureScope(scope);
  } finally {
    await probePrisma.$disconnect();
  }
});

describe("Multi-workspace isolation", () => {
  it("1. reads of foreign records resolve to null in both directions", async () => {
    await expect(getCompany(fixtureA.user, fixtureB.companyId)).resolves.toBeNull();
    await expect(getContact(fixtureA.user, fixtureB.contactId)).resolves.toBeNull();
    await expect(getLead(fixtureA.user, fixtureB.leadId)).resolves.toBeNull();
    await expect(getTask(fixtureA.user, fixtureB.taskId)).resolves.toBeNull();
    // getProposal returns null for a proposal outside the session workspace.
    await expect(getProposal(fixtureA.user, fixtureB.proposalId)).resolves.toBeNull();
    await expect(getOrder(fixtureA.user, fixtureB.orderId)).resolves.toBeNull();

    await expect(getCompany(fixtureB.user, fixtureA.companyId)).resolves.toBeNull();
    await expect(getContact(fixtureB.user, fixtureA.contactId)).resolves.toBeNull();
    await expect(getLead(fixtureB.user, fixtureA.leadId)).resolves.toBeNull();
    await expect(getTask(fixtureB.user, fixtureA.taskId)).resolves.toBeNull();
    await expect(getProposal(fixtureB.user, fixtureA.proposalId)).resolves.toBeNull();
    await expect(getOrder(fixtureB.user, fixtureA.orderId)).resolves.toBeNull();

    // The data is the same shape in both workspaces: only membership differs.
    await expect(getCompany(fixtureA.user, fixtureA.companyId)).not.toBeNull();
    await expect(getCompany(fixtureB.user, fixtureB.companyId)).not.toBeNull();
  });

  it("2. list endpoints never return a single id owned by the other workspace", async () => {
    // No `search` filter: a workspace-scoped list is exactly what is under test,
    // and the fixtures deliberately share names across both workspaces.
    const companiesA = await listCompanies(fixtureA.user, listQuery);
    const contactsA = await listContacts(fixtureA.user, listQuery);
    const leadsA = await listLeads(fixtureA.user, listQuery);
    const tasksA = await listTasks(fixtureA.user, listQuery);
    const proposalsA = await listProposals(fixtureA.user, listQuery);
    const ordersA = await listOrders(fixtureA.user, listQuery);

    const companiesB = await listCompanies(fixtureB.user, listQuery);
    const contactsB = await listContacts(fixtureB.user, listQuery);
    const leadsB = await listLeads(fixtureB.user, listQuery);
    const tasksB = await listTasks(fixtureB.user, listQuery);
    const proposalsB = await listProposals(fixtureB.user, listQuery);
    const ordersB = await listOrders(fixtureB.user, listQuery);

    const foreignIdsB = ids(fixtureB);
    const foreignIdsA = ids(fixtureA);

    // Every row returned to A belongs to A, and no B id is among them. A list
    // may legitimately hold rows created by other tests in this file, so the
    // assertion is membership-based rather than an exact count of one.
    for (const list of [
      companiesA.items,
      contactsA.items,
      leadsA.items,
      tasksA.items,
      proposalsA.items,
      ordersA.items,
    ]) {
      for (const row of list) {
        expect(foreignIdsB).not.toContain(row.id);
      }
    }

    for (const list of [
      companiesB.items,
      contactsB.items,
      leadsB.items,
      tasksB.items,
      proposalsB.items,
      ordersB.items,
    ]) {
      for (const row of list) {
        expect(foreignIdsA).not.toContain(row.id);
      }
    }

    // The fixture of each workspace must be present in its own list.
    expect(companiesA.items.map((item) => item.id)).toContain(fixtureA.companyId);
    expect(contactsA.items.map((item) => item.id)).toContain(fixtureA.contactId);
    expect(leadsA.items.map((item) => item.id)).toContain(fixtureA.leadId);
    expect(tasksA.items.map((item) => item.id)).toContain(fixtureA.taskId);
    expect(proposalsA.items.map((item) => item.id)).toContain(fixtureA.proposalId);
    expect(ordersA.items.map((item) => item.id)).toContain(fixtureA.orderId);

    expect(companiesB.items.map((item) => item.id)).toContain(fixtureB.companyId);
    expect(contactsB.items.map((item) => item.id)).toContain(fixtureB.contactId);
    expect(leadsB.items.map((item) => item.id)).toContain(fixtureB.leadId);
    expect(tasksB.items.map((item) => item.id)).toContain(fixtureB.taskId);
    expect(proposalsB.items.map((item) => item.id)).toContain(fixtureB.proposalId);
    expect(ordersB.items.map((item) => item.id)).toContain(fixtureB.orderId);

    // A list is exactly the workspace's rows: every returned row passes a
    // direct ownership read, which proves nothing foreign leaked in.
    for (const row of companiesA.items) {
      await expect(
        prisma.company.count({
          where: { id: row.id, workspaceId: fixtureA.workspaceId },
        }),
      ).resolves.toBe(1);
    }
    for (const row of contactsA.items) {
      await expect(
        prisma.contact.count({
          where: { id: row.id, workspaceId: fixtureA.workspaceId },
        }),
      ).resolves.toBe(1);
    }
    for (const row of leadsA.items) {
      await expect(
        prisma.lead.count({
          where: { id: row.id, workspaceId: fixtureA.workspaceId },
        }),
      ).resolves.toBe(1);
    }
    for (const row of tasksA.items) {
      await expect(
        prisma.task.count({
          where: { id: row.id, workspaceId: fixtureA.workspaceId },
        }),
      ).resolves.toBe(1);
    }
    for (const row of proposalsA.items) {
      await expect(
        prisma.proposal.count({
          where: { id: row.id, workspaceId: fixtureA.workspaceId },
        }),
      ).resolves.toBe(1);
    }
    for (const row of ordersA.items) {
      await expect(
        prisma.order.count({
          where: { id: row.id, workspaceId: fixtureA.workspaceId },
        }),
      ).resolves.toBe(1);
    }
  });


  it("3. updates of foreign records fail with NOT_FOUND and change nothing", async () => {
    const companyBefore = await prisma.company.findUniqueOrThrow({
      where: { id: fixtureB.companyId },
    });
    const contactBefore = await prisma.contact.findUniqueOrThrow({
      where: { id: fixtureB.contactId },
    });
    const leadBefore = await prisma.lead.findUniqueOrThrow({
      where: { id: fixtureB.leadId },
    });
    const taskBefore = await prisma.task.findUniqueOrThrow({
      where: { id: fixtureB.taskId },
    });
    const proposalBefore = await prisma.proposal.findUniqueOrThrow({
      where: { id: fixtureB.proposalId },
    });
    const revisionBefore = await prisma.proposalRevision.findUniqueOrThrow({
      where: { id: fixtureB.revisionId },
    });
    const orderBefore = await prisma.order.findUniqueOrThrow({
      where: { id: fixtureB.orderId },
    });

    await expect(
      updateCompany(fixtureA.user, fixtureB.companyId, { name: "Hijacked" }),
    ).rejects.toMatchObject({ code: "NOT_FOUND", status: 404 });

    await expect(
      updateContact(fixtureA.user, fixtureB.contactId, { name: "Hijacked" }),
    ).rejects.toMatchObject({ code: "NOT_FOUND", status: 404 });

    await expect(
      updateLead(fixtureA.user, fixtureB.leadId, { title: "Hijacked" }),
    ).rejects.toMatchObject({ code: "NOT_FOUND", status: 404 });

    await expect(
      updateTask(fixtureA.user, fixtureB.taskId, { title: "Hijacked" }),
    ).rejects.toMatchObject({ code: "NOT_FOUND", status: 404 });

    // The foreign proposal is ACCEPTED, so the lifecycle lock fails first and
    // the response is NOT_FOUND rather than a status conflict.
    await expect(
      updateDraftRevision(fixtureA.user, fixtureB.proposalId, {
        title: "Hijacked",
        companyId: fixtureA.companyId,
        contactId: null,
        expectedUpdatedAt: revisionBefore.updatedAt,
        items: [
          {
            name: "Hijacked",
            unit: "piece",
            quantity: 1,
            unitPrice: "1.00",
            discountPercent: 0,
          },
        ],
      }),
    ).rejects.toMatchObject({ code: "NOT_FOUND", status: 404 });

    await expect(
      updateOrder(fixtureA.user, fixtureB.orderId, { status: "IN_PROGRESS" }),
    ).rejects.toMatchObject({ code: "NOT_FOUND", status: 404 });

    // Re-read every row independently: nothing may have changed.
    const companyAfter = await prisma.company.findUniqueOrThrow({
      where: { id: fixtureB.companyId },
    });
    const contactAfter = await prisma.contact.findUniqueOrThrow({
      where: { id: fixtureB.contactId },
    });
    const leadAfter = await prisma.lead.findUniqueOrThrow({
      where: { id: fixtureB.leadId },
    });
    const taskAfter = await prisma.task.findUniqueOrThrow({
      where: { id: fixtureB.taskId },
    });
    const proposalAfter = await prisma.proposal.findUniqueOrThrow({
      where: { id: fixtureB.proposalId },
    });
    const revisionAfter = await prisma.proposalRevision.findUniqueOrThrow({
      where: { id: fixtureB.revisionId },
    });
    const orderAfter = await prisma.order.findUniqueOrThrow({
      where: { id: fixtureB.orderId },
    });

    expect(companyAfter.name).toBe(companyBefore.name);
    expect(companyAfter.updatedById).toBe(companyBefore.updatedById);
    expect(companyAfter.updatedAt.getTime()).toBe(companyBefore.updatedAt.getTime());

    expect(contactAfter.name).toBe(contactBefore.name);
    expect(contactAfter.updatedById).toBe(contactBefore.updatedById);
    expect(contactAfter.updatedAt.getTime()).toBe(contactBefore.updatedAt.getTime());

    expect(leadAfter.title).toBe(leadBefore.title);
    expect(leadAfter.updatedById).toBe(leadBefore.updatedById);
    expect(leadAfter.updatedAt.getTime()).toBe(leadBefore.updatedAt.getTime());

    expect(taskAfter.title).toBe(taskBefore.title);
    expect(taskAfter.updatedById).toBe(taskBefore.updatedById);
    expect(taskAfter.updatedAt.getTime()).toBe(taskBefore.updatedAt.getTime());

    expect(proposalAfter.title).toBe(proposalBefore.title);
    expect(proposalAfter.status).toBe("ACCEPTED");
    expect(proposalAfter.currentRevisionId).toBe(proposalBefore.currentRevisionId);
    expect(proposalAfter.companyId).toBe(proposalBefore.companyId);
    expect(proposalAfter.contactId).toBe(proposalBefore.contactId);

    expect(revisionAfter.updatedAt.getTime()).toBe(
      revisionBefore.updatedAt.getTime(),
    );
    expect(revisionAfter.title).toBe(revisionBefore.title);

    expect(orderAfter.status).toBe(orderBefore.status);
    expect(orderAfter.status).toBe("NEW");
    expect(orderAfter.updatedById).toBe(orderBefore.updatedById);
    expect(orderAfter.updatedAt.getTime()).toBe(orderBefore.updatedAt.getTime());
  });

  it("4. deletes of foreign records fail with NOT_FOUND and keep the owner's rows", async () => {
    await expect(
      deleteContact(fixtureA.user, fixtureB.contactId),
    ).rejects.toMatchObject({ code: "NOT_FOUND", status: 404 });
    await expect(
      deleteLead(fixtureA.user, fixtureB.leadId),
    ).rejects.toMatchObject({ code: "NOT_FOUND", status: 404 });
    await expect(
      deleteTask(fixtureA.user, fixtureB.taskId),
    ).rejects.toMatchObject({ code: "NOT_FOUND", status: 404 });
    await expect(
      deleteCompany(fixtureA.user, fixtureB.companyId),
    ).rejects.toMatchObject({ code: "NOT_FOUND", status: 404 });

    const [contactB, leadB, taskB, companyB] = await Promise.all([
      prisma.contact.findFirst({ where: { id: fixtureB.contactId } }),
      prisma.lead.findFirst({ where: { id: fixtureB.leadId } }),
      prisma.task.findFirst({ where: { id: fixtureB.taskId } }),
      prisma.company.findFirst({ where: { id: fixtureB.companyId } }),
    ]);

    expect(contactB).not.toBeNull();
    expect(leadB).not.toBeNull();
    expect(taskB).not.toBeNull();
    expect(companyB).not.toBeNull();
    expect(contactB?.workspaceId).toBe(fixtureB.workspaceId);
    expect(leadB?.workspaceId).toBe(fixtureB.workspaceId);
    expect(taskB?.workspaceId).toBe(fixtureB.workspaceId);
    expect(companyB?.workspaceId).toBe(fixtureB.workspaceId);

    // No audit trail may be written into the attacker's workspace either.
    const foreignDeletes = await prisma.activityLog.count({
      where: {
        workspaceId: fixtureA.workspaceId,
        action: { in: ["contact.deleted", "lead.deleted", "task.deleted", "company.deleted"] },
      },
    });
    expect(foreignDeletes).toBe(0);
  });

  it("5. relations pointing at another workspace are refused and never written", async () => {
    const contactCountBefore = await prisma.contact.count({
      where: { workspaceId: fixtureA.workspaceId },
    });
    const leadCountBefore = await prisma.lead.count({
      where: { workspaceId: fixtureA.workspaceId },
    });
    const taskCountBefore = await prisma.task.count({
      where: { workspaceId: fixtureA.workspaceId },
    });
    const proposalCountBefore = await prisma.proposal.count({
      where: { workspaceId: fixtureA.workspaceId },
    });
    const revisionCountBefore = await prisma.proposalRevision.count({
      where: { workspaceId: fixtureA.workspaceId },
    });
    const orderCountBefore = await prisma.order.count({
      where: { workspaceId: fixtureA.workspaceId },
    });
    const leadABefore = await prisma.lead.findUniqueOrThrow({
      where: { id: fixtureA.leadId },
    });
    const taskABefore = await prisma.task.findUniqueOrThrow({
      where: { id: fixtureA.taskId },
    });

    // createLead with a foreign contact / assignee.
    await expect(
      createContact(fixtureA.user, {
        name: "Injected",
        companyId: fixtureB.companyId,
        email: `injected-${suffix}@example.test`,
      }),
    ).rejects.toMatchObject({ code: "NOT_FOUND", status: 404 });

    await expect(
      createProposal(fixtureA.user, {
        title: "Injected proposal",
        companyId: fixtureB.companyId,
        contactId: null,
        items: [
          {
            name: "Injected",
            unit: "piece",
            quantity: 1,
            unitPrice: "1.00",
            discountPercent: 0,
          },
        ],
      }),
    ).rejects.toMatchObject({ code: "NOT_FOUND", status: 404 });

    await expect(
      createProposal(fixtureA.user, {
        title: "Injected proposal",
        companyId: fixtureA.companyId,
        contactId: fixtureB.contactId,
        items: [
          {
            name: "Injected",
            unit: "piece",
            quantity: 1,
            unitPrice: "1.00",
            discountPercent: 0,
          },
        ],
      }),
    ).rejects.toMatchObject({ code: "NOT_FOUND", status: 404 });

    // updateLead with foreign contact / assignee.
    await expect(
      updateLead(fixtureA.user, fixtureA.leadId, {
        contactId: fixtureB.contactId,
      }),
    ).rejects.toMatchObject({ code: "NOT_FOUND", status: 404 });

    await expect(
      updateLead(fixtureA.user, fixtureA.leadId, {
        assignedToId: fixtureB.adminId,
      }),
    ).rejects.toMatchObject({ code: "NOT_FOUND", status: 404 });

    // createTask with foreign lead / contact / assignee.
    await expect(
      createTask(fixtureA.user, {
        title: "Injected task",
        leadId: fixtureB.leadId,
      }),
    ).rejects.toMatchObject({ code: "NOT_FOUND", status: 404 });

    await expect(
      createTask(fixtureA.user, {
        title: "Injected task",
        contactId: fixtureB.contactId,
      }),
    ).rejects.toMatchObject({ code: "NOT_FOUND", status: 404 });

    await expect(
      createTask(fixtureA.user, {
        title: "Injected task",
        assignedToId: fixtureB.adminId,
      }),
    ).rejects.toMatchObject({ code: "NOT_FOUND", status: 404 });

    // updateTask with foreign relations.
    await expect(
      updateTask(fixtureA.user, fixtureA.taskId, {
        leadId: fixtureB.leadId,
      }),
    ).rejects.toMatchObject({ code: "NOT_FOUND", status: 404 });

    await expect(
      updateTask(fixtureA.user, fixtureA.taskId, {
        contactId: fixtureB.contactId,
      }),
    ).rejects.toMatchObject({ code: "NOT_FOUND", status: 404 });

    await expect(
      updateTask(fixtureA.user, fixtureA.taskId, {
        assignedToId: fixtureB.adminId,
      }),
    ).rejects.toMatchObject({ code: "NOT_FOUND", status: 404 });

    // Order conversion and revision creation against a foreign proposal.
    await expect(
      createOrderFromAcceptedRevision(fixtureA.user, {
        proposalId: fixtureB.proposalId,
      }),
    ).rejects.toMatchObject({ code: "NOT_FOUND", status: 404 });

    await expect(
      createNewProposalRevision(fixtureA.user, fixtureB.proposalId),
    ).rejects.toMatchObject({ code: "NOT_FOUND", status: 404 });

    // Nothing was created in A, nothing was rewritten in B.
    await expect(
      prisma.contact.count({ where: { workspaceId: fixtureA.workspaceId } }),
    ).resolves.toBe(contactCountBefore);
    await expect(
      prisma.lead.count({ where: { workspaceId: fixtureA.workspaceId } }),
    ).resolves.toBe(leadCountBefore);
    await expect(
      prisma.task.count({ where: { workspaceId: fixtureA.workspaceId } }),
    ).resolves.toBe(taskCountBefore);
    await expect(
      prisma.proposal.count({ where: { workspaceId: fixtureA.workspaceId } }),
    ).resolves.toBe(proposalCountBefore);
    await expect(
      prisma.proposalRevision.count({ where: { workspaceId: fixtureA.workspaceId } }),
    ).resolves.toBe(revisionCountBefore);
    await expect(
      prisma.order.count({ where: { workspaceId: fixtureA.workspaceId } }),
    ).resolves.toBe(orderCountBefore);

    const leadAAfter = await prisma.lead.findUniqueOrThrow({
      where: { id: fixtureA.leadId },
    });
    const taskAAfter = await prisma.task.findUniqueOrThrow({
      where: { id: fixtureA.taskId },
    });

    expect(leadAAfter.contactId).toBe(leadABefore.contactId);
    expect(leadAAfter.contactId).not.toBe(fixtureB.contactId);
    expect(leadAAfter.assignedToId).toBeNull();
    expect(taskAAfter.leadId).toBe(taskABefore.leadId);
    expect(taskAAfter.leadId).not.toBe(fixtureB.leadId);
    expect(taskAAfter.contactId).toBe(taskABefore.contactId);
    expect(taskAAfter.assignedToId).toBeNull();

    // Foreign rows keep their own links untouched.
    const leadB = await prisma.lead.findUniqueOrThrow({
      where: { id: fixtureB.leadId },
    });
    const taskB = await prisma.task.findUniqueOrThrow({
      where: { id: fixtureB.taskId },
    });
    const proposalB = await prisma.proposal.findUniqueOrThrow({
      where: { id: fixtureB.proposalId },
    });
    expect(leadB.contactId).toBe(fixtureB.contactId);
    expect(leadB.workspaceId).toBe(fixtureB.workspaceId);
    expect(taskB.leadId).toBe(fixtureB.leadId);
    expect(taskB.contactId).toBe(fixtureB.contactId);
    expect(taskB.workspaceId).toBe(fixtureB.workspaceId);
    expect(proposalB.companyId).toBe(fixtureB.companyId);
    expect(proposalB.workspaceId).toBe(fixtureB.workspaceId);
    await expect(
      prisma.proposalRevision.count({
        where: { proposalId: fixtureB.proposalId },
      }),
    ).resolves.toBe(1);
  });

  it("6. accept/issue/decline/expire of a foreign proposal are NOT_FOUND and leave it intact", async () => {
    const revisionBefore = await prisma.proposalRevision.findUniqueOrThrow({
      where: { id: fixtureB.revisionId },
    });
    const proposalBefore = await prisma.proposal.findUniqueOrThrow({
      where: { id: fixtureB.proposalId },
    });

    await expect(
      acceptProposalRevision(fixtureA.user, fixtureB.proposalId, {
        method: "EMAIL",
      }),
    ).rejects.toMatchObject({ code: "NOT_FOUND", status: 404 });

    await expect(
      issueProposalRevision(fixtureA.user, fixtureB.proposalId),
    ).rejects.toMatchObject({ code: "NOT_FOUND", status: 404 });

    await expect(
      declineProposalRevision(fixtureA.user, fixtureB.proposalId, {
        reason: "hijacked",
      }),
    ).rejects.toMatchObject({ code: "NOT_FOUND", status: 404 });

    await expect(
      expireProposalRevision(fixtureA.user, fixtureB.proposalId, {}),
    ).rejects.toMatchObject({ code: "NOT_FOUND", status: 404 });

    const revisionAfter = await prisma.proposalRevision.findUniqueOrThrow({
      where: { id: fixtureB.revisionId },
    });
    const proposalAfter = await prisma.proposal.findUniqueOrThrow({
      where: { id: fixtureB.proposalId },
    });
    const acceptanceCount = await prisma.proposalAcceptance.count({
      where: { revisionId: fixtureB.revisionId },
    });
    const foreignActivity = await prisma.activityLog.count({
      where: {
        workspaceId: fixtureA.workspaceId,
        entityType: "proposal",
        entityId: fixtureB.proposalId,
      },
    });

    expect(revisionAfter.status).toBe("ACCEPTED");
    expect(revisionAfter.status).toBe(revisionBefore.status);
    expect(revisionAfter.updatedAt.getTime()).toBe(revisionBefore.updatedAt.getTime());
    expect(proposalAfter.status).toBe("ACCEPTED");
    expect(proposalAfter.status).toBe(proposalBefore.status);
    expect(proposalAfter.declineReason).toBeNull();
    expect(acceptanceCount).toBe(1);
    expect(foreignActivity).toBe(0);
  });

  it("7. a random uuid and an existing foreign id are indistinguishable", async () => {
    const randomId = randomUUID();

    const foreignCompany = await getCompany(fixtureA.user, fixtureB.companyId);
    const missingCompany = await getCompany(fixtureA.user, randomId);
    expect(foreignCompany).toBeNull();
    expect(missingCompany).toBeNull();

    const foreignContact = await getContact(fixtureA.user, fixtureB.contactId);
    const missingContact = await getContact(fixtureA.user, randomId);
    expect(foreignContact).toBeNull();
    expect(missingContact).toBeNull();

    const foreignLead = await getLead(fixtureA.user, fixtureB.leadId);
    const missingLead = await getLead(fixtureA.user, randomId);
    expect(foreignLead).toBeNull();
    expect(missingLead).toBeNull();

    const foreignTask = await getTask(fixtureA.user, fixtureB.taskId);
    const missingTask = await getTask(fixtureA.user, randomId);
    expect(foreignTask).toBeNull();
    expect(missingTask).toBeNull();

    const foreignProposal = await getProposal(fixtureA.user, fixtureB.proposalId);
    const missingProposal = await getProposal(fixtureA.user, randomId);
    expect(foreignProposal).toBeNull();
    expect(missingProposal).toBeNull();

    const foreignOrder = await getOrder(fixtureA.user, fixtureB.orderId);
    const missingOrder = await getOrder(fixtureA.user, randomId);
    expect(foreignOrder).toBeNull();
    expect(missingOrder).toBeNull();

    // Write paths must answer identically too.
    const foreignUpdate = await updateCompany(fixtureA.user, fixtureB.companyId, {
      name: "Probe",
    }).catch((error: unknown) => error);
    const missingUpdate = await updateCompany(fixtureA.user, randomId, {
      name: "Probe",
    }).catch((error: unknown) => error);

    expect(foreignUpdate).toBeInstanceOf(Error);
    expect(missingUpdate).toBeInstanceOf(Error);
    expect((foreignUpdate as { code?: string }).code).toBe("NOT_FOUND");
    expect((missingUpdate as { code?: string }).code).toBe("NOT_FOUND");
    expect((foreignUpdate as { status?: number }).status).toBe(
      (missingUpdate as { status?: number }).status,
    );
    expect((foreignUpdate as Error).message).toBe((missingUpdate as Error).message);

    const foreignAutomation = await getAutomationEvent(
      fixtureA.user,
      fixtureB.automationEventId,
    ).catch((error: unknown) => error);
    const missingAutomation = await getAutomationEvent(
      fixtureA.user,
      randomUUID(),
    ).catch((error: unknown) => error);

    expect((foreignAutomation as { code?: string }).code).toBe("NOT_FOUND");
    expect((missingAutomation as { code?: string }).code).toBe("NOT_FOUND");
    expect((foreignAutomation as Error).message).toBe(
      (missingAutomation as Error).message,
    );
  });

  it("8. the dashboard counts only the caller's workspace", async () => {
    const dashboardA = await getDashboardData(fixtureA.user);

    expect(dashboardA.metrics.totalLeads).toBe(1);
    expect(dashboardA.metrics.totalContacts).toBe(1);
    expect(dashboardA.metrics.totalTasks).toBe(1);

    await expect(
      prisma.lead.count({ where: { workspaceId: fixtureA.workspaceId } }),
    ).resolves.toBe(dashboardA.metrics.totalLeads);
    await expect(
      prisma.contact.count({ where: { workspaceId: fixtureA.workspaceId } }),
    ).resolves.toBe(dashboardA.metrics.totalContacts);
    await expect(
      prisma.task.count({ where: { workspaceId: fixtureA.workspaceId } }),
    ).resolves.toBe(dashboardA.metrics.totalTasks);

    // Extra rows in B must not move a single A metric.
    const extraContact = await prisma.contact.create({
      data: {
        workspaceId: fixtureB.workspaceId,
        name: "Acme extra",
        email: `acme-extra-${suffix}@example.test`,
        createdById: fixtureB.adminId,
        updatedById: fixtureB.adminId,
      },
    });
    const extraLead = await prisma.lead.create({
      data: {
        workspaceId: fixtureB.workspaceId,
        title: "Acme extra request",
        message: "Acme extra body",
        contactId: extraContact.id,
        createdById: fixtureB.adminId,
        updatedById: fixtureB.adminId,
      },
    });
    await prisma.task.create({
      data: {
        workspaceId: fixtureB.workspaceId,
        title: "Acme extra task",
        leadId: extraLead.id,
        contactId: extraContact.id,
        createdById: fixtureB.adminId,
        updatedById: fixtureB.adminId,
      },
    });

    const dashboardAAfter = await getDashboardData(fixtureA.user);

    expect(dashboardAAfter.metrics.totalLeads).toBe(dashboardA.metrics.totalLeads);
    expect(dashboardAAfter.metrics.totalContacts).toBe(dashboardA.metrics.totalContacts);
    expect(dashboardAAfter.metrics.totalTasks).toBe(dashboardA.metrics.totalTasks);

    // B really did grow, so the A measurement is not a coincidence.
    const dashboardB = await getDashboardData(fixtureB.user);
    expect(dashboardB.metrics.totalLeads).toBe(2);
    expect(dashboardB.metrics.totalContacts).toBe(2);
    expect(dashboardB.metrics.totalTasks).toBe(2);
  });

  it("9. automation events and activity logs never cross workspaces", async () => {
    const eventsA = await listAutomationEvents(fixtureA.user, { page: 1, limit: 100 });
    const eventsB = await listAutomationEvents(fixtureB.user, { page: 1, limit: 100 });

    expect(eventsA.items.map((item) => item.id)).toContain(
      fixtureA.automationEventId,
    );
    expect(eventsA.items.map((item) => item.id)).not.toContain(
      fixtureB.automationEventId,
    );
    expect(eventsB.items.map((item) => item.id)).toContain(
      fixtureB.automationEventId,
    );
    expect(eventsB.items.map((item) => item.id)).not.toContain(
      fixtureA.automationEventId,
    );

    await expect(
      getAutomationEvent(fixtureA.user, fixtureB.automationEventId),
    ).rejects.toMatchObject({ code: "NOT_FOUND", status: 404 });
    await expect(
      getAutomationEvent(fixtureB.user, fixtureA.automationEventId),
    ).rejects.toMatchObject({ code: "NOT_FOUND", status: 404 });

    const activityA = await listActivityLogs(fixtureA.user, { page: 1, limit: 100, search: "", sort: "createdAt:desc" });
    const activityB = await listActivityLogs(fixtureB.user, { page: 1, limit: 100, search: "", sort: "createdAt:desc" });

    expect(activityA.pagination.total).toBeGreaterThan(0);
    expect(activityB.pagination.total).toBeGreaterThan(0);

    // Order conversion logs into its own workspace only.
    expect(
      activityA.items.some(
        (log) => log.entityType === "order" && log.entityId === fixtureA.orderId,
      ),
    ).toBe(true);
    expect(
      activityA.items.some((log) => log.entityId === fixtureB.orderId),
    ).toBe(false);
    expect(
      activityB.items.some(
        (log) => log.entityType === "order" && log.entityId === fixtureB.orderId,
      ),
    ).toBe(true);
    expect(
      activityB.items.some((log) => log.entityId === fixtureA.orderId),
    ).toBe(false);

    const foreignIdsB = ids(fixtureB);
    for (const log of activityA.items) {
      expect(foreignIdsB).not.toContain(log.entityId);
    }
    const foreignIdsA = ids(fixtureA);
    for (const log of activityB.items) {
      expect(foreignIdsA).not.toContain(log.entityId);
    }
  });
  it("10. a foreign call never waits on a lock held on the other workspace's proposal", async () => {
    // Hold the B proposal row in its own transaction so any waiter is
    // observable in pg_stat_activity.
    let release!: () => void;
    const releasePromise = new Promise<void>((resolve) => {
      release = resolve;
    });
    let holderPidResolve!: (pid: number) => void;
    const holderPidPromise = new Promise<number>((resolve) => {
      holderPidResolve = resolve;
    });

    let holderPid = 0;
    let ordersForBBefore = 0;
    let blockedSettled: Promise<void> = Promise.resolve();

    const holder = probePrisma.$transaction(
      async (tx) => {
        const rows = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT "id"
          FROM "Proposal"
          WHERE "id" = ${fixtureB.proposalId}
          FOR UPDATE
        `;

        if (rows.length !== 1) {
          throw new Error("Barrier could not lock the B proposal row");
        }

        const pidRows = await tx.$queryRaw<Array<{ pid: number }>>`
          SELECT pg_backend_pid() AS pid
        `;
        holderPidResolve(Number(pidRows[0]?.pid ?? 0));

        // Stay inside the transaction until the assertions below are done.
        await releasePromise;
        return rows[0]?.id ?? "";
      },
      { timeout: 60_000, maxWait: 10_000 },
    );

    try {
      holderPid = await holderPidPromise;
      expect(holderPid).toBeGreaterThan(0);

      ordersForBBefore = await prisma.order.count({
        where: {
          workspaceId: fixtureB.workspaceId,
          proposalId: fixtureB.proposalId,
        },
      });

      // B legitimately blocks on the held row: same workspace, same proposal.
      blockedSettled = createOrderFromAcceptedRevision(fixtureB.user, {
        proposalId: fixtureB.proposalId,
      }).then(
        () => undefined,
        () => undefined,
      );

      const deadline = Date.now() + 5_000;
      let waiters = 0;
      while (Date.now() < deadline) {
        waiters = await countLockWaiters(holderPid);
        if (waiters >= 1) break;
        await new Promise((resolve) => setTimeout(resolve, 25));
      }

      expect(waiters).toBeGreaterThanOrEqual(1);

      // The decisive assertion: A asks for the same proposal, which is outside
      // A's workspace. The lock predicate carries `workspaceId`, so the row is
      // invisible to A and the call fails immediately instead of queueing
      // behind B's blocked statement.
      const startedAt = Date.now();
      await expect(
        createOrderFromAcceptedRevision(fixtureA.user, {
          proposalId: fixtureB.proposalId,
        }),
      ).rejects.toMatchObject({ code: "NOT_FOUND", status: 404 });
      const elapsed = Date.now() - startedAt;

      expect(elapsed).toBeLessThan(2_000);

      // A settled while B is still waiting on the barrier.
      let blockedFinished = false;
      void blockedSettled.then(() => {
        blockedFinished = true;
      });
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(blockedFinished).toBe(false);
      await expect(countLockWaiters(holderPid)).resolves.toBeGreaterThanOrEqual(1);
    } finally {
      release();
      await holder.catch(() => undefined);
      await blockedSettled;
    }

    // Nothing crossed the boundary: A owns no order for B's proposal, and B
    // still has exactly the orders it had before the race.
    await expect(
      prisma.order.count({
        where: { workspaceId: fixtureA.workspaceId, proposalId: fixtureB.proposalId },
      }),
    ).resolves.toBe(0);

    const ordersForBAfter = await prisma.order.count({
      where: { workspaceId: fixtureB.workspaceId, proposalId: fixtureB.proposalId },
    });
    expect(ordersForBAfter).toBe(ordersForBBefore);

    // The foreign accept is also rejected on the read path, and B's proposal
    // is untouched by all of the above.
    await expect(
      acceptProposalRevision(fixtureA.user, fixtureB.proposalId, {
        method: "EMAIL",
      }),
    ).rejects.toMatchObject({ code: "NOT_FOUND", status: 404 });

    const proposalB = await prisma.proposal.findUniqueOrThrow({
      where: { id: fixtureB.proposalId },
    });
    expect(proposalB.status).toBe("ACCEPTED");
    expect(proposalB.workspaceId).toBe(fixtureB.workspaceId);
  }, 60_000);


  it("11. every fixture row still exists with unchanged key fields", async () => {
    const {
      companyId,
      contactId,
      leadId,
      taskId,
      proposalId,
      revisionId,
      acceptanceId,
      orderId,
      automationEventId,
    } = fixtureA;

    const company = await prisma.company.findUnique({ where: { id: companyId } });
    const contact = await prisma.contact.findUnique({ where: { id: contactId } });
    const lead = await prisma.lead.findUnique({ where: { id: leadId } });
    const task = await prisma.task.findUnique({ where: { id: taskId } });
    const proposal = await prisma.proposal.findUnique({ where: { id: proposalId } });
    const revision = await prisma.proposalRevision.findUnique({
      where: { id: revisionId },
    });
    const acceptance = await prisma.proposalAcceptance.findUnique({
      where: { id: acceptanceId },
    });
    const order = await prisma.order.findUnique({ where: { id: orderId } });
    const event = await prisma.automationEvent.findUnique({
      where: { id: automationEventId },
    });

    for (const row of [company, contact, lead, task, proposal, revision, acceptance, order, event]) {
      expect(row).not.toBeNull();
      expect((row as { workspaceId: string }).workspaceId).toBe(
        fixtureA.workspaceId,
      );
    }

    expect(company?.name).toBe("Acme");
    expect(contact?.name).toBe("Acme Client");
    expect(contact?.companyId).toBe(companyId);
    expect(lead?.title).toBe("Acme request");
    expect(lead?.contactId).toBe(contactId);
    expect(task?.title).toBe("Acme follow-up");
    expect(task?.leadId).toBe(leadId);
    expect(task?.contactId).toBe(contactId);
    expect(proposal?.status).toBe("ACCEPTED");
    expect(proposal?.currentRevisionId).toBe(revisionId);
    expect(proposal?.companyId).toBe(companyId);
    expect(revision?.status).toBe("ACCEPTED");
    expect(acceptance?.method).toBe("EMAIL");
    expect(order?.proposalId).toBe(proposalId);
    expect(order?.acceptedRevisionId).toBe(revisionId);
    expect(order?.status).toBe("NEW");
    expect(event?.eventType).toBe("lead.created");
    expect(event?.entityId).toBe(leadId);

    const companyB = await prisma.company.findUnique({
      where: { id: fixtureB.companyId },
    });
    const contactB = await prisma.contact.findUnique({
      where: { id: fixtureB.contactId },
    });
    const leadB = await prisma.lead.findUnique({ where: { id: fixtureB.leadId } });
    const taskB = await prisma.task.findUnique({ where: { id: fixtureB.taskId } });
    const proposalB = await prisma.proposal.findUnique({
      where: { id: fixtureB.proposalId },
    });
    const revisionB = await prisma.proposalRevision.findUnique({
      where: { id: fixtureB.revisionId },
    });
    const acceptanceB = await prisma.proposalAcceptance.findUnique({
      where: { id: fixtureB.acceptanceId },
    });
    const orderB = await prisma.order.findUnique({ where: { id: fixtureB.orderId } });
    const eventB = await prisma.automationEvent.findUnique({
      where: { id: fixtureB.automationEventId },
    });

    for (const row of [companyB, contactB, leadB, taskB, proposalB, revisionB, acceptanceB, orderB, eventB]) {
      expect(row).not.toBeNull();
      expect((row as { workspaceId: string }).workspaceId).toBe(
        fixtureB.workspaceId,
      );
    }

    expect(companyB?.name).toBe("Acme");
    expect(contactB?.name).toBe("Acme Client");
    expect(leadB?.title).toBe("Acme request");
    expect(taskB?.title).toBe("Acme follow-up");
    expect(proposalB?.status).toBe("ACCEPTED");
    expect(proposalB?.currentRevisionId).toBe(fixtureB.revisionId);
    expect(revisionB?.status).toBe("ACCEPTED");
    expect(acceptanceB?.method).toBe("EMAIL");
    expect(orderB?.proposalId).toBe(fixtureB.proposalId);
    expect(orderB?.acceptedRevisionId).toBe(fixtureB.revisionId);
    expect(orderB?.status).toBe("NEW");
    expect(eventB?.eventType).toBe("lead.created");

    // Same names, different ids: the isolation was never name-based.
    expect(companyB?.id).not.toBe(company?.id);
    expect(contactB?.id).not.toBe(contact?.id);
    expect(leadB?.id).not.toBe(lead?.id);
    expect(taskB?.id).not.toBe(task?.id);
  });
});
