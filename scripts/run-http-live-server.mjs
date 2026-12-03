#!/usr/bin/env node
/**
 * Launches the Next.js dev server for the live-HTTP Playwright suites against
 * the isolated test database, and guarantees that the process which actually
 * talks to Prisma cannot pick up `.env.local` or `.env`.
 *
 * Why this script exists: Next.js loads env files itself, and the file set it
 * loads depends on `NODE_ENV` (`@next/env` `loadEnvConfig`):
 *
 *   NODE_ENV=test         -> .env.test, .env.local, .env.test.local, .env
 *   NODE_ENV=development  -> .env.development(.local), .env.local, .env.development, .env
 *
 * `.env.local` is loaded first by `.env.local`-capable modes and holds a
 * `DATABASE_URL` pointing at an unreachable port, which is why a plain
 * `next dev` ignores `webServer.env` and Prisma fails with
 * "Can't reach database server at 127.0.0.1:55432".
 *
 * The reliable mechanism is therefore to run with `NODE_ENV=test` AND to pin
 * every variable the server needs into the child environment, which
 * `@next/env` never overrides (it skips keys already present in
 * `process.env`). `.env.local` is not in the test-mode file list at all.
 *
 * Fail-closed: the resolved target is verified to be exactly
 * 127.0.0.1:54329/bizpilot_test before a child process is spawned. Anything
 * else exits 1 without starting a server. Connection strings and secrets are
 * never printed.
 *
 * Usage: node scripts/run-http-live-server.mjs --port <port>
 */
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ENV_FILE = path.join(ROOT, ".env.test");

/** The only database the live HTTP suites may use. */
const EXPECTED = {
  host: "127.0.0.1",
  port: "54329",
  database: "bizpilot_test",
};

function fail(message) {
  console.error(`run-http-live-server: FAIL - ${message}`);
  process.exit(1);
}

function parseEnvFile(file) {
  const out = {};
  const raw = readFileSync(file, "utf8").replace(/^\uFEFF/, "");

  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();

    if (!trimmed || trimmed.startsWith("#")) continue;

    const eq = trimmed.indexOf("=");
    if (eq === -1) continue;

    const key = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();

    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }

    out[key] = value;
  }

  return out;
}

/** Host/port/db of a URL, never credentials. */
function describeTarget(url) {
  if (!url) return "<unset>";

  try {
    const parsed = new URL(url);
    const database = decodeURIComponent(parsed.pathname.replace(/^\/+/, ""));
    return `${parsed.hostname}:${parsed.port || "5432"}/${database}`;
  } catch {
    return "<invalid url>";
  }
}

function assertTestTarget(label, url) {
  if (!url) {
    fail(`${label} is not set in .env.test.`);
  }

  let parsed;

  try {
    parsed = new URL(url);
  } catch {
    fail(`${label} is not a valid URL.`);
  }

  if (parsed.protocol !== "postgresql:" && parsed.protocol !== "postgres:") {
    fail(`${label} must use the postgres:// or postgresql:// protocol.`);
  }

  const host = parsed.hostname.toLowerCase();
  const port = parsed.port || "5432";
  const database = decodeURIComponent(parsed.pathname.replace(/^\/+/, "")).trim();

  if (host !== EXPECTED.host || port !== EXPECTED.port || database !== EXPECTED.database) {
    fail(
      `${label} must target ${EXPECTED.host}:${EXPECTED.port}/${EXPECTED.database} ` +
        `(got: ${describeTarget(url)}).`,
    );
  }
}

const portIndex = process.argv.indexOf("--port");
const port = portIndex === -1 ? "3100" : process.argv[portIndex + 1];

if (!/^\d+$/.test(port ?? "")) {
  fail("usage: node scripts/run-http-live-server.mjs --port <port>");
}

if (!existsSync(ENV_FILE)) {
  fail(".env.test is missing. The live HTTP server must be explicit about its database.");
}

const fileEnv = parseEnvFile(ENV_FILE);

assertTestTarget("DATABASE_URL", fileEnv.DATABASE_URL);
assertTestTarget("TEST_DATABASE_URL", fileEnv.TEST_DATABASE_URL);

const baseUrl = `http://localhost:${port}`;

/**
 * The child environment is a fresh copy of what Playwright handed over, with
 * the whole `.env.test` file applied on top. Keys from `.env.test` win here so
 * a stale shell export cannot redirect the server, and `@next/env` will not
 * overwrite any of them from `.env` either (it never overrides present keys).
 */
const childEnv = {
  ...process.env,
  ...fileEnv,
  NODE_ENV: "test",
  DATABASE_URL: fileEnv.DATABASE_URL,
  SHADOW_DATABASE_URL: fileEnv.SHADOW_DATABASE_URL,
  AUTH_URL: baseUrl,
  AUTH_TRUST_HOST: "true",
  APP_BASE_URL: baseUrl,
  BIZPILOT_BASE_URL: baseUrl,
  AI_PROVIDER: "mock",
  ALLOW_MOCK_AI: "true",
};

// Belt and braces: nothing downstream may inherit a URL that was not validated.
if (childEnv.DATABASE_URL !== childEnv.TEST_DATABASE_URL) {
  fail("DATABASE_URL must match TEST_DATABASE_URL exactly.");
}

console.log(
  `run-http-live-server: NODE_ENV=test DATABASE_URL -> ${describeTarget(childEnv.DATABASE_URL)} ` +
    `port=${port} (env files: .env.test)`,
);

const command = process.platform === "win32" ? "corepack.cmd" : "corepack";

const child = spawn(command, ["pnpm", "dev", "--port", port], {
  stdio: "inherit",
  cwd: ROOT,
  env: childEnv,
  shell: process.platform === "win32",
});

child.on("error", (error) => {
  fail(`failed to start "next dev": ${error.message}`);
});

// Playwright terminates the web server with a signal; forward it so the Next.js
// process tree is not left behind on the port.
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    child.kill(signal);
  });
}

child.on("exit", (code, signal) => {
  if (signal) {
    process.exit(0);
  }

  process.exit(code ?? 1);
});
