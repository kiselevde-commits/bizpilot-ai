# Task State

Обновлено: 2026-12-05 (P1-A завершён; финальная валидация пройдена).
Ветка: master @ fe98331 + незакоммиченные изменения P1-A; коммиты не создавались.

## Завершено
- [x] Первичный аудит + Задача 0 (2026-12-05): аудит проекта, память проекта, P0-планы, спецификация n8n.
- [x] P0-2 (2026-12-05): мохибейк исправлен (payment.service 23 литерала, payment-service.test 9, security.spec 50) + tests/unit/payment-service-encoding.test.ts; QA-верификация PASS.
- [x] Остаточный mojibake: tests/e2e/roles-manager.spec.ts:75,148 восстановлены (только комментарии).
- [x] P0-1 (спринт): контракт n8n по D-006/D-007 — payload-минимум, validateLeadEventPayload, dispatch-гейт до claim, карантин legacy → FAILED/INCOMPATIBLE_PAYLOAD, Settings UI 4 состояния + ERROR-наблюдаемость, enrichment, workflow JSON, docs/env/CI. QA-верификация PASS.
- [x] Часть 2 стабилизации (итог): pool forks + maxWorkers:1; test:integration/CI на integration-конфиге; AV-краши устранены; 30/30 не достигнуто (D-008) → решение владельца D-009.1: test:integration:stable (один retry при подтверждённом P1001, сохранение первого сбоя, маркировка UNSTABLE); серия: 28/30 exit 0 (26 stable + 2 unstable-retried), 2 честных FAIL (двойной P1001).
- [x] Часть 5: AI-аудит (read-only), приоритезация P1-A.
- [x] Решения владельца D-009 зафиксированы и исполнены: (1) P1001 — test:integration:stable (детектор реального формата Prisma-ошибки, 1 retry, сохранение первого сбоя, UNSTABLE-маркировка; серия 28/30 exit 0); (2) логические коммиты 6ff60f0/313a176/a8ab2f4/d3dc281 (без push, дерево чистое); (3) security PARTIAL зафиксирован; (4) customerType docs-only (ARCHITECTURE 296/356/784, API 423-431, IMPLEMENTATION_PLAN 159); (5) CI http-live job 6aaa16d (изолированный контур 127.0.0.1:54329, TEST_ONLY_HOOK_TOKEN генерируется на лету, артефакты при падении, continue-on-error до промоушена в merge-gate); локальные прогоны: http-live 26/26, mock-AI E2E 22/22 на изолированной тестовой БД (dev-БД не тронута).

## В работе
- [x] P1-A COMPLETE (2026-12-05): G.4 null-семантика apply (частичное обновление не затирает поля; enum-валидация), G.5 rate limit apply-analysis 30/мин, G.1 per-attempt история AI (D-010), G.2 scoreBreakdown end-to-end, G.8 надёжность провайдера (timeout, bounded bodies, AI_INVALID_RESPONSE, retry matrix + общий дедлайн, production mock guard, единый слой маркеров + anti-exfiltration prompt), G.7 metadata-only history/lead detail (D-011) — реализованы и проверены reviewer.
- [x] P1-B1 (2026-12-06): честные коды ошибок в истории AI-попыток — `classifyError()` сначала проверяет DOM `AbortError` → `AI_TIMEOUT` и `TypeError` → `PROVIDER_NETWORK` (в т.ч. сбой чтения тела после получения заголовков), а не только `AIProviderError`. Правило повтора таймаута попытки оставлено прежним (одна повторная попытка в рамках общего дедлайна) и явно описано в комментарии. Публичный контракт роутов не менялся.
- [x] Progress bars на карточке лида (2026-12-06): блок «Разбивка оценки» в карточке Lead score читает денормализованное `Lead.scoreBreakdown`; при отсутствии валидных ключей блок не рендерится.
- [x] Retry-After / backoff (часть «в», 2026-12-06): провайдеровый 429/5xx ждёт перед повтором — `parseRetryAfterMs` уважает `Retry-After` (delta-seconds и HTTP-date, с потолком), иначе `computeBackoffMs` даёт 500 мс * 2^attempt (потолок 30 с); `waitBeforeRetry` подключён в обеих ветках (`analyze` и `generateReply`) и не превышает общий дедлайн. CI run 47609386600 — success (Lint, Typecheck, Unit, Integration, Production build, Live HTTP, Docker Compose smoke).
- [x] Retention/purge AI-истории (часть «б», 2026-12-06): N1=180 дней — `resultJson` у `SUCCESS` обнуляется, строка сохраняется; N2=365 дней — запись удаляется целиком. ENV `AI_RETENTION_SUCCESS_DAYS`/`AI_RETENTION_PURGE_DAYS` с fail-closed-валидацией (`parseRetentionConfig`), CLI `node scripts/purge-ai-history.mjs [--dry-run]` для оператора, unit-тесты `tests/unit/ai-retention.test.ts`.
- G.3-A остаётся docs-only; G.6 — вне спринта.

## Следующий шаг
P1-B1 + progress bars (2026-12-06): проверки выполнены — typecheck PASS; lint PASS; test:unit PASS; build:test PASS; `tests/unit/ai-service.test.ts` 52 теста, `tests/unit/score-breakdown.test.ts` 9 тестов.
Remaining: независимый security sign-off (n8n production gate заблокирован до аудита); retention/purge AI-истории — отдельная задача; Retry-After/backoff для провайдерских 429; ужесточение promptHash (сейчас остаётся в ответе); prettier-косметика pre-existing; push 6+N локальных коммитов требует решения владельца.

## Не забыть
- Тикет: миграция индекса [createdAt] на AIAnalysis при росте БД — не выполнена, retention работает через существующие индексы ([leadId, createdAt], [status, createdAt]).
- Коммитить только с разрешения владельца; в дереве: WIP n8n (P0-1) + P0-2 + спринт-изменения.
- integrationStatus: при enabled+config показывает фактический Integration.status (ERROR виден в UI).
- integrationStatus=ACTIVE не скрывает ERROR (исправлено QA-находкой).
- docs/IMPLEMENTATION_PLAN.md §8 чекбоксы устарели; AI-раздел завышен (см. AI-аудит G.6).
- Historical: connection_limit=1 отвергнут (2026-12-03), isolate:false отвергнут (риск утечки состояния).
- Logs серий: .pg-test/series-* (gitignored).
