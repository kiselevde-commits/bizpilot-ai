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
// This race case never calls `requireRole`, so a stub keeps the real service
// path while avoiding the unrelated module-resolution failure.
vi.mock("@/lib/auth/session", () => ({
  requireRole: vi.fn(),
}));

import { issueProposalRevision } from "@/services/proposal.service";

/**
 * Deterministic PostgreSQL regression test for the client fixation race.
 *
 * A separate transaction holds the Contact row lock and then moves the contact
 * to another Company. A real `issueProposalRevision` call is launched in
 * parallel; it must block on that same Contact row (observed through
 * `pg_blocking_pids`, not a fixed sleep). Once the move commits, the issue must
 * re-read the contact and reject with 400 instead of freezing a snapshot that
 * mixes Company A with a Contact now linked to Company B.
 */
const suffix = randomUUID();
const barrierPrisma = new PrismaClient();

let workspaceId = "";
let userId = "";
let companyAId = "";
let companyBId = "";
let contactId = "";
let proposalId = "";
let revisionId = "";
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

async function countContactLockWaiters(holderPid: number): Promise<number> {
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
 * fixed duration. A timeout means the expected contention never happened, so
 * the test fails rather than continuing with a false race.
 */
async function waitForContactLockWaiter(holderPid: number, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    if ((await countContactLockWaiters(holderPid)) >= 1) {
      return;
    }

    await delay(25);
  }

  throw new Error("Timed out waiting for issue to block on the Contact row lock");
}

let scope: FixtureScope;

beforeAll(async () => {
  await purgeStaleFixtures(["Client fixation ", "client-fixation-"]);
  scope = await createFixtureScope("proposal-client-fixation-race");

  try {
    const workspace = await prisma.workspace.create({
      data: {
        name: `Client fixation ${suffix}`,
        slug: `client-fixation-${suffix}`,
      },
    });
    registerFixtureWorkspace(scope, workspace.id);
    workspaceId = workspace.id;

    const admin = await prisma.user.create({
      data: {
        workspaceId,
        name: "Fixation Admin",
        email: `fixation-${suffix}@example.test`,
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

    const companyA = await prisma.company.create({
      data: {
        workspaceId,
        name: "Fixation Company A",
        createdById: userId,
        updatedById: userId,
      },
    });
    companyAId = companyA.id;

    const companyB = await prisma.company.create({
      data: {
        workspaceId,
        name: "Fixation Company B",
        createdById: userId,
        updatedById: userId,
      },
    });
    companyBId = companyB.id;

    const contact = await prisma.contact.create({
      data: {
        workspaceId,
        name: "Fixation Contact",
        companyId: companyAId,
        createdById: userId,
        updatedById: userId,
      },
    });
    contactId = contact.id;

    const proposal = await prisma.proposal.create({
      data: {
        workspaceId,
        number: `KP-FIX-${suffix}`,
        title: "Client fixation proposal",
        status: "DRAFT",
        currency: "RUB",
        companyId: companyAId,
        contactId,
        createdById: userId,
        updatedById: userId,
      },
    });
    proposalId = proposal.id;

    const revision = await prisma.proposalRevision.create({
      data: {
        workspaceId,
        proposalId,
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
              name: "Item",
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
    revisionId = revision.id;

    await prisma.proposal.update({
      where: { id: proposalId },
      data: { currentRevisionId: revisionId },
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
    // Both clients are attempted even if one disconnect fails. A disconnect
    // failure is surfaced only when cleanup succeeded, so it can never mask a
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

describe("Proposal client fixation race", () => {
  it("waits for a concurrent Contact move and rejects an inconsistent snapshot", async () => {
    const lockAcquired = deferred<number>();
    const moveContact = deferred();
    const releaseLock = deferred();

    const holder = barrierPrisma.$transaction(
      async (tx) => {
        const locked = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT "id"
          FROM "Contact"
          WHERE "id" = ${contactId}
            AND "workspaceId" = ${workspaceId}
          FOR UPDATE
        `;

        if (locked.length === 0) {
          throw new Error("Failed to acquire the Contact lock for the barrier");
        }

        const [holderRow] = await tx.$queryRaw<Array<{ pid: number }>>`
          SELECT pg_backend_pid()::int AS pid
        `;
        lockAcquired.resolve(holderRow!.pid);

        await moveContact.promise;
        await tx.contact.update({
          where: { id: contactId },
          data: { companyId: companyBId },
        });

        await releaseLock.promise;
      },
      { maxWait: 10_000, timeout: 15_000 },
    );

    let issue: Promise<unknown> | undefined;

    try {
      const holderPid = await Promise.race([
        lockAcquired.promise,
        holder.then(() => {
          throw new Error("Contact lock holder exited before acquiring the lock");
        }),
      ]);

      const pendingIssue = issueProposalRevision(user, proposalId);
      issue = pendingIssue;
      let settled = false;
      pendingIssue.then(
        () => {
          settled = true;
        },
        () => {
          settled = true;
        },
      );

      try {
        await waitForContactLockWaiter(holderPid);

        if (settled) {
          throw new Error("Issue settled before the Contact lock barrier was released");
        }
      } finally {
        // Let the holder update the contact and commit, then release its lock.
        moveContact.resolve();
        releaseLock.resolve();
      }

      await holder;
      const result = await pendingIssue.catch((error: unknown) => error);

      expect(result).toMatchObject({ code: "VALIDATION_ERROR", status: 400 });
      expect(result).toBeInstanceOf(Error);
      expect((result as Error).message).toContain(
        "Контакт не относится к выбранной организации",
      );

      const [proposal, revision, issuedLog] = await Promise.all([
        prisma.proposal.findFirst({ where: { id: proposalId, workspaceId } }),
        prisma.proposalRevision.findFirst({
          where: { id: revisionId, proposalId, workspaceId },
        }),
        prisma.activityLog.findFirst({
          where: {
            workspaceId,
            entityType: "proposal",
            entityId: proposalId,
            action: "proposal.issued",
          },
        }),
      ]);

      expect(proposal?.status).toBe("DRAFT");
      expect(proposal?.currentRevisionId).toBe(revisionId);
      expect(revision?.status).toBe("DRAFT");
      expect(revision?.issuedAt).toBeNull();
      expect(issuedLog).toBeNull();
    } catch (error) {
      // Release both deferreds and await the holder plus the service call
      // before rethrowing, so a barrier timeout cannot leak a transaction or a
      // pending promise into the next test.
      moveContact.resolve();
      releaseLock.resolve();
      await Promise.allSettled([holder, ...(issue ? [issue] : [])]);
      throw error;
    }
  }, 20_000);
});
