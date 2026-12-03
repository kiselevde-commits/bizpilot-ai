// Must stay first: it refuses an unsafe target before Prisma is imported.
import "./helpers/enforce-test-database";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PrismaClient } from "@prisma/client";
import { prisma } from "@/lib/database/prisma";
import type { SessionUser } from "@/lib/auth/session";
import {
  acceptProposalRevision,
  declineProposalRevision,
} from "@/services/proposal.service";
import {
  cleanupFixtureScope,
  createFixtureScope,
  purgeStaleFixtures,
  registerFixtureWorkspace,
  type FixtureScope,
} from "../helpers/test-fixtures";

/**
 * PostgreSQL row-lock regression test: accept and decline must serialize on the
 * same revision. Exactly one transition may win; an acceptance record must
 * never be persisted alongside a final DECLINED or EXPIRED status.
 *
 * Both service calls take `Proposal FOR UPDATE` first, so instead of racing two
 * unconstrained transactions the test holds that row lock in a separate
 * transaction, waits until both service backends are observably blocked on it
 * (`pg_stat_activity` + `pg_blocking_pids`), and only then releases the barrier.
 */
const suffix = randomUUID();

// Dedicated client so the barrier and its observer never compete with the two
// service transactions for the same connection-pool slots under test.
const barrierPrisma = new PrismaClient();

let workspaceId = "";
let proposalId = "";
let revisionId = "";
let staleRevisionId = "";
let user: SessionUser;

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

let scope: FixtureScope;

beforeAll(async () => {
  await purgeStaleFixtures(["Proposal race ", "proposal-race-"]);
  scope = await createFixtureScope("proposal-acceptance-race");

  try {
    const workspace = await prisma.workspace.create({
      data: {
        name: `Proposal race ${suffix}`,
        slug: `proposal-race-${suffix}`,
      },
    });
    registerFixtureWorkspace(scope, workspace.id);
    workspaceId = workspace.id;

    const admin = await prisma.user.create({
      data: {
        workspaceId,
        name: "Race Admin",
        email: `race-admin-${suffix}@example.test`,
        passwordHash: "not-used-in-this-test",
        role: "ADMIN",
      },
    });
    user = {
      id: admin.id,
      name: admin.name,
      email: admin.email,
      role: "ADMIN",
      workspaceId,
      workspaceName: workspace.name,
    };

    const proposal = await prisma.proposal.create({
      data: {
        workspaceId,
        number: `КП-${suffix}`,
        title: "Race proposal",
        status: "ISSUED",
        currency: "RUB",
        createdById: admin.id,
        updatedById: admin.id,
      },
    });
    proposalId = proposal.id;

    const revision = await prisma.proposalRevision.create({
      data: {
        workspaceId,
        proposalId: proposal.id,
        revisionNumber: 1,
        status: "ISSUED",
        currency: "RUB",
        clientSnapshot: { type: "B2C", company: null, contact: null },
        title: "Race proposal",
        createdById: admin.id,
      },
    });
    revisionId = revision.id;

    const staleRevision = await prisma.proposalRevision.create({
      data: {
        workspaceId,
        proposalId: proposal.id,
        revisionNumber: 2,
        status: "ISSUED",
        currency: "RUB",
        clientSnapshot: { type: "B2C", company: null, contact: null },
        title: "Stale revision",
        createdById: admin.id,
      },
    });
    staleRevisionId = staleRevision.id;

    await prisma.proposal.update({
      where: { id: proposal.id },
      data: { currentRevisionId: revision.id },
    });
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

describe("Proposal acceptance race", () => {
  it("rejects an action against a stale revision while the aggregate is ISSUED", async () => {
    await expect(
      acceptProposalRevision(user, proposalId, {
        revisionId: staleRevisionId,
        method: "EMAIL",
      }),
    ).rejects.toMatchObject({ code: "CONFLICT", status: 409 });

    const [proposal, currentRevision, staleAcceptance] = await Promise.all([
      prisma.proposal.findFirst({ where: { id: proposalId, workspaceId } }),
      prisma.proposalRevision.findFirst({
        where: { id: revisionId, proposalId, workspaceId },
      }),
      prisma.proposalAcceptance.findFirst({
        where: { workspaceId, revisionId: staleRevisionId },
      }),
    ]);

    expect(proposal?.status).toBe("ISSUED");
    expect(proposal?.currentRevisionId).toBe(revisionId);
    expect(currentRevision?.status).toBe("ISSUED");
    expect(staleAcceptance).toBeNull();
  });

  it("serializes accept and decline on the same revision", async () => {
    const results = await raceBehindProposalLock(proposalId, workspaceId, () => [
      acceptProposalRevision(user, proposalId, { method: "EMAIL" }),
      declineProposalRevision(user, proposalId, { reason: "Concurrent race" }),
    ]);

    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(
      1,
    );

    const rejected = results.filter(
      (result): result is PromiseRejectedResult => result.status === "rejected",
    );

    expect(rejected).toHaveLength(1);
    expect(rejected[0]!.reason).toMatchObject({ code: "CONFLICT", status: 409 });

    const [proposal, revision, acceptance] = await Promise.all([
      prisma.proposal.findFirst({ where: { id: proposalId, workspaceId } }),
      prisma.proposalRevision.findFirst({
        where: { id: revisionId, proposalId, workspaceId },
      }),
      prisma.proposalAcceptance.findFirst({
        where: { workspaceId, revisionId },
      }),
    ]);

    expect(revision?.status).toMatch(/^(ACCEPTED|DECLINED)$/);
    expect(proposal?.status).toBe(revision?.status);

    if (revision?.status === "ACCEPTED") {
      expect(acceptance).not.toBeNull();
    } else {
      expect(acceptance).toBeNull();
    }
  }, 20_000);
});
