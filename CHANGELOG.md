# Changelog

Формат: дата — изменение. Историческая функциональная история — в docs/IMPLEMENTATION_PLAN.md и docs/audits/; здесь записи с 2026-12-05.

## 2026-12-05
- Проведён первичный комплексный аудит проекта (архитектура, функциональность, безопасность, тесты/сборка, документация). Итог: ядро зрелое (typecheck/lint/unit 731/build PASS; integration 4/6 из-за инфраструктурного флака), найдено 2 P0 (несогласованность WIP n8n-контракта; мохибейк ~25 строк payment.service.ts).
- Инициализирована проектная память: PROJECT_MEMORY.md, TASK_STATE.md, DECISIONS.md, CHANGELOG.md, docs/README.md.
- Зафиксировано решение пользователя: n8n — штатная, необязательная интеграция, выключена по умолчанию, минимальный состав внешних данных.
- Подготовлен план стабилизации integration-флака (maxWorkers:1 + CI на integration-конфиг).
- P0-2 выполнен: восстановлены повреждённые кодировки сообщений (payment.service 23 литерала, тесты payment-service 9, security.spec 50); добавлен tests/unit/payment-service-encoding.test.ts (регресс-защита от mojibake); unit-набор 48 файлов / 736 тестов PASS.
- Ночной спринт 2026-12-05: P0-1 завершён — единый n8n-контракт (D-006: payload {lead{title,status,priority,category}, url, old/newStatus}; запрещены summary/workspaceId/actor/id/score/changedFields/PII), validateLeadEventPayload (Zod strictObject), dispatch-гейт по ENABLE_N8N_INTEGRATION до claim (D-007), карантин legacy → FAILED/INCOMPATIBLE_PAYLOAD без миграций, Settings UI 4 состояния + ERROR-наблюдаемость, enrichment без summary, workflow JSON (allowlist 3 событий, strict-схема, Telegram без parse_mode), docs/env/CI синхронизированы (флаг=false по умолчанию).
- Тесты: integration-фикстуры обновлены под контракт (+карантин-кейс); unit 48 файлов / 754 теста; integration 17 файлов / 159 теста.
- Стабилизация integration: pool threads → forks + maxWorkers:1; test:integration и CI на integration-конфиге; AV-краши (0xC0000005) устранены полностью; остаточный P1001 (~17%) локализован как клиентский TCP-churn при per-file teardown — 30/30 не достигнуто (лучшие серии 25/30), решение требует согласования (D-008).
- roles-manager.spec.ts:75,148 — остаточный mojibake исправлен (только комментарии).
- Решения владельца 2026-12-05 (D-009): P1001 — один retry при подтверждённом P1001 (scripts/run-integration-stable.mjs, CI-шаг test:integration:stable; серия 28/30 exit 0); логические коммиты без push (6ff60f0, 313a176, a8ab2f4, d3dc281); security PARTIAL — production n8n заблокирован до независимого аудита; customerType docs-only (docs синхронизированы); http-live/mock-AI E2E — изолированный контур: CI job 6aaa16d с артефактами (continue-on-error до merge-gate), локальные прогоны http-live 26/26 и mock-AI E2E 22/22 на изолированной тестовой БД.
