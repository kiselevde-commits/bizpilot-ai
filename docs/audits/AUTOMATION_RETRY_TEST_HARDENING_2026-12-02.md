# BizPilot AI — Automation Retry Test Hardening

**Дата:** 2026-12-02  
**Задача:** P1 + P2 + P3 + P6 из `AUTOMATION_RETRY_5_OWN_DEEP_AUDIT_2026-12-02.md`  
**Режим:** implementation + verification (только тесты, production не изменялся)

## 1. Executive Summary

Секция `5.own` усилена: теперь она доказывает переход `FAILED → RETRYING`, сброс `attempts`, замену `lastError`, сохранение `idempotencyKey`, создание ровно одной записи `ActivityLog(automation.retry_requested)` и содержимое HTTP-ответа. Фикстура workspace A создаёт событие с `attempts=2`, поэтому сброс в `0` наблюдаем. Окружение retry-тестов герметизировано через `vi.stubEnv` / `vi.unstubAllEnvs`.

Добавлены 8 HTTP-сценариев route-handler: `SENT → 409`, истёкшие 24 часа → `409`, повторный retry → `200 + 409`, OPERATOR на своём событии → `403`, отсутствие `Origin` → `403`, отсутствие сессии → `401`, 31-й запрос → `429 + Retry-After`, параллельный retry → `[200, 409]` с одной записью аудита.

Unit-набор усилен: проверяются условие `updateMany` (`id + workspaceId + status: FAILED`), отсутствие `idempotencyKey` в `data`, точный payload `ActivityLog` и отказ при `updateMany.count === 0` → `CONFLICT`.

Фактические проверки: `pnpm typecheck` — exit 0; `pnpm lint` — exit 0; целевые unit-тесты — 2 файла, 30 passed, 0 failed. Integration-прогоны **не выполнялись**: изолированный кластер `127.0.0.1:54329` остановлен, а запуск PostgreSQL в рамках задания запрещён. Динамическая верификация integration помечена как BLOCKED (`DB_UNREACHABLE`).

## 2. Verdict

**PARTIAL PASS.**

Реализация и статическая/unit-верификация завершены. Динамическая проверка integration-сценариев не выполнена из-за недоступности изолированной тестовой БД; искусственно получить PASS не пытались.

## 3. Root Cause

Исходная проверка `expect(["RETRYING", "PENDING", "FAILED", "SENT"]).toContain(own?.status)` допускала исходный `FAILED`, поэтому no-op retry (HTTP 200 без фактической смены статуса) проходил. Фикстура создавала событие с `attempts=0`, из-за чего сброс счётчика был недоказуем. Не проверялись `idempotencyKey`, `ActivityLog`, тело ответа и отсутствие новых событий. HTTP-ветки ошибок retry-endpoint вообще не были покрыты.

## 4. Changes

| Файл | Было SHA-256 | Стало SHA-256 | Суть |
|---|---|---|---|
| `tests/integration/http-role-matrix.integration.test.ts` | `2FC56B200A356F6DE3F811E86F0923D28AE8F49A62C4D23D4C1161B0CB9D35D0` | `B8A8200A694968753394A7D96351885C9EEC65B5CA946438469CD6FB636EC85D` | Усилена `5.own`, фикстура A с `attempts=2`, герметичный env, helpers и 8 новых HTTP-тестов |
| `tests/unit/automation-service.test.ts` | `8271035A6E94BD8FA7559E407E9DF6501B146A58760BF91A3FBA611C17D8EF6D` | `F4EEDCED0788546CE605660AC061396233194FBE3F365CD876E6065EA41D6031` | Усилен retry-тест, добавлен тест `updateMany.count === 0 → CONFLICT` |
| `tests/helpers/test-fixtures.ts` | `5C102EED733A134C870910DF9613C1123BD99DCDBBEE8A5F25DCD80C52C4270A` | `36F5C51EC5B2FB583CD0BCF96E9FFEB083097B88BC38A92828C95805F591F94A` | Минимальный ремонт уже существовавшей синтаксической ошибки: отсутствовал закрывающий `*/` у doc-комментария перед `cleanupFixtureScope` (блокировал `typecheck`, `lint` и импорт integration-тестов) |

Других файлов задание не меняло.

## 5. 5.own

| Проверка | До | После |
|---|---|---|
| `status` | `["RETRYING","PENDING","FAILED","SENT"]` — регрессия `FAILED` проходила | `toBe("RETRYING")` |
| `attempts` | не проверялось; фикстура создавала `0` | перед retry `2`, после `0` |
| `lastError` | не проверялось | `not.toBe("test failure")`; `null` не требуется, так как dispatcher без n8n пишет диагностику |
| `idempotencyKey` | не проверялось | побайтно совпадает с исходным |
| `ActivityLog` | не проверялось | ровно одна новая запись; `actorId = MANAGER`, `workspaceId = A`, `entityId` события, `entityType = "automation"`, `action = "automation.retry_requested"`, `metadata.idempotencyKey` совпадает |
| Response body | только HTTP 200 | `success = true`, `data.event.id`, `data.event.status = "RETRYING"`, `data.event.attempts = 0`, `dispatched` — boolean и `true` |
| Workspace ownership | чужое событие остаётся `FAILED` | чужое событие остаётся `FAILED`; число событий workspace A не изменилось (новое событие не создано) |

Секция `5.retry` не ослаблена: сохранены `403` для OPERATOR, `404` для чужого события, полный snapshot workspace B и сравнение `attempts`.

## 6. New HTTP coverage

| Сценарий | Ожидание | Результат | Exit |
|---|---|---|---|
| SENT retry | 409 `CONFLICT`, событие без изменений, нет retry-log | Реализовано; прогон не выполнен (`DB_UNREACHABLE`) | — |
| Expired retry | 409 `CONFLICT`, `FAILED`/`attempts`/`lastError`/`idempotencyKey` без изменений | Реализовано; прогон не выполнен (`DB_UNREACHABLE`) | — |
| Repeated retry | 200 + 409, `RETRYING`, `attempts=0`, ровно 1 log, 1 строка на `idempotencyKey` | Реализовано; прогон не выполнен (`DB_UNREACHABLE`) | — |
| OPERATOR own | 403 `FORBIDDEN`, без изменений, нет retry-log | Реализовано; прогон не выполнен (`DB_UNREACHABLE`) | — |
| No Origin | 403 `FORBIDDEN`, без изменений, нет retry-log | Реализовано; прогон не выполнен (`DB_UNREACHABLE`) | — |
| No session | 401 `UNAUTHORIZED`, без изменений, нет retry-log | Реализовано; прогон не выполнен (`DB_UNREACHABLE`) | — |
| Rate limit #31 | 429 + `Retry-After`; запросы 1–30 не 429; ровно 1 log | Реализовано; прогон не выполнен (`DB_UNREACHABLE`) | — |
| Parallel retry | 1×200 + 1×409, ровно 1 log, 1 строка на `idempotencyKey` | Реализовано через `Promise.all` без sleep; прогон не выполнен (`DB_UNREACHABLE`) | — |

## 7. Unit Results

- Усилен существующий тест `retryAutomationEvent`: исходное событие `attempts=2`, `lastError="test failure"`; проверяются точный `where` (`id`, `workspaceId`, `status: "FAILED"`) и `data` (`RETRYING`, `attempts: 0`, `nextRetryAt`, `lastError: null`, lease сброшен); подтверждено отсутствие `idempotencyKey` в `data`; проверен точный payload `activityLog.create`.
- Добавлен тест: при `updateMany → { count: 0 }` сервис возвращает `CONFLICT`, `activityLog.create` не вызывается, `findFirst` вызывается один раз.
- `tests/unit/automation-retry.test.ts` (политика retry) не изменялся и проходит.

## 8. Test Results

| Команда | Exit | Файлы | Passed | Failed | Skipped | Примечание |
|---|---:|---:|---:|---:|---:|---|
| `pnpm typecheck` | 0 | — | — | — | — | чисто |
| `pnpm lint` | 0 | — | — | — | — | чисто |
| `pnpm exec vitest run tests/unit/automation-service.test.ts tests/unit/automation-retry.test.ts` | 0 | 2 | 30 | 0 | 0 | таймаутов нет |
| `node scripts/guard-test-db.mjs` | 1 | — | — | — | — | psql не смог подключиться к тестовому кластеру |
| `pnpm prisma:status:test` | 1 | — | — | — | — | `P1001: Can't reach database server at 127.0.0.1:54329` |
| `pnpm test:integration:test -- tests/integration/http-role-matrix.integration.test.ts` | — | — | — | — | — | **не запускался**: `DB_UNREACHABLE` |
| `pnpm test:integration:test -- tests/integration/automation-dispatch.integration.test.ts tests/integration/http-auth-csrf-ratelimit.integration.test.ts` | — | — | — | — | — | **не запускался**: `DB_UNREACHABLE` |
| Полный integration suite | — | — | — | — | — | не запускался: `DB_UNREACHABLE` |

## 9. Regression Evidence

- Если из production-обновления убрать `status: "RETRYING"` (оставив остальные поля), `updateMany` по-прежнему вернёт `count = 1`, `ActivityLog` создастся, HTTP-ответ будет 200, но строка останется `FAILED`. Новая проверка `expect(own?.status).toBe("RETRYING")` упадёт; прежний список из четырёх значений такую регрессию пропускал.
- Если убрать `attempts: 0`, исходное значение `2` сохранится, и `expect(own?.attempts).toBe(0)` упадёт. Ранее фикстура с `attempts=0` делала эту регрессию невидимой.
- Если убрать запись `ActivityLog`, упадёт проверка ровно одной новой записи с точными `actorId`/`workspaceId`/`entityId`/`action`/`metadata`.
- Если изменить `idempotencyKey`, упадёт сравнение с исходным значением; если создать новое событие, упадёт сравнение числа событий workspace A.
- Mutation-testing с записью в рабочую копию не выполнялся; production-код не изменялся даже временно.

## 10. Production Integrity

SHA-256 production/контрактных файлов до и после задания совпадают:

| Файл | SHA-256 |
|---|---|
| `services/automation.service.ts` | `6C59CD5AB2BC443D257A4DA3A8B13D641DF873DA6BC1C5B1F6C31AB424DC9771` |
| `app/api/automation/events/[id]/retry/route.ts` | `D7486C023161433E482D8A59A7C402A2B30AE395EE9E64591D8BC529D6AB68A3` |
| `lib/integrations/retry.ts` | `27BCA6A09244EEC5F242F129988D3DE5A07C37A99C0CBE1F3B6EDCE6D038FFB6` |
| `lib/integrations/n8n.ts` | `F98FECEC5C1BEC5D20416B34C04110E2906A0023C20A3882BD0BEAD30F6DECE8` |
| `prisma/schema.prisma` | `1E05CDE0DC3ADC0C639C4B9A17FB75D4B22B073CA6D55ACB145749A6A8187ADC` |
| `lib/auth/roles.ts` | `9D97309857240DAF34E15C59815F05E3AAA0650F7EF303018940F098520FB71C` |
| `lib/api/origin.ts` | `C92B43381889FDD276A69B90295AE8DBFC63326A56C0FA030664C3DABB4CACE5` |
| `lib/api/handle-error.ts` | `F0B797AE33E6CCE4F70E39A2D4D31879BC894FB12B5D0E1E41C4CF501FE68820` |
| `lib/api/envelope.ts` | `24427929E0558113B9852AAED677506086CF1D1055CF60FBCD1C73FD435F03B7` |
| `lib/security/rate-limit.ts` | `92ABB478F68FFEF862AC3A7DAE0172BA9E6D87BEBBFFF9013DDA76C47CE87557` |

Prisma schema и миграции не менялись; `prisma generate/migrate/seed` не запускались.

## 11. Git Integrity

- HEAD: `2311b8db16f4ea3c08edf61957ee95b6b0af93a4`
- Branch: `master`
- Baseline: 45 modified, 60 untracked, 0 deleted.
- Final: 46 modified, 60 untracked, 0 deleted.
- Изменение `+1 modified` — это `tests/unit/automation-service.test.ts`, который до задания был tracked и чистым.
- Удалённых файлов нет; исходные untracked-файлы пользователя сохранены; commit/push/reset/checkout/clean/stash не выполнялись.

## 12. Database Integrity

- Использовалась только конфигурация `127.0.0.1:54329 / bizpilot_test` (проверки guard/status); к `127.0.0.1:5432`, dev или production БД подключений не было.
- PostgreSQL не запускался, не перезапускался и не останавливался.
- Миграции, `prisma generate` и seed не выполнялись.
- Integration-тесты не запускались, поэтому тестовая БД в рамках задания не изменялась.
- Новые события создаются только в workspace A и удаляются существующим `cleanupFixtureScope(scope)` в `afterAll`; хуки очистки не менялись.

## 13. Remaining Risks

- 8 новых HTTP-сценариев и обновлённая `5.own` **не выполнены** — runtime-корректность не доказана до запуска integration.
- Детерминизм параллельного теста обоснован условным `updateMany` под row-lock, но динамически не подтверждён.
- Герметичность n8n (`vi.stubEnv` / `vi.unstubAllEnvs`) реализована, но не проверена прогоном.
- В `tests/helpers/test-fixtures.ts` исправлена уже существовавшая синтаксическая ошибка (отсутствующий `*/`); это единственное изменение вне двух целевых тестовых файлов, оно было необходимым для `typecheck`, `lint` и импорта integration-тестов.
- Полный integration suite и соседние `automation-dispatch` / `http-auth-csrf-ratelimit` не проверялись.

## 14. Final Recommendation

Считать automated retry достаточно покрытым **пока нельзя**: реализация тестов готова, статические и unit-проверки зелёные, но integration-доказательство отсутствует. Для завершения нужно с отдельного разрешения запустить изолированный кластер `127.0.0.1:54329` и выполнить:

1. `pnpm test:integration:test -- tests/integration/http-role-matrix.integration.test.ts`
2. `pnpm test:integration:test -- tests/integration/automation-dispatch.integration.test.ts tests/integration/http-auth-csrf-ratelimit.integration.test.ts`
3. при доступности — полный integration suite.

Только после зелёного прогона этих команд задачу можно перевести в PASS.
