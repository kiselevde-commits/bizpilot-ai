import { fileURLToPath } from "node:url";
import { loadEnv } from "vite";
import { defineConfig } from "vitest/config";

/**
 * Integration-only Vitest configuration.
 *
 * The integration suites talk to a real PostgreSQL cluster at
 * `127.0.0.1:54329`. On Windows the thread pool intermittently crashed the whole
 * run with an access violation (exit code 0xC0000005) that had nothing to do
 * with test logic. An A/B experiment on 2026-12-05 ran ten fork-pool runs with
 * zero access violations, so the fork pool is used instead. A client-side Prisma
 * P1001 ("Can't reach database server") can still appear rarely (one of ten
 * runs) when a per-file worker tears down; the postmaster stays up and logs no
 * FATAL, so this is a client event rather than a cluster failure.
 *
 * Fork processes give every test file its own module state, so the time-based
 * outbox suites cannot leak state between files (a single shared fork did leak
 * and broke them).
 */
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "");
  // An explicitly exported test database must win over .env so integration
  // tests cannot silently target the development database.
  const databaseEnv = {
    ...(process.env.DATABASE_URL ? { DATABASE_URL: process.env.DATABASE_URL } : {}),
    ...(process.env.TEST_DATABASE_URL ? { TEST_DATABASE_URL: process.env.TEST_DATABASE_URL } : {}),
  };

  return {
    test: {
      environment: "node",
      include: ["tests/integration/**/*.test.ts"],
      exclude: ["tests/e2e/**"],
      clearMocks: true,
      env: { ...env, ...databaseEnv },
      setupFiles: ["./tests/setup.ts"],
      pool: "forks",
      // One worker at a time: the suites share a single PostgreSQL postmaster,
      // and a full run of seventeen parallel workers intermittently produced a
      // client-side P1001 ("Can't reach database server") on Windows. With the
      // fork pool this bounds how many per-file processes run concurrently.
      maxWorkers: 1,
      server: {
        deps: {
          inline: ["next-auth"],
        },
      },
    },
    resolve: {
      alias: {
        "@": fileURLToPath(new URL(".", import.meta.url)),
      },
    },
  };
});
