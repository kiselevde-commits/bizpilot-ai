/**
 * Prisma fixtures for the automation retry role matrix.
 *
 * The E2E suite drives the real HTTP API with real cookies, but a *valid*
 * `FAILED` automation event cannot be produced through the API: the dispatcher
 * only marks an event FAILED after a failed n8n call, and n8n is disabled in
 * the test environment. The role matrix still has to prove that MANAGER can
 * actually retry (not merely pass the role gate before the lookup), so the row
 * is created directly in the same isolated test database the web server uses.
 *
 * Safety: the target comes from `DATABASE_URL` inside `playwright.config.ts`
 * (`DATABASE_URL = TEST_DATABASE_URL`), and the same fail-closed guard used by
 * the config is re-applied here before the first query. Nothing is written to a
 * development, seed or production database.
 */
import { PrismaClient } from "@prisma/client";
import { assertIsolatedTestDatabase } from "../../helpers/test-database-guard";

/** Demo workspace slug created by `prisma/seed.ts`. */
const DEMO_WORKSPACE_SLUG = "demo";

let client: PrismaClient | null = null;

function getClient(): PrismaClient {
  if (!client) {
    // The test process does not inherit the web server env, so `DATABASE_URL`
    // may be unset here. It is pinned to `TEST_DATABASE_URL` (the same target
    // Playwright injects into the server) before the guard runs, so Prisma can
    // only ever reach the isolated test database.
    const testUrl = process.env.TEST_DATABASE_URL?.trim();

    process.env.DATABASE_URL = testUrl ?? "";

    assertIsolatedTestDatabase(process.env);

    client = new PrismaClient({
      datasources: { db: { url: process.env.DATABASE_URL } },
    });
  }

  return client;
}

/**
 * Creates a `FAILED` event in the demo workspace, well inside the 24-hour retry
 * window. The idempotency key is unique per call, so repeated runs never
 * collide on the global unique index.
 */
export async function createFailedEventFixture(): Promise<string> {
  const prisma = getClient();

  const workspace = await prisma.workspace.findUniqueOrThrow({
    where: { slug: DEMO_WORKSPACE_SLUG },
    select: { id: true },
  });

  const event = await prisma.automationEvent.create({
    data: {
      workspaceId: workspace.id,
      eventType: "lead.created",
      entityId: `e2e-retry-${Date.now().toString(36)}`,
      payload: { source: "e2e-retry-matrix" },
      status: "FAILED",
      idempotencyKey: `e2e:retry-matrix:${Date.now()}:${Math.random().toString(36).slice(2)}`,
      attempts: 4,
      lastError: "Seeded by the E2E retry matrix",
    },
    select: { id: true },
  });

  return event.id;
}

/** Removes a fixture created by `createFailedEventFixture`. */
export async function deleteFailedEventFixture(eventId: string): Promise<void> {
  const prisma = getClient();

  await prisma.automationEvent.deleteMany({ where: { id: eventId } });
}

/** Releases the Prisma connection so Playwright can exit cleanly. */
export async function disconnectAutomationFixtures(): Promise<void> {
  if (!client) {
    return;
  }

  await client.$disconnect();
  client = null;
}
