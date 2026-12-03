#!/usr/bin/env node
/**
 * Stops the isolated BizPilot test cluster (Phase B), if it is running.
 *
 * Only touches the cluster in `.pg-test/data`. The Windows service
 * `postgresql-x64-16` (development cluster on 127.0.0.1:5432) is never
 * addressed here.
 */
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DATA_DIR = path.join(ROOT, ".pg-test", "data");
const HOST = "127.0.0.1";
const PORT = "54329";

function exeName(base) {
  return process.platform === "win32" ? `${base}.exe` : base;
}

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

function isReady(bin) {
  const result = spawnSync(path.join(bin, exeName("pg_isready")), ["-h", HOST, "-p", PORT], {
    encoding: "utf8",
    timeout: 10_000,
  });

  return result.status === 0;
}

function main() {
  const bin = resolvePgBin();

  if (!bin) {
    console.error("db-test-stop: PostgreSQL binaries not found. Set PG_BIN.");
    process.exit(1);
  }

  if (!existsSync(DATA_DIR)) {
    console.log("db-test-stop: no test cluster data directory, nothing to stop.");
    return;
  }

  if (!isReady(bin)) {
    console.log(`db-test-stop: cluster is not running on ${HOST}:${PORT} (nothing to do).`);
    return;
  }

  const result = spawnSync(
    path.join(bin, exeName("pg_ctl")),
    ["-D", DATA_DIR, "-m", "fast", "-w", "-t", "30", "stop"],
    { encoding: "utf8", timeout: 60_000 },
  );

  if (result.status !== 0) {
    console.error(`db-test-stop: failed to stop the cluster on ${HOST}:${PORT}.`);
    const detail = (result.stderr || result.stdout || "").trim();
    if (detail) console.error(detail.split(/\r?\n/).filter(Boolean).pop());
    process.exit(1);
  }

  console.log(`db-test-stop: cluster stopped on ${HOST}:${PORT}.`);
}

main();
