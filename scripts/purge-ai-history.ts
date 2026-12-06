/**
 * Точка входа retention-задачи для `scripts/purge-ai-history.mjs`.
 *
 * Скрипт-обёртка только пробрасывает окружение и флаг dry-run; вся логика
 * живёт в AIService.purgeAiHistory().
 */
import "server-only";

async function main(): Promise<void> {
  const dryRun = process.env.PURGE_AI_DRY_RUN === "1";

  const { AIService } = await import("@/services/ai.service");
  const { prisma } = await import("@/lib/database/prisma");

  try {
    const service = new AIService();
    const result = await service.purgeAiHistory({ dryRun });

    process.stdout.write(
      JSON.stringify({ scrubbed: result.scrubbed, deleted: result.deleted, dryRun: result.dryRun }) + "\n",
    );
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : "неизвестная ошибка";
  console.error(`purge-ai-history: ${message}`);
  process.exit(1);
});
