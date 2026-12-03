import { expect, test, type APIResponse } from "@playwright/test";
import { login } from "./helpers/auth";
import {
  createFailedEventFixture,
  deleteFailedEventFixture,
} from "./helpers/automation-fixtures";

/**
 * MANAGER role — allow/deny matrix.
 *
 * Source of truth: `lib/auth/roles.ts`.
 *   - DELETE_ROLES / AUTOMATION_ROLES / COMMERCIAL_ACCEPT_ROLES / ORDER_MANAGE_ROLES /
 *     PAYMENT_RECORD_ROLES / REFUND_PERMISSION_ROLES / FINANCE_ANALYTICS_ROLES
 *       = ADMIN + MANAGER  → MANAGER must be ALLOWED.
 *   - INTEGRATION_ADMIN_ROLES / WORKSPACE_SETTINGS_ROLES
 *       = ADMIN only       → MANAGER must be DENIED.
 *
 * The suite is read-only: it never creates, mutates or deletes seeded demo data.
 * Assertions use web-first `expect` polling only; no fixed sleeps.
 */

type ApiEnvelope = {
  success?: boolean;
  data?: unknown;
  error?: { code?: string; message?: string } | null;
};

async function readEnvelope(response: APIResponse): Promise<ApiEnvelope> {
  return (await response.json()) as ApiEnvelope;
}

test.describe("MANAGER — матрица доступа", () => {
  test("ALLOW: MANAGER открывает список заказов", async ({ page }) => {
    await login(page, "MANAGER");

    await page.goto("/orders");

    await expect(page.getByRole("heading", { level: 1, name: "Заказы" })).toBeVisible();
    // ORDER_MANAGE_ROLES includes MANAGER, so the denial alert must not render.
    await expect(page.getByText("Недостаточно прав")).toHaveCount(0);
  });

  test("ALLOW: MANAGER читает журнал событий и статус автоматизации", async ({ page }) => {
    await login(page, "MANAGER");

    // AUTOMATION_ROLES = ADMIN + MANAGER, enforced inside automation.service.ts.
    const events = await page.request.get("/api/automation/events?limit=5");
    expect(events.status()).toBe(200);

    const eventsBody = await readEnvelope(events);
    expect(eventsBody.success).toBe(true);
    expect(eventsBody.error).toBeNull();

    const status = await page.request.get("/api/automation/status");
    expect(status.status()).toBe(200);

    const statusBody = await readEnvelope(status);
    expect(statusBody.success).toBe(true);
    expect(statusBody.error).toBeNull();
  });

  test("ALLOW: MANAGER открывает предложения и организации", async ({ page }) => {
    await login(page, "MANAGER");

    await page.goto("/proposals");
    await expect(page.getByRole("heading", { level: 1, name: "Предложения" })).toBeVisible();
    await expect(page.getByText("Недостаточно прав")).toHaveCount(0);

    await page.goto("/companies");
    await expect(page.getByRole("heading", { level: 1, name: "Организации" })).toBeVisible();
    await expect(page.getByText("Недостаточно прав")).toHaveCount(0);
  });

  /**
   * Automation retry вЂ” role matrix (source of truth: `lib/auth/roles.ts`).
   *
   * `AUTOMATION_ROLES = ["ADMIN", "MANAGER"]` and the guard
   * (`requireAutomationRole` in `services/automation.service.ts`) runs *before*
   * the event lookup. That ordering is what makes the matrix observable:
   *   - a permitted role on a non-existent id reaches the lookup and gets 404;
   *   - a denied role never reaches the lookup and gets 403.
   * So `MANAGER` must be ALLOWED here, and only `OPERATOR` is denied.
   */
  const MISSING_EVENT_ID = "00000000-0000-0000-0000-000000000000";

  const RETRY_MATRIX: ReadonlyArray<{
    role: "ADMIN" | "MANAGER" | "OPERATOR";
    expectedStatus: 403 | 404;
    expectedCode: "FORBIDDEN" | "NOT_FOUND";
    reason: string;
  }> = [
    { role: "ADMIN", expectedStatus: 404, expectedCode: "NOT_FOUND", reason: "AUTOMATION_ROLES allows ADMIN" },
    { role: "MANAGER", expectedStatus: 404, expectedCode: "NOT_FOUND", reason: "AUTOMATION_ROLES allows MANAGER" },
    { role: "OPERATOR", expectedStatus: 403, expectedCode: "FORBIDDEN", reason: "OPERATOR is not in AUTOMATION_ROLES" },
  ];

  for (const { role, expectedStatus, expectedCode, reason } of RETRY_MATRIX) {
    test(`RETRY MATRIX: ${role} → ${expectedStatus} (${reason})`, async ({ page, baseURL }) => {
      await login(page, role);

      const origin = baseURL ?? "http://localhost:3000";

      // Same-origin mutation: `assertSameOrigin` runs before the role gate, so
      // the explicit Origin keeps this a role assertion and not a CSRF one.
      const response = await page.request.post(`/api/automation/events/${MISSING_EVENT_ID}/retry`, {
        headers: { Origin: origin },
      });

      expect(response.status(), `${role}: ${await response.text()}`).toBe(expectedStatus);

      const body = await readEnvelope(response);
      expect(body.success).toBe(false);
      expect(body.error?.code).toBe(expectedCode);
    });
  }

  /**
   * A valid FAILED event is required to prove MANAGER can actually retry, not
   * just pass the role gate. The E2E database is seeded and the dispatcher
   * leaves FAILED rows behind only when n8n is misconfigured, so the fixture is
   * created directly through Prisma against the same isolated test database the
   * web server uses (`DATABASE_URL` is injected by `playwright.config.ts`).
   *
   * The row is scoped to the demo workspace of the signed-in MANAGER, keeps a
   * `createdAt` well inside the 24-hour window, and uses a unique
   * `idempotencyKey` so re-runs never collide.
   */
  test("ALLOW: MANAGER retries a valid FAILED event", async ({ page, baseURL }) => {
    await login(page, "MANAGER");

    const origin = baseURL ?? "http://localhost:3000";
    const createdId = await createFailedEventFixture();

    try {
      const response = await page.request.post(`/api/automation/events/${createdId}/retry`, {
        headers: { Origin: origin },
      });

      expect(response.status(), await response.text()).toBe(200);

      const body = await readEnvelope(response);
      expect(body.success).toBe(true);
      expect(body.error).toBeNull();

      const event = (body.data as { event?: { id?: string; status?: string } }).event;

      expect(event?.id).toBe(createdId);
      // The service moves FAILED в†’ RETRYING and resets attempts to 0.
      expect(["RETRYING", "SENT", "FAILED"]).toContain(event?.status ?? "");
    } finally {
      await deleteFailedEventFixture(createdId);
    }
  });
});
