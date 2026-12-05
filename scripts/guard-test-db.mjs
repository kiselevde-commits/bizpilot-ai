#!/usr/bin/env node
/**
 * Fail-closed guard for the isolated BizPilot test database (Phase B).
 *
 * Aim: prove the test target is distinct from dev/prod before anything
 * destructive (migrations, integration tests, builds) is allowed to run. The
 * host may be localhost, 127.0.0.1 or a dedicated CI service alias; the exact
 * host/port is not asserted here -- that decision belongs to the guard in
 * tests/helpers/test-database-guard.ts. Locally the test cluster lives in
 * `.pg-test` on 127.0.0.1:54329, physically separated from the development
 * cluster on 127.0.0.1:5432. Every mismatch exits with code 1.
 *
 * Connection strings and passwords are never printed, so a failure cannot leak
 * credentials into logs.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ENV_FILE = path.join(ROOT, ".env.test");

/** Server-side COMMENT ON DATABASE value; the only accepted marker. */
export const TEST_DB_COMMENT = "bizpilot-test-env v1";

const EXPECTED = {
  database: "bizpilot_test",
  user: "bizpilot_test",
};

/**
 * Hosts an isolated test database may live on.
 *
 * keep in sync with tests/helpers/test-database-guard.ts ALLOWED_HOSTS --
 * `.mjs` cannot import the TypeScript module, so the list is repeated here.
 * `URL.hostname` keeps the IPv6 brackets, hence both forms are listed.
 */
const ALLOWED_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1", "postgres"]);

const DEV_TUPLE = {
  host: "127.0.0.1",
  port: "5432",
  database: "bizpilot",
  user: "bizpilot",
};

const TEST_MARKER = /(?:^|[_-])test(?:[_-]|$)/i;

function fail(message) {
  console.error(`Test DB guard: FAIL - ${message}`);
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

/** Parses a postgres URL without ever building a printable form of it. */
function parseTarget(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    fail("DATABASE_URL is not a valid URL.");
  }

  if (parsed.protocol !== "postgresql:" && parsed.protocol !== "postgres:") {
    fail("DATABASE_URL must use the postgres:// or postgresql:// protocol.");
  }

  const userInfo = parsed.username || "";
  let password = parsed.password || "";

  try {
    password = decodeURIComponent(password);
  } catch {
    fail("DATABASE_URL contains an invalid password encoding.");
  }

  const database = decodeURIComponent(parsed.pathname.replace(/^\/+/, "")).trim();

  return {
    host: parsed.hostname.toLowerCase(),
    port: parsed.port || "5432",
    database,
    user: decodeURIComponent(userInfo),
    password,
    schema: parsed.searchParams.get("schema")?.trim() || "public",
  };
}

function resolvePgBin() {
  if (process.env.PG_BIN) return process.env.PG_BIN;

  const candidates = [
    "F:\\Program Files\\PostgreSQL\\16\\bin",
    "C:\\Program Files\\PostgreSQL\\16\\bin",
    "/usr/lib/postgresql/16/bin",
  ];

  for (const dir of candidates) {
    if (existsSync(path.join(dir, process.platform === "win32" ? "psql.exe" : "psql"))) {
      return dir;
    }
  }

  fail("psql binary not found. Set PG_BIN to the PostgreSQL bin directory.");
}

function query(target, sql) {
  const bin = resolvePgBin();
  const psql = path.join(bin, process.platform === "win32" ? "psql.exe" : "psql");

  const result = spawnSync(
    psql,
    [
      "-h",
      target.host,
      "-p",
      target.port,
      "-U",
      target.user,
      "-d",
      target.database,
      "-A",
      "-t",
      "-v",
      "ON_ERROR_STOP=1",
      "-c",
      sql,
    ],
    {
      encoding: "utf8",
      env: { ...process.env, PGPASSWORD: target.password, PGCONNECT_TIMEOUT: "10" },
      timeout: 20_000,
    },
  );

  if (result.error) {
    fail(`could not execute psql (${result.error.code ?? "unknown error"}).`);
  }

  if (result.status !== 0) {
    // stderr from psql never contains the password, only the server message.
    const detail = (result.stderr || "").trim().split(/\r?\n/).filter(Boolean).pop();
    fail(`database connection rejected by the server${detail ? `: ${detail}` : "."}`);
  }

  return (result.stdout || "").trim();
}

function main() {
  if (!existsSync(ENV_FILE)) {
    fail(".env.test is missing. The test environment must be explicit.");
  }

  const fileEnv = parseEnvFile(ENV_FILE);

  // An explicitly exported variable wins, so a caller cannot be silently
  // redirected back to the file values.
  const databaseUrl = (process.env.DATABASE_URL || fileEnv.DATABASE_URL || "").trim();
  const testDatabaseUrl = (process.env.TEST_DATABASE_URL || fileEnv.TEST_DATABASE_URL || "").trim();

  if (!databaseUrl) fail("DATABASE_URL is not set.");
  if (!testDatabaseUrl) fail("TEST_DATABASE_URL is not set.");

  if (databaseUrl !== testDatabaseUrl) {
    fail("DATABASE_URL must exactly match TEST_DATABASE_URL.");
  }

  const target = parseTarget(databaseUrl);

  if (!ALLOWED_HOSTS.has(target.host)) {
    fail(
      "only local or dedicated test-service hosts are allowed (localhost, 127.0.0.1, IPv6 loopback, postgres).",
    );
  }

  if (target.database !== EXPECTED.database) {
    fail(`database must be ${EXPECTED.database} (got: ${target.database}).`);
  }

  if (target.user !== EXPECTED.user) {
    fail(`user must be ${EXPECTED.user} (got: ${target.user}).`);
  }

  if (target.schema !== "public") {
    fail(`schema must be public (got: ${target.schema}).`);
  }

  if (!TEST_MARKER.test(target.database)) {
    fail("the database name must contain an explicit 'test' marker.");
  }

  if (!TEST_MARKER.test(target.user)) {
    fail("the database role must contain an explicit 'test' marker.");
  }

  const sameAsDev =
    target.host === DEV_TUPLE.host &&
    target.port === DEV_TUPLE.port &&
    target.database === DEV_TUPLE.database &&
    target.user === DEV_TUPLE.user;

  if (sameAsDev) {
    fail("target is the development cluster; refusing to continue.");
  }

  if (target.port === DEV_TUPLE.port) {
    fail("port must not be the development cluster port 5432.");
  }

  // Live check: prove the server really is the marked test database.
  const row = query(
    target,
    "select current_database() || '|' || current_user || '|' || " +
      "coalesce(shobj_description(oid, 'pg_database'), '') " +
      "from pg_database where datname = current_database();",
  );

  const [db, user, comment] = row.split("|");

  if (db !== EXPECTED.database) {
    fail(`server reports database "${db}", expected "${EXPECTED.database}".`);
  }

  if (user !== EXPECTED.user) {
    fail(`server reports role "${user}", expected "${EXPECTED.user}".`);
  }

  if (comment !== TEST_DB_COMMENT) {
    fail(
      `database comment must be "${TEST_DB_COMMENT}" (got: ${
        comment ? `"${comment}"` : "none"
      }).`,
    );
  }

  console.log("Test DB guard: OK");
  console.log(`  host=${target.host} port=${target.port} db=${target.database} user=${target.user}`);
  console.log(`  schema=${target.schema} marker=test comment="${TEST_DB_COMMENT}"`);
}

main();
