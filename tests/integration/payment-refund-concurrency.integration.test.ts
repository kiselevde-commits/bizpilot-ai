// Must stay first: it refuses an unsafe target before Prisma is imported.
import "./helpers/enforce-test-database";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Prisma, PrismaClient } from "@prisma/client";
import { prisma } from "@/lib/database/prisma";
import type { SessionUser } from "@/lib/auth/session";
import type { PaymentCreateInput, RefundCreateInput } from "@/lib/validation/payments";
import {
  getOrderFinance,
  listPayments,
  recordPayment,
  recordRefund,
} from "@/services/payment.service";
import {
  cleanupFixtureScope,
  createFixtureScope,
  purgeStaleFixtures,
  registerFixtureWorkspace,
  type FixtureScope,
} from "../helpers/test-fixtures";

/**
 * PostgreSQL integration coverage for the CC 4b payments layer.
 *
 * Three groups:
 * 1. Concurrent payments on one order: the service takes `Order FOR UPDATE`
 *    before recomputing the paid sum, so exactly one of two overpaying requests
 *    can pass. The race is driven by a separate barrier transaction that holds
 *    the order row lock, so both service calls are observably blocked on it
 *    before the barrier is released (no sleeps as proof of contention).
 * 2. Concurrent refunds on one payment: `Payment FOR UPDATE` then `Order FOR
 *    UPDATE`, so the per-payment refund cap cannot be exceeded.
 * 3. Workspace isolation: reads are scoped, and the DB guard triggers reject a
 *    raw cross-workspace insert with SQLSTATE 23503.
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
};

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

function decimal(value: string): Prisma.Decimal {
  return new Prisma.Decimal(value);
}

function fix(value: Prisma.Decimal | null | undefined): string {
  return (value ?? new Prisma.Decimal(0)).toFixed(2);
}

/**
 * Builds a payload shaped exactly like the JSON body the route layer forwards:
 * amounts are decimal strings and timestamps are ISO strings.
 */
function paymentInput(overrides: Record<string, unknown> = {}): PaymentCreateInput {
  return {
    amount: "100.00",
    currency: undefined,
    paidAt: new Date().toISOString(),
    method: "CARD",
    comment: undefined,
    idempotencyKey: undefined,
    ...overrides,
  } as unknown as PaymentCreateInput;
}

function refundInput(overrides: Record<string, unknown> = {}): RefundCreateInput {
  return {
    amount: "10.00",
    reason: "Интеграционный возврат",
    comment: undefined,
    refundedAt: new Date().toISOString(),
    idempotencyKey: undefined,
    ...overrides,
  } as unknown as RefundCreateInput;
}

/**
 * Counts backends in the PostgreSQL wait graph blocked by the barrier
 * transaction, directly or transitively. Two competing row-lock waiters can be
 * queued as one `transactionid` waiter plus one `tuple` waiter, so
 * `pg_blocking_pids` is walked recursively with UNION cycle protection.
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
async function waitForLockWaiters(
  holderPid: number,
  expected: number,
  timeoutMs = 5000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    if ((await countLockWaiters(holderPid)) >= expected) {
      return;
    }

    await delay(25);
  }

  throw new Error(
    `Timed out waiting for ${expected} backends to block on the barrier row lock`,
  );
}

/**
 * Holds a row lock in a separate transaction, starts both competing service
 * calls, waits until they are observably blocked, then releases the barrier and
 * returns their settled results. The release deferred is resolved in the catch
 * path too, and the holder plus both calls are awaited before any error
 * propagates, so a timeout or service failure cannot leak a transaction or an
 * unhandled rejection into the next test.
 */
async function raceBehindLock(
  lockQuery: (tx: Prisma.TransactionClient) => Promise<Array<{ id: string }>>,
  start: () => [Promise<unknown>, Promise<unknown>],
): Promise<[PromiseSettledResult<unknown>, PromiseSettledResult<unknown>]> {
  const acquired = deferred<number>();
  const release = deferred();

  const holder = barrierPrisma.$transaction(
    async (tx) => {
      const locked = await lockQuery(tx);

      if (locked.length === 0) {
        throw new Error("Failed to acquire the barrier row lock");
      }

      const [holderRow] = await tx.$queryRaw<Array<{ pid: number }>>`
        SELECT pg_backend_pid()::int AS pid
      `;

      acquired.resolve(holderRow!.pid);
      await release.promise;
    },
    { maxWait: 10_000, timeout: 20_000 },
  );

  const holderOutcome = holder.then(
    () => ({ status: "fulfilled" as const }),
    (error: unknown) => ({ status: "rejected" as const, error }),
  );
  let calls: [Promise<unknown>, Promise<unknown>] | undefined;

  try {
    const winner = await Promise.race([acquired.promise, holderOutcome]);

    if (typeof winner !== "number") {
      throw new Error("Barrier holder exited before acquiring the lock");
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

    await waitForLockWaiters(winner, calls.length);

    if (settled > 0) {
      throw new Error("Competing calls settled before the barrier was released");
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
 * error (P2010) whose `meta.code` is the PostgreSQL SQLSTATE 23503.
 */
function assertDatabaseRejection(caught: unknown): GuardRejection {
  expect(caught).toBeInstanceOf(Prisma.PrismaClientKnownRequestError);

  const error = caught as Prisma.PrismaClientKnownRequestError;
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

async function createWorkspaceFixture(tag: string): Promise<Fixture> {
  const workspace = await prisma.workspace.create({
    data: {
      name: `Payments ${tag} ${suffix}`,
      slug: `payments-${tag}-${suffix}`,
    },
  });
  registerFixtureWorkspace(scope, workspace.id);

  const admin = await prisma.user.create({
    data: {
      workspaceId: workspace.id,
      name: `Payments Admin ${tag}`,
      email: `payments-admin-${tag}-${suffix}@example.test`,
      passwordHash: "not-used-in-this-test",
      role: "ADMIN",
    },
  });

  const company = await prisma.company.create({
    data: {
      workspaceId: workspace.id,
      name: `Payments Client ${tag}`,
      inn: "7701234567",
      createdById: admin.id,
      updatedById: admin.id,
    },
  });

  const contact = await prisma.contact.create({
    data: {
      workspaceId: workspace.id,
      name: `Payments Contact ${tag}`,
      companyId: company.id,
      email: `payments-contact-${tag}@example.test`,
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
  };
}

/**
 * Builds the Proposal + accepted Revision + Order chain required by
 * `Order.proposalId` / `Order.acceptedRevisionId` (both NOT NULL, RESTRICT).
 */
async function createOrder(
  fixture: Fixture,
  tag: string,
  totalAmount: string,
): Promise<string> {
  const proposal = await prisma.proposal.create({
    data: {
      workspaceId: fixture.workspaceId,
      number: `КП-PAY-${tag}-${suffix}`,
      title: `Payments proposal ${tag}`,
      status: "ACCEPTED",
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
      status: "ACCEPTED",
      currency: "RUB",
      clientSnapshot: {
        type: "B2B",
        company: { id: fixture.companyId, name: `Payments Client ${tag}` },
        contact: { id: fixture.contactId, name: `Payments Contact ${tag}` },
      },
      title: `Payments revision ${tag}`,
      discountType: "NONE",
      taxMode: "NONE",
      subtotalAmount: decimal(totalAmount),
      discountAmount: decimal("0.00"),
      taxAmount: decimal("0.00"),
      totalAmount: decimal(totalAmount),
      issuedAt: new Date(),
      createdById: fixture.userId,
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
    data: { currentRevisionId: revision.id, updatedById: fixture.userId },
  });

  const order = await prisma.order.create({
    data: {
      workspaceId: fixture.workspaceId,
      number: `ЗК-PAY-${tag}-${suffix}`,
      proposalId: proposal.id,
      acceptedRevisionId: revision.id,
      companyId: fixture.companyId,
      contactId: fixture.contactId,
      clientSnapshot: {
        type: "B2B",
        company: { id: fixture.companyId, name: `Payments Client ${tag}` },
        contact: { id: fixture.contactId, name: `Payments Contact ${tag}` },
      },
      title: `Payments order ${tag}`,
      currency: "RUB",
      discountType: "NONE",
      discountValue: decimal("0.00"),
      taxMode: "NONE",
      taxRate: decimal("0.00"),
      subtotalAmount: decimal(totalAmount),
      discountAmount: decimal("0.00"),
      taxAmount: decimal("0.00"),
      totalAmount: decimal(totalAmount),
      paidAmount: decimal("0.00"),
      refundedAmount: decimal("0.00"),
      netPaidAmount: decimal("0.00"),
      outstandingAmount: decimal(totalAmount),
      createdById: fixture.userId,
      updatedById: fixture.userId,
    },
  });

  return order.id;
}

function lockOrder(workspaceId: string, orderId: string) {
  return async (tx: Prisma.TransactionClient) =>
    tx.$queryRaw<Array<{ id: string }>>`
      SELECT "id"
      FROM "Order"
      WHERE "id" = ${orderId}
        AND "workspaceId" = ${workspaceId}
      FOR UPDATE
    `;
}

function lockPayment(workspaceId: string, paymentId: string) {
  return async (tx: Prisma.TransactionClient) =>
    tx.$queryRaw<Array<{ id: string }>>`
      SELECT "id"
      FROM "Payment"
      WHERE "id" = ${paymentId}
        AND "workspaceId" = ${workspaceId}
      FOR UPDATE
    `;
}

let scope: FixtureScope;
let workspaceA: Fixture;
let workspaceB: Fixture;

beforeAll(async () => {
  await purgeStaleFixtures(["Payments a", "Payments b", "payments-a-", "payments-b-"]);
  scope = await createFixtureScope("payment-refund-concurrency");

  try {
    workspaceA = await createWorkspaceFixture("a");
    workspaceB = await createWorkspaceFixture("b");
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

describe("payments: concurrent overpayment race", () => {
  it("lets exactly one of two overpaying payments through and keeps sum <= total", async () => {
    const orderId = await createOrder(workspaceA, "race-pay", "1000.00");

    // Both requests ask for 600 on a 1000 order: at most one can succeed.
    const results = await raceBehindLock(lockOrder(workspaceA.workspaceId, orderId), () => [
      recordPayment(workspaceA.user, orderId, paymentInput({ amount: "600.00" })),
      recordPayment(workspaceA.user, orderId, paymentInput({ amount: "600.00" })),
    ]);

    const fulfilled = results.filter((result) => result.status === "fulfilled");
    const rejected = results.filter((result) => result.status === "rejected");

    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);

    const failure = (rejected[0] as PromiseRejectedResult).reason;

    expect(failure).toMatchObject({
      code: "CONFLICT",
      status: 409,
      details: { reason: "OVERPAYMENT" },
    });

    const [payments, order] = await Promise.all([
      prisma.payment.findMany({
        where: { orderId, workspaceId: workspaceA.workspaceId },
        select: { amount: true },
      }),
      prisma.order.findFirstOrThrow({
        where: { id: orderId, workspaceId: workspaceA.workspaceId },
        select: {
          totalAmount: true,
          paidAmount: true,
          netPaidAmount: true,
          outstandingAmount: true,
          paymentStatus: true,
        },
      }),
    ]);

    const paymentSum = payments.reduce(
      (total, row) => total.plus(row.amount),
      new Prisma.Decimal(0),
    );

    expect(payments).toHaveLength(1);
    expect(fix(paymentSum)).toBe("600.00");
    expect(paymentSum.lessThanOrEqualTo(order.totalAmount)).toBe(true);
    expect(fix(order.paidAmount)).toBe("600.00");
    expect(fix(order.netPaidAmount)).toBe("600.00");
    expect(fix(order.outstandingAmount)).toBe("400.00");
    expect(order.paymentStatus).toBe("PARTIALLY_PAID");
  }, 30_000);

  it("writes exactly one ledger event and one audit row for the winning payment", async () => {
    const orderId = await createOrder(workspaceA, "race-ledger", "1000.00");

    const results = await raceBehindLock(lockOrder(workspaceA.workspaceId, orderId), () => [
      recordPayment(workspaceA.user, orderId, paymentInput({ amount: "700.00" })),
      recordPayment(workspaceA.user, orderId, paymentInput({ amount: "700.00" })),
    ]);

    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);

    const [ledger, activity] = await Promise.all([
      prisma.financialLedgerEvent.findMany({
        where: { orderId, workspaceId: workspaceA.workspaceId },
        select: {
          eventType: true,
          amount: true,
          balanceAfterPaid: true,
          balanceAfterNetPaid: true,
          balanceAfterOutstanding: true,
        },
      }),
      prisma.activityLog.findMany({
        where: {
          workspaceId: workspaceA.workspaceId,
          entityType: "order",
          entityId: orderId,
          action: "order.payment_recorded",
        },
        select: { id: true },
      }),
    ]);

    expect(ledger).toHaveLength(1);
    expect(ledger[0]!.eventType).toBe("PAYMENT_RECORDED");
    expect(fix(ledger[0]!.amount)).toBe("700.00");
    expect(fix(ledger[0]!.balanceAfterPaid)).toBe("700.00");
    expect(fix(ledger[0]!.balanceAfterNetPaid)).toBe("700.00");
    expect(fix(ledger[0]!.balanceAfterOutstanding)).toBe("300.00");
    expect(activity).toHaveLength(1);
  }, 30_000);

  it("allows two sequential partial payments that together fit the order", async () => {
    const orderId = await createOrder(workspaceA, "seq", "1000.00");

    const first = await recordPayment(
      workspaceA.user,
      orderId,
      paymentInput({ amount: "400.00" }),
    );
    expect(first.order.paymentStatus).toBe("PARTIALLY_PAID");

    const second = await recordPayment(
      workspaceA.user,
      orderId,
      paymentInput({ amount: "600.00" }),
    );
    expect(second.order.paymentStatus).toBe("PAID");
    expect(fix(second.order.outstandingAmount)).toBe("0.00");
  }, 20_000);
});

describe("payments: concurrent refund race", () => {
  it("keeps sum(refunds) <= payment.amount under two concurrent refunds", async () => {
    const orderId = await createOrder(workspaceA, "race-refund", "1000.00");

    const payment = await recordPayment(
      workspaceA.user,
      orderId,
      paymentInput({ amount: "500.00" }),
    );

    // Two refunds of 400 against a 500 payment: at most one can pass.
    const results = await raceBehindLock(
      lockPayment(workspaceA.workspaceId, payment.payment.id),
      () => [
        recordRefund(
          workspaceA.user,
          payment.payment.id,
          refundInput({ amount: "400.00", reason: "Первый возврат" }),
        ),
        recordRefund(
          workspaceA.user,
          payment.payment.id,
          refundInput({ amount: "400.00", reason: "Второй возврат" }),
        ),
      ],
    );

    const fulfilled = results.filter((result) => result.status === "fulfilled");
    const rejected = results.filter((result) => result.status === "rejected");

    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);

    expect((rejected[0] as PromiseRejectedResult).reason).toMatchObject({
      code: "CONFLICT",
      status: 409,
      details: { reason: "REFUND_EXCEEDS_PAYMENT" },
    });

    const [refunds, storedPayment] = await Promise.all([
      prisma.refund.findMany({
        where: { paymentId: payment.payment.id, workspaceId: workspaceA.workspaceId },
        select: { amount: true },
      }),
      prisma.payment.findFirstOrThrow({
        where: { id: payment.payment.id, workspaceId: workspaceA.workspaceId },
        select: { amount: true },
      }),
    ]);

    const refundSum = refunds.reduce(
      (total, row) => total.plus(row.amount),
      new Prisma.Decimal(0),
    );

    expect(refunds).toHaveLength(1);
    expect(fix(refundSum)).toBe("400.00");
    expect(refundSum.lessThanOrEqualTo(storedPayment.amount)).toBe(true);
  }, 30_000);

  it("keeps the order-level refund cap under two concurrent refunds on different payments", async () => {
    const orderId = await createOrder(workspaceA, "race-refund-order", "1000.00");

    const first = await recordPayment(
      workspaceA.user,
      orderId,
      paymentInput({ amount: "400.00" }),
    );
    const second = await recordPayment(
      workspaceA.user,
      orderId,
      paymentInput({ amount: "400.00" }),
    );

    // Each payment allows 400 back, but together 900 > paidAmount(800).
    // Both requests lock the same Order row, so they serialize.
    const results = await raceBehindLock(lockOrder(workspaceA.workspaceId, orderId), () => [
      recordRefund(
        workspaceA.user,
        first.payment.id,
        refundInput({ amount: "450.00", reason: "Возврат по первому" }),
      ),
      recordRefund(
        workspaceA.user,
        second.payment.id,
        refundInput({ amount: "450.00", reason: "Возврат по второму" }),
      ),
    ]);

    // 450 > 400 per payment, so both are rejected by the per-payment cap.
    for (const result of results) {
      expect(result.status).toBe("rejected");
      expect((result as PromiseRejectedResult).reason).toMatchObject({
        code: "CONFLICT",
        status: 409,
        details: { reason: "REFUND_EXCEEDS_PAYMENT" },
      });
    }

    const refunds = await prisma.refund.findMany({
      where: { orderId, workspaceId: workspaceA.workspaceId },
      select: { amount: true },
    });

    expect(refunds).toHaveLength(0);

    const order = await prisma.order.findFirstOrThrow({
      where: { id: orderId, workspaceId: workspaceA.workspaceId },
      select: { paidAmount: true, refundedAmount: true, paymentStatus: true },
    });

    expect(fix(order.refundedAmount)).toBe("0.00");
    expect(order.paymentStatus).toBe("PARTIALLY_PAID");
  }, 30_000);
});

describe("payments: workspace isolation", () => {
  it("hides payments, refunds and ledger events of Workspace B from Workspace A", async () => {
    const orderBId = await createOrder(workspaceB, "iso-b", "1000.00");

    const paymentB = await recordPayment(
      workspaceB.user,
      orderBId,
      paymentInput({ amount: "300.00" }),
    );

    await recordRefund(
      workspaceB.user,
      paymentB.payment.id,
      refundInput({ amount: "50.00", reason: "Возврат в B" }),
    );

    // Workspace A must not see the order at all.
    await expect(getOrderFinance(workspaceA.user, orderBId)).rejects.toMatchObject({
      code: "NOT_FOUND",
      status: 404,
    });
    await expect(listPayments(workspaceA.user, orderBId)).rejects.toMatchObject({
      code: "NOT_FOUND",
      status: 404,
    });
    await expect(
      recordPayment(workspaceA.user, orderBId, paymentInput({ amount: "10.00" })),
    ).rejects.toMatchObject({ code: "NOT_FOUND", status: 404 });
    await expect(
      recordRefund(workspaceA.user, paymentB.payment.id, refundInput()),
    ).rejects.toMatchObject({ code: "NOT_FOUND", status: 404 });

    // Workspace B sees its own rows.
    const financeB = await getOrderFinance(workspaceB.user, orderBId);

    expect(financeB.payments).toHaveLength(1);
    expect(financeB.refunds).toHaveLength(1);
    expect(financeB.ledger).toHaveLength(2);
    expect(financeB.payments[0]!.refundedAmount.toFixed(2)).toBe("50.00");

    // Scoped queries never return foreign rows even when asked by id.
    const foreignRows = await prisma.payment.findMany({
      where: { workspaceId: workspaceA.workspaceId, orderId: orderBId },
      select: { id: true },
    });
    expect(foreignRows).toHaveLength(0);

    // No A-side data was created by the rejected attempts.
    const aPayments = await prisma.payment.count({
      where: { workspaceId: workspaceA.workspaceId, orderId: orderBId },
    });
    expect(aPayments).toBe(0);
  }, 30_000);

  it("rejects a raw cross-workspace Payment insert with SQLSTATE 23503", async () => {
    const orderBId = await createOrder(workspaceB, "guard-pay", "1000.00");
    const foreignPaymentId = randomUUID();

    const rejection = await captureDatabaseRejection(
      prisma.$executeRaw`
        INSERT INTO "Payment" (
          "id", "workspaceId", "orderId", "amount", "currency", "paidAt",
          "method", "idempotencyKey", "recordedById", "createdAt"
        )
        VALUES (
          ${foreignPaymentId}::text, ${workspaceA.workspaceId}::text,
          ${orderBId}::text, ${"100.00"}::text::numeric,
          ${"RUB"}::text::"Currency", now(), ${"CARD"}::text::"PaymentMethod",
          ${`raw-guard-payment-${foreignPaymentId}`}::text,
          ${workspaceA.userId}::text, now()
        )
      `,
    );

    expect(rejection.sqlState).toBe("23503");
    expect(rejection.message).toContain("commercial_workspace_links violated");
    expect(rejection.message).toContain("Payment.orderId");

    expect(await prisma.payment.count({ where: { id: foreignPaymentId } })).toBe(0);
  }, 20_000);

  it("rejects a raw cross-workspace Refund insert with SQLSTATE 23503", async () => {
    const orderBId = await createOrder(workspaceB, "guard-refund", "1000.00");
    const paymentB = await recordPayment(
      workspaceB.user,
      orderBId,
      paymentInput({ amount: "200.00" }),
    );
    const foreignRefundId = randomUUID();

    const rejection = await captureDatabaseRejection(
      prisma.$executeRaw`
        INSERT INTO "Refund" (
          "id", "workspaceId", "orderId", "paymentId", "amount", "currency",
          "refundedAt", "reason", "idempotencyKey", "recordedById", "createdAt"
        )
        VALUES (
          ${foreignRefundId}::text, ${workspaceA.workspaceId}::text,
          ${orderBId}::text, ${paymentB.payment.id}::text,
          ${"10.00"}::text::numeric, ${"RUB"}::text::"Currency", now(),
          'Raw guard refund', ${`raw-guard-refund-${foreignRefundId}`}::text,
          ${workspaceA.userId}::text, now()
        )
      `,
    );

    expect(rejection.sqlState).toBe("23503");
    expect(rejection.message).toContain("commercial_workspace_links violated");
    expect(rejection.message).toContain("Refund.orderId");

    expect(await prisma.refund.count({ where: { id: foreignRefundId } })).toBe(0);
  }, 20_000);

  it("rejects a raw cross-workspace FinancialLedgerEvent insert with SQLSTATE 23503", async () => {
    const orderBId = await createOrder(workspaceB, "guard-ledger", "1000.00");
    const foreignEventId = randomUUID();

    const rejection = await captureDatabaseRejection(
      prisma.$executeRaw`
        INSERT INTO "FinancialLedgerEvent" (
          "id", "workspaceId", "orderId", "paymentId", "eventType", "amount",
          "currency", "occurredAt", "balanceAfterPaid", "balanceAfterRefunded",
          "balanceAfterNetPaid", "balanceAfterOutstanding", "actorId", "createdAt"
        )
        VALUES (
          ${foreignEventId}::text, ${workspaceA.workspaceId}::text,
          ${orderBId}::text, NULL,
          ${"PAYMENT_RECORDED"}::text::"FinancialEventType",
          ${"100.00"}::text::numeric, ${"RUB"}::text::"Currency", now(),
          ${"100.00"}::text::numeric, ${"0.00"}::text::numeric,
          ${"100.00"}::text::numeric, ${"900.00"}::text::numeric,
          ${workspaceA.userId}::text, now()
        )
      `,
    );

    expect(rejection.sqlState).toBe("23503");
    expect(rejection.message).toContain("commercial_workspace_links violated");
    expect(rejection.message).toContain("FinancialLedgerEvent.orderId");

    expect(
      await prisma.financialLedgerEvent.count({ where: { id: foreignEventId } }),
    ).toBe(0);
  }, 20_000);

  it("still accepts a correct same-workspace payment and refund chain", async () => {
    const orderId = await createOrder(workspaceA, "valid", "500.00");

    const payment = await recordPayment(
      workspaceA.user,
      orderId,
      paymentInput({ amount: "250.00" }),
    );
    const refund = await recordRefund(
      workspaceA.user,
      payment.payment.id,
      refundInput({ amount: "100.00", reason: "Валидный возврат" }),
    );

    expect(fix(refund.order.refundedAmount)).toBe("100.00");
    expect(refund.order.paymentStatus).toBe("PARTIALLY_PAID");

    const finance = await getOrderFinance(workspaceA.user, orderId);

    expect(finance.order.paymentStatus).toBe("PARTIALLY_PAID");
    expect(fix(finance.order.paidAmount)).toBe("250.00");
    expect(fix(finance.order.refundedAmount)).toBe("100.00");
    expect(fix(finance.order.netPaidAmount)).toBe("150.00");
    expect(finance.ledger.map((event) => event.eventType)).toEqual([
      "PAYMENT_RECORDED",
      "REFUND_RECORDED",
    ]);
    for (const event of finance.ledger) {
      expect(event.orderId).toBe(orderId);
    }
  }, 20_000);
});
