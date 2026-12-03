// Must stay first: it refuses an unsafe target before Prisma is imported.
import "./helpers/enforce-test-database";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@/lib/database/prisma";
import {
  cleanupFixtureScope,
  createFixtureScope,
  ensureLiveTestDatabase,
  purgeStaleFixtures,
  registerFixtureWorkspace,
  withFixtureScope,
  type FixtureScope,
} from "../helpers/test-fixtures";

/**
 * Real PostgreSQL checks for the shared fixture lifecycle used by every
 * integration suite.
 *
 * The point of the helper is that a throwing `beforeAll` can no longer leave
 * rows behind, so these tests assert the observable consequence: after a
 * failure nothing survives, and a second cleanup does not explode.
 */
const suffix = randomUUID();
const PURGE_PREFIX = `FIXTURE_PURGE_${suffix}`;
const FOREIGN_PREFIX = `FIXTURE_FOREIGN_${suffix}`;

let foreignWorkspaceId = "";

async function countWorkspaces(ids: string[]): Promise<number> {
  if (ids.length === 0) return 0;

  return prisma.workspace.count({ where: { id: { in: ids } } });
}

beforeAll(async () => {
  // A workspace this suite must never sweep, even though purgeStaleFixtures
  // runs in the same file with a different prefix.
  const foreign = await prisma.workspace.create({
    data: { name: `${FOREIGN_PREFIX} keep`, slug: `${FOREIGN_PREFIX.toLowerCase()}-keep` },
  });
  foreignWorkspaceId = foreign.id;
});

afterAll(async () => {
  // The foreign Workspace goes through the shared lifecycle so the same
  // target checks (assertSafeFixtureTarget) guard this delete.
  const scope = await createFixtureScope("fixture-cleanup:foreign");

  if (foreignWorkspaceId) {
    registerFixtureWorkspace(scope, foreignWorkspaceId);
  }

  await cleanupFixtureScope(scope);
});

describe("fixture scope lifecycle", () => {
  it("removes every registered entity after the body finishes", async () => {
    let workspaceId = "";
    let userId = "";
    let taskId = "";

    await withFixtureScope("happy-path", async (scope) => {
      const workspace = await prisma.workspace.create({
        data: { name: "Fixture happy", slug: `fixture-happy-${suffix}` },
      });
      registerFixtureWorkspace(scope, workspace.id);
      workspaceId = workspace.id;

      const user = await prisma.user.create({
        data: {
          workspaceId,
          name: "Fixture Admin",
          email: `fixture-happy-${suffix}@example.test`,
          passwordHash: "not-used-in-this-test",
          role: "ADMIN",
        },
      });
      userId = user.id;

      const task = await prisma.task.create({
        data: { workspaceId, title: "Fixture task", createdById: userId, updatedById: userId },
      });
      taskId = task.id;

      expect(await countWorkspaces([workspaceId])).toBe(1);
    });

    expect(await countWorkspaces([workspaceId])).toBe(0);
    expect(await prisma.user.count({ where: { id: userId } })).toBe(0);
    expect(await prisma.task.count({ where: { id: taskId } })).toBe(0);
  });

  it("cleans up and rethrows when the body throws", async () => {
    let workspaceId = "";
    const boom = new Error("deliberate body failure");

    await expect(
      withFixtureScope("throwing-body", async (scope) => {
        const workspace = await prisma.workspace.create({
          data: { name: "Fixture throwing", slug: `fixture-throwing-${suffix}` },
        });
        registerFixtureWorkspace(scope, workspace.id);
        workspaceId = workspace.id;

        throw boom;
      }),
    ).rejects.toThrow("deliberate body failure");

    expect(workspaceId).not.toBe("");
    expect(await countWorkspaces([workspaceId])).toBe(0);
  });

  it("leaves nothing behind after a partial failure", async () => {
    let workspaceId = "";
    const duplicateEmail = `fixture-dup-${suffix}@example.test`;

    await expect(
      withFixtureScope("partial-failure", async (scope) => {
        const workspace = await prisma.workspace.create({
          data: { name: "Fixture partial", slug: `fixture-partial-${suffix}` },
        });
        registerFixtureWorkspace(scope, workspace.id);
        workspaceId = workspace.id;

        await prisma.user.create({
          data: {
            workspaceId,
            name: "First",
            email: duplicateEmail,
            passwordHash: "not-used-in-this-test",
            role: "ADMIN",
          },
        });

        // Real conflict: User has @@unique([workspaceId, email]).
        await prisma.user.create({
          data: {
            workspaceId,
            name: "Second",
            email: duplicateEmail,
            passwordHash: "not-used-in-this-test",
            role: "ADMIN",
          },
        });
      }),
    ).rejects.toThrow();

    expect(workspaceId).not.toBe("");
    expect(await countWorkspaces([workspaceId])).toBe(0);
    expect(await prisma.user.count({ where: { email: duplicateEmail } })).toBe(0);
  });

  it("tolerates a second cleanup of the same scope", async () => {
    const scope: FixtureScope = await createFixtureScope("idempotent");

    const workspace = await prisma.workspace.create({
      data: { name: "Fixture idempotent", slug: `fixture-idempotent-${suffix}` },
    });
    registerFixtureWorkspace(scope, workspace.id);

    await cleanupFixtureScope(scope);
    await expect(cleanupFixtureScope(scope)).resolves.toBeUndefined();

    expect(await countWorkspaces([workspace.id])).toBe(0);
  });

  it("purges only workspaces that match the reserved prefix", async () => {
    const stale = await prisma.workspace.create({
      data: { name: `${PURGE_PREFIX} stale`, slug: `${PURGE_PREFIX.toLowerCase()}-stale` },
    });

    const removed = await purgeStaleFixtures([PURGE_PREFIX]);

    expect(removed).toBeGreaterThanOrEqual(1);
    expect(await countWorkspaces([stale.id])).toBe(0);
    // The foreign workspace uses a different prefix and must survive.
    expect(await countWorkspaces([foreignWorkspaceId])).toBe(1);
  });

  it("does not delete a foreign workspace row that references this scope's admin", async () => {
    // Regression: cleanupFixtureScope used to sweep every Task/Lead/Contact/
    // Company whose createdById/updatedById belonged to a user it was deleting,
    // even when the row lived in a Workspace nothing in this scope created.
    // An aborted fixture can legitimately leave such a row behind, and another
    // suite may still own it.
    const scopeA = await createFixtureScope("sweep:workspace-a");
    const scopeB = await createFixtureScope("sweep:workspace-b");

    const workspaceA = await prisma.workspace.create({
      data: { name: "Fixture sweep A", slug: `fixture-sweep-a-${suffix}` },
    });
    registerFixtureWorkspace(scopeA, workspaceA.id);

    const workspaceB = await prisma.workspace.create({
      data: { name: "Fixture sweep B", slug: `fixture-sweep-b-${suffix}` },
    });
    registerFixtureWorkspace(scopeB, workspaceB.id);

    const adminA = await prisma.user.create({
      data: {
        workspaceId: workspaceA.id,
        name: "Sweep Admin A",
        email: `fixture-sweep-a-${suffix}@example.test`,
        passwordHash: "not-used-in-this-test",
        role: "ADMIN",
      },
    });
    const adminB = await prisma.user.create({
      data: {
        workspaceId: workspaceB.id,
        name: "Sweep Admin B",
        email: `fixture-sweep-b-${suffix}@example.test`,
        passwordHash: "not-used-in-this-test",
        role: "ADMIN",
      },
    });

    // B's own row, deliberately attributed to A's admin: exactly the pattern
    // that a half-finished `Promise.all` produces.
    const foreignTask = await prisma.task.create({
      data: {
        workspaceId: workspaceB.id,
        title: "Foreign task attributed to A's admin",
        createdById: adminA.id,
        updatedById: adminA.id,
      },
    });
    const foreignLead = await prisma.lead.create({
      data: {
        workspaceId: workspaceB.id,
        title: "Foreign lead attributed to A's admin",
        message: "Foreign lead body",
        createdById: adminA.id,
        updatedById: adminA.id,
      },
    });

    // Deleting A must not touch anything that lives in B. Task.createdById and
    // Lead.createdById are RESTRICT and have no nullable owner column, so the
    // delete of A's admin is refused rather than allowed to cascade into B:
    // failing closed is exactly the behaviour the narrowing is meant to keep.
    await expect(cleanupFixtureScope(scopeA)).rejects.toThrow();

    expect(await countWorkspaces([workspaceA.id])).toBe(1);
    expect(await prisma.user.count({ where: { id: adminA.id } })).toBe(1);
    expect(await countWorkspaces([workspaceB.id])).toBe(1);
    expect(await prisma.user.count({ where: { id: adminB.id } })).toBe(1);
    expect(await prisma.task.count({ where: { id: foreignTask.id } })).toBe(1);
    expect(await prisma.lead.count({ where: { id: foreignLead.id } })).toBe(1);

    // Once B releases its own stragglers, A cleans up -- and B keeps its rows.
    await prisma.task.delete({ where: { id: foreignTask.id } });
    await prisma.lead.delete({ where: { id: foreignLead.id } });

    await cleanupFixtureScope(scopeA);

    expect(await countWorkspaces([workspaceA.id])).toBe(0);
    expect(await prisma.user.count({ where: { id: adminA.id } })).toBe(0);
    expect(await countWorkspaces([workspaceB.id])).toBe(1);
    expect(await prisma.user.count({ where: { id: adminB.id } })).toBe(1);

    // And B's own scope still cleans up its rows, attributed admin or not.
    await cleanupFixtureScope(scopeB);

    expect(await countWorkspaces([workspaceB.id])).toBe(0);
    expect(await prisma.user.count({ where: { id: adminB.id } })).toBe(0);
    expect(await prisma.task.count({ where: { id: foreignTask.id } })).toBe(0);
    expect(await prisma.lead.count({ where: { id: foreignLead.id } })).toBe(0);
  });

  it("resolves the live database probe on a real connection", async () => {
    await expect(ensureLiveTestDatabase()).resolves.toBeUndefined();
  });
});
