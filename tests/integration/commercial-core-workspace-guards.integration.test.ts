// Must stay first: it refuses an unsafe target before Prisma is imported.
import "./helpers/enforce-test-database";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Prisma, PrismaClient } from "@prisma/client";
import { prisma } from "@/lib/database/prisma";
import {
  cleanupFixtureScope,
  createFixtureScope,
  purgeStaleFixtures,
  registerFixtureWorkspace,
  type FixtureScope,
} from "../helpers/test-fixtures";

/**
 * PostgreSQL regression test for the DB-level workspace guards added by
 * `20261124000100_commercial_core_workspace_guards`.
 *
 * Every negative case sends raw SQL (the direct bypass path) and must be
 * rejected with PostgreSQL SQLSTATE 23503 plus the guard rule name. Raw-query
 * failures reach Prisma as P2010, whose `meta.code` is the SQLSTATE, so the
 * assertion is structural rather than a message match. Each rejection also
 * verifies that the attempted row was not created or was left unchanged. The
 * test does not run unless an explicitly isolated TEST_DATABASE_URL is
 * configured.
 */
const suffix = randomUUID().slice(0, 8);
// Dedicated clients so the barrier, the parent move and the concurrent child
// writes each use independent connections even if DATABASE_URL pins a small pool.
const barrierPrisma = new PrismaClient();
const childPrisma = new PrismaClient();

let workspaceA = "";
let workspaceB = "";
let userA = "";
let userB = "";
let companyA = "";
let companyB = "";
let contactA = "";
let contactB = "";
let proposalA = "";
let proposalA2 = "";
let proposalB = "";
let revisionA = "";
let revisionB = "";
let proposalItemA = "";
let orderA = "";
let orderB = "";
let acceptanceA = "";
let orderItemA = "";
let paymentA = "";
let paymentB = "";
let refundA = "";
let ledgerEventA = "";

function decimal(value: string): Prisma.Decimal {
  return new Prisma.Decimal(value);
}

type GuardRejection = {
  sqlState: string;
  message: string;
};

function metaString(meta: unknown, key: string): string | undefined {
  if (!meta || typeof meta !== "object") {
    return undefined;
  }

  const value = (meta as Record<string, unknown>)[key];
  return typeof value === "string" ? value : undefined;
}

/**
 * Strict structural assertion: the write must fail as a raw-query database
 * error (P2010) whose `meta.code` is the PostgreSQL SQLSTATE 23503. Text is
 * only used afterwards to confirm which guard rule fired.
 */
function assertDatabaseRejection(caught: unknown): GuardRejection {
  expect(caught).toBeInstanceOf(Prisma.PrismaClientKnownRequestError);

  const error = caught as Prisma.PrismaClientKnownRequestError;
  // Prisma reports raw query failures as P2010 with the database error in meta.
  expect(error.code).toBe("P2010");
  expect(metaString(error.meta, "code")).toBe("23503");

  return {
    sqlState: metaString(error.meta, "code")!,
    message: metaString(error.meta, "message") ?? error.message,
  };
}

async function captureDatabaseRejection(operation: Promise<unknown>): Promise<GuardRejection> {
  try {
    await operation;
  } catch (error) {
    return assertDatabaseRejection(error);
  }

  throw new Error("Expected the database guard to reject the write, but it succeeded");
}

async function expectGuardRejects(operation: Promise<unknown>, rule: string) {
  const rejection = await captureDatabaseRejection(operation);
  expect(rejection.message).toContain("commercial_workspace_links violated");
  expect(rejection.message).toContain(rule);
  return rejection;
}

async function expectOwnershipRejects(operation: Promise<unknown>, rule: string) {
  const rejection = await captureDatabaseRejection(operation);
  expect(rejection.message).toContain("commercial_workspace_ownership violated");
  expect(rejection.message).toContain(rule);
  return rejection;
}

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
 * Bounded wait for a caller-supplied promise. It never proves contention by
 * itself; it only turns a hang into a readable failure.
 */
async function settleWithin<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;

  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`Timed out after ${timeoutMs}ms waiting for ${label}`));
    }, timeoutMs);
  });

  try {
    return await Promise.race([promise, timeout]);
  } finally {
    if (timer) {
      clearTimeout(timer);
    }
  }
}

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
 * Bounded polling only: waits for the observable PostgreSQL wait graph, not a
 * fixed duration. A timeout means the expected contention never happened.
 */
async function waitForLockWaiter(holderPid: number, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    if ((await countLockWaiters(holderPid)) >= 1) {
      return;
    }

    await delay(25);
  }

  throw new Error("Timed out waiting for the parent workspaceId move to block");
}

async function createOrder(
  workspaceId: string,
  proposalId: string,
  revisionId: string,
  actorId: string,
) {
  return prisma.order.create({
    data: {
      workspaceId,
      number: `ORDER-${suffix}-${randomUUID().slice(0, 8)}`,
      proposalId,
      acceptedRevisionId: revisionId,
      clientSnapshot: { type: "B2C", company: null, contact: null },
      title: "Guard test order",
      currency: "RUB",
      subtotalAmount: decimal("100.00"),
      discountAmount: decimal("0.00"),
      taxAmount: decimal("0.00"),
      totalAmount: decimal("100.00"),
      outstandingAmount: decimal("100.00"),
      createdById: actorId,
      updatedById: actorId,
    },
  });
}

let scope: FixtureScope;

beforeAll(async () => {
  await purgeStaleFixtures(["Guards A", "Guards B", "guards-a-", "guards-b-"]);
  scope = await createFixtureScope("commercial-core-workspace-guards");

  try {
  const workspaceARow = await prisma.workspace.create({
    data: { name: `Guards A ${suffix}`, slug: `guards-a-${suffix}` },
  });
  registerFixtureWorkspace(scope, workspaceARow.id);
  const workspaceBRow = await prisma.workspace.create({
    data: { name: `Guards B ${suffix}`, slug: `guards-b-${suffix}` },
  });
  registerFixtureWorkspace(scope, workspaceBRow.id);
  workspaceA = workspaceARow.id;
  workspaceB = workspaceBRow.id;

  const userARow = await prisma.user.create({
    data: {
      workspaceId: workspaceA,
      name: "Guard User A",
      email: `guard-a-${suffix}@example.test`,
      passwordHash: "not-used-in-this-test",
      role: "ADMIN",
    },
  });
  const userBRow = await prisma.user.create({
    data: {
      workspaceId: workspaceB,
      name: "Guard User B",
      email: `guard-b-${suffix}@example.test`,
      passwordHash: "not-used-in-this-test",
      role: "ADMIN",
    },
  });
  userA = userARow.id;
  userB = userBRow.id;

  const companyARow = await prisma.company.create({
    data: {
      workspaceId: workspaceA,
      name: "Guard Company A",
      createdById: userA,
      updatedById: userA,
    },
  });
  const companyBRow = await prisma.company.create({
    data: {
      workspaceId: workspaceB,
      name: "Guard Company B",
      createdById: userB,
      updatedById: userB,
    },
  });
  companyA = companyARow.id;
  companyB = companyBRow.id;

  const contactARow = await prisma.contact.create({
    data: {
      workspaceId: workspaceA,
      name: "Guard Contact A",
      companyId: companyA,
      createdById: userA,
      updatedById: userA,
    },
  });
  const contactBRow = await prisma.contact.create({
    data: {
      workspaceId: workspaceB,
      name: "Guard Contact B",
      companyId: companyB,
      createdById: userB,
      updatedById: userB,
    },
  });
  contactA = contactARow.id;
  contactB = contactBRow.id;

  const proposalARow = await prisma.proposal.create({
    data: {
      workspaceId: workspaceA,
      number: `GUARD-A-${suffix}`,
      title: "Guard Proposal A",
      currency: "RUB",
      companyId: companyA,
      contactId: contactA,
      createdById: userA,
      updatedById: userA,
    },
  });
  const proposalBRow = await prisma.proposal.create({
    data: {
      workspaceId: workspaceB,
      number: `GUARD-B-${suffix}`,
      title: "Guard Proposal B",
      currency: "RUB",
      companyId: companyB,
      contactId: contactB,
      createdById: userB,
      updatedById: userB,
    },
  });
  proposalA = proposalARow.id;
  proposalB = proposalBRow.id;

  // Second Proposal in Workspace A: a same-workspace move of an existing
  // revision from Proposal A to this Proposal passes the workspace link check,
  // so only the frozen ProposalRevision.proposalId can reject it.
  proposalA2 = (
    await prisma.proposal.create({
      data: {
        workspaceId: workspaceA,
        number: `GUARD-A2-${suffix}`,
        title: "Guard Proposal A2",
        currency: "RUB",
        companyId: companyA,
        contactId: contactA,
        createdById: userA,
        updatedById: userA,
      },
    })
  ).id;

  const revisionARow = await prisma.proposalRevision.create({
    data: {
      workspaceId: workspaceA,
      proposalId: proposalA,
      revisionNumber: 1,
      status: "ISSUED",
      currency: "RUB",
      clientSnapshot: { type: "B2B", company: null, contact: null },
      title: "Guard Revision A",
      createdById: userA,
    },
  });
  const revisionBRow = await prisma.proposalRevision.create({
    data: {
      workspaceId: workspaceB,
      proposalId: proposalB,
      revisionNumber: 1,
      status: "ACCEPTED",
      currency: "RUB",
      clientSnapshot: { type: "B2B", company: null, contact: null },
      title: "Guard Revision B",
      createdById: userB,
    },
  });
  revisionA = revisionARow.id;
  revisionB = revisionBRow.id;

  await prisma.proposal.update({
    where: { id: proposalA },
    data: { currentRevisionId: revisionA },
  });
  await prisma.proposal.update({
    where: { id: proposalB },
    data: { currentRevisionId: revisionB },
  });

  proposalItemA = (
    await prisma.proposalItem.create({
      data: {
        revisionId: revisionA,
        position: 1,
        name: "Guard proposal item A",
        quantity: decimal("1"),
        unitPrice: decimal("100.00"),
        lineSubtotal: decimal("100.00"),
        lineDiscount: decimal("0.00"),
        lineTotal: decimal("100.00"),
      },
    })
  ).id;

  orderA = (await createOrder(workspaceA, proposalA, revisionA, userA)).id;
  orderB = (await createOrder(workspaceB, proposalB, revisionB, userB)).id;

  acceptanceA = (
    await prisma.proposalAcceptance.create({
      data: {
        workspaceId: workspaceA,
        revisionId: revisionA,
        acceptedAt: new Date(),
        method: "EMAIL",
        acceptedById: userA,
      },
    })
  ).id;

  orderItemA = (
    await prisma.orderItem.create({
      data: {
        workspaceId: workspaceA,
        orderId: orderA,
        position: 1,
        name: "Guard item A",
        quantity: decimal("1"),
        unitPrice: decimal("100.00"),
        lineSubtotal: decimal("100.00"),
        lineDiscount: decimal("0.00"),
        lineTotal: decimal("100.00"),
      },
    })
  ).id;

  paymentA = (
    await prisma.payment.create({
      data: {
        workspaceId: workspaceA,
        orderId: orderA,
        amount: decimal("100.00"),
        currency: "RUB",
        paidAt: new Date(),
        method: "CARD",
        idempotencyKey: `guard-payment-a-${suffix}`,
        recordedById: userA,
      },
    })
  ).id;

  paymentB = (
    await prisma.payment.create({
      data: {
        workspaceId: workspaceB,
        orderId: orderB,
        amount: decimal("100.00"),
        currency: "RUB",
        paidAt: new Date(),
        method: "CARD",
        idempotencyKey: `guard-payment-${suffix}`,
        recordedById: userB,
      },
    })
  ).id;

  refundA = (
    await prisma.refund.create({
      data: {
        workspaceId: workspaceA,
        orderId: orderA,
        paymentId: paymentA,
        amount: decimal("10.00"),
        currency: "RUB",
        refundedAt: new Date(),
        reason: "Guard test refund",
        idempotencyKey: `guard-refund-a-${suffix}`,
        recordedById: userA,
      },
    })
  ).id;

  ledgerEventA = (
    await prisma.financialLedgerEvent.create({
      data: {
        workspaceId: workspaceA,
        orderId: orderA,
        paymentId: paymentA,
        eventType: "PAYMENT_RECORDED",
        amount: decimal("100.00"),
        currency: "RUB",
        occurredAt: new Date(),
        balanceAfterPaid: decimal("100.00"),
        balanceAfterRefunded: decimal("0.00"),
        balanceAfterNetPaid: decimal("100.00"),
        balanceAfterOutstanding: decimal("0.00"),
        actorId: userA,
      },
    })
  ).id;
  } catch (error) {
    await cleanupFixtureScope(scope);
    throw error;
  }
});

afterAll(async () => {
  try {
    await cleanupFixtureScope(scope);
  } finally {
    await barrierPrisma.$disconnect().catch(() => undefined);
    await childPrisma.$disconnect().catch(() => undefined);
  }
});

describe("Commercial Core DB workspace guards", () => {
  it("rejects Contact.companyId from another Workspace", async () => {
    const foreignContactId = randomUUID();

    await expectGuardRejects(
      prisma.$executeRaw`
        INSERT INTO "Contact" (
          "id", "workspaceId", "name", "companyId",
          "createdById", "updatedById", "createdAt", "updatedAt"
        )
        VALUES (
          ${foreignContactId}::text, ${workspaceA}::text, 'Foreign company contact',
          ${companyB}::text, ${userA}::text, ${userA}::text, now(), now()
        )
      `,
      "Contact.companyId",
    );

    expect(await prisma.contact.count({ where: { id: foreignContactId } })).toBe(0);
  });

  it("rejects Contact actor IDs from another Workspace", async () => {
    const foreignContactId = randomUUID();

    await expectGuardRejects(
      prisma.$executeRaw`
        INSERT INTO "Contact" (
          "id", "workspaceId", "name",
          "createdById", "updatedById", "createdAt", "updatedAt"
        )
        VALUES (
          ${foreignContactId}::text, ${workspaceA}::text, 'Foreign actor contact',
          ${userB}::text, ${userB}::text, now(), now()
        )
      `,
      "Contact.createdById",
    );

    expect(await prisma.contact.count({ where: { id: foreignContactId } })).toBe(0);
  });

  it("rejects Proposal.companyId and Proposal.contactId from another Workspace", async () => {
    const foreignCompanyProposalId = randomUUID();

    await expectGuardRejects(
      prisma.$executeRaw`
        INSERT INTO "Proposal" (
          "id", "workspaceId", "number", "title", "currency", "companyId",
          "createdById", "updatedById", "createdAt", "updatedAt"
        )
        VALUES (
          ${foreignCompanyProposalId}::text, ${workspaceA}::text,
          ${`GUARD-FOREIGN-${foreignCompanyProposalId}`}::text,
          'Foreign client proposal', ${"RUB"}::text::"Currency", ${companyB}::text,
          ${userA}::text, ${userA}::text, now(), now()
        )
      `,
      "Proposal.companyId",
    );

    expect(await prisma.proposal.count({ where: { id: foreignCompanyProposalId } })).toBe(0);

    const foreignContactProposalId = randomUUID();

    await expectGuardRejects(
      prisma.$executeRaw`
        INSERT INTO "Proposal" (
          "id", "workspaceId", "number", "title", "currency", "contactId",
          "createdById", "updatedById", "createdAt", "updatedAt"
        )
        VALUES (
          ${foreignContactProposalId}::text, ${workspaceA}::text,
          ${`GUARD-FOREIGN-CONTACT-${foreignContactProposalId}`}::text,
          'Foreign contact proposal', ${"RUB"}::text::"Currency", ${contactB}::text,
          ${userA}::text, ${userA}::text, now(), now()
        )
      `,
      "Proposal.contactId",
    );

    expect(await prisma.proposal.count({ where: { id: foreignContactProposalId } })).toBe(0);
  });

  it("rejects Proposal.currentRevisionId pointing to another Proposal", async () => {
    await expectGuardRejects(
      prisma.$executeRaw`
        UPDATE "Proposal"
        SET "currentRevisionId" = ${revisionB}
        WHERE "id" = ${proposalA}
      `,
      "Proposal.currentRevisionId",
    );

    const proposal = await prisma.proposal.findUniqueOrThrow({
      where: { id: proposalA },
      select: { currentRevisionId: true },
    });
    expect(proposal.currentRevisionId).toBe(revisionA);
  });

  it("rejects ProposalRevision.proposalId from another Workspace", async () => {
    const foreignRevisionId = randomUUID();

    await expectGuardRejects(
      prisma.$executeRaw`
        INSERT INTO "ProposalRevision" (
          "id", "workspaceId", "proposalId", "revisionNumber", "currency",
          "clientSnapshot", "title", "createdById", "createdAt", "updatedAt"
        )
        VALUES (
          ${foreignRevisionId}::text, ${workspaceA}::text, ${proposalB}::text,
          ${"99"}::text::int, ${"RUB"}::text::"Currency",
          ${JSON.stringify({ type: "B2C", company: null, contact: null })}::text::jsonb,
          'Foreign revision', ${userA}::text, now(), now()
        )
      `,
      "ProposalRevision.proposalId",
    );

    expect(await prisma.proposalRevision.count({ where: { id: foreignRevisionId } })).toBe(0);
  });

  /**
   * Regression: the workspace link check alone accepted moving a revision to
   * another Proposal of the same Workspace, which left Proposal.currentRevisionId
   * and Order.acceptedRevisionId pointing at a revision of a different proposal.
   */
  it("rejects moving a ProposalRevision to another Proposal in the same Workspace", async () => {
    await expectGuardRejects(
      prisma.$executeRaw`
        UPDATE "ProposalRevision"
        SET "proposalId" = ${proposalA2}
        WHERE "id" = ${revisionA}
      `,
      "ProposalRevision.proposalId",
    );

    const [revision, proposal, order] = await Promise.all([
      prisma.proposalRevision.findUniqueOrThrow({
        where: { id: revisionA },
        select: { proposalId: true },
      }),
      prisma.proposal.findUniqueOrThrow({
        where: { id: proposalA },
        select: { currentRevisionId: true },
      }),
      prisma.order.findUniqueOrThrow({
        where: { id: orderA },
        select: { acceptedRevisionId: true },
      }),
    ]);

    expect(revision.proposalId).toBe(proposalA);
    expect(proposal.currentRevisionId).toBe(revisionA);
    expect(order.acceptedRevisionId).toBe(revisionA);

    // Ordinary edits stay allowed: the guard only freezes the proposal link.
    const editedTitle = `Guard Revision A edited ${suffix}`;
    await prisma.$executeRaw`
      UPDATE "ProposalRevision"
      SET "title" = ${editedTitle}
      WHERE "id" = ${revisionA}
    `;
    const edited = await prisma.proposalRevision.findUniqueOrThrow({
      where: { id: revisionA },
      select: { proposalId: true, title: true },
    });
    expect(edited).toMatchObject({ proposalId: proposalA, title: editedTitle });
  });

  it("rejects ProposalAcceptance.revisionId from another Workspace", async () => {
    const foreignAcceptanceId = randomUUID();

    await expectGuardRejects(
      prisma.$executeRaw`
        INSERT INTO "ProposalAcceptance" (
          "id", "workspaceId", "revisionId", "acceptedAt", "method", "acceptedById"
        )
        VALUES (
          ${foreignAcceptanceId}::text, ${workspaceA}::text, ${revisionB}::text,
          now(), ${"EMAIL"}::text::"AcceptanceMethod", ${userA}::text
        )
      `,
      "ProposalAcceptance.revisionId",
    );

    expect(await prisma.proposalAcceptance.count({ where: { id: foreignAcceptanceId } })).toBe(0);
  });

  it("rejects Order links from another Workspace and cross-Proposal revisions", async () => {
    const foreignOrderId = randomUUID();

    await expectGuardRejects(
      prisma.$executeRaw`
        INSERT INTO "Order" (
          "id", "workspaceId", "number", "proposalId", "acceptedRevisionId",
          "clientSnapshot", "title", "currency", "subtotalAmount", "discountAmount",
          "taxAmount", "totalAmount", "outstandingAmount", "createdById",
          "updatedById", "createdAt", "updatedAt"
        )
        VALUES (
          ${foreignOrderId}::text, ${workspaceA}::text,
          ${`GUARD-FOREIGN-ORDER-${foreignOrderId}`}::text, ${proposalB}::text,
          ${revisionB}::text,
          ${JSON.stringify({ type: "B2C", company: null, contact: null })}::text::jsonb,
          'Foreign order', ${"RUB"}::text::"Currency", ${"100.00"}::text::numeric,
          ${"0.00"}::text::numeric, ${"0.00"}::text::numeric, ${"100.00"}::text::numeric,
          ${"100.00"}::text::numeric, ${userA}::text, ${userA}::text, now(), now()
        )
      `,
      "Order.proposalId",
    );

    expect(await prisma.order.count({ where: { id: foreignOrderId } })).toBe(0);

    const crossRevisionOrderId = randomUUID();

    await expectGuardRejects(
      prisma.$executeRaw`
        INSERT INTO "Order" (
          "id", "workspaceId", "number", "proposalId", "acceptedRevisionId",
          "clientSnapshot", "title", "currency", "subtotalAmount", "discountAmount",
          "taxAmount", "totalAmount", "outstandingAmount", "createdById",
          "updatedById", "createdAt", "updatedAt"
        )
        VALUES (
          ${crossRevisionOrderId}::text, ${workspaceB}::text,
          ${`GUARD-CROSS-REVISION-${crossRevisionOrderId}`}::text, ${proposalB}::text,
          ${revisionA}::text,
          ${JSON.stringify({ type: "B2C", company: null, contact: null })}::text::jsonb,
          'Cross-revision order', ${"RUB"}::text::"Currency", ${"100.00"}::text::numeric,
          ${"0.00"}::text::numeric, ${"0.00"}::text::numeric, ${"100.00"}::text::numeric,
          ${"100.00"}::text::numeric, ${userB}::text, ${userB}::text, now(), now()
        )
      `,
      "Order.acceptedRevisionId",
    );

    expect(await prisma.order.count({ where: { id: crossRevisionOrderId } })).toBe(0);
  });

  it("rejects OrderItem.workspaceId that disagrees with its Order", async () => {
    const foreignItemId = randomUUID();

    await expectGuardRejects(
      prisma.$executeRaw`
        INSERT INTO "OrderItem" (
          "id", "workspaceId", "orderId", "position", "name", "quantity",
          "unitPrice", "lineSubtotal", "lineDiscount", "lineTotal"
        )
        VALUES (
          ${foreignItemId}::text, ${workspaceA}::text, ${orderB}::text,
          ${"1"}::text::int, 'Foreign item', ${"1"}::text::numeric,
          ${"100.00"}::text::numeric, ${"100.00"}::text::numeric,
          ${"0.00"}::text::numeric, ${"100.00"}::text::numeric
        )
      `,
      "OrderItem.orderId",
    );

    expect(await prisma.orderItem.count({ where: { id: foreignItemId } })).toBe(0);
  });

  it("rejects Payment.orderId from another Workspace", async () => {
    const foreignPaymentId = randomUUID();

    await expectGuardRejects(
      prisma.$executeRaw`
        INSERT INTO "Payment" (
          "id", "workspaceId", "orderId", "amount", "currency", "paidAt",
          "method", "idempotencyKey", "recordedById"
        )
        VALUES (
          ${foreignPaymentId}::text, ${workspaceA}::text, ${orderB}::text,
          ${"100.00"}::text::numeric, ${"RUB"}::text::"Currency", now(),
          ${"CARD"}::text::"PaymentMethod",
          ${`guard-foreign-payment-${foreignPaymentId}`}::text, ${userA}::text
        )
      `,
      "Payment.orderId",
    );

    expect(await prisma.payment.count({ where: { id: foreignPaymentId } })).toBe(0);
  });

  it("rejects Refund links from another Order/Workspace", async () => {
    const foreignRefundId = randomUUID();

    await expectGuardRejects(
      prisma.$executeRaw`
        INSERT INTO "Refund" (
          "id", "workspaceId", "orderId", "paymentId", "amount", "currency",
          "refundedAt", "reason", "idempotencyKey", "recordedById"
        )
        VALUES (
          ${foreignRefundId}::text, ${workspaceA}::text, ${orderB}::text,
          ${paymentB}::text, ${"10.00"}::text::numeric, ${"RUB"}::text::"Currency",
          now(), 'Guard test', ${`guard-foreign-refund-${foreignRefundId}`}::text,
          ${userA}::text
        )
      `,
      "Refund.orderId",
    );

    expect(await prisma.refund.count({ where: { id: foreignRefundId } })).toBe(0);
  });

  it("rejects FinancialLedgerEvent links from another Order/Workspace", async () => {
    const foreignEventId = randomUUID();

    await expectGuardRejects(
      prisma.$executeRaw`
        INSERT INTO "FinancialLedgerEvent" (
          "id", "workspaceId", "orderId", "paymentId", "eventType", "amount",
          "currency", "occurredAt", "balanceAfterPaid", "balanceAfterRefunded",
          "balanceAfterNetPaid", "balanceAfterOutstanding", "actorId"
        )
        VALUES (
          ${foreignEventId}::text, ${workspaceA}::text, ${orderB}::text,
          ${paymentB}::text, ${"PAYMENT_RECORDED"}::text::"FinancialEventType",
          ${"100.00"}::text::numeric, ${"RUB"}::text::"Currency", now(),
          ${"100.00"}::text::numeric, ${"0.00"}::text::numeric,
          ${"100.00"}::text::numeric, ${"0.00"}::text::numeric, ${userA}::text
        )
      `,
      "FinancialLedgerEvent.orderId",
    );

    expect(await prisma.financialLedgerEvent.count({ where: { id: foreignEventId } })).toBe(0);
  });

  /**
   * ProposalItem has no workspaceId: its tenant is the revision it belongs to.
   * Re-pointing an existing position at a revision of Workspace B is the only
   * cross-tenant move, so the migration freezes revisionId.
   */
  it("rejects moving a ProposalItem to a revision in another Workspace", async () => {
    await expectGuardRejects(
      prisma.$executeRaw`
        UPDATE "ProposalItem"
        SET "revisionId" = ${revisionB}
        WHERE "id" = ${proposalItemA}
      `,
      "ProposalItem.revisionId",
    );

    const item = await prisma.proposalItem.findUniqueOrThrow({
      where: { id: proposalItemA },
      select: { revisionId: true },
    });
    expect(item.revisionId).toBe(revisionA);
  });

  it("rejects direct SQL workspaceId moves for every tenant-owned commercial table and User", async () => {
    await expectOwnershipRejects(
      prisma.$executeRaw`UPDATE "Company" SET "workspaceId" = ${workspaceB} WHERE "id" = ${companyA}`,
      "Company.workspaceId",
    );
    await expectOwnershipRejects(
      prisma.$executeRaw`UPDATE "Contact" SET "workspaceId" = ${workspaceB} WHERE "id" = ${contactA}`,
      "Contact.workspaceId",
    );
    await expectOwnershipRejects(
      prisma.$executeRaw`UPDATE "Proposal" SET "workspaceId" = ${workspaceB} WHERE "id" = ${proposalA}`,
      "Proposal.workspaceId",
    );
    await expectOwnershipRejects(
      prisma.$executeRaw`UPDATE "ProposalRevision" SET "workspaceId" = ${workspaceB} WHERE "id" = ${revisionA}`,
      "ProposalRevision.workspaceId",
    );
    await expectOwnershipRejects(
      prisma.$executeRaw`UPDATE "ProposalAcceptance" SET "workspaceId" = ${workspaceB} WHERE "id" = ${acceptanceA}`,
      "ProposalAcceptance.workspaceId",
    );
    await expectOwnershipRejects(
      prisma.$executeRaw`UPDATE "Order" SET "workspaceId" = ${workspaceB} WHERE "id" = ${orderA}`,
      "Order.workspaceId",
    );
    await expectOwnershipRejects(
      prisma.$executeRaw`UPDATE "OrderItem" SET "workspaceId" = ${workspaceB} WHERE "id" = ${orderItemA}`,
      "OrderItem.workspaceId",
    );
    await expectOwnershipRejects(
      prisma.$executeRaw`UPDATE "Payment" SET "workspaceId" = ${workspaceB} WHERE "id" = ${paymentA}`,
      "Payment.workspaceId",
    );
    await expectOwnershipRejects(
      prisma.$executeRaw`UPDATE "Refund" SET "workspaceId" = ${workspaceB} WHERE "id" = ${refundA}`,
      "Refund.workspaceId",
    );
    await expectOwnershipRejects(
      prisma.$executeRaw`UPDATE "FinancialLedgerEvent" SET "workspaceId" = ${workspaceB} WHERE "id" = ${ledgerEventA}`,
      "FinancialLedgerEvent.workspaceId",
    );
    await expectOwnershipRejects(
      prisma.$executeRaw`UPDATE "User" SET "workspaceId" = ${workspaceB} WHERE "id" = ${userA}`,
      "User.workspaceId",
    );

    const [
      company,
      contact,
      proposal,
      revision,
      acceptance,
      order,
      orderItem,
      payment,
      refund,
      ledgerEvent,
      user,
    ] = await Promise.all([
      prisma.company.findUniqueOrThrow({
        where: { id: companyA },
        select: { workspaceId: true },
      }),
      prisma.contact.findUniqueOrThrow({
        where: { id: contactA },
        select: { workspaceId: true },
      }),
      prisma.proposal.findUniqueOrThrow({
        where: { id: proposalA },
        select: { workspaceId: true },
      }),
      prisma.proposalRevision.findUniqueOrThrow({
        where: { id: revisionA },
        select: { workspaceId: true },
      }),
      prisma.proposalAcceptance.findUniqueOrThrow({
        where: { id: acceptanceA },
        select: { workspaceId: true },
      }),
      prisma.order.findUniqueOrThrow({
        where: { id: orderA },
        select: { workspaceId: true },
      }),
      prisma.orderItem.findUniqueOrThrow({
        where: { id: orderItemA },
        select: { workspaceId: true },
      }),
      prisma.payment.findUniqueOrThrow({
        where: { id: paymentA },
        select: { workspaceId: true },
      }),
      prisma.refund.findUniqueOrThrow({
        where: { id: refundA },
        select: { workspaceId: true },
      }),
      prisma.financialLedgerEvent.findUniqueOrThrow({
        where: { id: ledgerEventA },
        select: { workspaceId: true },
      }),
      prisma.user.findUniqueOrThrow({
        where: { id: userA },
        select: { workspaceId: true },
      }),
    ]);

    expect(company.workspaceId).toBe(workspaceA);
    expect(contact.workspaceId).toBe(workspaceA);
    expect(proposal.workspaceId).toBe(workspaceA);
    expect(revision.workspaceId).toBe(workspaceA);
    expect(acceptance.workspaceId).toBe(workspaceA);
    expect(order.workspaceId).toBe(workspaceA);
    expect(orderItem.workspaceId).toBe(workspaceA);
    expect(payment.workspaceId).toBe(workspaceA);
    expect(refund.workspaceId).toBe(workspaceA);
    expect(ledgerEvent.workspaceId).toBe(workspaceA);
    expect(user.workspaceId).toBe(workspaceA);
  });

  it("rejects Workspace.id renames so ON UPDATE CASCADE cannot move tenant rows", async () => {
    await expectOwnershipRejects(
      prisma.$executeRaw`UPDATE "Workspace" SET "id" = ${randomUUID()} WHERE "id" = ${workspaceA}`,
      "Workspace.id",
    );

    const [workspaces, companyARow, companyBRow] = await Promise.all([
      prisma.workspace.findMany({
        where: { id: { in: [workspaceA, workspaceB] } },
        select: { id: true },
      }),
      prisma.company.findUniqueOrThrow({
        where: { id: companyA },
        select: { workspaceId: true },
      }),
      prisma.company.findUniqueOrThrow({
        where: { id: companyB },
        select: { workspaceId: true },
      }),
    ]);

    expect(workspaces.map((workspace) => workspace.id).sort()).toEqual(
      [workspaceA, workspaceB].sort(),
    );
    expect(companyARow.workspaceId).toBe(workspaceA);
    expect(companyBRow.workspaceId).toBe(workspaceB);
  });

  /**
   * Two independent transactions, not one holder that writes both sides.
   *
   * The barrier transaction takes `FOR NO KEY UPDATE` on the Workspace A
   * Company row. That mode conflicts with the `FOR NO KEY UPDATE` the parent
   * `UPDATE "Company" SET "workspaceId"` needs, so the move blocks and is
   * visible in `pg_blocking_pids`. It stays compatible with the `FOR KEY SHARE`
   * lock a child FK check takes, so the child INSERT/UPDATE runs concurrently
   * in its own transaction and must finish while the move is still waiting.
   * After the barrier commits, the move reaches the immutability trigger and
   * fails with SQLSTATE 23503. Observation is bounded polling of the real wait
   * graph; no sleep is used as proof.
   */
  it("serializes a parent workspaceId move against a concurrent child insert/update", async () => {
    const insertedName = `Race contact ${suffix}`;
    const updatedName = `Updated race contact ${suffix}`;
    let insertedContactId = "";

    const raceContactId = (
      await prisma.contact.create({
        data: {
          workspaceId: workspaceA,
          name: `Race target ${suffix}`,
          companyId: companyA,
          createdById: userA,
          updatedById: userA,
        },
      })
    ).id;

    const lockAcquired = deferred<number>();
    const releaseHolder = deferred();

    const holder = barrierPrisma.$transaction(
      async (tx) => {
        const locked = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT "id"
          FROM "Company"
          WHERE "id" = ${companyA}
            AND "workspaceId" = ${workspaceA}
          FOR NO KEY UPDATE
        `;

        if (locked.length === 0) {
          throw new Error("Failed to acquire the Company lock for the barrier");
        }

        const [holderRow] = await tx.$queryRaw<Array<{ pid: number }>>`
          SELECT pg_backend_pid()::int AS pid
        `;
        lockAcquired.resolve(holderRow!.pid);

        await releaseHolder.promise;
      },
      { maxWait: 10_000, timeout: 20_000 },
    );

    let holderPid: number;

    try {
      holderPid = await Promise.race([
        lockAcquired.promise,
        holder.then(() => {
          throw new Error("Company lock holder exited before acquiring the lock");
        }),
      ]);
    } catch (error) {
      releaseHolder.resolve();
      await Promise.allSettled([holder]);
      throw error;
    }

    let moveSettled = false;
    const move = prisma.$executeRaw`
      UPDATE "Company"
      SET "workspaceId" = ${workspaceB}
      WHERE "id" = ${companyA}
    `;
    const moveHandled = move.then(
      () => {
        moveSettled = true;
        return null;
      },
      (error: unknown) => {
        moveSettled = true;
        return error;
      },
    );

    let childWrites: Promise<unknown> | undefined;

    try {
      // Wait until the parent move is observably blocked, then start the child
      // writes. They run in their own transactions while the move still waits.
      await waitForLockWaiter(holderPid);
      expect(moveSettled).toBe(false);

      childWrites = Promise.all([
        childPrisma.contact
          .create({
            data: {
              workspaceId: workspaceA,
              name: insertedName,
              companyId: companyA,
              createdById: userA,
              updatedById: userA,
            },
          })
          .then((contact) => {
            insertedContactId = contact.id;
            return contact;
          }),
        childPrisma.contact.update({
          where: { id: raceContactId },
          data: { name: updatedName, companyId: companyA },
        }),
      ]);

      await settleWithin(childWrites, 3000, "child insert/update");

      // Children finished while the parent move was still blocked, and they
      // never joined the wait graph (only the move is waiting).
      expect(moveSettled).toBe(false);
      expect(await countLockWaiters(holderPid)).toBe(1);
    } finally {
      releaseHolder.resolve();
      await Promise.allSettled(
        childWrites ? [holder, moveHandled, childWrites] : [holder, moveHandled],
      );
    }

    const moveError = await moveHandled;
    expect(moveError).toBeInstanceOf(Error);

    const rejection = assertDatabaseRejection(moveError);
    expect(rejection.message).toContain("commercial_workspace_ownership violated");
    expect(rejection.message).toContain("Company.workspaceId");

    const [company, inserted, updated, otherCompany, otherContact] = await Promise.all([
      prisma.company.findUniqueOrThrow({
        where: { id: companyA },
        select: { workspaceId: true },
      }),
      prisma.contact.findUniqueOrThrow({
        where: { id: insertedContactId },
        select: { workspaceId: true, name: true },
      }),
      prisma.contact.findUniqueOrThrow({
        where: { id: raceContactId },
        select: { workspaceId: true, name: true, companyId: true },
      }),
      prisma.company.findUniqueOrThrow({
        where: { id: companyB },
        select: { workspaceId: true },
      }),
      prisma.contact.findUniqueOrThrow({
        where: { id: contactB },
        select: { workspaceId: true },
      }),
    ]);

    expect(company.workspaceId).toBe(workspaceA);
    expect(inserted).toMatchObject({
      workspaceId: workspaceA,
      name: insertedName,
    });
    expect(updated).toMatchObject({
      workspaceId: workspaceA,
      name: updatedName,
      companyId: companyA,
    });
    expect(otherCompany.workspaceId).toBe(workspaceB);
    expect(otherContact.workspaceId).toBe(workspaceB);
  }, 20_000);

  it("accepts a child write after the parent move was rejected", async () => {
    await expectOwnershipRejects(
      prisma.$executeRaw`UPDATE "Company" SET "workspaceId" = ${workspaceB} WHERE "id" = ${companyA}`,
      "Company.workspaceId",
    );

    const contact = await prisma.contact.create({
      data: {
        workspaceId: workspaceA,
        name: `Post-rejection contact ${suffix}`,
        companyId: companyA,
        createdById: userA,
        updatedById: userA,
      },
    });

    expect(contact.workspaceId).toBe(workspaceA);
    expect(contact.companyId).toBe(companyA);
  });

  it("still accepts correct same-Workspace links", async () => {
    const contact = await prisma.contact.create({
      data: {
        workspaceId: workspaceA,
        name: "Valid guard contact",
        companyId: companyA,
        createdById: userA,
        updatedById: userA,
      },
    });

    const revision = await prisma.proposalRevision.create({
      data: {
        workspaceId: workspaceA,
        proposalId: proposalA,
        revisionNumber: 2,
        currency: "RUB",
        clientSnapshot: { type: "B2B", company: null, contact: null },
        title: "Valid guard revision",
        createdById: userA,
      },
    });

    const item = await prisma.proposalItem.create({
      data: {
        revisionId: revisionA,
        position: 2,
        name: "Valid guard item",
        quantity: decimal("1"),
        unitPrice: decimal("100.00"),
        lineSubtotal: decimal("100.00"),
        lineDiscount: decimal("0.00"),
        lineTotal: decimal("100.00"),
      },
    });

    expect(contact.companyId).toBe(companyA);
    expect(revision.proposalId).toBe(proposalA);
    expect(item.revisionId).toBe(revisionA);
  });
});
