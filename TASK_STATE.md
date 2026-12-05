# Task State

Обновлено: 2026-12-05 (пост-спринт: решения владельца зафиксированы в D-009).
Ветка: master @ 27f9289 → спринт-коммиты создаются (без push), см. лог.

## Завершено
- [x] Первичный аудит + Задача 0 (2026-12-05): аудит проекта, память проекта, P0-планы, спецификация n8n.
- [x] P0-2 (2026-12-05): мохибейк исправлен (payment.service 23 литерала, payment-service.test 9, security.spec 50) + tests/unit/payment-service-encoding.test.ts; QA-верификация PASS.
- [x] Остаточный mojibake: tests/e2e/roles-manager.spec.ts:75,148 восстановлены (только комментарии).
- [x] P0-1 (спринт): контракт n8n по D-006/D-007 — payload-минимум, validateLeadEventPayload, dispatch-гейт до claim, карантин legacy → FAILED/INCOMPATIBLE_PAYLOAD, Settings UI 4 состояния + ERROR-наблюдаемость, enrichment, workflow JSON, docs/env/CI. QA-верификация PASS.
- [x] Часть 2 стабилизации (итог): pool forks + maxWorkers:1; test:integration/CI на integration-конфиге; AV-краши устранены; 30/30 не достигнуто (D-008) → решение владельца D-009.1: test:integration:stable (один retry при подтверждённом P1001, сохранение первого сбоя, маркировка UNSTABLE); серия: 28/30 exit 0 (26 stable + 2 unstable-retried), 2 честных FAIL (двойной P1001).
- [x] Часть 5: AI-аудит (read-only), приоритезация P1-A.
- [x] Решения владельца D-009 зафиксированы и исполнены: (1) P1001 — test:integration:stable (детектор реального формата Prisma-ошибки, 1 retry, сохранение первого сбоя, UNSTABLE-маркировка; серия 28/30 exit 0); (2) логические коммиты 6ff60f0/313a176/a8ab2f4/d3dc281 (без push, дерево чистое); (3) security PARTIAL зафиксирован; (4) customerType docs-only (ARCHITECTURE 296/356/784, API 423-431, IMPLEMENTATION_PLAN 159); (5) CI http-live job 6aaa16d (изолированный контур 127.0.0.1:54329, TEST_ONLY_HOOK_TOKEN генерируется на лету, артефакты при падении, continue-on-error до промоушена в merge-gate); локальные прогоны: http-live 26/26, mock-AI E2E 22/22 на изолированной тестовой БД (dev-БД не тронута).

## В работе
- [ ] Этап E: независимый security review P0-1 — reviewer недоступен (6 системных отклонений запуска подряд); PARTIAL сохранён (решение владельца D-009.3), production n8n заблокирован до независимого аудита.

## Следующий шаг
Отчёт владельцу (hashes/состав коммитов, git status, результаты проверок). Далее: P1-дорожная карта (P1-A AI по G-приоритетам, P1-B security, P1-C CI — в т.ч. промоушен http-live в merge-gate после подтверждения стабильности, P1-D UI, P1-E продукт).

## Не забыть
- Коммитить только с разрешения владельца; в дереве: WIP n8n (P0-1) + P0-2 + спринт-изменения.
- integrationStatus: при enabled+config показывает фактический Integration.status (ERROR виден в UI).
- integrationStatus=ACTIVE не скрывает ERROR (исправлено QA-находкой).
- docs/IMPLEMENTATION_PLAN.md §8 чекбоксы устарели; AI-раздел завышен (см. AI-аудит G.6).
- Historical: connection_limit=1 отвергнут (2026-12-03), isolate:false отвергнут (риск утечки состояния).
- Logs серий: .pg-test/series-* (gitignored).
