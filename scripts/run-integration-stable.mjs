#!/usr/bin/env node
/**
 * Phase A (owner decision 1): one bounded retry for the integration suite.
 *
 * The integration suites run against a local PostgreSQL cluster and, rarely,
 * a per-file worker loses its connection while the postmaster is still up. The
 * only symptom of that event is Prisma P1001 ("Can't reach database server").
 * This wrapper therefore:
 *
 *   - runs `pnpm test:integration` once, teeing the live output to the CI log
 *     and into a buffer;
 *   - exit 0 -> PASS (stable), no retry;
 *   - non-zero and no confirmed P1001 in the output -> FAIL, no retry;
 *   - non-zero with a confirmed P1001 -> save the full first-failure output to
 *     `.pg-test/last-integration-failure.log` (gitignored) and retry EXACTLY
 *     once. A passing retry prints PASS (UNSTABLE ...), so a flaky run is never
 *     reported as a clean one.
 *
 * No timeout is imposed here: CI and local callers manage their own budgets.
 * Nothing else is retried, and test configuration is not touched.
 *
 * Usage:
 *   node scripts/run-integration-stable.mjs
 */
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const INNER_COMMAND = "pnpm";
const INNER_ARGS = ["test:integration"];
const INNER_COMMAND_LINE = `${INNER_COMMAND} ${INNER_ARGS.join(" ")}`;
const FAILURE_LOG = path.join(ROOT, ".pg-test", "last-integration-failure.log");
const MAX_ATTEMPTS = 2;

const P1001_CODE = "P1001";
/** Prisma's wording, with either a straight or a typographic apostrophe. */
const REACH_MESSAGE = /can[’']t reach database server/i;
/** Only the message coming from a Prisma error class counts (shape 2). */
const PRISMA_ERROR_BEFORE_MESSAGE = /PrismaClient[A-Za-z]*Error/;

/**
 * Confirms a Prisma P1001 (unreachable database server) in captured output.
 *
 * Prisma emits the failure in two shapes, both observed in this project:
 *
 *   1. `Can't reach database server at host:port` next to `code: 'P1001'`
 *      (a raw error object serialized with its code);
 *   2. `PrismaClientKnownRequestError:` followed by the invocation snippet and
 *      `Can't reach database server at host:port` — no numeric code at all
 *      (this is exactly how Vitest prints it, see the integration series).
 *
 * Shape 2 is why both markers are checked: the message alone is not enough
 * (any service may log it), and the numeric code is often not printed at all.
 * Every occurrence of the message is inspected, because a test may log the
 * same wording before Vitest prints the real failing block.
 *
 * @param {string} output
 * @returns {boolean}
 */
export function detectP1001(output) {
  if (!output) return false;

  const text = String(output);
  const reach = new RegExp(REACH_MESSAGE.source, "gi");
  let match = reach.exec(text);

  while (match !== null) {
    const index = match.index;

    // Shape 1: the numeric code and the message belong to the same block.
    let codeIndex = text.indexOf(P1001_CODE);

    while (codeIndex !== -1) {
      if (Math.abs(codeIndex - index) <= 200) return true;
      codeIndex = text.indexOf(P1001_CODE, codeIndex + P1001_CODE.length);
    }

    // Shape 2: a Prisma error class immediately precedes the message.
    if (PRISMA_ERROR_BEFORE_MESSAGE.test(text.slice(Math.max(0, index - 2000), index))) {
      return true;
    }

    match = reach.exec(text);
  }

  return false;
}

/** Runs the integration suite once, teeing output while buffering it. */
function runOnce() {
  return new Promise((resolve) => {
    /**
     * Windows resolves `pnpm` through the .cmd shim, which Node refuses to
     * spawn without a shell. A single pre-escaped command line is used there
     * (nothing here is user input) so the shell receives no separate `args`,
     * which also avoids DEP0190.
     */
    const options = {
      cwd: ROOT,
      stdio: ["inherit", "pipe", "pipe"],
      windowsHide: true,
      env: process.env,
    };

    const child =
      process.platform === "win32"
        ? spawn(INNER_COMMAND_LINE, { ...options, shell: true })
        : spawn(INNER_COMMAND, INNER_ARGS, options);

    let output = "";
    let settled = false;

    const finish = (payload) => {
      if (settled) return;
      settled = true;
      resolve({ output, ...payload });
    };

    child.stdout.on("data", (chunk) => {
      output += chunk.toString();
      process.stdout.write(chunk);
    });

    child.stderr.on("data", (chunk) => {
      output += chunk.toString();
      process.stderr.write(chunk);
    });

    child.on("error", (error) => {
      const message = `\nrun-integration-stable: failed to start "${INNER_COMMAND}": ${error.message}\n`;
      output += message;
      process.stderr.write(message);
      finish({ exitCode: 1, signal: null });
    });

    child.on("close", (code, signal) => {
      finish({ exitCode: code ?? 1, signal });
    });
  });
}

async function main() {
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    console.log(
      `\nrun-integration-stable: attempt ${attempt}/${MAX_ATTEMPTS}: ${INNER_COMMAND} ${INNER_ARGS.join(" ")}`,
    );

    const startedMs = Date.now();
    const { exitCode, output } = await runOnce();
    const wallMs = Date.now() - startedMs;

    if (exitCode === 0) {
      if (attempt === 1) {
        console.log("INTEGRATION: PASS (stable)");
        process.exit(0);
      }

      console.log(
        `INTEGRATION: PASS (UNSTABLE — retried after confirmed Prisma P1001; ` +
          `first failure saved to ${FAILURE_LOG})`,
      );
      console.log(`run-integration-stable: retry wall time ${wallMs}ms`);
      process.exit(0);
    }

    if (attempt > 1) {
      // The retry already consumed the single retry budget.
      console.log("INTEGRATION: FAIL (unstable)");
      process.exit(1);
    }

    if (!detectP1001(output)) {
      console.log("INTEGRATION: FAIL (non-infrastructure error, no retry)");
      process.exit(1);
    }

    // Preserve the evidence of the first failure before the retry overwrites
    // nothing but our own console scrollback.
    try {
      mkdirSync(path.dirname(FAILURE_LOG), { recursive: true });
      writeFileSync(
        FAILURE_LOG,
        [
          `# integration first failure (confirmed Prisma P1001)`,
          `# at: ${new Date().toISOString()}`,
          `# command: ${INNER_COMMAND} ${INNER_ARGS.join(" ")}`,
          `# exitCode: ${exitCode}`,
          `# wallMs: ${wallMs}`,
          "",
          output,
        ].join("\n"),
        "utf8",
      );
      console.log(`run-integration-stable: first failure saved to ${FAILURE_LOG}`);
    } catch (error) {
      // Losing the log must not hide the retry decision, but it must be loud.
      console.error(
        `run-integration-stable: could not write ${FAILURE_LOG}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }
}

const expectedEntry = fileURLToPath(import.meta.url);
const invokedPath = process.argv[1] ? path.resolve(process.argv[1]) : "";

function isEntryPoint() {
  if (!invokedPath) return false;

  return process.platform === "win32"
    ? invokedPath.toLowerCase() === expectedEntry.toLowerCase()
    : invokedPath === expectedEntry;
}

if (isEntryPoint()) {
  main().catch((error) => {
    console.error(
      `run-integration-stable: ${error instanceof Error ? error.message : String(error)}`,
    );
    process.exit(1);
  });
}
