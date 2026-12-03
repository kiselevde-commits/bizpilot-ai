#!/usr/bin/env node
/**
 * Phase C: runs every integration file in its own Node process.
 *
 * Why a separate process per file: the Phase B investigation proved that the
 * "Can't reach database server" failures were not caused by the Prisma pool or
 * by `$disconnect()`, but by the test cluster's postmaster going away
 * (0xC0000142 crashes / `pg_ctl stop`). Running one file per process means a
 * crashed worker can only lose its own file, and it makes the per-file evidence
 * (exit code, row counts before/after, postmaster start time) unambiguous.
 *
 * Everything runs through `scripts/run-with-test-env.mjs`, so only `.env.test`
 * is ever in effect and the development database is never touched. The child
 * additionally receives an explicitly built environment
 * (`lib/test/runner-contract.ts::buildChildEnv`) instead of `process.env`, so a
 * `DATABASE_URL` exported in the parent shell cannot be inherited.
 *
 * Usage:
 *   node scripts/run-integration-isolated.mjs [--cycle N] [--only <substr>]
 *
 * Evidence rules (see tests/unit/integration-runner-contract.test.ts):
 *   - a file is PASS only when the process exited 0, was not killed, reported
 *     no failing tests and printed a Vitest tests summary;
 *   - a file that exceeds the per-file budget is killed and FAILs with exit
 *     code 124, so `summary.json` can never disagree with the file logs;
 *   - `summary.json` is written even when the cycle throws or is aborted, and
 *     it then carries a non-zero exit code.
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildChildEnv,
  decideFileVerdict,
  describeTarget,
  detectEnvLeaks,
  FILE_TIMEOUT_MS,
  INFRA_FAILURE_EXIT_CODE,
  parsePassedNames,
  parseVitestSummary,
  TIMEOUT_GRACE_MS,
} from "../lib/test/runner-contract.ts";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ENV_FILE = path.join(ROOT, ".env.test");
const INTEGRATION_DIR = path.join(ROOT, "tests", "integration");
const ENV_WRAPPER = path.join(ROOT, "scripts", "run-with-test-env.mjs");
const TMP_ROOT = path.join(process.env.TEMP ?? process.env.TMP ?? ROOT, "gigatool", "isolated");

const CONNECTION_FAILURE_MARKERS = [
  "Can't reach database server",
  "Can\u2019t reach database server",
  "P1001",
  "ECONNREFUSED",
  "ECONNRESET",
  "Connection terminated",
];

// ---------------------------------------------------------------------------
// args
// ---------------------------------------------------------------------------
const argv = process.argv.slice(2);

function argValue(name) {
  const index = argv.indexOf(name);
  return index === -1 ? undefined : argv[index + 1];
}

const cycleArg = argValue("--cycle");
const cycle = cycleArg ? Number.parseInt(cycleArg, 10) : 1;

if (!Number.isInteger(cycle) || cycle < 1) {
  console.error("run-integration-isolated: --cycle must be a positive integer.");
  process.exit(INFRA_FAILURE_EXIT_CODE);
}

const onlyFilter = argValue("--only");

// ---------------------------------------------------------------------------
// env (.env.test only; same parsing as the wrapper)
// ---------------------------------------------------------------------------
function parseEnvFile(file) {
  const out = {};
  const raw = readFileSync(file, "utf8").replace(/^\uFEFF/, "");

  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;

    const eq = trimmed.indexOf("=");
    if (eq === -1) continue;

    let value = trimmed.slice(eq + 1).trim();

    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }

    out[trimmed.slice(0, eq).trim()] = value;
  }

  return out;
}

if (!existsSync(ENV_FILE)) {
  console.error("run-integration-isolated: .env.test is missing.");
  process.exit(INFRA_FAILURE_EXIT_CODE);
}

const testEnv = parseEnvFile(ENV_FILE);

if (!testEnv.DATABASE_URL) {
  console.error("run-integration-isolated: .env.test has no DATABASE_URL.");
  process.exit(INFRA_FAILURE_EXIT_CODE);
}

if (testEnv.DATABASE_URL !== testEnv.TEST_DATABASE_URL) {
  console.error(
    "run-integration-isolated: DATABASE_URL and TEST_DATABASE_URL differ in .env.test; refusing to run.",
  );
  process.exit(INFRA_FAILURE_EXIT_CODE);
}

/**
 * Refuse to start when the parent shell already points a connection variable
 * somewhere other than `.env.test`. Without this check a developer who exported
 * `DATABASE_URL` for the development cluster would silently run every file
 * against a value the runner never validated.
 */
const envLeaks = detectEnvLeaks(process.env, testEnv);

if (envLeaks.length > 0) {
  const leakedKeys = envLeaks.map((leak) => leak.key).join(", ");

  for (const leak of envLeaks) {
    console.error(
      `run-integration-isolated: parent ${leak.key} -> ${describeTarget(leak.parentValue)} ` +
        `does not match .env.test (${leak.expectedValue ? describeTarget(leak.expectedValue) : "<unset>"}).`,
    );
  }

  console.error(
    `run-integration-isolated: parent env leaks DATABASE_URL pointing outside .env.test (${leakedKeys}); refusing to run.`,
  );
  process.exit(INFRA_FAILURE_EXIT_CODE);
}

/** The only environment a worker may see. */
const childEnv = buildChildEnv(process.env, testEnv);

// ---------------------------------------------------------------------------
// files
// ---------------------------------------------------------------------------
const files = readdirSync(INTEGRATION_DIR)
  .filter((name) => name.endsWith(".integration.test.ts"))
  .filter((name) => (onlyFilter ? name.includes(onlyFilter) : true))
  .sort((a, b) => a.localeCompare(b, "en"));

if (files.length === 0) {
  console.error("run-integration-isolated: no integration test files found.");
  process.exit(INFRA_FAILURE_EXIT_CODE);
}

const cycleDir = path.join(TMP_ROOT, `cycle-${cycle}`);
mkdirSync(cycleDir, { recursive: true });
const summaryFile = path.join(cycleDir, "summary.json");

// ---------------------------------------------------------------------------
// database probes (in-process; independent of the child under test)
// ---------------------------------------------------------------------------
const require = createRequire(path.join(ROOT, "package.json"));
const { PrismaClient } = require("@prisma/client");

const prisma = new PrismaClient({ datasources: { db: { url: testEnv.DATABASE_URL } } });

async function postmasterStartTime() {
  const rows = await prisma.$queryRaw`
    SELECT pg_postmaster_start_time()::text AS started
  `;
  return rows[0]?.started ?? null;
}

async function snapshotCounts() {
  const [workspace, user, task, lead] = await Promise.all([
    prisma.workspace.count(),
    prisma.user.count(),
    prisma.task.count(),
    prisma.lead.count(),
  ]);

  return { workspace, user, task, lead };
}

async function probe(label) {
  try {
    return {
      ok: true,
      started: await postmasterStartTime(),
      counts: await snapshotCounts(),
      error: null,
    };
  } catch (error) {
    return {
      ok: false,
      started: null,
      counts: null,
      error: `${label}: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

// ---------------------------------------------------------------------------
// child process
// ---------------------------------------------------------------------------
/**
 * Kills the whole process tree. On Windows `child.kill()` only reaches the
 * `cmd.exe`/`pnpm` shim, so `taskkill /T /F` is required or the Vitest worker
 * keeps running and holds the database connection.
 */
function killTree(pid) {
  if (!pid) return;

  if (process.platform === "win32") {
    spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], {
      stdio: "ignore",
      windowsHide: true,
    });
    return;
  }

  try {
    process.kill(-pid, "SIGTERM");
  } catch {
    // The process may already be gone; a signal failure is not a hard error.
  }
}

function runChild(file) {
  return new Promise((resolve) => {
    const args = [
      ENV_WRAPPER,
      "pnpm",
      "exec",
      "vitest",
      "run",
      path.posix.join("tests/integration", file),
      "--no-file-parallelism",
      "--maxWorkers=1",
    ];

    const child = spawn(process.execPath, args, {
      cwd: ROOT,
      stdio: ["ignore", "pipe", "pipe"],
      env: childEnv,
      windowsHide: true,
    });

    let stdout = "";
    let stderr = "";
    let settled = false;
    let timedOut = false;
    /**
     * Set as soon as `on("error")` fires. On Windows (and for any
     * `spawn: ENOENT`/`EACCES`) Node may emit `close` with `code === 0`
     * *before* the queued `error` event is delivered, so the reason would be
     * lost if `close` were allowed to decide the payload on its own. Keeping
     * the first spawn error here and merging it into `finish` makes the log
     * say "spawn error: ENOENT" instead of "no Vitest tests summary",
     * whatever the event order is. It never turns a FAIL into a PASS.
     */
    let spawnError = null;

    const finish = (payload) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (spawnError) {
        resolve({ stdout, stderr, ...payload, spawnError });
        return;
      }
      resolve({ stdout, stderr, ...payload });
    };

    const timer = setTimeout(() => {
      timedOut = true;
      stderr += `\nrun-integration-isolated: file exceeded ${FILE_TIMEOUT_MS}ms; killing process tree.\n`;
      child.kill("SIGTERM");
      killTree(child.pid);

      // Do not wait for a graceful shutdown that may never come.
      setTimeout(() => {
        killTree(child.pid);
        finish({ exitCode: TIMEOUT_EXIT_CODE, timedOut: true, spawnError: null });
      }, TIMEOUT_GRACE_MS).unref();
    }, FILE_TIMEOUT_MS);

    child.stdout.on("data", (chunk) => {
      stdout += chunk.toString();
    });

    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString();
    });

    child.on("error", (error) => {
      spawnError = error.message;
      stderr += `\nspawn error: ${error.message}`;
      finish({ exitCode: INFRA_FAILURE_EXIT_CODE, timedOut, spawnError: error.message });
    });

    child.on("close", (code) => {
      /**
       * A `close` that arrives before / instead of `error` must not hide the
       * spawn failure: `spawnError` is already set, so `finish` merges it and
       * the verdict becomes a spawn FAIL rather than a "no summary" FAIL.
       */
      if (spawnError) {
        finish({
          exitCode: INFRA_FAILURE_EXIT_CODE,
          timedOut,
          spawnError,
        });
        return;
      }

      finish({ exitCode: code ?? null, timedOut, spawnError: null });
    });
  });
}

// ---------------------------------------------------------------------------
// summary
// ---------------------------------------------------------------------------
let summaryWritten = false;

/**
 * Writes `summary.json` exactly once. Called from the normal path and from the
 * failure path, so a crash can never leave the cycle without evidence.
 */
function writeCycleSummary(payload) {
  if (summaryWritten) return payload;

  summaryWritten = true;
  writeFileSync(summaryFile, JSON.stringify(payload, null, 2), "utf8");
  return payload;
}

// ---------------------------------------------------------------------------
// main
// ---------------------------------------------------------------------------
async function main() {
  const startedAt = new Date().toISOString();
  const before = await probe("pre-cycle");

  if (!before.ok) {
    const payload = writeCycleSummary({
      cycle,
      startedAt,
      finishedAt: new Date().toISOString(),
      aborted: true,
      abortReason: `cannot reach the test database: ${before.error}`,
      files: [],
      totals: { files: 0, passedFiles: 0, failedFiles: 0, passedTests: 0, failedTests: 0, skippedTests: 0 },
      timedOutFiles: [],
      postmasterRestarts: [],
      dbUnreachableFiles: [],
      exitCode: INFRA_FAILURE_EXIT_CODE,
    });

    console.error(`run-integration-isolated: cannot reach the test database: ${before.error}`);
    console.error(`summary: ${summaryFile} (exit=${payload.exitCode})`);
    await prisma.$disconnect();
    process.exit(INFRA_FAILURE_EXIT_CODE);
  }

  console.log(
    `run-integration-isolated: cycle ${cycle}, ${files.length} file(s), pm_start=${before.started}`,
  );
  console.log(`run-integration-isolated: DB -> ${describeTarget(testEnv.DATABASE_URL)}`);
  console.log(`run-integration-isolated: file timeout ${FILE_TIMEOUT_MS}ms`);
  console.log(`run-integration-isolated: logs -> ${cycleDir}`);

  const results = [];

  for (const file of files) {
    const fileBefore = await probe("pre-file");
    const logFile = path.join(cycleDir, `${file}.log`);

    console.log(`\n>>> ${file}`);

    const startedMs = Date.now();
    const { exitCode, stdout, stderr, timedOut, spawnError } = await runChild(file);
    const durationMs = Date.now() - startedMs;

    const vitest = parseVitestSummary(stdout + stderr);
    const verdict = decideFileVerdict({
      exitCode,
      timedOut,
      spawnError,
      summary: { passed: vitest.passed, failed: vitest.failed },
    });
    const passedNames = parsePassedNames(stdout);
    const missedDb =
      CONNECTION_FAILURE_MARKERS.some((marker) => (stdout + stderr).includes(marker)) || false;
    const fileAfter = await probe("post-file");
    const postmasterRestart =
      fileBefore.ok && fileAfter.ok && fileBefore.started !== fileAfter.started;

    const log = [
      `# file: ${file}`,
      `# exitCode: ${verdict.exitCode}`,
      `# durationMs: ${durationMs}`,
      `# state: ${verdict.state}`,
      `# timedOut: ${timedOut === true}`,
      `# testsPassed: ${vitest.passed ?? "unknown"}`,
      `# testsFailed: ${vitest.failed ?? "unknown"}`,
      `# testsSkipped: ${vitest.skipped ?? "unknown"}`,
      ...(verdict.reason ? [`# reason: ${verdict.reason}`] : []),
      "",
      "## stdout",
      stdout,
      "",
      "## stderr",
      stderr,
    ].join("\n");

    writeFileSync(logFile, log, "utf8");

    results.push({
      file,
      exitCode: verdict.exitCode,
      state: verdict.state,
      reason: verdict.reason,
      timedOut: timedOut === true,
      durationMs,
      passed: vitest.passed,
      failed: vitest.failed,
      skipped: vitest.skipped,
      passedNames,
      missedDb,
      postmasterRestart,
      before: fileBefore.counts,
      after: fileAfter.counts,
      beforeOk: fileBefore.ok,
      afterOk: fileAfter.ok,
      beforeError: fileBefore.error,
      afterError: fileAfter.error,
      logFile,
    });

    const counts = fileAfter.ok
      ? `W=${fileAfter.counts.workspace} U=${fileAfter.counts.user} T=${fileAfter.counts.task} L=${fileAfter.counts.lead}`
      : "counts unavailable";

    console.log(
      `<<< ${verdict.state} exit=${verdict.exitCode} passed=${vitest.passed} failed=${vitest.failed} ` +
        `skipped=${vitest.skipped} ${counts}${postmasterRestart ? " POSTMASTER_RESTART" : ""}` +
        `${missedDb ? " DB_UNREACHABLE" : ""}${timedOut ? " TIMEOUT" : ""}` +
        `${verdict.reason ? ` (${verdict.reason})` : ""}`,
    );
  }

  const after = await probe("post-cycle");

  const failedFiles = results.filter((row) => row.state !== "PASS");
  const timedOutFiles = results.filter((row) => row.timedOut);
  const restarts = results.filter((row) => row.postmasterRestart);
  const unreachable = results.filter((row) => row.missedDb);

  const summary = writeCycleSummary({
    cycle,
    startedAt,
    finishedAt: new Date().toISOString(),
    aborted: false,
    abortReason: null,
    postmasterStart: { atCycleStart: before.started, atCycleEnd: after.started },
    postmasterChangedDuringCycle: before.started !== after.started,
    files: results.map((row) => ({
      file: row.file,
      exitCode: row.exitCode,
      state: row.state,
      reason: row.reason,
      timedOut: row.timedOut,
      passed: row.passed,
      failed: row.failed,
      skipped: row.skipped,
      durationMs: row.durationMs,
      countBefore: row.before,
      countAfter: row.after,
      postmasterRestart: row.postmasterRestart,
      dbUnreachable: row.missedDb,
      logFile: row.logFile,
    })),
    totals: {
      files: results.length,
      passedFiles: results.length - failedFiles.length,
      failedFiles: failedFiles.length,
      passedTests: results.reduce((sum, row) => sum + (row.passed ?? 0), 0),
      failedTests: results.reduce((sum, row) => sum + (row.failed ?? 0), 0),
      skippedTests: results.reduce((sum, row) => sum + (row.skipped ?? 0), 0),
    },
    timedOutFiles: timedOutFiles.map((row) => row.file),
    postmasterRestarts: restarts.map((row) => row.file),
    dbUnreachableFiles: unreachable.map((row) => row.file),
    countsAtEnd: after.counts,
    exitCode: failedFiles.length === 0 ? 0 : INFRA_FAILURE_EXIT_CODE,
  });

  console.log("\n=== cycle summary ===");
  console.log(
    "file".padEnd(52) + "exit".padStart(5) + "pass".padStart(6) + "fail".padStart(6) + "skip".padStart(6) +
      "  W(before->after)  U(before->after)",
  );

  for (const row of summary.files) {
    const w = row.countBefore && row.countAfter
      ? `${row.countBefore.workspace}->${row.countAfter.workspace}`
      : "n/a";
    const u = row.countBefore && row.countAfter
      ? `${row.countBefore.user}->${row.countAfter.user}`
      : "n/a";

    console.log(
      row.file.padEnd(52) +
        String(row.exitCode).padStart(5) +
        String(row.passed ?? "-").padStart(6) +
        String(row.failed ?? "-").padStart(6) +
        String(row.skipped ?? "-").padStart(6) +
        `  ${w.padEnd(16)}  ${u}` +
        (row.postmasterRestart ? "  POSTMASTER_RESTART" : "") +
        (row.dbUnreachable ? "  DB_UNREACHABLE" : "") +
        (row.timedOut ? "  TIMEOUT" : ""),
    );
  }

  console.log(
    `\ntotals: files=${summary.totals.files} passed=${summary.totals.passedFiles} ` +
      `failed=${summary.totals.failedFiles} tests passed=${summary.totals.passedTests} ` +
      `failed=${summary.totals.failedTests} skipped=${summary.totals.skippedTests}`,
  );
  console.log(
    `postmaster: start=${before.started} end=${after.started} ` +
      `changed=${summary.postmasterChangedDuringCycle}`,
  );
  console.log(`summary: ${summaryFile}`);

  await prisma.$disconnect();

  if (summary.exitCode !== 0) {
    console.log(`\nfailed files: ${failedFiles.map((row) => row.file).join(", ")}`);
  }

  process.exit(summary.exitCode);
}

main().catch(async (error) => {
  console.error(`run-integration-isolated: ${error.message}`);

  // Evidence must exist even when the cycle crashed: an unreadable cycle is a
  // failed cycle, never a missing one.
  writeCycleSummary({
    cycle,
    startedAt: new Date().toISOString(),
    finishedAt: new Date().toISOString(),
    aborted: true,
    abortReason: error instanceof Error ? error.message : String(error),
    files: [],
    totals: { files: 0, passedFiles: 0, failedFiles: 0, passedTests: 0, failedTests: 0, skippedTests: 0 },
    timedOutFiles: [],
    postmasterRestarts: [],
    dbUnreachableFiles: [],
    exitCode: INFRA_FAILURE_EXIT_CODE,
  });

  console.error(`summary: ${summaryFile} (exit=${INFRA_FAILURE_EXIT_CODE})`);
  await prisma.$disconnect().catch(() => undefined);
  process.exit(INFRA_FAILURE_EXIT_CODE);
});
