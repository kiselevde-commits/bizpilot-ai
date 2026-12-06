# Decisions (append-only)

Формат: дата, решение, контекст, статус. Исторические архитектурные решения зафиксированы в docs/ARCHITECTURE.md и docs/IMPLEMENTATION_PLAN.md — здесь только новые.

## D-001 (2026-12-05): n8n — штатная, но необязательная интеграция
Решение пользователя. CRM полностью работает без n8n; интеграция выключена по умолчанию (ENABLE_N8N_INTEGRATION=false — базовое поведение); при отсутствии — явный статус в Settings, без имитации работы; подключение n8n/Telegram — отдельный шаг; минимальный состав данных во внешнем контуре; расширение передаваемых данных только с явного согласования. Статус: принято; реализация требует P0-синхронизации (workflow/UI/docs/env).

## D-002 (2026-12-05): флаг-гейт outbox vs dispatch
Текущая реализация WIP: outbox-запись гейтится ENABLE_N8N_INTEGRATION; dispatch — наличием N8N_WEBHOOK_URL+N8N_WEBHOOK_SECRET. Известный зазор: флаг=true без URL → события копятся PENDING без доставки; флаг=false с URL → события не создаются. Требует явного решения при P0-1 (рекомендация: single gate + понятный статус в UI). Статус: открытый вопрос для пользователя.

## D-003 (2026-12-05): rate limit остаётся in-memory per-process
Аудит 2026-11-30 (Б2) + 2026-12-05: лимитер в памяти процесса; при горизонтальном масштабировании не работает глобально. Отложено до решения по деплою (reverse proxy / Redis). Новая зависимость (Redis) — только с разрешения пользователя. Статус: принято как известное ограничение.

## D-004 (2026-12-05): стабилизация integration-флака
maxWorkers:1 в vitest.integration.config.ts + переключение pnpm test:integration / CI на integration-конфиг; retry для read-операций — fallback, если не поможет; isolate:false и retry:1 — отклонены (риск утечки состояния/маскировки). Критерий: 30/30 зелёных прогонов. Статус: план согласован, исполнение — после разрешения пользователя.

## D-005 (2026-12-05): минимальный состав payload n8n
До отдельного согласования не расширять состав передаваемых данных. Целевой payload фиксируется спецификацией (Этап 3); поля-кандидаты на удаление из WIP (actor.name, workspaceId, leadScore, changedFields) рассматриваются при P0-1. Статус: ЗАКРЫТ решением D-006.

## D-006 (2026-12-05, спринт): финальный контракт payload n8n (решение владельца)
Envelope {eventId, eventType, idempotencyKey, occurredAt} + HMAC-заголовки; payload СТРОГО {lead:{title≤255, status, priority, category}, url|null, oldStatus/newStatus|null (не-null только у lead.status_changed)}. КАТЕГОРИЧЕСКИ ЗАПРЕЩЕНО (отвергается Zod strictObject в диспетчере и strict-схемой workflow): summary, workspaceId, actor, lead.id, leadScore, changedFields, message/email/phone, неизвестные ключи, payload.data-обёртка. category=null нормализуется в "other". Реализовано в lib/automation/lead-event.ts + validateLeadEventPayload. Статус: реализовано, unit+integration зелёные.

## D-007 (2026-12-05, спринт): карантин legacy-событий и единый флаг-гейт
Решение владельца: несовместимые legacy-payload НЕ отправляются, карантин через существующий статус FAILED + lastError "INCOMPATIBLE_PAYLOAD: <причина>" (без миграций/enum-расширения; payload записи не мутируется, запись не удаляется). ENABLE_N8N_INTEGRATION — единственный источник истины: gate в dispatchPendingEvents ПЕРЕД claim; false → нулевой summary без claim/HTTP; true без URL → skipped с 24h-истечением в FAILED; true+config → ACTIVE, при Integration.status=ERROR → UI показывает ERROR. События старше 24ч при flag=true → FAILED (поведение перенесено до skip-ветки). Статус: реализовано.

## D-008 (2026-12-05, спринт): конфигурация integration-пула
vitest.integration.config.ts: pool threads → forks + maxWorkers:1; pnpm test:integration и CI используют integration-конфиг. Обоснование: A/B-эксперименты 2026-12-05 — threads: 18/30 чистых, 6 AV-крашей 0xC0000005, 7 P1001; forks: 0 AV за 40+ прогонов, P1001 остаётся (5/30) как клиентский TCP-churn при per-file teardown (postmaster жив, 0 FATAL). Warm-up retry helper (P1001-семейство, 3 ретрая) экспериментально неэффективен (0 ретраев за 510 подключений; падения на новых соединениях пула в середине файлов) — откачен. Отвергнуто исторически: connection_limit=1 (2026-12-03: 105с/9 падений), isolate:false, retry тестов. Итог: флак локализован (клиентский TCP-пул/PER-FILE teardown, Windows); после решения владельца (D-009.1) — один retry при подтверждённом P1001, 28/30 exit 0. Статус: реализовано в принятой владельцем форме.

## D-009 (2026-12-05, решения владельца после спринта)
1. P1001: принят вариант C в ограниченном виде — один повтор integration-suite ТОЛЬКО при подтверждённом Prisma P1001 (scripts/run-integration-stable.mjs: детектор по реальному формату ошибки — без литерального кода P1001 в выводе; сохранение первого сбоя в .pg-test/last-integration-failure.log, маркировка UNSTABLE); Prisma connection policy не менять, тесты не ослаблять; цель 30/30 не отменяется (факт: 28/30 exit 0; 2 двойных P1001, не маскированы).
2. Git: логические коммиты спринт-изменений без push: P0-2 / P0-1 / D-008+CI / документация+память.
3. Security: PARTIAL — только промежуточная инженерная проверка, НЕ независимый sign-off; n8n-интеграция НЕ включается в production до завершения независимого аудита; перечень непроверенного сохранён (аудит 2026-12-05, раздел F).
4. customerType: docs-only; AI-схема/промпт/UI не меняются до отдельного продуктового решения (docs синхронизированы: ARCHITECTURE 296/356/784, API 423-431, IMPLEMENTATION_PLAN 159).
5. HTTP-live/mock-AI E2E: разрешены на изолированном тестовом контуре (без production-БД/секретов/внешних сервисов); сначала отдельный CI job с артефактами падений, merge-gate — только после подтверждения стабильности.

## D-010 (2026-12-05, P1-A): per-attempt история AI (G.1)
Каждый фактический provider-attempt AI (analyze/generate-reply) создаёт отдельную запись AIAnalysis: провайдер-ошибка, таймаут, невалидный ответ и успех — каждая попытка отдельной строкой (D-010 предложено аудитом G.1, утверждено владельцем при запуске P1-A). Ошибки до цикла провайдера (валидация, NOT_FOUND, AI_NOT_CONFIGURED) записей не создают; пропуск попытки по исчерпанию общего дедлайна записей не создаёт; сбой записи SUCCESS не ретраит провайдера и не создаёт FAILED; сбой записи FAILED проглатывается без маскировки исходной ошибки; errorMessage/details — только санитизированные коды (classifyError: PROVIDER_HTTP_<status>/AI_TIMEOUT/AI_INVALID_RESPONSE/PROVIDER_NETWORK/PROVIDER_ERROR), raw body провайдера не сохраняется и не уходит клиенту.
Статус: Принято владельцем, 2026-12-05. Реализовано в P1-A: services/ai.service.ts, services/lead.service.ts, lib/ai/provider.ts, routes (app/api/ai/*, app/api/leads/[id]/apply-analysis).

## D-011 (2026-12-05, P1-A): метаданные-only в AI history/lead detail (G.7)
AI history API (GET /api/ai/history) и GET /api/leads/:id возвращают только метаданные анализов — без resultJson: контакты, черновики и полный AI-вывод не покидают хранилище через API. Хранение в БД не меняется (SUCCESS сохраняет полный resultJson, FAILED — null/DbNull); существующие записи не модифицируются; retention/purge — отдельная будущая задача; promptHash остаётся в ответе (потенциальное будущее ужесточение).
Статус: Принято владельцем, 2026-12-05. Реализовано в P1-A: services/ai.service.ts, services/lead.service.ts, lib/ai/provider.ts, routes (app/api/ai/*, app/api/leads/[id]/apply-analysis).

## D-012 (2026-12-06): retention AI-истории — открытый вопрос (сроки N₁/N₂/N₃)
Открытый вопрос. Retention/purge AI-истории (модель `AIAnalysis`) спроектирован, но НЕ реализован: требуется решение владельца по срокам N₁ (когда SUCCESS теряет `resultJson` — PII обнуляются, строка остаётся для статистики), N₂ (когда удаляются строки SUCCESS), N₃ (когда удаляются FAILED). Кандидатные значения — 180/730/365 дней; окончательные НЕ приняты. Возможное добавление индекса `[createdAt]` на `AIAnalysis` — миграция, требует отдельного go. Реализация `AIService.purgeAiHistory` / `scripts/purge-ai-history.mjs` не стартует без решения владельца по значениям. Статус «открытый вопрос» обоснован тем, что retention затрагивает персональные данные (контакты в `resultJson`): это политика, а не техническая деталь, и срок устанавливает владелец.
Статус: ОТКРЫТЫЙ ВОПРОС, 2026-12-06. Не реализовано; дизайн — NIGHT_REPORT.md §7.
Примечание о пути: в директиве указан `docs/DECISIONS.md`, фактический файл — `DECISIONS.md` в корне репозитория; `docs/DECISIONS.md` не существует и не создаётся.
