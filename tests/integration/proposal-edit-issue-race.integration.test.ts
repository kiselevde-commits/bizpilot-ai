// Must stay first: it refuses an unsafe target before Prisma is imported.
import "./helpers/enforce-test-database";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { Prisma, PrismaClient } from "@prisma/client";
import { prisma } from "@/lib/database/prisma";
import type { SessionUser } from "@/lib/auth/session";
import {
  cleanupFixtureScope,
  createFixtureScope,
  purgeStaleFixtures,
  registerFixtureWorkspace,
  type FixtureScope,
} from "../helpers/test-fixtures";

// Harness-only boundary: proposal.service imports the runtime `requireRole`,
// which pulls in next-auth -> `next/server` and cannot be resolved by Node ESM.
// These race cases never call `requireRole`, so a stub keeps the real service
// path while avoiding the unrelated module-resolution failure. The test DB
// guard above stays untouched and still runs before this point.
vi.mock("@/lib/auth/session", () => ({
  requireRole: vi.fn(),
}));

import type { ProposalUpdateInput } from "@/services/proposal.service";
import { issueProposalRevision, updateDraftRevision } from "@/services/proposal.service";

/**
 * Deterministic PostgreSQL row-lock regression test for draft edits and issue.
 *
 * Instead of sleeping, a dedicated transaction acquires the Proposal row lock
 * and holds it. Real service calls are then launched: they must block on that
 * same row. The test polls PostgreSQL (`pg_stat_activity` plus
 * `pg_blocking_pids`) until both backends are observably waiting on the barrier
 * transaction, asserts the calls have not settled yet, and only then releases
 * the barrier. This proves real contention
 * rather than assuming it from a fixed delay.
 *
 * Covered races:
 * 1. two edits with the same expected version - exactly one wins, the other gets
 *    409 and cannot write;
 * 2. two issues - exactly one wins, the other gets 409, published data stays
 *    consistent;
 * 3. edit vs issue - both legal orders are accepted and the final content
 *    matches whichever action won, with no post-issue overwrite.
 */
const suffix = randomUUID();

// Dedicated client so the barrier and its observer never compete with the two
// service transactions for the same connection-pool slots under test.
const barrierPrisma = new PrismaClient();

let workspaceId = "";
let userId = "";
let companyId = "";
let contactId = "";
let user: SessionUser;
const proposalIds: string[] = [];

type Deferred<T> = {
  promise: Promise<T>;
  resolve: (value: T | PromiseLike<T>) => void;
  reject: (reason?: unknown) => void;
};

function deferred<T = void>(): Deferred<T> {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });

  return { promise, resolve, reject };
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function draftItems(name: string): ProposalUpdateInput["items"] {
  return [
    {
      name,
      unit: "pcs.",
      quantity: "1",
      unitPrice: "1000",
      discountPercent: "0",
    },
  ];
}

function editInput(title: string, itemName: string, expectedUpdatedAt: Date): ProposalUpdateInput {
  return {
    title,
    currency: "RUB",
    companyId,
    contactId,
    expectedUpdatedAt,
    items: draftItems(itemName),
  };
}

async function createDraftProposal(tag: string) {
  const proposal = await prisma.proposal.create({
    data: {
      workspaceId,
      number: `KP-${tag}-${suffix}`,
      title: `Draft ${tag}`,
      status: "DRAFT",
      currency: "RUB",
      companyId,
      contactId,
      createdById: userId,
      updatedById: userId,
    },
  });

  // Register immediately so afterAll can clean up a partially created fixture
  // if revision creation or the proposal update below fails.
  proposalIds.push(proposal.id);

  const revision = await prisma.proposalRevision.create({
    data: {
      workspaceId,
      proposalId: proposal.id,
      revisionNumber: 1,
      status: "DRAFT",
      currency: "RUB",
      clientSnapshot: { type: "B2B", company: null, contact: null },
      title: proposal.title,
      subtotalAmount: new Prisma.Decimal("1000.00"),
      totalAmount: new Prisma.Decimal("1000.00"),
      createdById: userId,
      items: {
        create: [
          {
            position: 1,
            name: "Original item",
            description: null,
            unit: "pcs.",
            quantity: new Prisma.Decimal("1"),
            unitPrice: new Prisma.Decimal("1000.00"),
            discountPercent: new Prisma.Decimal("0"),
            lineSubtotal: new Prisma.Decimal("1000.00"),
            lineDiscount: new Prisma.Decimal("0"),
            lineTotal: new Prisma.Decimal("1000.00"),
          },
        ],
      },
    },
  });

  await prisma.proposal.update({
    where: { id: proposal.id },
    data: { currentRevisionId: revision.id },
  });

  return {
    proposalId: proposal.id,
    revisionId: revision.id,
    revisionVersion: revision.updatedAt,
  };
}

/**
 * Counts backends in the PostgreSQL wait graph that are blocked by the barrier
 * transaction, directly or transitively. PostgreSQL can queue two competing
 * row-lock waiters as one `transactionid` waiter plus one `tuple` waiter, so
 * counting only `pg_locks.transactionid` undercounts. `pg_blocking_pids`
 * exposes the direct blockers; the recursive CTE walks that graph from the
 * holder, with UNION cycle protection, and only lock-waiting backends count.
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
 * Bounded safety polling only: this waits for the observable DB state, not for a
 * fixed duration. Reaching the timeout means the expected contention never
 * materialized, so the test fails instead of continuing with a false race.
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
 * releases the barrier and returns their settled results.
 */
async function raceBehindProposalLock<T>(
  proposalId: string,
  start: () => [Promise<T>, Promise<T>],
): Promise<[PromiseSettledResult<T>, PromiseSettledResult<T>]> {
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
  let calls: [Promise<T>, Promise<T>] | undefined;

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
    // Always release the holder and await every participant before rethrowing,
    // so a timeout or holder failure cannot leak a transaction or an unhandled
    // rejection into the next test.
    release.resolve();
    await Promise.allSettled([holder, ...(calls ?? [])]);
    throw error;
  }
}

function expectFulfilled<T>(
  result: PromiseSettledResult<T>,
): asserts result is PromiseFulfilledResult<T> {
  expect(result.status).toBe("fulfilled");
}

function expectConflict(result: PromiseSettledResult<unknown>) {
  expect(result.status).toBe("rejected");

  if (result.status === "rejected") {
    expect(result.reason).toMatchObject({ code: "CONFLICT", status: 409 });
  }
}

async function loadFinalState(proposalId: string, revisionId: string) {
  const [proposal, revision, items] = await Promise.all([
    prisma.proposal.findFirst({ where: { id: proposalId, workspaceId } }),
    prisma.proposalRevision.findFirst({
      where: { id: revisionId, proposalId, workspaceId },
    }),
    prisma.proposalItem.findMany({
      where: { revisionId },
      orderBy: { position: "asc" },
    }),
  ]);

  return { proposal, revision, items };
}

let scope: FixtureScope;

beforeAll(async () => {
  await purgeStaleFixtures(["Proposal edit/issue ", "proposal-edit-issue-"]);
  scope = await createFixtureScope("proposal-edit-issue-race");

  try {
    const workspace = await prisma.workspace.create({
      data: {
        name: `Proposal edit/issue ${suffix}`,
        slug: `proposal-edit-issue-${suffix}`,
      },
    });
    registerFixtureWorkspace(scope, workspace.id);
    workspaceId = workspace.id;

    const admin = await prisma.user.create({
      data: {
        workspaceId,
        name: "Edit/Issue Admin",
        email: `edit-issue-admin-${suffix}@example.test`,
        passwordHash: "not-used-in-this-test",
        role: "ADMIN",
      },
    });
    userId = admin.id;
    user = {
      id: admin.id,
      name: admin.name,
      email: admin.email,
      role: "ADMIN",
      workspaceId,
      workspaceName: workspace.name,
    };

    const company = await prisma.company.create({
      data: {
        workspaceId,
        name: "Edit/Issue Client",
        createdById: userId,
        updatedById: userId,
      },
    });
    companyId = company.id;

    const contact = await prisma.contact.create({
      data: {
        workspaceId,
        name: "Edit/Issue Contact",
        companyId,
        createdById: userId,
        updatedById: userId,
      },
    });
    contactId = contact.id;
  } catch (error) {
    await cleanupFixtureScope(scope);
    throw error;
  }
});

afterAll(async () => {
  try {
    await cleanupFixtureScope(scope);
  } finally {
    // Both clients are attempted even if one disconnect fails; a disconnect
    // failure is surfaced only when cleanup succeeded, so it never masks a
    // cleanup error.
    const disconnects = await Promise.allSettled([barrierPrisma.$disconnect()]);

    const failedDisconnect = disconnects.find(
      (result): result is PromiseRejectedResult => result.status === "rejected",
    );

    if (failedDisconnect) {
      throw failedDisconnect.reason;
    }
  }
});

describe("Proposal edit vs issue race", () => {
  it("lets exactly one of two edits with the same version win", async () => {
    const { proposalId, revisionId, revisionVersion } = await createDraftProposal("two-edits");
    const editA = editInput("Edit A", "Item A", revisionVersion);
    const editB = editInput("Edit B", "Item B", revisionVersion);
    const payloads = new Map([
      ["Edit A", "Item A"],
      ["Edit B", "Item B"],
    ]);

    const [first, second] = await raceBehindProposalLock(proposalId, () => [
      updateDraftRevision(user, proposalId, editA),
      updateDraftRevision(user, proposalId, editB),
    ]);

    const fulfilled = [first, second].filter(
      (result): result is PromiseFulfilledResult<Awaited<ReturnType<typeof updateDraftRevision>>> =>
        result.status === "fulfilled",
    );
    const rejected = [first, second].filter(
      (result): result is PromiseRejectedResult => result.status === "rejected",
    );

    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expectConflict(rejected[0]!);

    const winnerTitle = fulfilled[0]!.value.title;
    const winnerItem = payloads.get(winnerTitle);
    expect(winnerItem).toBeDefined();

    const { proposal, revision, items } = await loadFinalState(proposalId, revisionId);

    expect(proposal?.status).toBe("DRAFT");
    expect(proposal?.currentRevisionId).toBe(revisionId);
    expect(proposal?.title).toBe(winnerTitle);
    expect(revision?.status).toBe("DRAFT");
    expect(revision?.title).toBe(winnerTitle);
    expect(items.map((item) => item.name)).toEqual([winnerItem]);
    expect(revision!.updatedAt.getTime()).toBeGreaterThan(revisionVersion.getTime());
  }, 20_000);

  it("lets exactly one of two issues win and keeps the published data intact", async () => {
    const { proposalId, revisionId } = await createDraftProposal("two-issues");

    const [first, second] = await raceBehindProposalLock(proposalId, () => [
      issueProposalRevision(user, proposalId),
      issueProposalRevision(user, proposalId),
    ]);

    const fulfilled = [first, second].filter(
      (
        result,
      ): result is PromiseFulfilledResult<Awaited<ReturnType<typeof issueProposalRevision>>> =>
        result.status === "fulfilled",
    );
    const rejected = [first, second].filter(
      (result): result is PromiseRejectedResult => result.status === "rejected",
    );

    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expectConflict(rejected[0]!);
    expect(fulfilled[0]!.value.id).toBe(revisionId);

    const { proposal, revision, items } = await loadFinalState(proposalId, revisionId);

    expect(proposal?.status).toBe("ISSUED");
    expect(proposal?.currentRevisionId).toBe(revisionId);
    expect(proposal?.title).toBe("Draft two-issues");
    expect(revision?.status).toBe("ISSUED");
    expect(revision?.title).toBe("Draft two-issues");
    expect(revision?.issuedAt).toBeInstanceOf(Date);
    expect(items.map((item) => item.name)).toEqual(["Original item"]);
  }, 20_000);

  it("serializes edit against issue and never overwrites the published revision", async () => {
    const { proposalId, revisionId, revisionVersion } = await createDraftProposal("edit-issue");
    const edit = editInput("Edit before issue", "Edited item", revisionVersion);

    const [editResult, issueResult] = await raceBehindProposalLock(proposalId, () => [
      updateDraftRevision(user, proposalId, edit),
      issueProposalRevision(user, proposalId),
    ]);

    // Issue always ends up publishing a draft: if the edit wins, it publishes
    // the freshly committed content; if issue wins, the edit gets 409 and leaves
    // the original content untouched.
    expectFulfilled(issueResult);

    const { proposal, revision, items } = await loadFinalState(proposalId, revisionId);

    expect(proposal?.status).toBe("ISSUED");
    expect(proposal?.currentRevisionId).toBe(revisionId);
    expect(revision?.status).toBe("ISSUED");
    expect(revision?.issuedAt).toBeInstanceOf(Date);

    if (editResult.status === "fulfilled") {
      expect(revision?.title).toBe(edit.title);
      expect(proposal?.title).toBe(edit.title);
      expect(items.map((item) => item.name)).toEqual(edit.items.map((item) => item.name));
    } else {
      expectConflict(editResult);
      expect(proposal?.title).toBe("Draft edit-issue");
      expect(revision?.title).toBe("Draft edit-issue");
      expect(items.map((item) => item.name)).toEqual(["Original item"]);
    }

    // The published revision must not be mutated by the losing action.
    const issuedLog = await prisma.activityLog.findFirst({
      where: {
        workspaceId,
        entityType: "proposal",
        entityId: proposalId,
        action: "proposal.issued",
      },
    });
    expect(issuedLog).not.toBeNull();
  }, 20_000);
});
