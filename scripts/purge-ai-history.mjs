#!/usr/bin/env node
/**
 * Retention AI-истории: SUCCESS старше AI_RETENTION_SUCCESS_DAYS теряет
 * resultJson, все строки старше AI_RETENTION_PURGE_DAYS удаляются.
 *
 * Usage:
 *   node scripts/purge-ai-history.mjs [--dry-run]
 *
 * Окружение берётся из уже переданного process.env: скрипт не читает
 * .env/.env.test сам, поэтому целевая БД всегда известна запускающей стороне.
 * Печатает один JSON-объект {scrubbed, deleted, dryRun} без секретов.
 */
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const KNOWN_FLAGS = new Set(["--dry-run"]);

const args = process.argv.slice(2);
const unknown = args.filter((arg) => !KNOWN_FLAGS.has(arg));

if (unknown.length > 0) {
  console.error(`purge-ai-history: неизвестные аргументы: ${unknown.join(", ")}`);
  console.error("Использование: node scripts/purge-ai-history.mjs [--dry-run]");
  process.exit(2);
}

const dryRun = args.includes("--dry-run");

function fail(message) {
  console.error(`purge-ai-history: ${message}`);
  process.exit(1);
}

if (!process.env.DATABASE_URL) {
  fail("DATABASE_URL не задан в окружении.");
}

// tsx исполняет TS-сервис с теми же алиасами, что и приложение.
const { spawn } = await import("node:child_process");

const child = spawn(
  process.platform === "win32" ? "node_modules/.bin/tsx.cmd" : "node_modules/.bin/tsx",
  ["--conditions=react-server", path.join(ROOT, "scripts/purge-ai-history.ts")],
  {
    cwd: ROOT,
    stdio: "inherit",
    env: { ...process.env, PURGE_AI_DRY_RUN: dryRun ? "1" : "0" },
    shell: process.platform === "win32",
  },
);

child.on("exit", (code) => {
  process.exit(code ?? 1);
});
