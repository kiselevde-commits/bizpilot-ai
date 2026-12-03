#!/usr/bin/env node
/**
 * Idempotent start for the isolated BizPilot test cluster (Phase B).
 *
 * The cluster is a plain `initdb` installation living in `.pg-test/data` on
 * 127.0.0.1:54329. It is deliberately NOT registered as a Windows service and
 * has nothing to do with the development cluster on 127.0.0.1:5432.
 *
 * Safe to run repeatedly: when the server already answers, nothing happens.
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DATA_DIR = path.join(ROOT, ".pg-test", "data");
const LOG_FILE = path.join(ROOT, ".pg-test", "server.log");
const HOST = "127.0.0.1";
const PORT = "54329";
const READY_TIMEOUT_MS = 30_000;

function resolvePgBin() {
  if (process.env.PG_BIN) return process.env.PG_BIN;

  const candidates = [
    "F:\\Program Files\\PostgreSQL\\16\\bin",
    "C:\\Program Files\\PostgreSQL\\16\\bin",
    "/usr/lib/postgresql/16/bin",
  ];

  for (const dir of candidates) {
    if (existsSync(path.join(dir, exeName("pg_isready")))) return dir;
  }

  return null;
}

function exeName(base) {
  return process.platform === "win32" ? `${base}.exe` : base;
}

function isReady(bin) {
  const result = spawnSync(path.join(bin, exeName("pg_isready")), ["-h", HOST, "-p", PORT], {
    encoding: "utf8",
    timeout: 10_000,
  });

  return result.status === 0;
}

async function waitForReady(bin) {
  const deadline = Date.now() + READY_TIMEOUT_MS;

  while (Date.now() < deadline) {
    if (isReady(bin)) return true;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }

  return false;
}

async function main() {
  const bin = resolvePgBin();

  if (!bin) {
    console.error("db-test-start: PostgreSQL binaries not found. Set PG_BIN.");
    process.exit(1);
  }

  if (!existsSync(DATA_DIR)) {
    console.error(`db-test-start: test cluster data directory is missing: ${DATA_DIR}`);
    console.error("db-test-start: initialize it with initdb before starting.");
    process.exit(1);
  }

  if (isReady(bin)) {
    console.log(`db-test-start: already running on ${HOST}:${PORT} (nothing to do).`);
    return;
  }

  console.log(`db-test-start: starting cluster from ${DATA_DIR} ...`);

  const child = spawn(
    path.join(bin, exeName("pg_ctl")),
    ["-D", DATA_DIR, "-l", LOG_FILE, "-w", "-t", String(READY_TIMEOUT_MS / 1000), "start"],
    { detached: true, stdio: "ignore", windowsHide: true },
  );

  // The postmaster outlives this script on purpose; do not tie it to our exit.
  child.unref();

  const ready = await waitForReady(bin);

  if (!ready) {
    console.error(`db-test-start: cluster did not become ready on ${HOST}:${PORT}.`);
    console.error(`db-test-start: inspect ${LOG_FILE}`);
    process.exit(1);
  }

  console.log(`db-test-start: ready on ${HOST}:${PORT}.`);
}

main().catch((error) => {
  console.error(`db-test-start: ${error.message}`);
  process.exit(1);
});
