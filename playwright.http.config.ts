/**
 * Live HTTP security configuration.
 *
 * A second, independent Playwright config that drives the real Next.js server
 * over real HTTP instead of calling Route Handlers in-process. It deliberately
 * uses its own fixed port so a running `playwright.config.ts` server (or a
 * developer `next dev` on 3000) is never disturbed or reused.
 *
 * Port policy (C5b, 2026-12-06): the port is FIXED, never probed.
 *
 * The previous version picked the first free port in 3100..3119 at config load
 * time. In CI (ubuntu-latest) that produced a real mismatch: the webServer
 * plugin started the server on 3100 ("Starting WebServer process ... --port
 * 3100", health 200 on :3100), while `use.baseURL` resolved to 3101 and every
 * test request went to 3101 (ECONNREFUSED ::1:3101 / 127.0.0.1:3101).
 * Evidence: run 47573711711, job log lines "Starting WebServer process ...
 * --port 3100" and "→ GET http://localhost:3101/api/auth/csrf".
 *
 * A config that re-evaluates the port on every load can never keep
 * `use.baseURL` and `webServer.url` in agreement, so probing is removed
 * entirely: `PORT` is a pure function of the environment, and a busy port is a
 * hard failure. Fail-closed is the point — a silent fallback to another port is
 * exactly the failure mode this file used to have.
 *
 * Override with `HTTP_LIVE_PORT` for a developer machine where 3100 is busy.
 */
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { defineConfig } from "@playwright/test";
import { assertIsolatedTestDatabase } from "./tests/helpers/test-database-guard";

/** The only port this suite ever listens on unless HTTP_LIVE_PORT is set. */
const DEFAULT_PORT = 3100;

const HEALTH_PATH = "/api/ai/health";

function loadDotEnv(): void {
  const file = resolve(process.cwd(), ".env.test");

  if (!existsSync(file)) {
    return;
  }

  for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
    const match = /^\s*([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(line);

    if (!match) {
      continue;
    }

    const key = match[1];
    let value = match[2] ?? "";

    if (typeof key !== "string") {
      continue;
    }

    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }

    // Never overwrite an already-exported value: CI supplies DATABASE_URL and
    // friends through the job env, and .env.test carries only local defaults.
    if (process.env[key] === undefined) {
      process.env[key] = value;
    }
  }
}

/**
 * Deterministic port: no probing, no fallback.
 *
 * A busy port makes Playwright's webServer readiness probe fail with an
 * explicit message instead of silently migrating the suite to another port.
 */
function resolvePort(raw: string | undefined): number {
  const value = (raw ?? "").trim();

  if (value === "") {
    return DEFAULT_PORT;
  }

  const port = Number(value);

  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(
      `HTTP security suite: HTTP_LIVE_PORT must be an integer in 1..65535 (got ${JSON.stringify(raw)}).`,
    );
  }

  return port;
}

loadDotEnv();

const testDatabaseUrl = process.env.TEST_DATABASE_URL?.trim();

if (!testDatabaseUrl) {
  throw new Error(
    "HTTP security suite: TEST_DATABASE_URL is required. It must point at the isolated test database.",
  );
}

// Fail closed before any server can start with an unsafe target.
assertIsolatedTestDatabase({
  DATABASE_URL: testDatabaseUrl,
  TEST_DATABASE_URL: testDatabaseUrl,
  NODE_ENV: process.env.NODE_ENV,
});

const port = resolvePort(process.env.HTTP_LIVE_PORT);
const baseURL = `http://localhost:${port}`;

// One origin for both the tests and the readiness probe, computed once so
// `use.baseURL` and `webServer.url` can never disagree.
process.env.PLAYWRIGHT_TEST_BASE_URL = baseURL;

export default defineConfig({
  testDir: "./tests/http-live",
  // Several live-HTTP suites share this directory. All of them are listed so
  // that neither one silently disappears from the config; run a single suite by
  // passing its explicit path, e.g.
  //   pnpm exec playwright test --config=playwright.http.config.ts \
  //     tests/http-live/security.spec.ts
  testMatch: ["security.spec.ts", "e2e-commercial-flow.spec.ts"],
  fullyParallel: false,
  workers: 1,
  forbidOnly: true,
  retries: 0,
  timeout: 120_000,
  expect: { timeout: 15_000 },
  reporter: [["list"]],
  outputDir: "test-results/http-live",
  use: {
    baseURL,
    // No default `x-forwarded-for` here on purpose. Credentials sign-in is
    // rate limited per client IP (5 attempts / 15 min), so a single shared IP
    // would exhaust the sign-in bucket after the fifth login and every later
    // test would receive `CredentialsSignin` instead of a session. Each test
    // therefore passes its own client address per request.
    locale: "ru-RU",
    timezoneId: "Europe/Moscow",
    actionTimeout: 20_000,
  },
  webServer: {
    // `next dev` is never started directly here: Next.js loads `.env.local`
    // itself in development mode, and that file holds a `DATABASE_URL` pointing
    // at an unreachable port, so Prisma inside the server process would fail
    // with "Can't reach database server at 127.0.0.1:55432" no matter what
    // `env` is passed. The runner below starts Next.js with `NODE_ENV=test`
    // (Next.js then loads `.env.test` instead of `.env.local`) and pins the
    // validated target into the child environment.
    command: `node scripts/run-http-live-server.mjs --port ${port}`,
    url: `${baseURL}${HEALTH_PATH}`,
    reuseExistingServer: false,
    timeout: 300_000,
    env: {
      DATABASE_URL: testDatabaseUrl,
      TEST_DATABASE_URL: testDatabaseUrl,
      AUTH_URL: baseURL,
      AUTH_TRUST_HOST: "true",
      APP_BASE_URL: baseURL,
      AI_PROVIDER: "mock",
      ALLOW_MOCK_AI: "true",
    },
  },
});
