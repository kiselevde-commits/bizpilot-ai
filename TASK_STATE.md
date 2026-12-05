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
- [x] Решения владельца D-009 зафиксированы: P1001-вариант C; коммиты без push; security PARTIAL (не sign-off; production n8n заблокирован до независимого аудита); customerType docs-only (docs синхронизированы); http-live/E2E на изолированном контуре + CI job с артефактами.

## В работе
- [ ] Этап C: логические коммиты (P0-2 → P0-1 → D-008+CI → docs/память), без push.
- [ ] Этап D: CI http-live job с артефактами падений + локальный прогон http-live и mock-AI E2E на изолированном контуре.
- [ ] Этап E: независимый security review P0-1 при доступности reviewer (5 системных отклонений запуска подряд).

## Следующий шаг
Этапы D и E (CI http-live job с артефактами; локальный http-live + mock-AI E2E на изолированном контуре; повторный независимый security review при доступности reviewer) → отчёт владельцу с hashes и составом коммитов. Далее P1-дорожная карта (P1-A AI, P1-B security, P1-C CI, P1-D UI, P1-E продукт).

## Не забыть
- Коммитить только с разрешения владельца; в дереве: WIP n8n (P0-1) + P0-2 + спринт-изменения.
- integrationStatus: при enabled+config показывает фактический Integration.status (ERROR виден в UI).
- integrationStatus=ACTIVE не скрывает ERROR (исправлено QA-находкой).
- docs/IMPLEMENTATION_PLAN.md §8 чекбоксы устарели; AI-раздел завышен (см. AI-аудит G.6).
- Historical: connection_limit=1 отвергнут (2026-12-03), isolate:false отвергнут (риск утечки состояния).
- Logs серий: .pg-test/series-* (gitignored).
