# Task State

Обновлено: 2026-12-06 (Phase 2: http-live в merge-gate; критерий стабильности выполнен).
Ветка: master @ fa030c4 + C4 (Phase 2). Коммиты C5a/C5b запушены; C1/C2/C3 — раньше.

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
- [x] **http-live в merge-gate (Phase 2, 2026-12-06).** Критерий стабильности введён ДО серии прогонов: **≥3 последовательных зелёных прогона job `http-live` в GitHub Actions на `ubuntu-latest`, на ОДНОМ И ТОМ ЖЕ HEAD, без retry и flaky-перезапусков, в окне 24 часа по UTC**. Локальные прогоны (Windows, 127.0.0.1:54329) — предварительная проверка и в зачёт критерия НЕ идут.
  Причина падения (C5a, run 47573711711): `playwright.http.config.ts` прощупывал свободный порт при загрузке конфига; `use.baseURL` разрешался в `:3101`, а webServer стартовал на `:3100` (`Starting WebServer process ... --port 3100`, health 200 на :3100, затем `GET http://localhost:3101/api/auth/csrf` → ECONNREFUSED). Фикс C5b (fa030c4): порт стал детерминированным (HTTP_LIVE_PORT или 3100), probing удалён, занятый порт — явный fail вместо тихого переезда на другой порт.
  Серия (HEAD `fa030c4a1e3b4b0d54e85185ff10897b9587d9cc`, все `conclusion: success`, job `Live HTTP security (PostgreSQL)` success, run 1 — 26 passed за 31.7s):
  - run 1 (push): https://github.com/kiselevde-commits/bizpilot-ai/actions/runs/47574824797
  - run 2 (workflow_dispatch --ref master): https://github.com/kiselevde-commits/bizpilot-ai/actions/runs/47575190871
  - run 3 (workflow_dispatch --ref master): https://github.com/kiselevde-commits/bizpilot-ai/actions/runs/47575521068
  `continue-on-error: true` снят коммитом C4; merge-gate включён. При красном run флаг НЕ откатывается — флейк чинится.
- G.3-A остаётся docs-only; G.6 — вне спринта.

## Следующий шаг
Remaining: независимый security sign-off (n8n production gate заблокирован до аудита); retention/purge AI-истории — отдельная задача (велось ночью в рабочем дереве, см. NIGHT_REPORT.md); Retry-After/backoff для провайдерских 429 (велось ночью в рабочем дереве); ужесточение promptHash (сейчас остаётся в ответе); prettier-косметика pre-existing.


## Gap-list до «завершения проекта»

Цель считается достигнутой, когда список ниже пуст. Пункты разбиты по типу блокера — не по приоритету.

### Закрыто

- **[а] CI/http-live в merge-gate** — закрыто 2026-12-06. 3 зелёных прогона на одном HEAD `fa030c4` + run 4 на `225949c`, `continue-on-error` снят, критерий стабильности зафиксирован.
- **[в] Retry-After/backoff для 429/5xx** — закрыто 2026-12-06. Коммиты `c06386e` + follow-up тестовых; джиттер и отдельный backoff-suite — отдельный коммит в этой сессии.
- **[б] retention/purge AI-истории** — закрыто 2026-12-06. D-012 закрыт, `lib/ai/retention.ts` + `AIService.purgeAiHistory` + `scripts/purge-ai-history.mjs`. N₁=180, N₂=365, ENV `AI_RETENTION_SUCCESS_DAYS`/`AI_RETENTION_PURGE_DAYS`.
- **P1-A AI-спринт** (G.4/G.5/G.1/G.2/G.8/G.7) — закрыто 2026-12-05.
- **P1-B1 + progress bars** — закрыто 2026-12-06.

### Требует решения владельца (go на конкретное значение/решение)

1. **Включение n8n в production** — после независимого security sign-off (см. ниже). Формат: письменное подтверждение в DECISIONS.md с датой и списком проверенных контуров.
2. **Ужесточение `promptHash`** — сейчас возвращается в `GET /api/ai/history`. Решение: (i) убрать из ответа API, (ii) оставить и добавить ротацию, (iii) ограничить доступ по роли.
3. **Prettier-косметика pre-existing** — прогнать `pnpm format` по всему репозиторию (крупный дифф) или оставить как есть. Решение: запускать ли `pnpm format --write` и в каком коммите.
4. **История 6+N локальных коммитов** — уже запушена в этой ветке. Решение: (i) squash через интерактивный rebase до 1-2 коммитов, (ii) оставить как есть (детальная история тестов/фиксов), (iii) переложить в squash-merge через PR.

### Требует человека (не код)

1. **Security sign-off n8n (пункт «г»)** — независимый аудит n8n-интеграции (HMAC, replay, payload allowlist, карантин legacy). Сейчас статус PARTIAL (внутренняя проверка). До закрытия production n8n gate заблокирован.

### Требует миграции БД

1. **Индекс `[createdAt]` на `AIAnalysis`** — отложено. Retention работает через существующие индексы `[leadId, createdAt]` и `[status, createdAt]`; на текущем объёме приемлемо. Порог для миграции: рост таблицы выше ~1 млн строк или замедление purge >30 с. Миграция — отдельным коммитом с диффом schema.prisma и `prisma migrate dev` на изолированной тестовой БД (127.0.0.1:54329), затем деплой по обычному процессу.

### Прочее (не блокирует, но в gap-list)

1. **ENVIRONMENT_BLOCKER.md** — решение владельца по варианту (а)/(б)/(в). До решения — работаем с обходами: git с `--git-dir/--work-tree`, node-fs-retry, проверки только в CI.
2. **Lint на `--max-failures`** — CI сейчас показывает только первый провал по файлу; для быстрого фидбэка добавить в unit/integration job `--reporter=verbose`. Отдельным коммитом, после решения владельца.

### Оценка объёма

- **Закрыто:** пункты (а), (б), (в), P1-A, P1-B1 — 0 сессий.
- **Требует go (4 решения):** 1 сессия (только решения + возможно 1-2 маленьких коммита).
- **Security sign-off n8n:** отдельная сессия с независимым аудитором — оценка 1-2 сессии.
- **Миграция [createdAt]:** 1 сессия (schema + миграция + прогон на изолированной БД).
- **ENVIRONMENT_BLOCKER:** 1 сессия на настройку среды (вариант а) или адаптация процесса (вариант в).

**Минимальный путь до «завершения»:** решения владельца (п.2 выше) + security sign-off + ENVIRONMENT_BLOCKER. Оценка — 3-4 сессии.

**Процессный долг:** фичи — на feature-branches + PR, master держать зелёным. Сейчас фичи идут на master → лента GitHub в красном на каждой итерации разработки. Merge-gate #12 включён, но защищает только финальное состояние, не процесс.

## Не забыть
- Коммитить только с разрешения владельца (AGENTS.md §10); изменения пунктов б/в держатся в рабочем дереве без коммита.
- integrationStatus: при enabled+config показывает фактический Integration.status (ERROR виден в UI).
- integrationStatus=ACTIVE не скрывает ERROR (исправлено QA-находкой).
- docs/IMPLEMENTATION_PLAN.md §8 чекбоксы устарели; AI-раздел завышен (см. AI-аудит G.6).
- Historical: connection_limit=1 отвергнут (2026-12-03), isolate:false отвергнут (риск утечки состояния).
- http-live порт: детерминированный (HTTP_LIVE_PORT или 3100). Не возвращать probing — это источник 3100↔3101.
- Logs серий: .pg-test/series-* (gitignored).
