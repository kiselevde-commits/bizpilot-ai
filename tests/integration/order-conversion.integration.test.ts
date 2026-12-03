// Must stay first: it refuses an unsafe target before Prisma is imported.
import "./helpers/enforce-test-database";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Prisma, PrismaClient } from "@prisma/client";
import { prisma } from "@/lib/database/prisma";
import type { SessionUser } from "@/lib/auth/session";
import {
  createOrderFromAcceptedRevision,
  getOrder,
  listOrders,
  updateOrder,
} from "@/services/order.service";
import { createNewProposalRevision } from "@/services/proposal.service";
import {
  cleanupFixtureScope,
  createFixtureScope,
  purgeStaleFixtures,
  registerFixtureWorkspace,
  type FixtureScope,
} from "../helpers/test-fixtures";

/**
 * PostgreSQL integration coverage for Phase 4 orders:
 * - only an accepted revision with a same-Workspace acceptance can be converted;
 * - the snapshot is copied exactly and only once;
 * - row locks serialize concurrent conversions and allocate unique numbers;
 * - reads and mutations never cross Workspace boundaries.
 *
 * Both `createOrderFromAcceptedRevision` and `createNewProposalRevision` take
 * `Proposal FOR UPDATE` first. Race cases therefore hold that row in a separate
 * transaction and release it only after both service backends are observably
 * blocked on it, instead of racing unconstrained transactions.
 */
const suffix = randomUUID();

// Dedicated client so the barrier and its observer never compete with the two
// service transactions for the same connection-pool slots under test.
const barrierPrisma = new PrismaClient();

type Fixture = {
  workspaceId: string;
  userId: string;
  user: SessionUser;
  companyId: string;
  contactId: string;
  proposalId: string;
  revisionId: string;
};

let workspaceA: Fixture;
let workspaceB: Fixture;
let proposalA1: Fixture;
let proposalA2: Fixture;
let proposalB1: Fixture;
let operatorA: SessionUser;

type Deferred<T> = {
  promise: Promise<T>;
  resolve: (value: T | PromiseLike<T>) => void;
};

function deferred<T = void>(): Deferred<T> {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });

  return { promise, resolve };
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/**
 * Counts backends in the PostgreSQL wait graph blocked by the barrier
 * transaction, directly or transitively. Two competing row-lock waiters can be
 * queued as one `transactionid` waiter plus one `tuple` waiter, so
 * `pg_blocking_pids` is walked recursively with UNION cycle protection instead
 * of counting only direct waiters.
 */
async function countLockWaiters(holderPid: number): Promise<number> {
  const rows = await barrierPrisma.$queryRaw<Array<{ waiting: number }>>`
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

/**
 * Bounded safety polling only: it waits for the observable DB state, not for a
 * fixed duration. A timeout means the expected contention never materialized,
 * so the test fails instead of continuing with a false race.
 */
async function waitForProposalLockWaiters(
  holderPid: number,
  expected: number,
  timeoutMs = 3000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    if ((await countLockWaiters(holderPid)) >= expected) {
      return;
    }

    await delay(25);
  }

  throw new Error(`Timed out waiting for ${expected} backends to block on the Proposal row lock`);
}

/**
 * Holds the Proposal row lock in a separate transaction, starts both competing
 * service calls, waits until they are observably blocked on that lock, then
 * releases the barrier and returns their settled results. The release deferred
 * is resolved in the catch path too, and the holder plus both calls are awaited
 * before any error propagates, so a timeout or service failure cannot leak a
 * transaction or an unhandled rejection into the next test.
 */
async function raceBehindProposalLock(
  proposalId: string,
  workspaceId: string,
  start: () => [Promise<unknown>, Promise<unknown>],
): Promise<[PromiseSettledResult<unknown>, PromiseSettledResult<unknown>]> {
  const acquired = deferred<number>();
  const release = deferred();
  const holder = barrierPrisma.$transaction(
    async (tx) => {
      const locked = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT "id"
        FROM "Proposal"
        WHERE "id" = ${proposalId}
          AND "workspaceId" = ${workspaceId}
        FOR UPDATE
      `;

      if (locked.length === 0) {
        throw new Error("Failed to acquire the Proposal lock for the barrier");
      }

      const [holderRow] = await tx.$queryRaw<Array<{ pid: number }>>`
        SELECT pg_backend_pid()::int AS pid
      `;

      acquired.resolve(holderRow!.pid);
      await release.promise;
    },
    { maxWait: 10_000, timeout: 15_000 },
  );

  // Observe holder completion without leaving a rejected derived promise
  // unhandled when `acquired` wins the race.
  const holderOutcome = holder.then(
    () => ({ status: "fulfilled" as const }),
    (error: unknown) => ({ status: "rejected" as const, error }),
  );
  let calls: [Promise<unknown>, Promise<unknown>] | undefined;

  try {
    const winner = await Promise.race([acquired.promise, holderOutcome]);

    if (typeof winner !== "number") {
      throw new Error("Proposal lock holder exited before acquiring the lock");
    }

    calls = start();
    let settled = 0;

    for (const call of calls) {
      call.then(
        () => {
          settled += 1;
        },
        () => {
          settled += 1;
        },
      );
    }

    await waitForProposalLockWaiters(winner, calls.length);

    if (settled > 0) {
      throw new Error("Competing calls settled before the Proposal lock barrier was released");
    }

    release.resolve();
    await holder;

    const results = await Promise.allSettled(calls);
    return [results[0]!, results[1]!];
  } catch (error) {
    release.resolve();
    await Promise.allSettled([holder, ...(calls ?? [])]);
    throw error;
  }
}

async function createWorkspaceFixture(tag: string): Promise<Fixture> {
  const workspace = await prisma.workspace.create({
    data: {
      name: `Orders ${tag} ${suffix}`,
      slug: `orders-${tag}-${suffix}`,
    },
  });
  registerFixtureWorkspace(scope, workspace.id);

  const admin = await prisma.user.create({
    data: {
      workspaceId: workspace.id,
      name: `Orders Admin ${tag}`,
      email: `orders-admin-${tag}-${suffix}@example.test`,
      passwordHash: "not-used-in-this-test",
      role: "ADMIN",
    },
  });

  const company = await prisma.company.create({
    data: {
      workspaceId: workspace.id,
      name: `Client ${tag}`,
      inn: "7701234567",
      createdById: admin.id,
      updatedById: admin.id,
    },
  });

  const contact = await prisma.contact.create({
    data: {
      workspaceId: workspace.id,
      name: `Contact ${tag}`,
      companyId: company.id,
      email: `contact-${tag}@example.test`,
      createdById: admin.id,
      updatedById: admin.id,
    },
  });

  return {
    workspaceId: workspace.id,
    userId: admin.id,
    user: {
      id: admin.id,
      name: admin.name,
      email: admin.email,
      role: "ADMIN",
      workspaceId: workspace.id,
      workspaceName: workspace.name,
    },
    companyId: company.id,
    contactId: contact.id,
    proposalId: "",
    revisionId: "",
  };
}

async function createAcceptedProposal(
  fixture: Fixture,
  tag: string,
  totalAmount: string,
): Promise<{ proposalId: string; revisionId: string }> {
  const proposal = await prisma.proposal.create({
    data: {
      workspaceId: fixture.workspaceId,
      number: `КП-${tag}-${suffix}`,
      title: `Proposal ${tag}`,
      status: "ISSUED",
      currency: "RUB",
      companyId: fixture.companyId,
      contactId: fixture.contactId,
      createdById: fixture.userId,
      updatedById: fixture.userId,
    },
  });

  const revision = await prisma.proposalRevision.create({
    data: {
      workspaceId: fixture.workspaceId,
      proposalId: proposal.id,
      revisionNumber: 1,
      status: "ISSUED",
      currency: "RUB",
      clientSnapshot: {
        type: "B2B",
        company: {
          id: fixture.companyId,
          name: `Client ${tag}`,
          inn: "7701234567",
          legalName: `ООО Client ${tag}`,
        },
        contact: {
          id: fixture.contactId,
          name: `Contact ${tag}`,
          email: `contact-${tag}@example.test`,
        },
      },
      title: `Proposal ${tag}`,
      description: "Immutable description",
      paymentTerms: "Payment within 5 days",
      notes: "Internal notes",
      discountType: "PERCENT",
      discountValue: new Prisma.Decimal("5"),
      taxMode: "EXCLUDED",
      taxRate: new Prisma.Decimal("20"),
      subtotalAmount: new Prisma.Decimal(totalAmount),
      discountAmount: new Prisma.Decimal("0"),
      taxAmount: new Prisma.Decimal("0"),
      totalAmount: new Prisma.Decimal(totalAmount),
      issuedAt: new Date(),
      createdById: fixture.userId,
      items: {
        create: [
          {
            position: 1,
            name: "Licence",
            description: "Annual licence",
            unit: "шт.",
            quantity: new Prisma.Decimal("2"),
            unitPrice: new Prisma.Decimal("500"),
            discountPercent: new Prisma.Decimal("0"),
            lineSubtotal: new Prisma.Decimal(totalAmount),
            lineDiscount: new Prisma.Decimal("0"),
            lineTotal: new Prisma.Decimal(totalAmount),
          },
        ],
      },
    },
  });

  await prisma.proposalAcceptance.create({
    data: {
      workspaceId: fixture.workspaceId,
      revisionId: revision.id,
      acceptedAt: new Date(),
      method: "EMAIL",
      acceptedById: fixture.userId,
    },
  });

  await prisma.proposal.update({
    where: { id: proposal.id },
    data: {
      status: "ACCEPTED",
      currentRevisionId: revision.id,
      updatedById: fixture.userId,
    },
  });

  await prisma.proposalRevision.update({
    where: { id: revision.id },
    data: { status: "ACCEPTED" },
  });

  return { proposalId: proposal.id, revisionId: revision.id };
}

let scope: FixtureScope;

beforeAll(async () => {
  await purgeStaleFixtures(["Orders a", "Orders b", "orders-a-", "orders-b-"]);
  scope = await createFixtureScope("order-conversion");

  try {
    workspaceA = await createWorkspaceFixture("a");
    workspaceB = await createWorkspaceFixture("b");

    operatorA = {
      ...workspaceA.user,
      id: "operator-a",
      name: "Operator A",
      email: "operator-a@example.test",
      role: "OPERATOR",
    };

    const acceptedA1 = await createAcceptedProposal(workspaceA, "a1", "1000.00");
    proposalA1 = { ...workspaceA, ...acceptedA1 };

    const acceptedA2 = await createAcceptedProposal(workspaceA, "a2", "2000.00");
    proposalA2 = { ...workspaceA, ...acceptedA2 };

    const acceptedB1 = await createAcceptedProposal(workspaceB, "b1", "3000.00");
    proposalB1 = { ...workspaceB, ...acceptedB1 };
  } catch (error) {
    await cleanupFixtureScope(scope);
    throw error;
  }
});

afterAll(async () => {
  try {
    await cleanupFixtureScope(scope);
  } finally {
    await barrierPrisma.$disconnect();
  }
});

describe("Order conversion from an accepted revision", () => {
  it("copies the snapshot exactly and refuses a duplicate conversion", async () => {
    const revision = await prisma.proposalRevision.findFirstOrThrow({
      where: {
        id: proposalA1.revisionId,
        workspaceId: workspaceA.workspaceId,
      },
      include: { items: { orderBy: { position: "asc" } } },
    });

    const created = await createOrderFromAcceptedRevision(workspaceA.user, {
      proposalId: proposalA1.proposalId,
      revisionId: proposalA1.revisionId,
    });

    expect(created.number).toMatch(/^ЗК-\d{4}-\d{4}$/);
    expect(created.status).toBe("NEW");
    expect(created.paymentStatus).toBe("UNPAID");

    const [order, orderItems, activity] = await Promise.all([
      prisma.order.findFirstOrThrow({
        where: {
          id: created.id,
          workspaceId: workspaceA.workspaceId,
        },
      }),
      prisma.orderItem.findMany({
        where: {
          orderId: created.id,
          workspaceId: workspaceA.workspaceId,
        },
        orderBy: { position: "asc" },
      }),
      prisma.activityLog.findFirst({
        where: {
          workspaceId: workspaceA.workspaceId,
          entityType: "order",
          entityId: created.id,
          action: "order.created_from_proposal",
        },
      }),
    ]);

    expect(order.acceptedRevisionId).toBe(proposalA1.revisionId);
    expect(order.proposalId).toBe(proposalA1.proposalId);
    expect(order.clientSnapshot).toEqual(revision.clientSnapshot);
    expect(order.title).toBe(revision.title);
    expect(order.description).toBe(revision.description);
    expect(order.paymentTerms).toBe(revision.paymentTerms);
    expect(order.notes).toBe(revision.notes);
    expect(order.discountType).toBe(revision.discountType);
    expect(order.discountValue.toString()).toBe(revision.discountValue.toString());
    expect(order.taxMode).toBe(revision.taxMode);
    expect(order.taxRate.toString()).toBe(revision.taxRate.toString());
    expect(order.subtotalAmount.toString()).toBe(revision.subtotalAmount.toString());
    expect(order.discountAmount.toString()).toBe(revision.discountAmount.toString());
    expect(order.taxAmount.toString()).toBe(revision.taxAmount.toString());
    expect(order.totalAmount.toString()).toBe(revision.totalAmount.toString());
    expect(order.paidAmount.toString()).toBe("0");
    expect(order.refundedAmount.toString()).toBe("0");
    expect(order.netPaidAmount.toString()).toBe("0");
    expect(order.outstandingAmount.toString()).toBe(revision.totalAmount.toString());
    expect(orderItems).toHaveLength(1);
    expect(orderItems[0]?.name).toBe(revision.items[0]?.name);
    expect(orderItems[0]?.lineTotal.toString()).toBe(
      revision.items[0]?.lineTotal.toString(),
    );
    expect(activity).not.toBeNull();

    await expect(
      createOrderFromAcceptedRevision(workspaceA.user, {
        proposalId: proposalA1.proposalId,
        revisionId: proposalA1.revisionId,
      }),
    ).rejects.toMatchObject({ code: "CONFLICT", status: 409 });

    await expect(
      prisma.order.count({
        where: {
          workspaceId: workspaceA.workspaceId,
          acceptedRevisionId: proposalA1.revisionId,
        },
      }),
    ).resolves.toBe(1);
  });

  it("serializes concurrent conversions and allocates distinct numbers", async () => {
    const results = await raceBehindProposalLock(
      proposalA2.proposalId,
      workspaceA.workspaceId,
      () => [
        createOrderFromAcceptedRevision(workspaceA.user, {
          proposalId: proposalA2.proposalId,
          revisionId: proposalA2.revisionId,
        }),
        createOrderFromAcceptedRevision(workspaceA.user, {
          proposalId: proposalA2.proposalId,
          revisionId: proposalA2.revisionId,
        }),
      ],
    );

    const fulfilled = results.filter(
      (result) => result.status === "fulfilled",
    );

    expect(fulfilled).toHaveLength(1);

    for (const result of results) {
      if (result.status === "rejected") {
        expect(result.reason).toMatchObject({ code: "CONFLICT", status: 409 });
      }
    }

    await expect(
      prisma.order.count({
        where: {
          workspaceId: workspaceA.workspaceId,
          acceptedRevisionId: proposalA2.revisionId,
        },
      }),
    ).resolves.toBe(1);

    const orders = await prisma.order.findMany({
      where: { workspaceId: workspaceA.workspaceId },
      select: { number: true },
    });
    const numbers = orders.map((order) => order.number);

    expect(new Set(numbers).size).toBe(numbers.length);
  }, 20_000);

  it("serializes new revision creation against order conversion", async () => {
    const race = await createAcceptedProposal(workspaceA, "race", "4000.00");

    const results = await raceBehindProposalLock(
      race.proposalId,
      workspaceA.workspaceId,
      () => [
        createOrderFromAcceptedRevision(workspaceA.user, {
          proposalId: race.proposalId,
        }),
        createNewProposalRevision(workspaceA.user, race.proposalId),
      ],
    );

    const fulfilled = results.filter((result) => result.status === "fulfilled");

    expect(fulfilled).toHaveLength(1);

    for (const result of results) {
      if (result.status === "rejected") {
        expect(result.reason).toMatchObject({ code: "CONFLICT", status: 409 });
      }
    }

    const [proposal, orderCount, revisions] = await Promise.all([
      prisma.proposal.findFirstOrThrow({
        where: { id: race.proposalId, workspaceId: workspaceA.workspaceId },
      }),
      prisma.order.count({
        where: {
          workspaceId: workspaceA.workspaceId,
          acceptedRevisionId: race.revisionId,
        },
      }),
      prisma.proposalRevision.findMany({
        where: {
          proposalId: race.proposalId,
          workspaceId: workspaceA.workspaceId,
        },
        select: { id: true, status: true },
      }),
    ]);

    if (orderCount === 1) {
      expect(proposal.currentRevisionId).toBe(race.revisionId);
      expect(revisions).toHaveLength(1);
      expect(revisions[0]?.status).toBe("ACCEPTED");
    } else {
      expect(proposal.currentRevisionId).not.toBe(race.revisionId);
      expect(revisions).toHaveLength(2);
      expect(
        revisions.find((revision) => revision.id === proposal.currentRevisionId)
          ?.status,
      ).toBe("DRAFT");
    }
  }, 20_000);

  it("does not expose orders to another Workspace", async () => {
    const order = await prisma.order.findFirstOrThrow({
      where: {
        workspaceId: workspaceA.workspaceId,
        acceptedRevisionId: proposalA1.revisionId,
      },
    });

    await expect(getOrder(workspaceB.user, order.id)).resolves.toBeNull();

    const list = await listOrders(workspaceB.user, {
      page: 1,
      limit: 50,
      search: "",
      sort: "createdAt:desc",
    });

    expect(list.items.some((item) => item.id === order.id)).toBe(false);

    await expect(
      updateOrder(workspaceB.user, order.id, { status: "IN_PROGRESS" }),
    ).rejects.toMatchObject({ code: "NOT_FOUND", status: 404 });
  });

  it("denies OPERATOR before touching order data", async () => {
    const order = await prisma.order.findFirstOrThrow({
      where: {
        workspaceId: workspaceA.workspaceId,
        acceptedRevisionId: proposalA1.revisionId,
      },
    });

    await expect(
      listOrders(operatorA, {
        page: 1,
        limit: 20,
        search: "",
        sort: "createdAt:desc",
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN", status: 403 });

    await expect(getOrder(operatorA, order.id)).rejects.toMatchObject({
      code: "FORBIDDEN",
      status: 403,
    });

    await expect(
      createOrderFromAcceptedRevision(operatorA, {
        proposalId: proposalB1.proposalId,
        revisionId: proposalB1.revisionId,
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN", status: 403 });

    await expect(
      updateOrder(operatorA, order.id, { status: "IN_PROGRESS" }),
    ).rejects.toMatchObject({ code: "FORBIDDEN", status: 403 });
  });
});
