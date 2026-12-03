#!/usr/bin/env node
/**
 * Runs a command with the variables from `.env.test` applied to the child
 * process environment (override), so a stale shell export or a leftover
 * `.env.local` value can never win over the isolated test target.
 *
 * Usage: node scripts/run-with-test-env.mjs <executable> [args...]
 * Example: node scripts/run-with-test-env.mjs pnpm exec tsc --version
 */
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ENV_FILE = path.join(ROOT, ".env.test");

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

/** Prints only the host/port/db/user part of a connection URL, never credentials. */
function describeTarget(url) {
  if (!url) return "<unset>";

  try {
    const parsed = new URL(url);
    const database = decodeURIComponent(parsed.pathname.replace(/^\/+/, ""));
    return `${parsed.hostname}:${parsed.port || "5432"}/${database} user=${decodeURIComponent(
      parsed.username,
    )}`;
  } catch {
    return "<invalid url>";
  }
}

const args = process.argv.slice(2);

if (args.length === 0) {
  console.error("run-with-test-env: no command given.");
  console.error("Usage: node scripts/run-with-test-env.mjs <executable> [args...]");
  process.exit(1);
}

if (!existsSync(ENV_FILE)) {
  console.error("run-with-test-env: .env.test is missing.");
  process.exit(1);
}

const fileEnv = parseEnvFile(ENV_FILE);

const child = spawn(args[0], args.slice(1), {
  stdio: "inherit",
  cwd: ROOT,
  shell: process.platform === "win32",
  env: { ...process.env, ...fileEnv },
});

console.log(
  `run-with-test-env: DATABASE_URL -> ${describeTarget(fileEnv.DATABASE_URL)} ` +
    `(TEST_DATABASE_URL -> ${describeTarget(fileEnv.TEST_DATABASE_URL)})`,
);

child.on("error", (error) => {
  console.error(`run-with-test-env: failed to start "${args[0]}": ${error.message}`);
  process.exit(1);
});

child.on("exit", (code, signal) => {
  if (signal) {
    process.kill(process.pid, signal);
    return;
  }

  process.exit(code ?? 1);
});
