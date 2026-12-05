export const DEFAULT_AI_TIMEOUT_MS = 60_000;
export const MIN_AI_TIMEOUT_MS = 1_000;
export const MAX_AI_TIMEOUT_MS = 120_000;

/**
 * Parses `AI_TIMEOUT_MS` into a safe per-attempt timeout.
 *
 * Empty, non-numeric, non-finite, zero/negative values fall back to the
 * default instead of producing `NaN`, `0` or `Infinity` timeouts. Any finite
 * positive value is clamped into the `[MIN_AI_TIMEOUT_MS, MAX_AI_TIMEOUT_MS]`
 * range.
 */
export function parseAiTimeoutMs(
  value: string | undefined,
  fallback: number = DEFAULT_AI_TIMEOUT_MS,
): number {
  if (typeof value !== "string") {
    return fallback;
  }

  const trimmed = value.trim();

  if (trimmed.length === 0) {
    return fallback;
  }

  const parsed = Number(trimmed);

  if (!Number.isFinite(parsed) || parsed <= 0) {
    return fallback;
  }

  return Math.min(Math.max(parsed, MIN_AI_TIMEOUT_MS), MAX_AI_TIMEOUT_MS);
}
