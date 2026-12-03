/**
 * Shared fixture lifecycle for integration tests.
 *
 * Integration suites run against one real PostgreSQL database and create their
 * own Workspaces. When a `beforeAll` throws, Vitest never runs `afterAll`, so
 * the rows survive into the next run and pollute aggregate assertions in other
 * suites (dashboard KPIs in particular).
 *
 * This module is the single place that knows how to remove a fixture tree. It
 * refuses to delete anything unless the target is proven to be the isolated
 * test database, and it only ever deletes by `workspaceId` for workspaces that
 * a suite explicitly registered.
 *
 * Which hosts and ports count as "the isolated test database" is decided in one
 * place only: `assertIsolatedTestDatabase()` in ./test-database-guard. That
 * guard accepts any loopback or dedicated test-service host, so the same helper
 * works for the local cluster (`127.0.0.1:54329`) and for the CI service
 * (`localhost:5432`). Pinning a literal host or port here would duplicate that
 * rule and break the other environment.
 */
import { prisma } from "@/lib/database/prisma";
import { assertIsolatedTestDatabase } from "./test-database-guard";

export type FixtureScope = {
  label: string;
  workspaceIds: string[];
};

/** Fixture tree names that must exist no matter which cluster runs the suite. */
const EXPECTED = {
  database: "bizpilot_test",
} as const;

function fail(message: string): never {
  throw new Error(`Fixture scope: ${message}`);
}

function parseDatabaseName(url: string): string {
  let parsed: URL;

  try {
    parsed = new URL(url);
  } catch {
    fail("DATABASE_URL is not a valid URL; refusing to delete fixtures.");
  }

  return decodeURIComponent(parsed.pathname.replace(/^\/+/, ""));
}

/**
 * Verifies the effective environment is the isolated test target.
 *
 * Host, port and marker rules live in `assertIsolatedTestDatabase()` and are
 * not repeated here -- that guard is the single source of truth for which
 * targets are safe to delete from. What this module adds on top is the exact
 * database name the integration fixtures expect: it catches a typo or a
 * swapped `.env.test` value that the guard's generic "test marker" check would
 * still accept, and it matches `ensureLiveTestDatabase()` below.
 */
function assertSafeFixtureTarget(): void {
  assertIsolatedTestDatabase();

  const databaseUrl = process.env.DATABASE_URL?.trim() ?? "";
  const database = parseDatabaseName(databaseUrl);

  if (database !== EXPECTED.database) {
    fail(
      `database must be ${EXPECTED.database} (got ${database}); refusing to delete fixtures.`,
    );
  }
}

let liveTargetVerified = false;

const CONNECTION_RETRY_DELAYS_MS = [100, 200] as const;

/** Prisma codes that mean "the transport is not up yet", not "wrong database". */
const TRANSIENT_CONNECTION_CODES = new Set(["P1001", "P1002", "P1008", "P1017"]);

/**
 * True when the error is a connection-establishment failure that a retry can
 * plausibly absorb. A database-name mismatch is never retried.
 */
function isTransientConnectionError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;

  const candidate = error as { code?: unknown; name?: unknown; message?: unknown };
  const code = typeof candidate.code === "string" ? candidate.code : "";

  if (TRANSIENT_CONNECTION_CODES.has(code)) return true;

  const name = typeof candidate.name === "string" ? candidate.name : "";

  if (name === "PrismaClientInitializationError") return true;

  const message = typeof candidate.message === "string" ? candidate.message : "";

  return message.includes("reach database server");
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * One real round-trip to prove the connection really lands on bizpilot_test.
 * Cached per worker process; every Node process gets its own module instance.
 *
 * The retry exists because every suite tears its fixture rows down at the end
 * of the file, and Prisma re-establishes its engine lazily on the next query.
 * In a single Vitest worker that next query can land inside the window where
 * the previous suite's pool was still being closed, which surfaces as a bare
 * "cannot reach database server" error even though PostgreSQL is healthy and
 * only one backend is connected. Retrying the probe absorbs that window.
 * Anything that is not a connection-establishment failure -- including a
 * database-name mismatch -- is never retried, so a real fault still fails.
 */
export async function ensureLiveTestDatabase(): Promise<void> {
  if (liveTargetVerified) return;

  let attempt = 0;

  for (;;) {
    try {
      const rows = await prisma.$queryRaw<Array<{ db: string | null }>>`
        SELECT current_database() AS db
      `;

      const database = rows[0]?.db ?? "";

      if (database !== EXPECTED.database) {
        fail(`connected database is "${database}", expected "${EXPECTED.database}".`);
      }

      liveTargetVerified = true;
      return;
    } catch (error) {
      if (!isTransientConnectionError(error) || attempt >= CONNECTION_RETRY_DELAYS_MS.length) {
        throw error;
      }

      await wait(CONNECTION_RETRY_DELAYS_MS[attempt] ?? 0);
      attempt += 1;
    }
  }
}

async function assertDeletionAllowed(): Promise<void> {
  assertSafeFixtureTarget();
  await ensureLiveTestDatabase();
}

export async function createFixtureScope(label: string): Promise<FixtureScope> {
  await assertDeletionAllowed();

  return { label, workspaceIds: [] };
}

/**
 * Records a workspace for cleanup. Registering immediately after `create` is
 * what makes a partially built fixture recoverable when a later step throws.
 */
export function registerFixtureWorkspace(scope: FixtureScope, id: string): void {
  if (!id) {
    fail(`empty workspace id registered for "${scope.label}".`);
  }

  if (!scope.workspaceIds.includes(id)) {
    scope.workspaceIds.push(id);
  }
}

/**
 * Deletes everything owned by the registered workspaces.
 *
 * Order matters: children before parents. ProposalItem has no workspaceId, so
 * it is reached through ProposalRevision. `deleteMany` is always scoped by
 * `workspaceId IN (...)`; there is no unscoped delete in this module.
 *
 * Safe to call twice: the first call empties `scope.workspaceIds`, so a second
 * call has no ids, returns before touching the database and succeeds.
 */
export async function cleanupFixtureScope(scope: FixtureScope | undefined): Promise<void> {
  const workspaceIds = [...(scope?.workspaceIds ?? [])].filter(Boolean);

  if (workspaceIds.length === 0) {
    return;
  }

  await assertDeletionAllowed();

  const scopeWhere = { workspaceId: { in: workspaceIds } };

  /**
   * Users of the Workspaces being deleted, plus the rows that would block
   * removing them.
   *
   * A fixture that aborts halfway through can leave a row in *another*
   * Workspace that still points at one of these users (`createdById` and
   * friends are RESTRICT, so `user.deleteMany` would fail). Sweeping every such
   * row would be wrong: a foreign row may legitimately reference an admin of a
   * Workspace we are deleting *and* belong to a foreign Workspace that another
   * suite still owns. The earlier version of this module did exactly that and
   * deleted rows it had no business deleting.
   *
   * The sweep below is therefore narrowed to two cases per table: either the
   * row has no other way to break the RESTRICT reference (there is no nullable
   * owner column), or the row belongs to a Workspace that this same scope is
   * deleting anyway. Anything else is left untouched -- and if it still blocks
   * the delete, `user.deleteMany`/`workspace.deleteMany` fail loudly instead of
   * silently removing somebody else's data.
   */
  const scopedUsers = await prisma.user.findMany({
    where: { workspaceId: { in: workspaceIds } },
    select: { id: true },
  });
  const userIds = scopedUsers.map((row) => row.id);

  await prisma.financialLedgerEvent.deleteMany({ where: scopeWhere });
  await prisma.refund.deleteMany({ where: scopeWhere });
  await prisma.payment.deleteMany({ where: scopeWhere });
  await prisma.orderItem.deleteMany({ where: scopeWhere });
  await prisma.order.deleteMany({ where: scopeWhere });
  await prisma.proposalAcceptance.deleteMany({ where: scopeWhere });
  // Proposal -> ProposalRevision is RESTRICT on both `currentRevision` and the
  // Order -> ProposalRevision link, and Order.acceptedRevisionId is NOT NULL.
  // Orders and acceptances above are gone, so `currentRevisionId` is the only
  // nullable pointer that still blocks the revision delete.
  await prisma.proposal.updateMany({
    where: { workspaceId: { in: workspaceIds }, currentRevisionId: { not: null } },
    data: { currentRevisionId: null },
  });
  await prisma.proposalItem.deleteMany({
    where: { revision: { workspaceId: { in: workspaceIds } } },
  });
  await prisma.proposalRevision.deleteMany({ where: scopeWhere });
  await prisma.proposal.deleteMany({ where: scopeWhere });
  // Task -> Lead and Task -> Contact are RESTRICT, so tasks must go first.
  await prisma.task.deleteMany({ where: scopeWhere });
  // Lead -> Contact is RESTRICT: leads before contacts.
  await prisma.lead.deleteMany({ where: scopeWhere });
  await prisma.contact.deleteMany({ where: scopeWhere });
  await prisma.company.deleteMany({ where: scopeWhere });
  await prisma.activityLog.deleteMany({ where: scopeWhere });
  await prisma.automationEvent.deleteMany({ where: scopeWhere });
  /**
   * Financial rows keep RESTRICT references to users (`recordedById`,
   * `actorId`, `acceptedById`) and have no nullable owner column, so a foreign
   * row that points at a user we are deleting *must* go -- there is no other
   * way to release the reference. This is the "no other way out" branch of the
   * narrowing rule.
   */
  if (userIds.length > 0) {
    await prisma.financialLedgerEvent.deleteMany({
      where: { workspaceId: { notIn: workspaceIds }, actorId: { in: userIds } },
    });
    await prisma.refund.deleteMany({
      where: { workspaceId: { notIn: workspaceIds }, recordedById: { in: userIds } },
    });
    await prisma.payment.deleteMany({
      where: { workspaceId: { notIn: workspaceIds }, recordedById: { in: userIds } },
    });
    await prisma.proposalAcceptance.deleteMany({
      where: { workspaceId: { notIn: workspaceIds }, acceptedById: { in: userIds } },
    });
  }
  await prisma.user.deleteMany({ where: scopeWhere });
  await prisma.workspace.deleteMany({ where: { id: { in: workspaceIds } } });

  if (scope) {
    scope.workspaceIds.length = 0;
  }
}

/**
 * Runs a suite body inside a scope and always cleans up.
 *
 * A failure inside `fn` is the primary error and is never swallowed. If cleanup
 * also fails, both are reported: AggregateError when the body failed, the
 * cleanup error alone when the body succeeded.
 */
export async function withFixtureScope<T>(
  label: string,
  fn: (scope: FixtureScope) => Promise<T>,
): Promise<T> {
  const scope = await createFixtureScope(label);

  let primaryError: unknown;
  let hasPrimaryError = false;
  let result: T | undefined;

  try {
    result = await fn(scope);
  } catch (error) {
    primaryError = error;
    hasPrimaryError = true;
  }

  try {
    await cleanupFixtureScope(scope);
  } catch (cleanupError) {
    if (hasPrimaryError) {
      throw new AggregateError(
        [primaryError, cleanupError],
        `Fixture scope "${label}": body and cleanup both failed.`,
        { cause: primaryError },
      );
    }

    throw cleanupError;
  }

  if (hasPrimaryError) {
    throw primaryError;
  }

  return result as T;
}

/**
 * Narrow sweep for leftovers of earlier crashed runs.
 *
 * Only workspaces whose slug or name starts with one of the reserved prefixes
 * are candidates, so an unrelated workspace can never be swept. Returns the
 * number of removed workspaces.
 */
export async function purgeStaleFixtures(prefixes: string[]): Promise<number> {
  const cleaned = prefixes.map((prefix) => prefix.trim()).filter(Boolean);

  if (cleaned.length === 0) {
    return 0;
  }

  await assertDeletionAllowed();

  const startsWithAny = cleaned.flatMap((prefix) => [
    { slug: { startsWith: prefix } },
    { name: { startsWith: prefix } },
  ]);

  const stale = await prisma.workspace.findMany({
    where: { OR: startsWithAny },
    select: { id: true },
  });

  if (stale.length === 0) {
    return 0;
  }

  const scope: FixtureScope = {
    label: `purge:${cleaned.join(",")}`,
    workspaceIds: stale.map((row) => row.id),
  };

  await cleanupFixtureScope(scope);

  return stale.length;
}
