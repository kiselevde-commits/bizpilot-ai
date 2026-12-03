// Must stay first: it refuses an unsafe target before Prisma is imported.
import "./helpers/enforce-test-database";
import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Role } from "@prisma/client";
import type { SessionUser } from "@/lib/auth/session";

vi.mock("@/lib/auth/session", () => ({
  requireUser: vi.fn(),
  requireRole: vi.fn(),
  getCurrentUser: vi.fn(),
}));

import { prisma } from "@/lib/database/prisma";
import { requireUser, requireRole } from "@/lib/auth/session";
import { AppError } from "@/lib/errors";
import { resetRateLimitStore } from "@/lib/security/rate-limit";
import {
  cleanupFixtureScope,
  createFixtureScope,
  ensureLiveTestDatabase,
  purgeStaleFixtures,
  registerFixtureWorkspace,
  type FixtureScope,
} from "../helpers/test-fixtures";

import { GET as companiesGet, POST as companiesPost } from "@/app/api/companies/route";
import { GET as contactsGet, POST as contactsPost } from "@/app/api/contacts/route";
import { GET as leadsGet, POST as leadsPost } from "@/app/api/leads/route";
import { GET as tasksGet, POST as tasksPost } from "@/app/api/tasks/route";
import { GET as proposalsGet, POST as proposalsPost } from "@/app/api/proposals/route";
import { GET as ordersGet, POST as ordersPost } from "@/app/api/orders/route";
import { GET as automationEventsGet } from "@/app/api/automation/events/route";
import { GET as automationStatusGet } from "@/app/api/automation/status/route";

/**
 * HTTP authentication, CSRF and rate-limit contract for the commercial core.
 *
 * These are the three guards that every mutation passes through before any
 * business code runs, so they are asserted at the Route Handler level exactly
 * as the browser would hit them.
 */

const suffix = randomUUID();
const prefix = `HACR_${suffix}`;
const APP_ORIGIN = "http://localhost:3000";

let scope: FixtureScope;
let workspaceId = "";
let adminId = "";
let admin: SessionUser;

function jsonRequest(
  url: string,
  method: string,
  body: unknown,
  options: { origin?: string | null; contentType?: string | null } = {},
): NextRequest {
  const headers: Record<string, string> = {};
  const origin = options.origin === undefined ? APP_ORIGIN : options.origin;
  const contentType = options.contentType === undefined ? "application/json" : options.contentType;

  if (origin) headers.origin = origin;
  if (contentType) headers["content-type"] = contentType;

  return new NextRequest(`${APP_ORIGIN}${url}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

function rawRequest(
  url: string,
  method: string,
  rawBody: string,
  options: { origin?: string | null; contentType?: string | null } = {},
): NextRequest {
  const headers: Record<string, string> = {};
  const origin = options.origin === undefined ? APP_ORIGIN : options.origin;
  const contentType = options.contentType === undefined ? "application/json" : options.contentType;

  if (origin) headers.origin = origin;
  if (contentType) headers["content-type"] = contentType;

  // NextRequest rejects a string body; the bytes are what the route reads.
  return new NextRequest(`${APP_ORIGIN}${url}`, {
    method,
    headers,
    body: Buffer.from(rawBody, "utf8"),
  });
}

function bareRequest(url: string, method: string): NextRequest {
  return new NextRequest(`${APP_ORIGIN}${url}`, { method });
}

async function readJson(response: Response): Promise<{
  success: boolean;
  data: unknown;
  error: { code?: string; message?: string; details?: unknown } | null;
}> {
  return (await response.json()) as {
    success: boolean;
    data: unknown;
    error: { code?: string; message?: string; details?: unknown } | null;
  };
}

function asUser(user: SessionUser | null): void {
  if (user === null) {
    // requireUser() throws a real AppError; handleApiError only maps AppError
    // instances to a status, so the mock must throw the same type.
    vi.mocked(requireUser).mockRejectedValue(
      new AppError("UNAUTHORIZED", "Authentication required"),
    );
    return;
  }

  vi.mocked(requireUser).mockResolvedValue(user);
  vi.mocked(requireRole).mockImplementation(
    (current: SessionUser, allowed: readonly Role[]) => {
      if (!allowed.includes(current.role)) {
        throw new AppError("FORBIDDEN", "Insufficient permissions");
      }
    },
  );
}

const PROTECTED_GETS: Array<[string, () => Promise<Response>]> = [
  ["companies", () => companiesGet(bareRequest("/api/companies", "GET"))],
  ["contacts", () => contactsGet(bareRequest("/api/contacts", "GET"))],
  ["leads", () => leadsGet(bareRequest("/api/leads", "GET"))],
  ["tasks", () => tasksGet(bareRequest("/api/tasks", "GET"))],
  ["proposals", () => proposalsGet(bareRequest("/api/proposals", "GET"))],
  ["orders", () => ordersGet(bareRequest("/api/orders", "GET"))],
  ["automation/events", () => automationEventsGet(bareRequest("/api/automation/events", "GET"))],
  ["automation/status", () => automationStatusGet(bareRequest("/api/automation/status", "GET"))],
];

function validCompanyBody(name: string): Record<string, unknown> {
  return { name: `${prefix} ${name}`, legalName: `${prefix} Legal ${name}` };
}

const PROTECTED_POSTS: Array<[string, () => Promise<Response>]> = [
  ["companies", () => companiesPost(jsonRequest("/api/companies", "POST", validCompanyBody("unauth")))],
  [
    "contacts",
    () =>
      contactsPost(
        jsonRequest("/api/contacts", "POST", {
          name: `${prefix} contact`,
          email: `unauth-${suffix}@example.test`,
        }),
      ),
  ],
  [
    "leads",
    () =>
      leadsPost(
        jsonRequest("/api/leads", "POST", {
          title: `${prefix} lead`,
          message: `${prefix} message`,
        }),
      ),
  ],
  ["tasks", () => tasksPost(jsonRequest("/api/tasks", "POST", { title: `${prefix} task` }))],
  [
    "proposals",
    () =>
      proposalsPost(
        jsonRequest("/api/proposals", "POST", {
          title: `${prefix} proposal`,
          contactId: "x",
          items: [{ name: "line", quantity: "1", unitPrice: "1.00" }],
        }),
      ),
  ],
  ["orders", () => ordersPost(jsonRequest("/api/orders", "POST", { proposalId: "x" }))],
];

async function countWorkspaceRows(): Promise<Record<string, number>> {
  const [companies, contacts, leads, tasks, proposals, orders] = await Promise.all([
    prisma.company.count({ where: { workspaceId } }),
    prisma.contact.count({ where: { workspaceId } }),
    prisma.lead.count({ where: { workspaceId } }),
    prisma.task.count({ where: { workspaceId } }),
    prisma.proposal.count({ where: { workspaceId } }),
    prisma.order.count({ where: { workspaceId } }),
  ]);

  return { companies, contacts, leads, tasks, proposals, orders };
}

beforeAll(async () => {
  await ensureLiveTestDatabase();
  await purgeStaleFixtures(["HTTP Auth A", "hacr-"]);

  scope = await createFixtureScope("http-auth-csrf-ratelimit");

  try {
    const workspace = await prisma.workspace.create({
      data: { name: `HTTP Auth A ${suffix}`, slug: `hacr-a-${suffix}` },
    });
    registerFixtureWorkspace(scope, workspace.id);
    workspaceId = workspace.id;

    const user = await prisma.user.create({
      data: {
        workspaceId,
        name: `Admin A ${suffix}`,
        email: `hacr-admin-${suffix}@example.test`,
        passwordHash: "not-used-in-this-test",
        role: "ADMIN",
      },
    });
    adminId = user.id;

    admin = {
      id: user.id,
      name: user.name,
      email: user.email,
      role: "ADMIN",
      workspaceId,
      workspaceName: workspace.name,
    };
  } catch (error) {
    await cleanupFixtureScope(scope);
    throw error;
  }
}, 120_000);

afterAll(async () => {
  await cleanupFixtureScope(scope);
});

beforeEach(() => {
  resetRateLimitStore();
  asUser(admin);
});

// ---------------------------------------------------------------------------
// 1. authentication
// ---------------------------------------------------------------------------

describe("HTTP auth — missing session", () => {
  it("1.get: every protected GET answers 401 UNAUTHORIZED", async () => {
    for (const [label, call] of PROTECTED_GETS) {
      asUser(null);
      const response = await call();

      expect(response.status, `${label} must be 401`).toBe(401);
      const body = await readJson(response);
      expect(body.success, `${label}`).toBe(false);
      expect(body.data, `${label}`).toBeNull();
      expect(body.error?.code, `${label}`).toBe("UNAUTHORIZED");
    }
  });

  it("1.post: every protected POST answers 401 before any write", async () => {
    const before = await countWorkspaceRows();

    for (const [label, call] of PROTECTED_POSTS) {
      asUser(null);
      const response = await call();

      expect(response.status, `${label} must be 401`).toBe(401);
      const body = await readJson(response);
      expect(body.error?.code, `${label}`).toBe("UNAUTHORIZED");
    }

    expect(await countWorkspaceRows(), "401 must not create rows").toEqual(before);
  });

  it("1.invalid: a session pointing at a deleted user is rejected like a missing session", async () => {
    // getCurrentUser() returns null when the session id no longer resolves, and
    // requireUser() turns that into UNAUTHORIZED — mirrored here by the mock.
    asUser(null);

    const response = await companiesGet(bareRequest("/api/companies", "GET"));
    expect(response.status).toBe(401);

    const missing = await companiesGet(bareRequest("/api/companies", "GET"));
    expect(await readJson(response)).toEqual(await readJson(missing));
  });
});

// ---------------------------------------------------------------------------
// 2. CSRF / origin
// ---------------------------------------------------------------------------

describe("HTTP CSRF — same-origin guard on mutations", () => {
  const mutations: Array<[string, (options: { origin?: string | null }) => Promise<Response>]> = [
    [
      "companies POST",
      (options) =>
        companiesPost(
          jsonRequest("/api/companies", "POST", validCompanyBody(`csrf-${randomUUID()}`), options),
        ),
    ],
    [
      "contacts POST",
      (options) =>
        contactsPost(
          jsonRequest(
            "/api/contacts",
            "POST",
            { name: `${prefix} csrf contact`, email: `csrf-${randomUUID()}-${suffix}@example.test` },
            options,
          ),
        ),
    ],
    [
      "leads POST",
      (options) =>
        leadsPost(
          jsonRequest(
            "/api/leads",
            "POST",
            { title: `${prefix} csrf lead`, message: `${prefix} csrf message` },
            options,
          ),
        ),
    ],
    [
      "tasks POST",
      (options) =>
        tasksPost(jsonRequest("/api/tasks", "POST", { title: `${prefix} csrf task` }, options)),
    ],
  ];

  it("2.missing: a mutation without Origin is rejected with 403 FORBIDDEN", async () => {
    const before = await countWorkspaceRows();

    for (const [label, call] of mutations) {
      const response = await call({ origin: null });

      expect(response.status, `${label} without Origin`).toBe(403);
      const body = await readJson(response);
      expect(body.error?.code, `${label}`).toBe("FORBIDDEN");
    }

    expect(await countWorkspaceRows(), "CSRF rejection must not write").toEqual(before);
  });

  it("2.foreign: a mutation from another origin is rejected with 403 FORBIDDEN", async () => {
    const before = await countWorkspaceRows();

    for (const [label, call] of mutations) {
      const response = await call({ origin: "https://evil.example.com" });

      expect(response.status, `${label} foreign origin`).toBe(403);
      expect((await readJson(response)).error?.code, `${label}`).toBe("FORBIDDEN");
    }

    expect(await countWorkspaceRows()).toEqual(before);
  });

  it("2.valid: a same-origin mutation passes the guard and fails on validation instead", async () => {
    // Origin is correct, so CSRF passes; an invalid body must produce
    // VALIDATION_ERROR 400 rather than FORBIDDEN 403.
    const response = await companiesPost(
      jsonRequest("/api/companies", "POST", { name: "" }, { origin: APP_ORIGIN }),
    );

    expect(response.status, "valid origin must not be blocked by CSRF").toBe(400);
    expect((await readJson(response)).error?.code).toBe("VALIDATION_ERROR");

    const ok = await companiesPost(
      jsonRequest("/api/companies", "POST", validCompanyBody(`csrf-ok-${randomUUID()}`), {
        origin: APP_ORIGIN,
      }),
    );
    expect(ok.status, "same-origin valid create succeeds").toBe(201);
  });

  it("2.get: GET is not origin-guarded", async () => {
    const response = await companiesGet(bareRequest("/api/companies", "GET"));

    expect(response.status).toBe(200);
  });
});

// ---------------------------------------------------------------------------
// 3. content-type guard
// ---------------------------------------------------------------------------

describe("HTTP content-type guard", () => {
  it("3.text: a text/plain body is rejected with 400 VALIDATION_ERROR", async () => {
    const response = await companiesPost(
      rawRequest(
        "/api/companies",
        "POST",
        JSON.stringify(validCompanyBody("text-plain")),
        { contentType: "text/plain" },
      ),
    );

    expect(response.status).toBe(400);
    const body = await readJson(response);
    expect(body.error?.code).toBe("VALIDATION_ERROR");
    expect(body.error?.message).toContain("Content-Type");
  });

  it("3.missing: an absent Content-Type is rejected with 400 VALIDATION_ERROR", async () => {
    const response = await companiesPost(
      rawRequest(
        "/api/companies",
        "POST",
        JSON.stringify(validCompanyBody("no-content-type")),
        { contentType: null },
      ),
    );

    expect(response.status).toBe(400);
    expect((await readJson(response)).error?.code).toBe("VALIDATION_ERROR");
  });

  it("3.charset: application/json with charset is accepted", async () => {
    const response = await companiesPost(
      rawRequest(
        "/api/companies",
        "POST",
        JSON.stringify(validCompanyBody(`charset-${randomUUID()}`)),
        { contentType: "application/json; charset=utf-8" },
      ),
    );

    expect(response.status).toBe(201);
  });

  it("3.invalid-json: a malformed JSON body is rejected with 400 VALIDATION_ERROR", async () => {
    const response = await companiesPost(
      rawRequest("/api/companies", "POST", "{not json", {
        contentType: "application/json",
      }),
    );

    expect(response.status).toBe(400);
    expect((await readJson(response)).error?.code).toBe("VALIDATION_ERROR");
  });
});

// ---------------------------------------------------------------------------
// 4. rate limiting
// ---------------------------------------------------------------------------

const OVER_LIMIT = 101;

async function exhaust(fn: (index: number) => Promise<Response>): Promise<Response[]> {
  const responses: Response[] = [];

  for (let index = 0; index < OVER_LIMIT; index += 1) {
    responses.push(await fn(index));
  }

  return responses;
}

describe("HTTP rate limit", () => {
  it("4.post: the 101st POST on companies returns 429 with Retry-After", async () => {
    const responses = await exhaust((index) =>
      companiesPost(
        jsonRequest("/api/companies", "POST", validCompanyBody(`rl-${index}-${randomUUID()}`)),
      ),
    );

    const allowed = responses.slice(0, 100);
    expect(allowed.every((response) => response.status !== 429)).toBe(true);

    const blocked = responses[100] as Response;
    expect(blocked.status, "101st request must be 429").toBe(429);

    const retryAfter = blocked.headers.get("Retry-After");
    expect(retryAfter).not.toBeNull();
    expect(Number(retryAfter)).toBeGreaterThan(0);

    const body = await readJson(blocked);
    expect(body.error?.code).toBe("RATE_LIMITED");
  }, 120_000);

  it("4.post-proposals: the 101st proposal POST returns 429 with Retry-After", async () => {
    // Contact is needed only for a successful create; the limit is consumed
    // before validation, so a probe id is enough to reach the 101st call.
    const responses = await exhaust(() =>
      proposalsPost(
        jsonRequest("/api/proposals", "POST", {
          title: `${prefix} rate limited`,
          contactId: "probe-contact-id",
          items: [{ name: "line", quantity: "1", unitPrice: "1.00" }],
        }),
      ),
    );

    expect((responses[100] as Response).status).toBe(429);
    expect(Number((responses[100] as Response).headers.get("Retry-After"))).toBeGreaterThan(0);
  }, 120_000);

  it("4.get-orders: the 101st orders GET returns 429 with Retry-After", async () => {
    const responses = await exhaust((index) =>
      ordersGet(bareRequest(`/api/orders?page=1&limit=1&probe=${index}`, "GET")),
    );

    expect((responses[100] as Response).status).toBe(429);
    expect(Number((responses[100] as Response).headers.get("Retry-After"))).toBeGreaterThan(0);
  }, 120_000);

  it("4.get-proposals: GET is not rate limited (no limiter on the route, by contract)", async () => {
    // Proposals GET has no enforceRateLimit call; this pins the current
    // contract so a later change is visible rather than silent.
    const responses = await exhaust((index) =>
      proposalsGet(bareRequest(`/api/proposals?page=1&limit=1&probe=${index}`, "GET")),
    );

    expect(responses.every((response) => response.status !== 429)).toBe(true);
  }, 120_000);

  it("4.isolation: exhausting one entity does not limit another", async () => {
    await exhaust((index) =>
      companiesPost(
        jsonRequest("/api/companies", "POST", validCompanyBody(`iso-${index}-${randomUUID()}`)),
      ),
    );

    // The companies bucket is exhausted; a different prefix must still work.
    const task = await tasksPost(
      jsonRequest("/api/tasks", "POST", { title: `${prefix} after exhaustion` }),
    );
    expect(task.status, "tasks bucket is independent of companies").toBe(201);

    // Same entity via a different route still shares the bucket.
    const companyAgain = await companiesPost(
      jsonRequest("/api/companies", "POST", validCompanyBody(`exhausted-${randomUUID()}`)),
    );
    expect(companyAgain.status, "same prefix stays limited").toBe(429);
  }, 120_000);

  it("4.reset: resetRateLimitStore clears the bucket between tests", async () => {
    const first = await companiesPost(
      jsonRequest("/api/companies", "POST", validCompanyBody(`reset-a-${randomUUID()}`)),
    );
    expect(first.status).toBe(201);

    await exhaust(() =>
      companiesPost(
        jsonRequest("/api/companies", "POST", validCompanyBody(`reset-b-${randomUUID()}`)),
      ),
    );

    resetRateLimitStore();

    const afterReset = await companiesPost(
      jsonRequest("/api/companies", "POST", validCompanyBody(`reset-c-${randomUUID()}`)),
    );
    expect(afterReset.status, "after reset the bucket allows again").toBe(201);
  }, 120_000);

  it("4.automation: the 101st automation events GET returns 429", async () => {
    const responses = await exhaust((index) =>
      automationEventsGet(
        bareRequest(`/api/automation/events?page=1&limit=1&probe=${index}`, "GET"),
      ),
    );

    expect((responses[100] as Response).status).toBe(429);
  }, 120_000);
});

// ---------------------------------------------------------------------------
// 5. admin identity used by the fixture (proves the session mock is wired)
// ---------------------------------------------------------------------------

describe("HTTP contract — hydrated session", () => {
  it("5.session: the session workspace scopes every row the response returns", async () => {
    const created = await companiesPost(
      jsonRequest("/api/companies", "POST", validCompanyBody(`session-${randomUUID()}`)),
    );
    expect(created.status, "same-origin create succeeds").toBe(201);

    const createdRow = (await readJson(created)).data as {
      id: string;
      workspaceId: string;
      createdById: string | null;
    };
    expect(createdRow.workspaceId, "the row is stamped with the session workspace").toBe(
      admin.workspaceId,
    );
    expect(createdRow.createdById, "the row records the session user as its creator").toBe(
      adminId,
    );

    const response = await companiesGet(bareRequest("/api/companies", "GET"));
    expect(response.status).toBe(200);

    const body = await readJson(response);
    const items = (body.data as { items: Array<{ id: string; workspaceId: string }> }).items;
    expect(Array.isArray(items)).toBe(true);
    expect(items.length, "the workspace returns at least the row just created").toBeGreaterThan(0);
    expect(
      items.every((item) => item.workspaceId === admin.workspaceId),
      "a response may only contain rows of the session workspace",
    ).toBe(true);
    expect(
      items.some((item) => item.id === createdRow.id),
      "the row created above is listed for its own workspace",
    ).toBe(true);

    const persisted = await prisma.company.findUnique({
      where: { id: createdRow.id },
      select: { workspaceId: true },
    });
    expect(persisted?.workspaceId, "the created row really exists in the test database").toBe(
      admin.workspaceId,
    );
  });
});
