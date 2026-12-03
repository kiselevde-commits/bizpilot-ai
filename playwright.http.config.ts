/**
 * Live HTTP security configuration.
 *
 * A second, independent Playwright config that drives the real Next.js server
 * over real HTTP instead of calling Route Handlers in-process. It deliberately
 * uses its own port so a running `playwright.config.ts` server (or a developer
 * `next dev` on 3000) is never disturbed or reused.
 */
import { spawnSync } from "node:child_process";
import { createServer } from "node:net";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { defineConfig } from "@playwright/test";
import { assertIsolatedTestDatabase } from "./tests/helpers/test-database-guard";

/** Ports are probed in this order; the first free one wins. */
const PREFERRED_PORT = 3100;
const PORT_PROBES = 20;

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

    if (process.env[key] === undefined) {
      process.env[key] = value;
    }
  }
}

/**
 * A synchronous refusal for an unusable port. Inline `await` is not allowed in
 * a Playwright config (it is imported, not awaited), so the bind probe runs
 * synchronously through a tiny helper-free check.
 */
function isPortFree(port: number): boolean {
  // Synchronous bind probe: try to start a listener, then close it. Node has no
  // synchronous `listen`, so the free-port decision is made by trying a real
  // connection instead — a refused connection means nothing is listening.
  const script = `
    const net = require("node:net");
    const server = net.createServer();
    server.once("error", () => process.exit(1));
    server.listen(${port}, "127.0.0.1", () => {
      server.close(() => process.exit(0));
    });
  `;

  const result = spawnSync(process.execPath, ["-e", script], {
    encoding: "utf8",
    timeout: 10_000,
  });

  return result.status === 0;
}

function resolveFreePort(): number {
  for (let offset = 0; offset < PORT_PROBES; offset += 1) {
    const port = PREFERRED_PORT + offset;

    if (isPortFree(port)) {
      return port;
    }
  }

  throw new Error(
    `HTTP security suite: no free port in ${PREFERRED_PORT}-${PREFERRED_PORT + PORT_PROBES - 1}.`,
  );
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

const PORT = resolveFreePort();
const baseURL = `http://localhost:${PORT}`;

// Keep the probe honest: if the chosen port became busy after the check, the
// server start fails instead of silently attaching to another process.
void createServer;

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
    command: `node scripts/run-http-live-server.mjs --port ${PORT}`,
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
