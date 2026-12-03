/**
 * Pure decision logic for `scripts/run-integration-isolated.mjs`.
 *
 * The runner is the only place that produces the evidence a release decision
 * rests on (`summary.json` + per-file logs). That evidence must never be able
 * to disagree with itself, so every rule that can turn a file into PASS/FAIL
 * lives here as a pure function and is covered by
 * `tests/unit/integration-runner-contract.test.ts`.
 *
 * Nothing in this module touches the filesystem, the environment or a child
 * process: callers pass in what they saw, and get back a decision.
 */

/** Per-file wall clock budget. A hung worker must fail the cycle, not stall it. */
export const FILE_TIMEOUT_MS = 10 * 60 * 1000;

/** Extra slack on top of the budget before the tree is force-killed. */
export const TIMEOUT_GRACE_MS = 10 * 1000;

/** Exit code used for a file that had to be killed by the runner. */
export const TIMEOUT_EXIT_CODE = 124;

/** Exit code used when the cycle could not produce its evidence. */
export const INFRA_FAILURE_EXIT_CODE = 1;

/** Connection variables that must always come from `.env.test`, never from a shell. */
export const CONNECTION_ENV_KEYS = [
  "DATABASE_URL",
  "TEST_DATABASE_URL",
  "DIRECT_URL",
  "SHADOW_DATABASE_URL",
] as const;

export type ConnectionEnvKey = (typeof CONNECTION_ENV_KEYS)[number];

/**
 * Variables a child Node/pnpm/vitest process needs on Windows (and that are
 * harmless elsewhere). Everything else from the parent is not forwarded, so a
 * stray `DATABASE_URL` cannot travel into the worker by inheritance.
 */
export const CHILD_ENV_ALLOWLIST = [
  "PATH",
  "Path",
  "PATHEXT",
  "SystemRoot",
  "SystemDrive",
  "windir",
  "TEMP",
  "TMP",
  "HOME",
  "USERPROFILE",
  "APPDATA",
  "LOCALAPPDATA",
  "HOMEDRIVE",
  "HOMEPATH",
  "ComSpec",
  "NUMBER_OF_PROCESSORS",
  "PROCESSOR_ARCHITECTURE",
  "OS",
  "NODE_OPTIONS",
  "NODE_ENV",
  "CI",
] as const;

/**
 * Builds the child environment: allowlisted system variables first, then every
 * variable from `.env.test` on top. Connection variables are asserted to be the
 * `.env.test` values at the end, so the child can never inherit a different
 * target even if the allowlist later grows.
 */
export function buildChildEnv(
  parentEnv: Record<string, string | undefined>,
  fileEnv: Record<string, string>,
): Record<string, string> {
  const child: Record<string, string> = {};

  for (const key of CHILD_ENV_ALLOWLIST) {
    const value = parentEnv[key];
    if (typeof value === "string" && value.length > 0) {
      child[key] = value;
    }
  }

  for (const [key, value] of Object.entries(fileEnv)) {
    child[key] = value;
  }

  // Belt and braces: `.env.test` wins even for the connection variables.
  for (const key of CONNECTION_ENV_KEYS) {
    if (fileEnv[key]) {
      child[key] = fileEnv[key];
    } else {
      delete child[key];
    }
  }

  return child;
}

export type EnvLeak = {
  key: ConnectionEnvKey;
  parentValue: string;
  expectedValue: string;
};

/**
 * Compares the parent process connection variables with `.env.test`.
 *
 * A shell that exported `DATABASE_URL` for the development cluster is exactly
 * the case this runner must refuse: the value would otherwise be inherited by
 * every worker. Unset parent variables are fine, identical values are fine, and
 * anything else is a leak.
 */
export function detectEnvLeaks(
  parentEnv: Record<string, string | undefined>,
  fileEnv: Record<string, string>,
): EnvLeak[] {
  const leaks: EnvLeak[] = [];

  for (const key of CONNECTION_ENV_KEYS) {
    const parentValue = parentEnv[key]?.trim() ?? "";
    if (!parentValue) continue;

    const expectedValue = fileEnv[key]?.trim() ?? "";

    if (parentValue !== expectedValue) {
      leaks.push({ key, parentValue, expectedValue });
    }
  }

  return leaks;
}

/** Host/port/database/user summary of a connection URL. Never includes a password. */
export function describeTarget(url: string | undefined): string {
  if (!url) return "<unset>";

  try {
    const parsed = new URL(url);
    const database = decodeURIComponent(parsed.pathname.replace(/^\/+/, ""));
    const port = parsed.port || "5432";
    return `${parsed.hostname}:${port}/${database} user=${decodeURIComponent(parsed.username)}`;
  } catch {
    return "<invalid url>";
  }
}

/** True when the URL does not point at the development cluster port (5432). */
export function isNonDevelopmentPort(url: string | undefined): boolean {
  if (!url) return true;

  try {
    const parsed = new URL(url);
    return (parsed.port || "5432") !== "5432";
  } catch {
    return false;
  }
}

const ANSI = /\u001B\[[0-9;]*[A-Za-z]/g;

export type VitestTotals = {
  passed: number | null;
  failed: number | null;
  skipped: number | null;
  total: number | null;
  filesTotal: number | null;
  filesFailed: number | null;
};

/**
 * Parses the trailing `Tests ... (N)` / `Test Files ... (N)` lines Vitest
 * prints. Missing lines yield `null`, which downstream code treats as "unknown"
 * rather than as a pass.
 */
export function parseVitestSummary(log: string): VitestTotals {
  const plain = log.replace(ANSI, "");
  const lines = plain.split(/\r?\n/);

  const testsLine = lines.find((line) => /^\s*Tests\s+.*\(\d+\)\s*$/.test(line));
  const filesLine = lines.find((line) => /^\s*Test Files\s+.*\(\d+\)\s*$/.test(line));

  const pick = (line: string | undefined, word: string): number | null => {
    if (!line) return null;
    const match = line.match(new RegExp(`(\\d+)\\s+${word}`));
    return match?.[1] ? Number.parseInt(match[1], 10) : null;
  };

  const trailing = (line: string | undefined): number | null => {
    if (!line) return null;
    const match = line.match(/\((\d+)\)\s*$/);
    return match?.[1] ? Number.parseInt(match[1], 10) : null;
  };

  return {
    passed: pick(testsLine, "passed"),
    failed: pick(testsLine, "failed"),
    skipped: pick(testsLine, "skipped"),
    total: trailing(testsLine),
    filesTotal: trailing(filesLine),
    filesFailed: pick(filesLine, "failed"),
  };
}

/** Names of the tests Vitest printed with a check mark, sorted for stability. */
export function parsePassedNames(log: string): string[] {
  const plain = log.replace(ANSI, "");
  const names = new Set<string>();

  for (const line of plain.split(/\r?\n/)) {
    const match = line.match(/^\s*(?:\u2713|\u2714)\s+(.+?)\s+\d+(?:\.\d+)?\s*(?:ms|s)\s*$/);
    const name = match?.[1]?.trim();
    if (name) {
      names.add(name);
    }
  }

  return [...names].sort((a, b) => a.localeCompare(b, "en"));
}

export type FileVerdictInput = {
  exitCode: number | null;
  timedOut?: boolean;
  /** Message from `child.on("error")`, when the process could not be spawned. */
  spawnError?: string | null;
  summary: Pick<VitestTotals, "passed" | "failed">;
};

export type FileVerdict = {
  /** Terminal status printed next to the file. */
  state: "PASS" | "FAIL";
  /** Exit code recorded in `summary.json`; never 0 for a failed file. */
  exitCode: number;
  /** Human-readable reason when the file did not pass. */
  reason: string | null;
};

/**
 * Single source of truth for PASS/FAIL.
 *
 * A file passes only when the process exited 0, was not killed, reported no
 * failures, and actually parsed a Vitest tests summary. Anything unknown
 * (missing exit code, unparsable summary) fails closed.
 */
export function decideFileVerdict(input: FileVerdictInput): FileVerdict {
  if (input.timedOut) {
    return {
      state: "FAIL",
      exitCode: TIMEOUT_EXIT_CODE,
      reason: `timed out after ${FILE_TIMEOUT_MS}ms and was killed`,
    };
  }

  if (input.spawnError) {
    return {
      state: "FAIL",
      exitCode: input.exitCode ?? INFRA_FAILURE_EXIT_CODE,
      reason: `spawn error: ${input.spawnError}`,
    };
  }

  if (input.exitCode === null) {
    return {
      state: "FAIL",
      exitCode: INFRA_FAILURE_EXIT_CODE,
      reason: "process ended without an exit code",
    };
  }

  if ((input.summary.failed ?? 0) > 0) {
    return {
      state: "FAIL",
      exitCode: input.exitCode === 0 ? INFRA_FAILURE_EXIT_CODE : input.exitCode,
      reason: `${input.summary.failed} test(s) failed`,
    };
  }

  if (input.exitCode !== 0) {
    return { state: "FAIL", exitCode: input.exitCode, reason: `exit code ${input.exitCode}` };
  }

  if (input.summary.passed === null) {
    return {
      state: "FAIL",
      exitCode: INFRA_FAILURE_EXIT_CODE,
      reason: "no Vitest tests summary in the output",
    };
  }

  return { state: "PASS", exitCode: 0, reason: null };
}

export type CycleFileResult = {
  file: string;
  exitCode: number;
  timedOut?: boolean;
};

export type CycleTotals = {
  files: number;
  passedFiles: number;
  failedFiles: number;
};

/** Counts files by verdict; a timed-out file counts as failed. */
export function summariseCycleFiles(results: CycleFileResult[]): CycleTotals {
  const failed = results.filter((row) => row.timedOut === true || row.exitCode !== 0).length;

  return {
    files: results.length,
    passedFiles: results.length - failed,
    failedFiles: failed,
  };
}

/** Cycle exit code: 0 only when every file passed and at least one ran. */
export function cycleExitCode(results: CycleFileResult[]): number {
  const totals = summariseCycleFiles(results);

  if (totals.files === 0) return INFRA_FAILURE_EXIT_CODE;

  return totals.failedFiles === 0 ? 0 : INFRA_FAILURE_EXIT_CODE;
}

export type CycleSummaryInput = {
  cycle: number;
  startedAt: string;
  finishedAt: string;
  files: CycleFileResult[];
  /** Set when the runner aborted before/while running the files. */
  abortReason?: string | null;
};

/**
 * Builds the `summary.json` payload. When the cycle aborted, the payload still
 * says so and the exit code is non-zero, so a truncated run can never look
 * green.
 */
export function buildCycleSummary(input: CycleSummaryInput): {
  exitCode: number;
  totals: CycleTotals;
  aborted: boolean;
} {
  const totals = summariseCycleFiles(input.files);
  const aborted = Boolean(input.abortReason);

  return {
    exitCode: aborted ? INFRA_FAILURE_EXIT_CODE : cycleExitCode(input.files),
    totals,
    aborted,
  };
}
