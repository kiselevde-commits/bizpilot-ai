import { describe, expect, it } from "vitest";
import {
  buildChildEnv,
  buildCycleSummary,
  CONNECTION_ENV_KEYS,
  cycleExitCode,
  decideFileVerdict,
  detectEnvLeaks,
  FILE_TIMEOUT_MS,
  INFRA_FAILURE_EXIT_CODE,
  isNonDevelopmentPort,
  parsePassedNames,
  parseVitestSummary,
  summariseCycleFiles,
  TIMEOUT_EXIT_CODE,
} from "@/lib/test/runner-contract";

/**
 * Contract tests for the isolated integration runner.
 *
 * Run 973 showed that a cycle summary claiming `exit=1` while every file log
 * said `exitCode: 0` is far more damaging than a plain failure: it costs a full
 * debugging cycle to discover that the report, not the runner, was wrong. The
 * rules that decide PASS/FAIL therefore live in one pure module and are pinned
 * here, so the runner and its evidence cannot drift apart again.
 */

const VITEST_TRAILER = [
  " ✓ tests/integration/dashboard-priority-tasks.integration.test.ts > dashboard > lists tasks 32ms",
  " ✓ tests/integration/dashboard-priority-tasks.integration.test.ts > dashboard > counts leads 12.5ms",
  "",
  " Test Files  1 passed (1)",
  "      Tests  2 passed (2)",
  "   Start at  10:00:00",
  "   Duration  3.20s",
].join("\n");

describe("parseVitestSummary", () => {
  it("reads the passed/skipped totals from the Vitest trailer", () => {
    const totals = parseVitestSummary(VITEST_TRAILER);

    expect(totals).toMatchObject({
      passed: 2,
      failed: null,
      skipped: null,
      total: 2,
      filesTotal: 1,
      filesFailed: null,
    });
  });

  it("strips ANSI colour codes before matching", () => {
    const coloured = VITEST_TRAILER.replace("Tests  2 passed (2)", "\u001B[32mTests  2 passed (2)\u001B[39m");

    expect(parseVitestSummary(coloured).passed).toBe(2);
  });

  it("reports failures a file declared", () => {
    const failing = [" Test Files  1 failed (1)", "      Tests  1 failed | 3 passed (4)"].join("\n");
    const totals = parseVitestSummary(failing);

    expect(totals.failed).toBe(1);
    expect(totals.passed).toBe(3);
    expect(totals.total).toBe(4);
    expect(totals.filesFailed).toBe(1);
  });

  it("returns nulls (not zeroes) when no summary was printed", () => {
    const totals = parseVitestSummary("vitest: the worker crashed\nError: boom");

    expect(totals.passed).toBeNull();
    expect(totals.failed).toBeNull();
    expect(totals.total).toBeNull();
    expect(totals.filesTotal).toBeNull();
  });
});

describe("parsePassedNames", () => {
  it("collects and sorts the ticked test names", () => {
    const log = [
      " ✓ tests/a.test.ts > b > second 12ms",
      " ✓ tests/a.test.ts > a > first 1.5s",
      " ✗ tests/a.test.ts > c > broken 40ms",
    ].join("\n");

    expect(parsePassedNames(log)).toEqual([
      "tests/a.test.ts > a > first",
      "tests/a.test.ts > b > second",
    ]);
  });
});

describe("decideFileVerdict", () => {
  const okSummary = { passed: 2, failed: null };

  it("passes a clean file", () => {
    expect(decideFileVerdict({ exitCode: 0, summary: okSummary })).toEqual({
      state: "PASS",
      exitCode: 0,
      reason: null,
    });
  });

  it("never reports PASS for a timed-out file", () => {
    const verdict = decideFileVerdict({
      exitCode: 0,
      timedOut: true,
      summary: okSummary,
    });

    expect(verdict.state).toBe("FAIL");
    expect(verdict.exitCode).toBe(TIMEOUT_EXIT_CODE);
    expect(verdict.exitCode).not.toBe(0);
    expect(verdict.reason).toContain(String(FILE_TIMEOUT_MS));
  });

  it("fails a non-zero exit even when tests passed", () => {
    const verdict = decideFileVerdict({ exitCode: 3, summary: okSummary });

    expect(verdict.state).toBe("FAIL");
    expect(verdict.exitCode).toBe(3);
  });

  it("reports the kill code, not the child code, when a timed-out file also exited non-zero", () => {
    // A killed file may still surface a real exit code from the shim; the
    // timeout must win so `summary.json` never claims a half-run file merely
    // "exited 3".
    const verdict = decideFileVerdict({
      exitCode: 3,
      timedOut: true,
      summary: okSummary,
    });

    expect(verdict.state).toBe("FAIL");
    expect(verdict.exitCode).toBe(TIMEOUT_EXIT_CODE);
    expect(verdict.exitCode).not.toBe(3);
    expect(verdict.reason).toContain("timed out");
  });

  it("fails when the process exited 0 but a test failed", () => {
    const verdict = decideFileVerdict({
      exitCode: 0,
      summary: { passed: 1, failed: 2 },
    });

    expect(verdict.state).toBe("FAIL");
    expect(verdict.exitCode).not.toBe(0);
  });

  it("fails closed when no tests summary was parsed", () => {
    const verdict = decideFileVerdict({
      exitCode: 0,
      summary: { passed: null, failed: null },
    });

    expect(verdict.state).toBe("FAIL");
    expect(verdict.exitCode).toBe(INFRA_FAILURE_EXIT_CODE);
  });

  it("fails a spawn error", () => {
    const verdict = decideFileVerdict({
      exitCode: 1,
      spawnError: "ENOENT",
      summary: okSummary,
    });

    expect(verdict.state).toBe("FAIL");
    expect(verdict.reason).toContain("ENOENT");
  });

  it("fails closed with the infra exit code when the spawn failed and no exit code exists", () => {
    // Windows delivers `error`/`close` in an order where a missing binary can
    // surface exitCode `null`. The reason must still name the spawn failure and
    // the code must be the infra code, never 0.
    const verdict = decideFileVerdict({
      exitCode: null,
      spawnError: "ENOENT",
      summary: { passed: null, failed: null },
    });

    expect(verdict.state).toBe("FAIL");
    expect(verdict.exitCode).toBe(INFRA_FAILURE_EXIT_CODE);
    expect(verdict.exitCode).not.toBe(0);
    expect(verdict.reason).toContain("spawn error");
    expect(verdict.reason).toContain("ENOENT");
  });

  it("fails when the child produced no exit code at all", () => {
    const verdict = decideFileVerdict({ exitCode: null, summary: okSummary });

    expect(verdict.state).toBe("FAIL");
    expect(verdict.exitCode).toBe(INFRA_FAILURE_EXIT_CODE);
  });
});

describe("cycle level aggregation", () => {
  it("makes a cycle non-zero as soon as one file timed out", () => {
    const files = [
      { file: "a.integration.test.ts", exitCode: 0 },
      { file: "b.integration.test.ts", exitCode: TIMEOUT_EXIT_CODE, timedOut: true },
    ];

    expect(summariseCycleFiles(files)).toEqual({ files: 2, passedFiles: 1, failedFiles: 1 });
    expect(cycleExitCode(files)).not.toBe(0);
  });

  it("returns 0 for a fully green cycle", () => {
    const files = [{ file: "a.integration.test.ts", exitCode: 0 }];

    expect(cycleExitCode(files)).toBe(0);
  });

  it("refuses to call an empty cycle green", () => {
    expect(cycleExitCode([])).toBe(INFRA_FAILURE_EXIT_CODE);
  });

  it("keeps the summary exit code non-zero when the cycle aborted", () => {
    const summary = buildCycleSummary({
      cycle: 1000,
      startedAt: "start",
      finishedAt: "finish",
      files: [],
      abortReason: "test database unreachable",
    });

    expect(summary.exitCode).not.toBe(0);
    expect(summary.aborted).toBe(true);
    expect(summary.totals.failedFiles).toBe(0);
  });

  it("agrees with the per-file verdicts it summarises", () => {
    const verdicts = [
      decideFileVerdict({ exitCode: 0, summary: { passed: 5, failed: null } }),
      decideFileVerdict({ exitCode: 0, summary: { passed: 3, failed: null } }),
    ];

    const files = verdicts.map((verdict, index) => ({
      file: `f${index}.integration.test.ts`,
      exitCode: verdict.exitCode,
    }));

    expect(files.every((row) => row.exitCode === 0)).toBe(true);
    expect(cycleExitCode(files)).toBe(0);
  });
});

describe("detectEnvLeaks", () => {
  const fileEnv = {
    DATABASE_URL: "postgresql://bizpilot_test:pw@127.0.0.1:54329/bizpilot_test?schema=public",
    TEST_DATABASE_URL: "postgresql://bizpilot_test:pw@127.0.0.1:54329/bizpilot_test?schema=public",
    SHADOW_DATABASE_URL: "postgresql://bizpilot_test:pw@127.0.0.1:54329/bizpilot_test_shadow",
  };

  it("accepts an unset parent environment", () => {
    expect(detectEnvLeaks({}, fileEnv)).toEqual([]);
  });

  it("accepts a parent that already carries the .env.test values", () => {
    expect(
      detectEnvLeaks(
        { DATABASE_URL: fileEnv.DATABASE_URL, TEST_DATABASE_URL: fileEnv.TEST_DATABASE_URL },
        fileEnv,
      ),
    ).toEqual([]);
  });

  it("refuses a parent DATABASE_URL that points at the development cluster", () => {
    const leaks = detectEnvLeaks(
      { DATABASE_URL: "postgresql://bizpilot:pw@127.0.0.1:5432/bizpilot?schema=public" },
      fileEnv,
    );

    expect(leaks).toHaveLength(1);
    expect(leaks[0]?.key).toBe("DATABASE_URL");
    expect(isNonDevelopmentPort(leaks[0]?.parentValue)).toBe(false);
  });

  it("refuses a leaked SHADOW_DATABASE_URL too", () => {
    const leaks = detectEnvLeaks(
      { SHADOW_DATABASE_URL: "postgresql://bizpilot:pw@127.0.0.1:5432/shadow" },
      fileEnv,
    );

    expect(leaks.map((leak) => leak.key)).toEqual(["SHADOW_DATABASE_URL"]);
  });
});

describe("buildChildEnv", () => {
  const fileEnv = {
    DATABASE_URL: "postgresql://bizpilot_test:pw@127.0.0.1:54329/bizpilot_test",
    TEST_DATABASE_URL: "postgresql://bizpilot_test:pw@127.0.0.1:54329/bizpilot_test",
  };

  it("keeps only allowlisted system variables", () => {
    const child = buildChildEnv(
      { PATH: "/usr/bin", SystemRoot: "C:\\Windows", AWS_SECRET_ACCESS_KEY: "leaked" },
      fileEnv,
    );

    expect(child.PATH).toBe("/usr/bin");
    expect(child.SystemRoot).toBe("C:\\Windows");
    expect(child).not.toHaveProperty("AWS_SECRET_ACCESS_KEY");
  });

  it("never forwards a parent connection variable", () => {
    const child = buildChildEnv(
      {
        DATABASE_URL: "postgresql://bizpilot:pw@127.0.0.1:5432/bizpilot",
        DIRECT_URL: "postgresql://bizpilot:pw@127.0.0.1:5432/bizpilot",
      },
      fileEnv,
    );

    expect(child.DATABASE_URL).toBe(fileEnv.DATABASE_URL);
    expect(child).not.toHaveProperty("DIRECT_URL");
  });

  it("forwards no connection variable that .env.test does not define", () => {
    const child = buildChildEnv({ SHADOW_DATABASE_URL: "postgresql://x/y" }, fileEnv);

    for (const key of CONNECTION_ENV_KEYS) {
      if (key in fileEnv) continue;
      expect(child).not.toHaveProperty(key);
    }
  });
});
