import { fileURLToPath } from "node:url";
import { loadEnv } from "vite";
import { defineConfig } from "vitest/config";

/**
 * Integration-only Vitest configuration.
 *
 * The integration suites talk to a real PostgreSQL cluster at
 * `127.0.0.1:54329`. With the default fork pool, Vitest spawns one child process
 * per test file, so a full run created sixteen short-lived Node processes in a
 * row. On Windows a fraction of those workers failed to open their first TCP
 * connection and Prisma reported `Can't reach database server` for a single file
 * (roughly one run in four), even though the postmaster stayed up and logged no
 * FATAL. The failure was client-side spawn pressure, not test logic.
 *
 * The thread pool keeps the per-file module isolation the suites rely on while
 * reusing one process, so the spawn churn disappears without letting state leak
 * between files (a single shared fork did leak and broke the time-based outbox
 * tests).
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
      pool: "threads",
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
