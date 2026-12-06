export const DEFAULT_AI_RETENTION_SUCCESS_DAYS = 180;
export const DEFAULT_AI_RETENTION_PURGE_DAYS = 365;

const DAY_MS = 24 * 60 * 60 * 1000;

export type AIRetentionConfig = {
  /** Истории SUCCESS старше этого срока теряют resultJson (строка остаётся). */
  successDays: number;
  /** Истории любого статуса старше этого срока удаляются целиком. */
  purgeDays: number;
};

export class AIRetentionConfigError extends Error {
  readonly code = "AI_RETENTION_CONFIG_INVALID";

  constructor(message: string) {
    super(message);
    this.name = "AIRetentionConfigError";
  }
}

function parseDays(
  value: string | undefined,
  fallback: number,
  envName: string,
): number {
  if (typeof value !== "string" || value.trim().length === 0) {
    return fallback;
  }

  const trimmed = value.trim();

  // Только целые положительные дни: "180.5", "1e3" и "-1" — ошибка
  // конфигурации, а не повод молча подставить дефолт.
  if (!/^\d+$/.test(trimmed)) {
    throw new AIRetentionConfigError(`${envName} должен быть целым числом дней (>= 1)`);
  }

  const parsed = Number(trimmed);

  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    throw new AIRetentionConfigError(`${envName} должен быть целым числом дней (>= 1)`);
  }

  return parsed;
}

/**
 * Читает сроки retention из ENV.
 *
 * Fail-closed: некорректное значение или `purgeDays < successDays` — ошибка
 * конфигурации, а не тихая подстановка дефолтов. Иначе можно удалить данные
 * раньше, чем истечёт объявленный срок их хранения.
 */
export function parseRetentionConfig(
  env: Record<string, string | undefined> = process.env,
): AIRetentionConfig {
  const successDays = parseDays(
    env.AI_RETENTION_SUCCESS_DAYS,
    DEFAULT_AI_RETENTION_SUCCESS_DAYS,
    "AI_RETENTION_SUCCESS_DAYS",
  );
  const purgeDays = parseDays(
    env.AI_RETENTION_PURGE_DAYS,
    DEFAULT_AI_RETENTION_PURGE_DAYS,
    "AI_RETENTION_PURGE_DAYS",
  );

  if (purgeDays < successDays) {
    throw new AIRetentionConfigError(
      "AI_RETENTION_PURGE_DAYS не может быть меньше AI_RETENTION_SUCCESS_DAYS",
    );
  }

  return { successDays, purgeDays };
}

/** Границы окна retention для конкретного момента времени. */
export function computeRetentionCutoffs(
  config: AIRetentionConfig,
  now: Date = new Date(),
): { scrubBefore: Date; deleteBefore: Date } {
  const base = now.getTime();

  return {
    scrubBefore: new Date(base - config.successDays * DAY_MS),
    deleteBefore: new Date(base - config.purgeDays * DAY_MS),
  };
}
