# BizPilot AI — Project Memory

Обновлено: 2026-12-05 (первичный аудит завершён). Источник истины — код; при противоречии код > память.

## Назначение
CRM-пространство: заявки, контакты, задачи, компании + коммерческий контур (клиент → КП → заказ → оплата/возврат) + AI-разбор обращений + опциональная n8n/Telegram-автоматизация. AI предлагает, человек подтверждает; фиктивные данные запрещены.

## Стек (pinned)
Next.js 15.5.29 (App Router), React 19.1.10, TypeScript 5.9.3 strict, Prisma 6.19.3 + PostgreSQL 16, Auth.js 5.0.0-beta.32, Zod 4.6.7, Tailwind 3.4.19, Vitest 5.1.1, Playwright 1.65.1, pnpm 9.15.9, Node 24.20.0.

## Архитектура (3 слоя, без domain/)
- Presentation: app/ (32 route.ts + страницы), components/ (37, Executive Glass).
- Application: services/ (12 сервисов: lead, contact, task, company, proposal, order, payment, dashboard, ai, automation, activity, workspace-relations).
- Infrastructure: lib/ (ai, api, auth, automation, database, integrations, security, validation, utils), prisma/ (5 миграций).
Правила: workspace-scope из серверной сессии; Zod на границах; единый API envelope; роль/пользователь перечитываются из БД; DB-триггеры commercial_core_workspace_guards (tenant guards, fail-closed preflight); деньги — Decimal/BigInt, HALF_UP.

## Состояние модулей (2026-12-05)
- Реализовано и проверено: auth, leads/contacts/tasks/companies CRUD, proposals lifecycle (row-lock+OCC), orders, payments/refunds, finance, dashboard (KPI/воронка/14-день UTC), automation (outbox/HMAC/retry/webhook), AI (analyze/generate-reply/apply-analysis, mock+openai-compatible; P1-A: null-семантика apply исправлена, rate limit 30/мин, per-attempt история, scoreBreakdown end-to-end, provider hardening, metadata-only history/lead detail).
- Частично: Settings (read-only профиль; нет управления workspace/участниками), customerType недостижим из UI.
- BLOCKED (нет окружения): n8n/Telegram runtime, Docker Compose.
- Не реализовано: multi-workspace (single-tenant), регистрация/сброс пароля.

## Тесты (факт после P1-A, 2026-12-05)
unit 50 файлов/830 тестов PASS; integration 18 файлов/171 тест PASS (test:integration:stable — PASS (stable), retry не понадобился; флак P1001 управляется D-009.1); build:test PASS (61 маршрут); mock-AI E2E 22/22 PASS на изолированной тестовой БД; http-live 26 (вне merge-gate, CI job с артефактами). Пропусков/TODO в тестах 0. Тестовый кластер: .pg-test, 127.0.0.1:54329/bizpilot_test, guard fail-closed.

## Незавершённый WIP (6 незакоммиченных файлов, не терять!)
services/lead.service.ts, lib/automation/lead-event.ts, lib/integrations/n8n.ts, scripts/guard-test-db.mjs, tests/unit/automation-lead-event.test.ts, tests/unit/lead-task-workspace-relations.test.ts.
Суть: события lead.updated/lead.status_changed, flat payload без обёртки data, флаг ENABLE_N8N_INTEGRATION (outbox-гейт; dispatch гейтится наличием URL+secret). Код+unit внутренне согласованы; НЕ согласованы: workflow JSON (reject non-lead.created, читает payload.data.*), Settings UI (payload.title), ai.service enrichment (старая форма, ~482-502), tests/unit/n8n-workflow-draft.test.ts, docs (N8N/ARCHITECTURE/SECURITY, X-BizPilot-Event-Id удалён), .env.example (нет ENABLE_N8N_INTEGRATION). Побочное, завершено: guard-test-db.mjs допускает localhost/CI hosts (но не 5432; расхождение с tests/helpers/test-database-guard.ts).

## Известные проблемы (P0/P1)
P0-1: ВЫПОЛНЕН 2026-12-05 (ночной спринт): контракт n8n реализован и верифицирован (см. DECISIONS D-006/D-007); docs/env/CI синхронизированы; integration-фикстуры обновлены.
P0-2: ВЫПОЛНЕН 2026-12-05 (мохибейк исправлен в payment.service.ts/payment-service.test.ts/security.spec.ts; encoding-тест добавлен; roles-manager.spec.ts:75,148 — тоже исправлен).
P1: остаточный integration-флак P1001 (клиентский TCP-пул при per-file teardown, ~17%, требует решения владельца; AV-краши устранены pool:forks); AI docs↔код расхождение (FAILED-история, scoreBreakdown, customerType — детальный AI-аудит 2026-12-05, приоритет G.4→G.3-A); null-семантика apply-analysis; apply-analysis без rate limit; X-Forwarded-Host/For доверие; rate limit in-memory per-process.

## Решение по n8n (пользователь, 2026-12-05)
n8n — штатная, но НЕобязательная интеграция; выключена по умолчанию; при отсутствии — понятный статус в UI; подключение n8n/Telegram отдельно; не отправлять лишние персональные/внутренние данные; до отдельного согласования не расширять состав передаваемых данных.

## Ограничения разработки
Не коммитить/не пушить без явного разрешения; миграции/seed — только при явной необходимости и с разрешения; интеграционные тесты — только на изолированном тестовом кластере (guard); секреты только в ENV, не логировать; бизнес-логика только в services/; минимальные диффы.
