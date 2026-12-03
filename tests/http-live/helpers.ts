/**
 * Live HTTP helpers for the security suite.
 *
 * These helpers never call Route Handlers in-process: every request goes over
 * real HTTP to the Next.js server Playwright started with
 * `DATABASE_URL=TEST_DATABASE_URL`. Identity is obtained from the real Auth.js
 * credentials flow, including its CSRF token exchange, so the session cookies
 * are exactly what a browser would receive.
 *
 * Cookies and session tokens are never logged, printed or included in an error
 * message.
 */
import { expect, type APIRequestContext, type APIResponse } from "@playwright/test";
import { request as playwrightRequest } from "@playwright/test";

export type DemoRole = "ADMIN" | "MANAGER" | "OPERATOR";

export const DEMO_EMAILS: Record<DemoRole, { email: string; name: string }> = {
  ADMIN: { email: "admin@demo.local", name: "Администратор Системы" },
  MANAGER: { email: "manager@demo.local", name: "Менеджер Проектов" },
  OPERATOR: { email: "operator@demo.local", name: "Оператор Отдела" },
};

export const ALL_ROLES: DemoRole[] = ["ADMIN", "MANAGER", "OPERATOR"];

/** Kept for symmetry with the E2E helper; never echoed in failure output. */
export function demoPassword(): string {
  const password = process.env.SEED_ADMIN_PASSWORD;

  if (!password) {
    throw new Error("SEED_ADMIN_PASSWORD is required by the live HTTP security suite.");
  }

  return password;
}

export type StorageState = Awaited<ReturnType<APIRequestContext["storageState"]>>;

export type LoginResult = {
  role: DemoRole;
  email: string;
  storageState: StorageState;
};

/**
 * Playwright's fixtures cannot clone themselves, so a fresh context is created
 * from the same base URL and independent cookie jars.
 *
 * `x-forwarded-for` is supplied per call: the app rate limits credentials
 * sign-in per client IP (5 attempts / 15 minutes), so one shared address would
 * exhaust the sign-in bucket and turn later logins into `CredentialsSignin`
 * failures instead of sessions.
 */
async function newAnonymousContext(
  baseURL: string | undefined,
  clientIp?: string,
): Promise<APIRequestContext> {
  return playwrightRequest.newContext({
    baseURL,
    extraHTTPHeaders: clientIp ? { "x-forwarded-for": clientIp } : undefined,
  });
}

let loginIpCounter = 0;

/**
 * Every login uses its own client address, so the suite never reaches the
 * per-IP sign-in limit while the limit itself stays fully enabled.
 */
function nextLoginIp(): string {
  loginIpCounter += 1;

  // Benchmarking range (198.18.0.0/15), distinct from the per-role API
  // addresses used by the security tests.
  return `198.19.0.${loginIpCounter}`;
}

/**
 * Reads the JSON body without failing on an empty/non-JSON payload: a security
 * regression may well return HTML, and the assertion — not the parse — should
 * report it.
 */
export async function readJsonBody(response: APIResponse): Promise<unknown> {
  const text = await response.text();

  if (text.trim() === "") {
    return null;
  }

  try {
    return JSON.parse(text) as unknown;
  } catch {
    return { __unparsed: text };
  }
}

export type Envelope =
  | { success: true; data: unknown; error: null }
  | { success: false; data: null; error: { code: string; message: string; details?: unknown } };

/**
 * Asserts the shared API envelope `{ success, data, error }` and returns it
 * narrowed, so callers can assert the code without re-parsing.
 */
export function expectEnvelope(body: unknown): Envelope {
  expect(body, "response must be a JSON object envelope").not.toBeNull();
  expect(typeof body, "response must be a JSON object envelope").toBe("object");
  expect(Array.isArray(body)).toBe(false);

  const envelope = body as Record<string, unknown>;

  expect(Object.keys(envelope)).toEqual(expect.arrayContaining(["success", "data", "error"]));
  expect(typeof envelope.success).toBe("boolean");

  if (envelope.success === false) {
    expect(envelope.data).toBeNull();
    expect(typeof envelope.error).toBe("object");
    expect(envelope.error).not.toBeNull();

    const error = envelope.error as Record<string, unknown>;

    expect(typeof error.code).toBe("string");
    expect(typeof error.message).toBe("string");
    expect(String(error.message).length).toBeGreaterThan(0);

    return envelope as unknown as Envelope;
  }

  expect(envelope.success).toBe(true);
  expect(envelope.error).toBeNull();

  return envelope as unknown as Envelope;
}

/** Patterns that must never appear in a client-visible error payload. */
const LEAK_PATTERNS: Array<[RegExp, string]> = [
  [/\bat\s+[\w$<>.]+\s*\(/, "stack frame"],
  [/[A-Za-z]:\\\\|\/(?:home|usr|var|app|src)\//, "absolute file path"],
  [/prisma/i, "prisma reference"],
  [/PrismaClient/, "PrismaClient reference"],
  [/SELECT[\s\S]{0,80}FROM/i, "SQL SELECT"],
  [/INSERT\s+INTO/i, "SQL INSERT"],
  [/node_modules/, "node_modules path"],
  [/P20\d\d/, "Prisma error code"],
  [/\.ts:\d+/, "source location"],
];

/** Asserts that no stack trace, SQL fragment, path or driver name leaked. */
export function expectNoLeak(body: unknown): void {
  const serialized = JSON.stringify(body) ?? "";

  for (const [pattern, label] of LEAK_PATTERNS) {
    expect(serialized, `response must not leak a ${label}`).not.toMatch(pattern);
  }
}

async function fetchCsrfToken(context: APIRequestContext): Promise<string> {
  const response = await context.get("/api/auth/csrf", { failOnStatusCode: false });
  expect(response.status(), "GET /api/auth/csrf").toBe(200);

  const body = (await response.json()) as { csrfToken?: unknown };
  expect(typeof body.csrfToken, "csrfToken must be issued").toBe("string");

  const token = body.csrfToken as string;
  expect(token.length).toBeGreaterThan(0);

  return token;
}

/**
 * Proves that the credentials flow really produced a session.
 *
 * A 302 from `/api/auth/callback/credentials` does not prove success: when the
 * server process happens to talk to a database the demo users do not exist in
 * (or cannot be reached at all), `authorize()` throws, Auth.js still redirects,
 * and every later request would fail with 401 — indistinguishable from a real
 * authorization regression. Checking `/api/auth/session` after the login turns
 * that misconfiguration into an explicit, immediate failure.
 */
async function assertSessionEstablished(
  context: APIRequestContext,
  role: DemoRole,
): Promise<void> {
  const response = await context.get("/api/auth/session", { failOnStatusCode: false });

  expect(response.status(), `GET /api/auth/session for ${role}`).toBe(200);

  const body = await readJsonBody(response);
  const session = body as { user?: { email?: unknown } | null } | null;
  const email = session?.user?.email;

  expect(
    typeof email === "string" ? email : null,
    `login for ${role} must establish a session: the live server is not using ` +
      `the test database (demo user missing) or Auth.js rejected the credentials`,
  ).toBe(DEMO_EMAILS[role].email);
}

/**
 * Logs in through the real Auth.js credentials endpoint and returns a context
 * that already carries the resulting session cookie.
 *
 * Auth.js requires a CSRF token bound to the pre-auth session cookie, so the
 * sequence is: GET `/api/auth/csrf` (issues cookie + token) → POST
 * `/api/auth/callback/credentials` with the token and the same cookie jar.
 * CSRF is never disabled and no cookie value is ever printed.
 */
export async function loginViaApi(
  baseURL: string | undefined,
  role: DemoRole,
): Promise<{ context: APIRequestContext; login: LoginResult }> {
  // A dedicated client address per login keeps the per-IP sign-in limit
  // (5 attempts / 15 min) from rejecting the suite own logins.
  const context = await newAnonymousContext(baseURL, nextLoginIp());

  const csrfToken = await fetchCsrfToken(context);

  const response = await context.post("/api/auth/callback/credentials", {
    form: {
      email: DEMO_EMAILS[role].email,
      password: demoPassword(),
      csrfToken,
      callbackUrl: "/dashboard",
      json: "true",
    },
    failOnStatusCode: false,
    maxRedirects: 0,
  });

  // Auth.js answers with a 302 to the callback URL, or a 200 JSON payload when
  // `json=true`; a 4xx means the credentials flow itself failed.
  expect(
    response.status(),
    `credentials callback for ${role} must not be rejected`,
  ).toBeLessThan(400);

  const storageState = await context.storageState();

  // Without a session cookie every later 401 would be indistinguishable from
  // "the test never logged in".
  expect(
    storageState.cookies.length,
    `login for ${role} must produce at least one cookie`,
  ).toBeGreaterThan(0);

  // Cookies alone can be a pre-auth jar, so the session itself is verified.
  await assertSessionEstablished(context, role);

  return {
    context,
    login: { role, email: DEMO_EMAILS[role].email, storageState },
  };
}

/**
 * Builds a request context carrying the cookies of one role. The caller owns
 * the context and must dispose it.
 */
export async function asRole(
  baseURL: string | undefined,
  role: DemoRole,
): Promise<APIRequestContext> {
  const { login } = await loginViaApi(baseURL, role);

  return playwrightRequest.newContext({ baseURL, storageState: login.storageState });
}

/** Absolute-origin helper so tests can build `Origin` headers explicitly. */
export function originOf(baseURL: string | undefined): string {
  if (!baseURL) {
    throw new Error("baseURL is required by the live HTTP security suite");
  }

  return new URL(baseURL).origin;
}

/** Bound on repeated mutations so a hung server cannot stall the suite. */
export const RATE_LIMIT_PROBES = 101;
