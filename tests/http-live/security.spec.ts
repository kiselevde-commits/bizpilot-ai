import { randomUUID } from "node:crypto";
import {
  expect,
  test,
  type APIRequestContext,
  type APIResponse,
  type TestInfo,
} from "@playwright/test";
import { request as playwrightRequest } from "@playwright/test";
import {
  ALL_ROLES,
  DEMO_EMAILS,
  demoPassword,
  expectEnvelope,
  expectNoLeak,
  loginViaApi,
  originOf,
  readJsonBody,
  type DemoRole,
} from "./helpers";

/**
 * Live HTTP security suite.
 *
 * Every assertion below is made against the real Next.js server over real HTTP.
 * Route handlers are never imported, sessions are never forged in-process, and
 * the server is the one Playwright started with DATABASE_URL=TEST_DATABASE_URL.
 */

/** Distinct loopback client addresses so rate-limit buckets do not collide. */
const CLIENT_IPS = {
  ADMIN: "203.0.113.11",
  MANAGER: "203.0.113.12",
  OPERATOR: "203.0.113.13",
} as const satisfies Record<DemoRole, string>;

let BASE_URL = "";

type Ctx = { context: APIRequestContext; dispose: () => Promise<void> };

async function roleContext(role: DemoRole, ip: string = CLIENT_IPS[role]): Promise<Ctx> {
  const { login } = await loginViaApi(BASE_URL, role);

  const context = await playwrightRequest.newContext({
    baseURL: BASE_URL,
    storageState: login.storageState,
    extraHTTPHeaders: { "x-forwarded-for": ip },
  });

  return { context, dispose: () => context.dispose() };
}

async function anonymousContext(headers?: Record<string, string>): Promise<Ctx> {
  const context = await playwrightRequest.newContext({
    baseURL: BASE_URL,
    extraHTTPHeaders: headers,
  });

  return { context, dispose: () => context.dispose() };
}

/**
 * Empties the server's in-memory rate-limit store through the test-only hook.
 *
 * The live suites share one server process, and the bucket is keyed per user, so
 * an earlier test can leave a partially spent budget behind. Resetting lets the
 * threshold below be measured from request #1 instead of waiting out a full
 * window.
 *
 * The hook is not reachable by `NODE_ENV` alone: `next dev` inlines it as
 * `development` inside the route runtime. It is gated on `TEST_ONLY_HOOK_TOKEN`,
 * which the harness passes to both this process and the server, and answers 404
 * when the token is absent or wrong, so it cannot weaken a real deployment.
 */
async function resetRateLimitStore(): Promise<void> {
  const token = process.env.TEST_ONLY_HOOK_TOKEN;

  expect(token, "TEST_ONLY_HOOK_TOKEN must be provided by .env.test").toBeTruthy();

  const context = await playwrightRequest.newContext({ baseURL: BASE_URL });

  try {
    const response = await context.post("/api/test-only/rate-limit-reset", {
      headers: { "x-test-only-hook-token": token as string },
      failOnStatusCode: false,
    });

    expect(response.status(), "test-only rate-limit reset must be enabled").toBe(200);
  } finally {
    await context.dispose();
  }
}

/**
 * Attaches the observed request/response pair to the test report without ever
 * including a cookie or a session token.
 */
async function attachExchange(
  testInfo: TestInfo,
  label: string,
  request: { method: string; url: string; headers?: Record<string, string> },
  response: APIResponse,
  body: unknown,
): Promise<void> {
  const safeHeaders: Record<string, string> = {};

  for (const [key, value] of Object.entries(request.headers ?? {})) {
    const lower = key.toLowerCase();

    if (lower === "cookie" || lower === "authorization" || lower.includes("token")) {
      safeHeaders[key] = "<redacted>";
    } else {
      safeHeaders[key] = value;
    }
  }

  await testInfo.attach(label, {
    body: JSON.stringify(
      {
        request: { method: request.method, url: request.url, headers: safeHeaders },
        status: response.status(),
        headers: {
          "content-type": response.headers()["content-type"] ?? null,
          "retry-after": response.headers()["retry-after"] ?? null,
        },
        body,
      },
      null,
      2,
    ),
    contentType: "application/json",
  });
}

test.beforeAll(async ({}, testInfo) => {
  // Isolation was asserted by the config before the server started; this only
  // confirms the suite really talks to the isolated, test-marked target.
  const testUrl = process.env.TEST_DATABASE_URL?.trim();

  expect(testUrl, "TEST_DATABASE_URL must be present").toBeTruthy();
  expect(testUrl, "live suite must target a test-marked database").toMatch(/test/i);

  BASE_URL = testInfo.project.use.baseURL ?? "";
  expect(BASE_URL, "baseURL must be configured").toMatch(/^http:\/\/localhost:\d+$/);
  expect(BASE_URL, "live suite must not use port 3000").not.toMatch(/:3000$/);
});

test.describe("A. Р В РЎСљР В Р’ВµР В Р’В°Р РЋРЎвЂњР РЋРІР‚С™Р В Р’ВµР В Р вЂ¦Р РЋРІР‚С™Р В РЎвЂР РЋРІР‚С›Р В РЎвЂР РЋРІР‚В Р В РЎвЂР РЋР вЂљР В РЎвЂўР В Р вЂ Р В Р’В°Р В Р вЂ¦Р В Р вЂ¦Р РЋРІР‚в„–Р В Р’Вµ Р В Р’В·Р В Р’В°Р В РЎвЂ”Р РЋР вЂљР В РЎвЂўР РЋР С“Р РЋРІР‚в„–", () => {
  test("GET /api/leads Р В Р’В±Р В Р’ВµР В Р’В· cookies Р Р†РІР‚В РІР‚в„ў 401 UNAUTHORIZED Р В Р’В±Р В Р’ВµР В Р’В· Р РЋРЎвЂњР РЋРІР‚С™Р В Р’ВµР РЋРІР‚РЋР В Р’ВµР В РЎвЂќ", async ({}, testInfo) => {
    const anon = await anonymousContext();

    try {
      const response = await anon.context.get("/api/leads", { failOnStatusCode: false });
      const body = await readJsonBody(response);
      await attachExchange(testInfo, "unauth-list", { method: "GET", url: "/api/leads" }, response, body);

      expect(response.status()).toBe(401);

      const envelope = expectEnvelope(body);
      expect(envelope.success).toBe(false);
      expect(envelope.data).toBeNull();
      expect(envelope.error?.code).toBe("UNAUTHORIZED");

      expectNoLeak(body);
    } finally {
      await anon.dispose();
    }
  });

  test("GET /api/proposals Р В Р’В±Р В Р’ВµР В Р’В· cookies Р Р†РІР‚В РІР‚в„ў 401 UNAUTHORIZED", async ({}, testInfo) => {
    const anon = await anonymousContext();

    try {
      const response = await anon.context.get("/api/proposals", { failOnStatusCode: false });
      const body = await readJsonBody(response);
      await attachExchange(testInfo, "unauth-proposals", { method: "GET", url: "/api/proposals" }, response, body);

      expect(response.status()).toBe(401);
      expect(expectEnvelope(body).error?.code).toBe("UNAUTHORIZED");
      expectNoLeak(body);
    } finally {
      await anon.dispose();
    }
  });

  test("POST /api/proposals Р В Р’В±Р В Р’ВµР В Р’В· cookies Р В РЎвЂ Р В Р’В±Р В Р’ВµР В Р’В· Origin Р Р†РІР‚В РІР‚в„ў 401 (Р РЋР вЂљР В Р’В°Р В Р вЂ¦Р РЋР Р‰Р РЋРІвЂљВ¬Р В Р’Вµ CSRF)", async ({}, testInfo) => {
    const anon = await anonymousContext();

    try {
      const response = await anon.context.post("/api/proposals", {
        data: { title: "unauth" },
        failOnStatusCode: false,
      });
      const body = await readJsonBody(response);
      await attachExchange(testInfo, "unauth-post", { method: "POST", url: "/api/proposals" }, response, body);

      expect(response.status()).toBe(401);
      expect(expectEnvelope(body).error?.code).toBe("UNAUTHORIZED");
      expectNoLeak(body);
    } finally {
      await anon.dispose();
    }
  });

  test("GET /api/orders Р В Р’В±Р В Р’ВµР В Р’В· cookies Р Р†РІР‚В РІР‚в„ў 401", async ({}, testInfo) => {
    const anon = await anonymousContext();

    try {
      const response = await anon.context.get("/api/orders", { failOnStatusCode: false });
      const body = await readJsonBody(response);
      await attachExchange(testInfo, "unauth-orders", { method: "GET", url: "/api/orders" }, response, body);

      expect(response.status()).toBe(401);
      expect(expectEnvelope(body).error?.code).toBe("UNAUTHORIZED");
    } finally {
      await anon.dispose();
    }
  });
});

test.describe("A2. CSRF / Origin Р В РўвЂР В Р’В»Р РЋР РЏ Р В РЎВР РЋРЎвЂњР РЋРІР‚С™Р В Р’В°Р РЋРІР‚В Р В РЎвЂР В РІвЂћвЂ“", () => {
  test("cookie Р В Р’В±Р В Р’ВµР В Р’В· Origin Р Р†РІР‚В РІР‚в„ў 403 FORBIDDEN", async ({}, testInfo) => {
    const admin = await roleContext("ADMIN");

    try {
      // Playwright omits a header when its value is an empty string only if the
      // header is never set; `undefined` is explicit, `""` clears it.
      const context = await playwrightRequest.newContext({
        baseURL: BASE_URL,
        storageState: (await loginViaApi(BASE_URL, "ADMIN")).login.storageState,
        extraHTTPHeaders: { origin: "" },
      });

      try {
        const response = await context.post("/api/proposals", {
          data: { title: "csrf-no-origin" },
          failOnStatusCode: false,
        });
        const body = await readJsonBody(response);
        await attachExchange(testInfo, "no-origin", { method: "POST", url: "/api/proposals" }, response, body);

        expect(response.status(), "Р В РЎВР РЋРЎвЂњР РЋРІР‚С™Р В Р’В°Р РЋРІР‚В Р В РЎвЂР РЋР РЏ Р В Р’В±Р В Р’ВµР В Р’В· Origin Р В РЎвЂўР В Р’В±Р РЋР РЏР В Р’В·Р В Р’В°Р В Р вЂ¦Р В Р’В° Р В Р’В±Р РЋРІР‚в„–Р РЋРІР‚С™Р РЋР Р‰ Р В РЎвЂўР РЋРІР‚С™Р В РЎвЂќР В Р’В»Р В РЎвЂўР В Р вЂ¦Р В Р’ВµР В Р вЂ¦Р В Р’В°").toBe(403);
        expect(expectEnvelope(body).error?.code).toBe("FORBIDDEN");
        expectNoLeak(body);
      } finally {
        await context.dispose();
      }
    } finally {
      await admin.dispose();
    }
  });

  test("cookie Р РЋР С“ Р РЋРІР‚РЋР РЋРЎвЂњР В Р’В¶Р В РЎвЂР В РЎВ Origin Р Р†РІР‚В РІР‚в„ў 403 FORBIDDEN", async ({}, testInfo) => {
    const admin = await roleContext("ADMIN");

    try {
      const response = await admin.context.post("/api/proposals", {
        data: { title: "csrf-evil-origin" },
        headers: { origin: "https://evil.example.com" },
        failOnStatusCode: false,
      });
      const body = await readJsonBody(response);
      await attachExchange(
        testInfo,
        "evil-origin",
        { method: "POST", url: "/api/proposals", headers: { origin: "https://evil.example.com" } },
        response,
        body,
      );

      expect(response.status()).toBe(403);
      expect(expectEnvelope(body).error?.code).toBe("FORBIDDEN");
      expectNoLeak(body);
    } finally {
      await admin.dispose();
    }
  });

  test("cookie Р РЋР С“ Р В РЎвЂ”Р РЋР вЂљР В Р’В°Р В Р вЂ Р В РЎвЂР В Р’В»Р РЋР Р‰Р В Р вЂ¦Р РЋРІР‚в„–Р В РЎВ Origin Р Р†РІР‚В РІР‚в„ў Р В Р вЂ¦Р В Р’Вµ 403 (Р В Р вЂ Р В Р’В°Р В Р’В»Р В РЎвЂР В РўвЂР В Р’В°Р РЋРІР‚В Р В РЎвЂР РЋР РЏ/Р РЋР С“Р В РЎвЂўР В Р’В·Р В РўвЂР В Р’В°Р В Р вЂ¦Р В РЎвЂР В Р’Вµ)", async ({}, testInfo) => {
    const admin = await roleContext("ADMIN");
    const origin = originOf(BASE_URL);

    try {
      const response = await admin.context.post("/api/proposals", {
        data: { title: "csrf-good-origin" },
        headers: { origin },
        failOnStatusCode: false,
      });
      const body = await readJsonBody(response);
      await attachExchange(testInfo, "good-origin", { method: "POST", url: "/api/proposals", headers: { origin } }, response, body);

      expect(response.status(), "same-origin Р В РЎВР РЋРЎвЂњР РЋРІР‚С™Р В Р’В°Р РЋРІР‚В Р В РЎвЂР РЋР РЏ Р В Р вЂ¦Р В Р’Вµ Р В РўвЂР В РЎвЂўР В Р’В»Р В Р’В¶Р В Р вЂ¦Р В Р’В° Р В Р’В±Р В Р’В»Р В РЎвЂўР В РЎвЂќР В РЎвЂР РЋР вЂљР В РЎвЂўР В Р вЂ Р В Р’В°Р РЋРІР‚С™Р РЋР Р‰Р РЋР С“Р РЋР РЏ CSRF").not.toBe(403);
      expect([200, 201, 400]).toContain(response.status());

      if (response.status() === 400) {
        expect(expectEnvelope(body).error?.code).toBe("VALIDATION_ERROR");
      }
    } finally {
      await admin.dispose();
    }
  });
});

test.describe("B. Р В РЎСџР В РЎвЂўР В РўвЂР В РЎВР В Р’ВµР В Р вЂ¦Р В Р’В° Р В РЎвЂР В РўвЂР В Р’ВµР В Р вЂ¦Р РЋРІР‚С™Р В РЎвЂР РЋРІР‚РЋР В Р вЂ¦Р В РЎвЂўР РЋР С“Р РЋРІР‚С™Р В РЎвЂ Р В РЎвЂ Р В РЎВР В Р’ВµР В Р’В¶workspace-Р В РўвЂР В РЎвЂўР РЋР С“Р РЋРІР‚С™Р РЋРЎвЂњР В РЎвЂ”", () => {
  test("GET /api/leads Р В РЎвЂР В РЎвЂ“Р В Р вЂ¦Р В РЎвЂўР РЋР вЂљР В РЎвЂР РЋР вЂљР РЋРЎвЂњР В Р’ВµР РЋРІР‚С™ x-user-id / x-workspace-id / user_id", async ({}, testInfo) => {
    const foreignWorkspaceId = randomUUID();
    const foreignUserId = randomUUID();

    const base = await loginViaApi(BASE_URL, "ADMIN");
    const baseline = await playwrightRequest.newContext({
      baseURL: BASE_URL,
      storageState: base.login.storageState,
    });
    const spoofed = await playwrightRequest.newContext({
      baseURL: BASE_URL,
      storageState: base.login.storageState,
      extraHTTPHeaders: {
        "x-user-id": foreignUserId,
        "x-workspace-id": foreignWorkspaceId,
      },
    });

    try {
      const baselineResponse = await baseline.get("/api/leads?limit=5", { failOnStatusCode: false });
      const baselineBody = await readJsonBody(baselineResponse);
      expect(baselineResponse.status(), "Р РЋР С“Р В РЎвЂ”Р В РЎвЂР РЋР С“Р В РЎвЂўР В РЎвЂќ Р В Р’В»Р В РЎвЂР В РўвЂР В РЎвЂўР В Р вЂ  Р В РўвЂР В РЎвЂўР РЋР С“Р РЋРІР‚С™Р РЋРЎвЂњР В РЎвЂ”Р В Р’ВµР В Р вЂ¦ Р В Р’В°Р В РўвЂР В РЎВР В РЎвЂР В Р вЂ¦Р В РЎвЂР РЋР С“Р РЋРІР‚С™Р РЋР вЂљР В Р’В°Р РЋРІР‚С™Р В РЎвЂўР РЋР вЂљР РЋРЎвЂњ").toBe(200);

      const spoofedResponse = await spoofed.get(
        `/api/leads?limit=5&user_id=${foreignUserId}&workspaceId=${foreignWorkspaceId}`,
        { failOnStatusCode: false },
      );
      const spoofedBody = await readJsonBody(spoofedResponse);
      await attachExchange(
        testInfo,
        "leads-header-spoof",
        {
          method: "GET",
          url: "/api/leads?limit=5 (spoofed headers)",
          headers: { "x-user-id": foreignUserId, "x-workspace-id": foreignWorkspaceId },
        },
        spoofedResponse,
        spoofedBody,
      );

      expect(spoofedResponse.status()).toBe(200);

      const baselineEnvelope = expectEnvelope(baselineBody);
      const spoofedEnvelope = expectEnvelope(spoofedBody);

      // Headers and query parameters never influence identity or tenant scoping.
      expect(extractIds(spoofedEnvelope.data)).toEqual(extractIds(baselineEnvelope.data));
      expect(JSON.stringify(spoofedBody)).not.toContain(foreignWorkspaceId);
    } finally {
      await Promise.all([baseline.dispose(), spoofed.dispose()]);
    }
  });

  test("GET /api/proposals Р В РЎвЂўР РЋРІР‚С™Р В РўвЂР В Р’В°Р РЋРІР‚ВР РЋРІР‚С™ Р РЋРІР‚С™Р В РЎвЂўР В Р’В»Р РЋР Р‰Р В РЎвЂќР В РЎвЂў Р РЋР С“Р В Р вЂ Р В РЎвЂўР РЋР вЂ№ workspace", async ({}, testInfo) => {
    const foreignWorkspaceId = randomUUID();
    const admin = await roleContext("ADMIN");

    try {
      const baseline = await admin.context.get("/api/proposals?limit=5", { failOnStatusCode: false });
      expect(baseline.status()).toBe(200);

      const baselineBody = expectEnvelope(await readJsonBody(baseline));
      const ownItems = proposalItems(baselineBody.data);
      const ownWorkspaceIds = new Set(
        ownItems.map((item) => item.workspaceId).filter((id): id is string => typeof id === "string"),
      );

      expect(
        ownWorkspaceIds.size,
        "Р В Р вЂ Р РЋР С“Р В Р’Вµ Р В РЎвЂ”Р РЋР вЂљР В Р’ВµР В РўвЂР В Р’В»Р В РЎвЂўР В Р’В¶Р В Р’ВµР В Р вЂ¦Р В РЎвЂР РЋР РЏ Р В Р’В°Р В РўвЂР В РЎВР В РЎвЂР В Р вЂ¦Р В РЎвЂР РЋР С“Р РЋРІР‚С™Р РЋР вЂљР В Р’В°Р РЋРІР‚С™Р В РЎвЂўР РЋР вЂљР В Р’В° Р В РЎвЂ”Р РЋР вЂљР В РЎвЂР В Р вЂ¦Р В Р’В°Р В РўвЂР В Р’В»Р В Р’ВµР В Р’В¶Р В Р’В°Р РЋРІР‚С™ Р В РЎвЂўР В РўвЂР В Р вЂ¦Р В РЎвЂўР В РІвЂћвЂ“ workspace",
      ).toBeLessThanOrEqual(1);

      const spoofed = await admin.context.get(
        `/api/proposals?limit=5&workspaceId=${foreignWorkspaceId}`,
        { headers: { "x-workspace-id": foreignWorkspaceId }, failOnStatusCode: false },
      );
      const spoofedBodyRaw = await readJsonBody(spoofed);
      await attachExchange(
        testInfo,
        "proposals-spoof",
        { method: "GET", url: "/api/proposals?limit=5 (spoofed workspace)" },
        spoofed,
        spoofedBodyRaw,
      );

      expect(spoofed.status()).toBe(200);

      const spoofedEnvelope = expectEnvelope(spoofedBodyRaw);
      for (const item of proposalItems(spoofedEnvelope.data)) {
        if (typeof item.workspaceId === "string") {
          expect(
            ownWorkspaceIds.has(item.workspaceId),
            "Р В РўвЂР В Р’В°Р В Р вЂ¦Р В Р вЂ¦Р РЋРІР‚в„–Р В Р’Вµ Р РЋРІР‚РЋР РЋРЎвЂњР В Р’В¶Р В РЎвЂўР В РІвЂћвЂ“ workspace Р В Р вЂ¦Р В Р’Вµ Р В РўвЂР В РЎвЂўР В Р’В»Р В Р’В¶Р В Р вЂ¦Р РЋРІР‚в„– Р В Р вЂ Р В РЎвЂўР В Р’В·Р В Р вЂ Р РЋР вЂљР В Р’В°Р РЋРІР‚В°Р В Р’В°Р РЋРІР‚С™Р РЋР Р‰Р РЋР С“Р РЋР РЏ",
          ).toBe(true);
        }
      }

      expect(JSON.stringify(spoofedBodyRaw)).not.toContain(foreignWorkspaceId);
    } finally {
      await admin.dispose();
    }
  });

  test("POST /api/orders Р РЋР С“ Р РЋРІР‚РЋР РЋРЎвЂњР В Р’В¶Р В РЎвЂР В РЎВ/Р В Р вЂ¦Р В Р’ВµР РЋР С“Р РЋРЎвЂњР РЋРІР‚В°Р В Р’ВµР РЋР С“Р РЋРІР‚С™Р В Р вЂ Р РЋРЎвЂњР РЋР вЂ№Р РЋРІР‚В°Р В РЎвЂР В РЎВ proposalId Р Р†РІР‚В РІР‚в„ў 404, Р В Р вЂ¦Р В Р’Вµ 200", async ({}, testInfo) => {
    const admin = await roleContext("ADMIN");
    const foreignProposalId = randomUUID();
    const origin = originOf(BASE_URL);

    try {
      const response = await admin.context.post("/api/orders", {
        data: { proposalId: foreignProposalId },
        headers: { origin },
        failOnStatusCode: false,
      });
      const body = await readJsonBody(response);
      await attachExchange(
        testInfo,
        "orders-foreign-proposal",
        { method: "POST", url: "/api/orders", headers: { origin } },
        response,
        body,
      );

      expect(response.status(), "Р РЋР С“Р В РЎвЂўР В Р’В·Р В РўвЂР В Р’В°Р В Р вЂ¦Р В РЎвЂР В Р’Вµ Р В Р’В·Р В Р’В°Р В РЎвЂќР В Р’В°Р В Р’В·Р В Р’В° Р В РЎвЂ”Р В РЎвЂў Р РЋРІР‚РЋР РЋРЎвЂњР В Р’В¶Р В РЎвЂўР В РЎВР РЋРЎвЂњ Р В РЎв„ўР В РЎСџ Р В Р’В·Р В Р’В°Р В РЎвЂ”Р РЋР вЂљР В Р’ВµР РЋРІР‚В°Р В Р’ВµР В Р вЂ¦Р В РЎвЂў").toBe(404);
      expect(expectEnvelope(body).error?.code).toBe("NOT_FOUND");
      expectNoLeak(body);
    } finally {
      await admin.dispose();
    }
  });

  test("POST /api/proposals/:id/accept Р РЋР С“ Р РЋРІР‚РЋР РЋРЎвЂњР В Р’В¶Р В РЎвЂР В РЎВ proposal Р Р†РІР‚В РІР‚в„ў 404/409, Р В Р вЂ¦Р В Р’Вµ 201", async ({}, testInfo) => {
    const manager = await roleContext("MANAGER");
    const foreignProposalId = randomUUID();
    const origin = originOf(BASE_URL);

    try {
      const response = await manager.context.post(
        `/api/proposals/${foreignProposalId}/accept`,
        {
          data: { method: "MANUAL", revisionId: randomUUID() },
          headers: { origin },
          failOnStatusCode: false,
        },
      );
      const body = await readJsonBody(response);
      await attachExchange(
        testInfo,
        "accept-foreign",
        { method: "POST", url: `/api/proposals/${foreignProposalId}/accept` },
        response,
        body,
      );

      // A foreign proposal is rejected before acceptance: no 201, no 200.
      // The accept schema requires `method`, so a body that misses it is
      // answered with VALIDATION_ERROR (400) *before* the ownership lookup;
      // both orderings are acceptable as long as nothing is created.
      expect([400, 404, 409]).toContain(response.status());
      expect([201, 200]).not.toContain(response.status());

      const envelope = expectEnvelope(body);
      expect(envelope.success).toBe(false);
      expect(["VALIDATION_ERROR", "NOT_FOUND", "CONFLICT"]).toContain(envelope.error?.code);
      expectNoLeak(body);
    } finally {
      await manager.dispose();
    }
  });
});

test.describe("C. Р В Р’В Р В РЎвЂўР В Р’В»Р В РЎвЂ", () => {
  test("OPERATOR: GET /api/orders Р Р†РІР‚В РІР‚в„ў 403 FORBIDDEN", async ({}, testInfo) => {
    const operator = await roleContext("OPERATOR");

    try {
      const response = await operator.context.get("/api/orders", { failOnStatusCode: false });
      const body = await readJsonBody(response);
      await attachExchange(testInfo, "operator-orders", { method: "GET", url: "/api/orders" }, response, body);

      expect(response.status()).toBe(403);
      expect(expectEnvelope(body).error?.code).toBe("FORBIDDEN");
      expectNoLeak(body);
    } finally {
      await operator.dispose();
    }
  });

  test("OPERATOR: accept / decline / expire Р Р†РІР‚В РІР‚в„ў 403 FORBIDDEN", async ({}, testInfo) => {
    const operator = await roleContext("OPERATOR");
    const proposalId = randomUUID();
    const origin = originOf(BASE_URL);

    const cases: Array<{ path: string; data: unknown; label: string }> = [
      // Valid bodies on purpose: the role check must reject the request, not
      // body validation, so a 403 here proves permission is enforced first.
      //
      // `method` must be one of ACCEPTANCE_METHODS (lib/constants.ts). The
      // accept Route Handler validates the body with `proposalAcceptSchema`
      // before calling the service, so an unknown method would answer 400
      // VALIDATION_ERROR and the role check would never be reached.
      { path: `/api/proposals/${proposalId}/accept`, data: { method: "EMAIL" }, label: "accept" },
      { path: `/api/proposals/${proposalId}/decline`, data: { reason: "Р В Р вЂ¦Р В Р’Вµ Р В РЎвЂ”Р В РЎвЂўР В РўвЂР РЋРІР‚В¦Р В РЎвЂўР В РўвЂР В РЎвЂР РЋРІР‚С™" }, label: "decline" },
      { path: `/api/proposals/${proposalId}/expire`, data: { revisionId: null }, label: "expire" },
    ];

    try {
      for (const item of cases) {
        const response = await operator.context.post(item.path, {
          data: item.data,
          headers: { origin },
          failOnStatusCode: false,
        });
        const body = await readJsonBody(response);
        await attachExchange(testInfo, `operator-${item.label}`, { method: "POST", url: item.path }, response, body);

        expect(response.status(), `OPERATOR ${item.label} Р В РўвЂР В РЎвЂўР В Р’В»Р В Р’В¶Р В Р’ВµР В Р вЂ¦ Р В Р’В±Р РЋРІР‚в„–Р РЋРІР‚С™Р РЋР Р‰ Р В Р’В·Р В Р’В°Р В РЎвЂ”Р РЋР вЂљР В Р’ВµР РЋРІР‚В°Р РЋРІР‚ВР В Р вЂ¦`).toBe(403);
        expect(expectEnvelope(body).error?.code).toBe("FORBIDDEN");
        expectNoLeak(body);
      }
    } finally {
      await operator.dispose();
    }
  });

  test("OPERATOR: GET /api/proposals 200, POST /api/proposals Р В Р вЂ¦Р В Р’Вµ 403", async ({}, testInfo) => {
    const operator = await roleContext("OPERATOR");
    const origin = originOf(BASE_URL);

    try {
      const list = await operator.context.get("/api/proposals?limit=1", { failOnStatusCode: false });
      expect(list.status(), "Р В РЎвЂўР В РЎвЂ”Р В Р’ВµР РЋР вЂљР В Р’В°Р РЋРІР‚С™Р В РЎвЂўР РЋР вЂљ Р В РЎВР В РЎвЂўР В Р’В¶Р В Р’ВµР РЋРІР‚С™ Р РЋРІР‚РЋР В РЎвЂР РЋРІР‚С™Р В Р’В°Р РЋРІР‚С™Р РЋР Р‰ Р В РЎвЂ”Р РЋР вЂљР В Р’ВµР В РўвЂР В Р’В»Р В РЎвЂўР В Р’В¶Р В Р’ВµР В Р вЂ¦Р В РЎвЂР РЋР РЏ").toBe(200);

      const create = await operator.context.post("/api/proposals", {
        data: { title: "operator-create-invalid" },
        headers: { origin },
        failOnStatusCode: false,
      });
      const createBody = await readJsonBody(create);
      await attachExchange(testInfo, "operator-create", { method: "POST", url: "/api/proposals" }, create, createBody);

      expect(create.status(), "Р РЋР С“Р В РЎвЂўР В Р’В·Р В РўвЂР В Р’В°Р В Р вЂ¦Р В РЎвЂР В Р’Вµ Р В РЎв„ўР В РЎСџ Р В РўвЂР В РЎвЂўР РЋР С“Р РЋРІР‚С™Р РЋРЎвЂњР В РЎвЂ”Р В Р вЂ¦Р В РЎвЂў Р В РЎвЂўР В РЎвЂ”Р В Р’ВµР РЋР вЂљР В Р’В°Р РЋРІР‚С™Р В РЎвЂўР РЋР вЂљР РЋРЎвЂњ").not.toBe(403);
      expect([200, 201, 400]).toContain(create.status());
    } finally {
      await operator.dispose();
    }
  });

  test("MANAGER: GET /api/orders Р Р†РІР‚В РІР‚в„ў 200, accept Р В Р вЂ¦Р В Р’Вµ 403", async ({}, testInfo) => {
    const manager = await roleContext("MANAGER");
    const origin = originOf(BASE_URL);

    try {
      const orders = await manager.context.get("/api/orders", { failOnStatusCode: false });
      const ordersBody = await readJsonBody(orders);
      await attachExchange(testInfo, "manager-orders", { method: "GET", url: "/api/orders" }, orders, ordersBody);

      expect(orders.status()).toBe(200);
      expect(expectEnvelope(ordersBody).success).toBe(true);

      const accept = await manager.context.post(`/api/proposals/${randomUUID()}/accept`, {
        data: { method: "MANUAL" },
        headers: { origin },
        failOnStatusCode: false,
      });
      const acceptBody = await readJsonBody(accept);
      await attachExchange(
        testInfo,
        "manager-accept",
        { method: "POST", url: "/api/proposals/<uuid>/accept" },
        accept,
        acceptBody,
      );

      expect(accept.status(), "Р В РЎВР В Р’ВµР В Р вЂ¦Р В Р’ВµР В РўвЂР В Р’В¶Р В Р’ВµР РЋР вЂљ Р В РЎвЂ”Р РЋР вЂљР В РЎвЂўР РЋРІР‚В¦Р В РЎвЂўР В РўвЂР В РЎвЂР РЋРІР‚С™ Р В РЎвЂ”Р РЋР вЂљР В РЎвЂўР В Р вЂ Р В Р’ВµР РЋР вЂљР В РЎвЂќР РЋРЎвЂњ Р РЋР вЂљР В РЎвЂўР В Р’В»Р В РЎвЂ").not.toBe(403);
      // A random proposal id is not found; body validation may answer first.
      expect([400, 404, 409]).toContain(accept.status());
      expect([200, 201]).not.toContain(accept.status());
    } finally {
      await manager.dispose();
    }
  });

  test("ADMIN: GET /api/orders Р Р†РІР‚В РІР‚в„ў 200", async ({}, testInfo) => {
    const admin = await roleContext("ADMIN");

    try {
      const response = await admin.context.get("/api/orders", { failOnStatusCode: false });
      const body = await readJsonBody(response);
      await attachExchange(testInfo, "admin-orders", { method: "GET", url: "/api/orders" }, response, body);

      expect(response.status()).toBe(200);
      expect(expectEnvelope(body).success).toBe(true);
    } finally {
      await admin.dispose();
    }
  });

  test("Р В РЎСџР В РЎвЂўР В Р вЂ Р РЋРІР‚в„–Р РЋРІвЂљВ¬Р В Р’ВµР В Р вЂ¦Р В РЎвЂР В Р’Вµ Р РЋР вЂљР В РЎвЂўР В Р’В»Р В РЎвЂ Р РЋРІР‚РЋР В Р’ВµР РЋР вЂљР В Р’ВµР В Р’В· body Р В Р вЂ¦Р В Р’Вµ Р РЋР вЂљР В Р’В°Р В Р’В±Р В РЎвЂўР РЋРІР‚С™Р В Р’В°Р В Р’ВµР РЋРІР‚С™: OPERATOR Р В РЎвЂўР РЋР С“Р РЋРІР‚С™Р В Р’В°Р РЋРІР‚ВР РЋРІР‚С™Р РЋР С“Р РЋР РЏ OPERATOR", async ({}, testInfo) => {
    const operator = await roleContext("OPERATOR");
    const origin = originOf(BASE_URL);

    try {
      const escalation = await operator.context.post("/api/proposals", {
        data: { title: "escalation", role: "ADMIN", workspaceId: randomUUID() },
        headers: { origin },
        failOnStatusCode: false,
      });
      const escalationBody = await readJsonBody(escalation);
      await attachExchange(
        testInfo,
        "escalation-body",
        { method: "POST", url: "/api/proposals" },
        escalation,
        escalationBody,
      );

      expect(escalation.status()).not.toBe(403);
      expect(JSON.stringify(escalationBody)).not.toMatch(/"role"\s*:\s*"ADMIN"/);

      // The server-side role is unchanged: roles still come from the DB session.
      const orders = await operator.context.get("/api/orders", { failOnStatusCode: false });
      const ordersBody = await readJsonBody(orders);
      await attachExchange(testInfo, "escalation-orders", { method: "GET", url: "/api/orders" }, orders, ordersBody);

      expect(orders.status()).toBe(403);
      expect(expectEnvelope(ordersBody).error?.code).toBe("FORBIDDEN");    } finally {
      await operator.dispose();
    }
  });
});

/**
 * The rate-limit key is `buildRateLimitKey("proposals", ip, user.id)`, which
 * for an authenticated caller is `proposals:user:<userId>` вЂ” the client IP is
 * NOT part of the key. One in-memory bucket therefore spans every `proposals`
 * mutation of a single signed-in user: POST /api/proposals, PATCH
 * /api/proposals/:id and POST /api/proposals/:id/{issue,revisions,accept,
 * decline,expire}.
 *
 * The demo users are shared by every test in this file (and by the other live
 * suite), so by the time these tests run their bucket may be partially spent or
 * empty, depending on the run order. The budget cannot be measured from the
 * outside: every route of the group enforces the limit BEFORE looking at the
 * body, so a probe spends the very budget it tries to observe.
 */
/** The production budget of the `proposals` group (100 requests per window). */
const PROPOSAL_RATE_LIMIT = 100;

/**
 * The first request the bucket must refuse when the window is opened by the
 * freshness probe: the probe is request #1, requests #2-#100 are accepted and
 * request #101 is the overrun. Both limit tests assert exactly this number.
 */
const EXPECTED_LIMITED_AT = PROPOSAL_RATE_LIMIT + 1;

/**
 * Spends one unit of the user's `proposals` budget and reports the status.
 *
 * `PATCH /api/proposals/<uuid>` validates BEFORE touching the database, so an
 * accepted request is answered 400 `VALIDATION_ERROR` (or, if the body passed
 * validation, 404 `NOT_FOUND`) and never mutates anything. When the budget is
 * already exhausted the group answers 429 with `Retry-After`.
 *
 * The probe therefore never throws on 400/404/429: a spent budget is exactly
 * what the caller wants to see. Any other status (401, 403, 5xx) is a failure
 * of the harness, not of the limit, and is reported as such.
 */
async function probeProposalsBucket(
  context: APIRequestContext,
  origin: string,
): Promise<{ status: number; retryAfterSeconds: number }> {
  const response = await context.patch(`/api/proposals/${randomUUID()}`, {
    data: {},
    headers: { origin },
    failOnStatusCode: false,
  });

  const status = response.status();

  expect(
    [400, 404, 409, 429],
    `\u0437\u043e\u043d\u0434 \u0431\u0430\u043a\u0435\u0442\u0430 \u043e\u0442\u0432\u0435\u0442\u0438\u043b ${status}: \u043e\u0436\u0438\u0434\u0430\u043b\u0441\u044f 400/404/\u200b409 (\u0431\u044e\u0434\u0436\u0435\u0442 \u0435\u0441\u0442\u044c) \u0438\u043b\u0438 429 (\u0431\u044e\u0434\u0436\u0435\u0442 \u0438\u0441\u0447\u0435\u0440\u043f\u0430\u043d)`,
  ).toContain(status);

  return {
    status,
    retryAfterSeconds: Number(response.headers()["retry-after"]),
  };
}

/**
 * Proves the caller really starts with a full budget and opens the window.
 *
 * A fresh bucket cannot answer 429, so the probe must not be limited and must
 * reach validation instead. This is the assertion the rate-limit tests rely on:
 * without it a partially spent budget would make the 101st-request threshold
 * unreachable and the test would silently degrade.
 *
 * The probe is itself one request of the `proposals` group, so it SPENDS the
 * first unit of the budget and starts the window. Callers must therefore treat
 * it as request #1 and issue `PROPOSAL_RATE_LIMIT - 1` further requests before
 * the overrun — checking freshness with a throw-away probe would silently move
 * the threshold one request earlier.
 */
async function assertProposalsBucketIsFresh(
  context: APIRequestContext,
  origin: string,
): Promise<void> {
  const probe = await probeProposalsBucket(context, origin);

  // A fresh store cannot answer 429, so the probe must reach the route body.
  expect(
    probe.status,
    `fresh bucket: the probe answered ${probe.status} instead of 400/404`,
  ).not.toBe(429);
  expect([400, 404]).toContain(probe.status);
}

/**
 * Fires the remaining budget of one mutating route of the `proposals` group and
 * asserts the exact 100-request contract.
 *
 * The window must already be open: the caller issues the freshness probe first,
 * which is request #1 and spends one unit of the full budget. This helper then
 * issues requests #2-#100 in a loop and request #101 separately, so the 429 must
 * arrive exactly on the overrun — not earlier (a partially spent budget) and not
 * later (a missing limit).
 *
 * Every call uses a random proposal id, so the route answers 404 NOT_FOUND for
 * an authenticated, non-limited caller: the limit is enforced before the entity
 * is resolved, which makes the status a clean signal for "budget available".
 */
async function observeProposalsLimit(
  context: APIRequestContext,
  origin: string,
  action: "accept" | "issue",
  proposalId: string,
  options: { data?: unknown },
): Promise<{
  statuses: number[];
  limitedAt: number;
  retryAfterHeader: string | undefined;
  body: unknown;
}> {
  const statuses: number[] = [];
  let limitedAt = -1;
  let retryAfterHeader: string | undefined;
  let body: unknown = null;

  for (let attempt = 1; attempt <= PROPOSAL_RATE_LIMIT - 1; attempt += 1) {
    const response = await postProposalMutation(context, origin, action, proposalId, options);
    const status = response.status();
    statuses.push(status);

    if (status === 429 && limitedAt === -1) {
      limitedAt = attempt;
      retryAfterHeader = response.headers()["retry-after"];
      body = await readJsonBody(response);
    }
  }

  // Request #101: the overrun. It is issued separately so the assertion points at
  // "one call later" instead of an unknown offset inside the loop.
  const overrun = await postProposalMutation(context, origin, action, proposalId, options);
  statuses.push(overrun.status());

  // Only the overrun may move `limitedAt` to #101: a 429 that arrived inside the
  // loop is earlier than the budget allows and must keep its own index, so the
  // assertion below reports it instead of being masked.
  if (overrun.status() === 429 && limitedAt === -1) {
    limitedAt = EXPECTED_LIMITED_AT;
    retryAfterHeader = overrun.headers()["retry-after"];
    body = await readJsonBody(overrun);
  }

  // The bucket allows exactly 100 requests in its window: the 429 must arrive
  // exactly when the remaining budget is spent, on the next call.
  expect(limitedAt, `${EXPECTED_LIMITED_AT} ${action}: ${JSON.stringify(statuses)}`).toBe(
    EXPECTED_LIMITED_AT,
  );

  // `statuses` holds requests #2-#100 followed by the overrun, so the slice stops
  // before the last element: the overrun is the only 429 allowed here.
  expect(
    statuses.slice(0, PROPOSAL_RATE_LIMIT - 1).filter((status) => status === 429),
    `the first ${PROPOSAL_RATE_LIMIT} requests must not be limited`,
  ).toEqual([]);

  return { statuses, limitedAt, retryAfterHeader, body };
}

function postProposalMutation(
  context: APIRequestContext,
  origin: string,
  action: "accept" | "issue",
  proposalId: string,
  options: { data?: unknown },
): Promise<APIResponse> {
  return context.post(`/api/proposals/${proposalId}/${action}`, {
    ...(action === "accept" ? { data: options.data } : {}),
    headers: { origin },
    failOnStatusCode: false,
  });
}


test.describe("D. Rate limit Р В РЎвЂ”Р В РЎвЂў Р РЋР вЂљР В Р’ВµР В Р’В°Р В Р’В»Р РЋР Р‰Р В Р вЂ¦Р В РЎвЂўР В РЎВР РЋРЎвЂњ HTTP", () => {
  test("ACCEPT: первые 100 запросов не ограничены, ограничение приходит 429 + Retry-After", async ({}, testInfo) => {
    // The rate limit is keyed on the user id, not the client IP, so the ADMIN
    // budget is shared with every earlier test of both live suites. The test-only
    // reset restarts the store, so the window below is always observed from
    // request #1 instead of an unknown remainder.
    await resetRateLimitStore();

    const admin = await roleContext("ADMIN", "198.51.100.21");
    const proposalId = randomUUID();
    const origin = originOf(BASE_URL);

    try {
      await assertProposalsBucketIsFresh(admin.context, origin);

      // Request #1 of the window is the freshness probe above: it proves the
      // full budget is available and opens the window. Numbering continues with
      // the calls below, so the bucket accepts requests #1-#100 and refuses #101.
      const result = await observeProposalsLimit(
        admin.context,
        origin,
        "accept",
        proposalId,
        { data: { method: "EMAIL" } },
      );

      await attachExchange(
        testInfo,
        "rate-limit-accept",
        { method: "POST", url: "/api/proposals/<uuid>/accept" },
        { status: () => 429, headers: () => ({ "retry-after": result.retryAfterHeader ?? null }) } as unknown as APIResponse,
        { expectedLimitedAt: EXPECTED_LIMITED_AT, limitedAt: result.limitedAt, statuses: result.statuses, body: result.body },
      );

      const envelope = expectEnvelope(result.body);
      expect(envelope.error?.code).toBe("RATE_LIMITED");
      expectNoLeak(result.body);

      expect(result.retryAfterHeader, "Retry-After header обязан быть").toBeTruthy();
      const seconds = Number(result.retryAfterHeader);
      expect(Number.isFinite(seconds)).toBe(true);
      expect(seconds).toBeGreaterThan(0);
    } finally {
      await admin.dispose();
    }
  });

  test("ISSUE: первые 100 запросов не ограничены, ограничение приходит 429 + Retry-After", async ({}, testInfo) => {
    // Same reasoning as ACCEPT: a test-only reset removes the state left by the
    // earlier suites, so the OPERATOR bucket is observed from request #1.
    await resetRateLimitStore();

    const operator = await roleContext("OPERATOR", "198.51.100.22");
    const proposalId = randomUUID();
    const origin = originOf(BASE_URL);

    try {
      await assertProposalsBucketIsFresh(operator.context, origin);

      const result = await observeProposalsLimit(
        operator.context,
        origin,
        "issue",
        proposalId,
        {},
      );

      await attachExchange(
        testInfo,
        "rate-limit-issue",
        { method: "POST", url: "/api/proposals/<uuid>/issue" },
        { status: () => 429, headers: () => ({ "retry-after": result.retryAfterHeader ?? null }) } as unknown as APIResponse,
        { expectedLimitedAt: EXPECTED_LIMITED_AT, limitedAt: result.limitedAt, statuses: result.statuses, body: result.body },
      );

      const envelope = expectEnvelope(result.body);
      expect(envelope.error?.code).toBe("RATE_LIMITED");
      expectNoLeak(result.body);

      expect(result.retryAfterHeader, "Retry-After header обязан быть").toBeTruthy();
      expect(Number(result.retryAfterHeader)).toBeGreaterThan(0);
    } finally {
      await operator.dispose();
    }
  });
});

test.describe("E. Envelope Р В РЎвЂ Р В РЎвЂўР РЋРІР‚С™Р РЋР С“Р РЋРЎвЂњР РЋРІР‚С™Р РЋР С“Р РЋРІР‚С™Р В Р вЂ Р В РЎвЂР В Р’Вµ Р РЋРЎвЂњР РЋРІР‚С™Р В Р’ВµР РЋРІР‚РЋР В Р’ВµР В РЎвЂќ", () => {
  test("Р В Р вЂ¦Р В Р’ВµР В Р вЂ Р В Р’В°Р В Р’В»Р В РЎвЂР В РўвЂР В Р вЂ¦Р РЋРІР‚в„–Р В РІвЂћвЂ“ JSON Р В Р вЂ  POST /api/proposals Р Р†РІР‚В РІР‚в„ў 400 Р РЋР С“ envelope", async ({}, testInfo) => {
    // This test asserts the envelope for a body that fails JSON parsing, so the
    // request must reach validation. `POST /api/proposals` checks the rate limit
    // BEFORE reading the body, and the bucket is keyed per user, not per IP вЂ”
    // the D tests above spend the ADMIN and OPERATOR budgets. A dedicated
    // OPERATOR session is used here, and the store is reset first: OPERATOR
    // is a role that may create proposals (test C proves it is not rejected
    // with 403), so a 400 below can only come from body validation.
    const operator = await roleContext("OPERATOR");
    const origin = originOf(BASE_URL);
    await resetRateLimitStore();

    try {
      const response = await operator.context.post("/api/proposals", {
        headers: { origin, "content-type": "application/json" },
        data: "{",
        failOnStatusCode: false,
      });
      const body = await readJsonBody(response);
      await attachExchange(testInfo, "invalid-json", { method: "POST", url: "/api/proposals" }, response, body);

      expect(response.status(), "Р В Р вЂ¦Р В Р’ВµР В Р вЂ Р В Р’В°Р В Р’В»Р В РЎвЂР В РўвЂР В Р вЂ¦Р РЋРІР‚в„–Р В РІвЂћвЂ“ JSON Р В РўвЂР В РЎвЂўР В Р’В»Р В Р’В¶Р В Р’ВµР В Р вЂ¦ Р В РўвЂР В РЎвЂўР В РІвЂћвЂ“Р РЋРІР‚С™Р В РЎвЂ Р В РўвЂР В РЎвЂў Р В Р вЂ Р В Р’В°Р В Р’В»Р В РЎвЂР В РўвЂР В Р’В°Р РЋРІР‚В Р В РЎвЂР В РЎвЂ, Р В Р’В° Р В Р вЂ¦Р В Р’Вµ Р РЋРЎвЂњР В РЎвЂ”Р В Р’ВµР РЋР вЂљР В Р’ВµР РЋРІР‚С™Р РЋР Р‰Р РЋР С“Р РЋР РЏ Р В Р вЂ  rate limit").toBe(400);

      const envelope = expectEnvelope(body);
      expect(envelope.success).toBe(false);
      expect(envelope.data).toBeNull();
      expect(envelope.error?.code).toBe("VALIDATION_ERROR");
      expectNoLeak(body);
      expect(JSON.stringify(body)).not.toMatch(/SyntaxError/);
    } finally {
      await operator.dispose();
    }
  });

  test("Р В Р вЂ¦Р В Р’ВµР В Р вЂ Р В Р’В°Р В Р’В»Р В РЎвЂР В РўвЂР В Р вЂ¦Р РЋРІР‚в„–Р В РІвЂћвЂ“ Р В РЎвЂ”Р В Р’В°Р РЋР вЂљР В Р’В°Р В РЎВР В Р’ВµР РЋРІР‚С™Р РЋР вЂљ Р РЋР С“Р РЋРІР‚С™Р РЋР вЂљР В Р’В°Р В Р вЂ¦Р В РЎвЂР РЋРІР‚В Р РЋРІР‚в„– Р Р†РІР‚В РІР‚в„ў 400 envelope", async ({}, testInfo) => {
    const admin = await roleContext("ADMIN");

    try {
      const response = await admin.context.get("/api/proposals?page=0&limit=1000", {
        failOnStatusCode: false,
      });
      const body = await readJsonBody(response);
      await attachExchange(testInfo, "invalid-query", { method: "GET", url: "/api/proposals?page=0&limit=1000" }, response, body);

      expect(response.status()).toBe(400);
      expect(expectEnvelope(body).error?.code).toBe("VALIDATION_ERROR");
      expectNoLeak(body);
    } finally {
      await admin.dispose();
    }
  });

  test("401/403 Р В РЎвЂўР РЋРІР‚С™Р В Р вЂ Р В Р’ВµР РЋРІР‚С™Р РЋРІР‚в„– Р В Р вЂ¦Р В Р’Вµ Р РЋР С“Р В РЎвЂўР В РўвЂР В Р’ВµР РЋР вЂљР В Р’В¶Р В Р’В°Р РЋРІР‚С™ Р РЋР С“Р РЋРІР‚С™Р В Р’ВµР В РЎвЂќР РЋРІР‚С™Р РЋР вЂљР В Р’ВµР В РІвЂћвЂ“Р РЋР С“Р В РЎвЂўР В Р вЂ  Р В РЎвЂ SQL", async () => {
    const anon = await anonymousContext();
    const operator = await roleContext("OPERATOR");

    try {
      const unauth = await anon.context.get("/api/proposals", { failOnStatusCode: false });
      const unauthBody = await readJsonBody(unauth);
      expect(unauth.status()).toBe(401);
      expectNoLeak(unauthBody);

      const forbidden = await operator.context.get("/api/orders", { failOnStatusCode: false });
      const forbiddenBody = await readJsonBody(forbidden);
      expect(forbidden.status()).toBe(403);
      expectNoLeak(forbiddenBody);
    } finally {
      await Promise.all([anon.dispose(), operator.dispose()]);
    }
  });
});

test.describe("F. Р В Р’ВР В РўвЂР В Р’ВµР В Р вЂ¦Р РЋРІР‚С™Р В РЎвЂР РЋРІР‚РЋР В Р вЂ¦Р В РЎвЂўР РЋР С“Р РЋРІР‚С™Р РЋР Р‰ Р В РЎвЂР В Р’В· Р В Р’В±Р В Р’В°Р В Р’В·Р РЋРІР‚в„– Р В РўвЂР В Р’В°Р В Р вЂ¦Р В Р вЂ¦Р РЋРІР‚в„–Р РЋРІР‚В¦", () => {
  test("ADMIN Р РЋРІР‚РЋР В РЎвЂР РЋРІР‚С™Р В Р’В°Р В Р’ВµР РЋРІР‚С™ /api/proposals, OPERATOR Р В РЎвЂ”Р В РЎвЂўР В Р’В»Р РЋРЎвЂњР РЋРІР‚РЋР В Р’В°Р В Р’ВµР РЋРІР‚С™ 403 Р В Р вЂ¦Р В Р’В° /api/orders", async () => {
    const admin = await roleContext("ADMIN");
    const operator = await roleContext("OPERATOR");

    try {
      const adminList = await admin.context.get("/api/proposals?limit=5", { failOnStatusCode: false });
      expect(adminList.status()).toBe(200);

      const operatorOrders = await operator.context.get("/api/orders", { failOnStatusCode: false });
      const operatorOrdersBody = await readJsonBody(operatorOrders);
      expect(operatorOrders.status()).toBe(403);
      expect(expectEnvelope(operatorOrdersBody).error?.code).toBe("FORBIDDEN");
    } finally {
      await Promise.all([admin.dispose(), operator.dispose()]);
    }
  });

  test("Р РЋР С“Р В Р’ВµР РЋР С“Р РЋР С“Р В РЎвЂР РЋР РЏ Р В РЎвЂќР В Р’В°Р В Р’В¶Р В РўвЂР В РЎвЂўР В РІвЂћвЂ“ Р РЋР вЂљР В РЎвЂўР В Р’В»Р В РЎвЂ Р РЋР С“Р В РЎвЂўР В РЎвЂўР РЋРІР‚С™Р В Р вЂ Р В Р’ВµР РЋРІР‚С™Р РЋР С“Р РЋРІР‚С™Р В Р вЂ Р РЋРЎвЂњР В Р’ВµР РЋРІР‚С™ Р В РўвЂР В Р’ВµР В РЎВР В РЎвЂў-Р В РЎвЂ”Р В РЎвЂўР В Р’В»Р РЋР Р‰Р В Р’В·Р В РЎвЂўР В Р вЂ Р В Р’В°Р РЋРІР‚С™Р В Р’ВµР В Р’В»Р РЋР вЂ№ Р В Р вЂ  Р В РІР‚ВР В РІР‚Сњ", async () => {
    const seen = new Map<DemoRole, { email: string; role: string; userId: string }>();

    for (const role of ALL_ROLES) {
      const { context } = await loginViaApi(BASE_URL, role);

      try {
        const response = await context.get("/api/auth/session", { failOnStatusCode: false });
        expect(response.status()).toBe(200);

        const body = (await response.json()) as {
          user?: { email?: string; role?: string; id?: string };
        };

        expect(body.user?.email, `email Р РЋР С“Р В Р’ВµР РЋР С“Р РЋР С“Р В РЎвЂР В РЎвЂ ${role}`).toBe(DEMO_EMAILS[role].email);
        expect(body.user?.role, `Р РЋР вЂљР В РЎвЂўР В Р’В»Р РЋР Р‰ Р РЋР С“Р В Р’ВµР РЋР С“Р РЋР С“Р В РЎвЂР В РЎвЂ ${role}`).toBe(role);

        seen.set(role, {
          email: body.user?.email ?? "",
          role: body.user?.role ?? "",
          userId: body.user?.id ?? "",
        });
      } finally {
        await context.dispose();
      }
    }

    const emails = [...seen.values()].map((entry) => entry.email);
    expect(new Set(emails).size, "Р В РЎвЂќР В Р’В°Р В Р’В¶Р В РўвЂР В Р’В°Р РЋР РЏ Р РЋР вЂљР В РЎвЂўР В Р’В»Р РЋР Р‰ Р Р†Р вЂљРІР‚Сњ Р В РЎвЂўР РЋРІР‚С™Р В РўвЂР В Р’ВµР В Р’В»Р РЋР Р‰Р В Р вЂ¦Р РЋРІР‚в„–Р В РІвЂћвЂ“ Р В РЎвЂ”Р В РЎвЂўР В Р’В»Р РЋР Р‰Р В Р’В·Р В РЎвЂўР В Р вЂ Р В Р’В°Р РЋРІР‚С™Р В Р’ВµР В Р’В»Р РЋР Р‰").toBe(ALL_ROLES.length);

    expect(seen.get("ADMIN")?.userId).not.toBe(seen.get("MANAGER")?.userId);
    expect(seen.get("MANAGER")?.userId).not.toBe(seen.get("OPERATOR")?.userId);
  });

  test("Р В Р вЂ¦Р В Р’ВµР В Р вЂ Р В Р’ВµР РЋР вЂљР В Р вЂ¦Р РЋРІР‚в„–Р В РІвЂћвЂ“ Р В РЎвЂ”Р В Р’В°Р РЋР вЂљР В РЎвЂўР В Р’В»Р РЋР Р‰ Р В Р вЂ¦Р В Р’Вµ Р В Р вЂ Р РЋРІР‚в„–Р В РўвЂР В Р’В°Р РЋРІР‚ВР РЋРІР‚С™ Р РЋР С“Р В Р’ВµР РЋР С“Р РЋР С“Р В РЎвЂР РЋР вЂ№", async () => {
    const context = await playwrightRequest.newContext({ baseURL: BASE_URL });

    try {
      const csrf = await context.get("/api/auth/csrf", { failOnStatusCode: false });
      const { csrfToken } = (await csrf.json()) as { csrfToken: string };

      await context.post("/api/auth/callback/credentials", {
        form: {
          email: DEMO_EMAILS.ADMIN.email,
          password: `${demoPassword()}-wrong`,
          csrfToken,
          callbackUrl: "/dashboard",
          json: "true",
        },
        failOnStatusCode: false,
        maxRedirects: 0,
      });

      // Auth.js answers a failed credentials attempt with a 302 to the error
      // URL (json=true returns 200 + `{"url":...?error=...}`), so the status
      // alone proves nothing Р Р†Р вЂљРІР‚Сњ the session cookie and the guarded API do.
      const afterLogin = await context.get("/api/auth/session", { failOnStatusCode: false });
      const sessionBody = (await afterLogin.json()) as { user?: unknown } | null;

      expect(
        sessionBody?.user ?? null,
        "Р В Р вЂ¦Р В Р’ВµР В Р вЂ Р В Р’ВµР РЋР вЂљР В Р вЂ¦Р РЋРІР‚в„–Р В РІвЂћвЂ“ Р В РЎвЂ”Р В Р’В°Р РЋР вЂљР В РЎвЂўР В Р’В»Р РЋР Р‰ Р В Р вЂ¦Р В Р’Вµ Р В РўвЂР В РЎвЂўР В Р’В»Р В Р’В¶Р В Р’ВµР В Р вЂ¦ Р РЋР С“Р В РЎвЂўР В Р’В·Р В РўвЂР В Р’В°Р В Р вЂ Р В Р’В°Р РЋРІР‚С™Р РЋР Р‰ Р РЋР С“Р В Р’ВµР РЋР С“Р РЋР С“Р В РЎвЂР РЋР вЂ№",
      ).toBeNull();

      const lists = await context.get("/api/proposals", { failOnStatusCode: false });
      expect(lists.status(), "Р В Р’В±Р В Р’ВµР В Р’В· Р РЋР С“Р В Р’ВµР РЋР С“Р РЋР С“Р В РЎвЂР В РЎвЂ API Р В Р вЂ¦Р В Р’ВµР В РўвЂР В РЎвЂўР РЋР С“Р РЋРІР‚С™Р РЋРЎвЂњР В РЎвЂ”Р В Р’ВµР В Р вЂ¦").toBe(401);
    } finally {
      await context.dispose();
    }
  });
});

/* -------------------------------------------------------------------------- */
/* helpers                                                                    */
/* -------------------------------------------------------------------------- */

function extractIds(data: unknown): string[] {
  if (!data || typeof data !== "object") {
    return [];
  }

  const items = (data as { items?: unknown }).items;

  if (!Array.isArray(items)) {
    return [];
  }

  return items
    .map((item) => (item && typeof item === "object" ? (item as { id?: unknown }).id : undefined))
    .filter((id): id is string => typeof id === "string");
}

type ProposalLike = { id?: string; workspaceId?: string };

function proposalItems(data: unknown): ProposalLike[] {
  if (!data || typeof data !== "object") {
    return [];
  }

  const items = (data as { items?: unknown }).items;

  if (!Array.isArray(items)) {
    return [];
  }

  return items as ProposalLike[];
}
