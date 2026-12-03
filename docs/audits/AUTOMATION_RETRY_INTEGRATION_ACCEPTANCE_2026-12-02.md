# BizPilot AI — Automation Retry Integration Acceptance

**Дата:** 2026-12-02  
**Проект:** `F:/Project1/BezPilot_AI`  
**Ветка:** `master`  
**HEAD:** `2311b8db16f4ea3c08edf61957ee95b6b0af93a4`  
**Задача:** AUTOMATION RETRY INTEGRATION ACCEPTANCE / final acceptance closure  
**Режим:** read-only acceptance. В финальной стадии не изменялись production-код, тесты, конфигурация, Prisma schema и миграции; создан только этот отчёт.

## 1. Контекст и границы

Предыдущий этап `docs/audits/AUTOMATION_RETRY_TEST_HARDENING_2026-12-02.md` зафиксировал `PARTIAL PASS` из-за недоступности изолированной БД (`DB_UNREACHABLE`). Его статические и unit-выводы здесь не переписываются. Предыдущий deep audit `docs/audits/AUTOMATION_RETRY_5_OWN_DEEP_AUDIT_2026-12-02.md` также не изменялся.

Текущий отчёт фиксирует новый факт: целевые integration-прогоны A/B/C фактически выполнены на изолированном PostgreSQL, их результаты сохранены. Это снимает прежний блокер `DB_UNREACHABLE`, но не превращает итог в безусловный `PASS`: остаются ограничения по доказательности, `pg_amcheck` и безопасному завершению кластера (разделы 7, 10 и 11).

В финальной стадии:

- A не запускался повторно;
- B и C в финальной стадии не запускались;
- не выполнялись `pnpm test:integration:test`, полный integration suite, E2E и load-тесты;
- не выполнялись миграции, seed, `db push`, `CREATE EXTENSION`, repair/reset/recreate, удаление stale-файлов;
- не выполнялись staging, commit, push, reset, checkout, clean, stash и другие изменяющие Git-операции.

## 2. Команды и механика запуска

| Прогон | Команда | Файл |
|---|---|---|
| A | `pnpm test:integration:isolated --only http-role-matrix` | `tests/integration/http-role-matrix.integration.test.ts` |
| B | `pnpm test:integration:isolated --only automation-dispatch` | `tests/integration/automation-dispatch.integration.test.ts` |
| C | `pnpm test:integration:isolated --only http-auth-csrf-ratelimit` | `tests/integration/http-auth-csrf-ratelimit.integration.test.ts` |

`scripts/run-integration-isolated.mjs`:

- фильтрует файлы по `name.endsWith(".integration.test.ts") && name.includes(onlyFilter)` (строки 160–161);
- запускает один файл на дочерний процесс;
- запускает дочерний процесс через `run-with-test-env` с `--no-file-parallelism --maxWorkers=1` (строки 245–254);
- сохраняет полный stdout/stderr каждого файла в отдельный лог;
- пишет `summary.json` (строка 171);
- не содержит внутреннего вызова `guard-test-db`; проверка БД выполнялась отдельно, read-only, до тестов.

`guard-test-db` перед прогонами подтвердил:

- host `127.0.0.1`;
- port `54329`;
- database `bizpilot_test`;
- user `bizpilot_test`;
- schema `public`;
- marker `test`;
- comment `bizpilot-test-env v1`.

## 3. Фактические результаты A/B/C

| Прогон | Файл | Vitest | Passed | Failed | Skipped | Exit | State | Duration (summary) | Timeout |
|---|---|---|---:|---:|---:|---:|---|---:|---|
| A | `http-role-matrix.integration.test.ts` | v5.1.1 | 33 | 0 | 0 | 0 | `PASS` | `23413 ms` | нет |
| B | `automation-dispatch.integration.test.ts` | v5.1.1 | 6 | 0 | 0 | 0 | `PASS` | `3621 ms` | нет |
| C | `http-auth-csrf-ratelimit.integration.test.ts` | v5.1.1 | 19 | 0 | 0 | 0 | `PASS` | `6579 ms` | нет |
| **Итого** | **3 файла** | — | **58** | **0** | **0** | **0** | **`PASS`** | — | **нет** |

Дополнительно для каждого прогона:

- `postmasterChangedDuringCycle=false`;
- `postmasterRestarts=[]`;
- `dbUnreachable=[]`;
- `missedDb=false`;
- `timedOutFiles=[]`;
- `countBefore` и `countAfter` совпадают: `{ workspace: 7, user: 9, task: 18, lead: 23 }`;
- `postmasterStart.atCycleStart = postmasterStart.atCycleEnd = 2026-12-02 23:14:18.277671+05`;
- `A.exit`, `B.exit`, `C.exit` содержат `0`.

Vitest-трейлеры:

- A: `Test Files 1 passed (1)`, `Tests 33 passed (33)`, duration `22.27s`;
- B: `Test Files 1 passed (1)`, `Tests 6 passed (6)`, duration `2.75s`;
- C: `Test Files 1 passed (1)`, `Tests 19 passed (19)`, duration `5.73s`.

Что покрывают прогоны:

- A — HTTP role matrix: foreign workspace reads, foreign FK в create bodies, foreign mutations, proposal lifecycle, automation retry isolation. В A входит 33 теста, включая `5.retry` (чужое событие) и девять тестов `5.own*`.
- B — outbox dispatcher: `FOR UPDATE SKIP LOCKED`, конкурентная доставка, lease, `nextRetryAt`, событие старше 24 часов, workspace-scoped stale `CLAIMED`.
- C — HTTP auth/CSRF/content-type/rate-limit: отсутствие сессии, Origin-guard, content-type, лимиты, изоляция лимитов, сброс store, контракт hydrated session.

## 4. 13 сценариев retry: source-to-evidence

Ниже — 13 проверяемых сценариев/утверждений. Они покрыты девятью test-case: пять утверждений находятся внутри `5.own`, остальные — в отдельных тестах. Это не 13 отдельных test-case и не 13 отдельных строк в исходном логе.

Общие helpers:

- `countRetryLogs` (`tests/integration/http-role-matrix.integration.test.ts:216-225`) фильтрует `workspaceId = fxA.workspaceId`, `entityType = "automation"`, `entityId = eventId`, `action = "automation.retry_requested"`.
- `createRetryEvent` (`:760-781`) по умолчанию создаёт `status=FAILED`, `attempts=2`, `lastError="test failure"`, `idempotencyKey="hrm-retry-${randomUUID()}"`; поддерживает overrides, включая `status="SENT"` и `createdAt = Date.now() - MAX_EVENT_AGE_MS - 60_000`.
- `MAX_EVENT_AGE_MS` = `24 * 60 * 60 * 1000` (`lib/integrations/retry.ts:5`).
- В `describe("HTTP role matrix — automation retry isolation")` перед каждым тестом `vi.stubEnv("N8N_WEBHOOK_URL", "")` и `vi.stubEnv("N8N_WEBHOOK_SECRET", "")` (`:1408-1411`), после — `vi.unstubAllEnvs()` (`:1413-1415`). n8n не настроен, поэтому dispatcher оставляет событие в `RETRYING` и записывает диагностику; требование `lastError === null` намеренно отсутствует.
- `STATUS_BY_CODE` (`:244-253`): `FORBIDDEN=403`, `CONFLICT=409`, `UNAUTHORIZED=401`, `RATE_LIMITED=429`. `expectDenied` (`:262-278`) проверяет и HTTP-статус, и код ошибки.

| № | Сценарий / test id | Источник | Что проверяется | Доказательство и runtime basis | Статус |
|---:|---|---|---|---|---|
| 1 | `5.own`: переход в `RETRYING` | `:1442`; assertions `:1463`, `:1471` | HTTP `body.data.event.status === "RETRYING"` и DB `own.status === "RETRYING"` | A: файл `33 passed (33)`, exit 0, skip 0; сценарий входит в файл; source mapping | `PASS`* |
| 2 | `5.own`: `attempts` 2 → 0 | `:1442`; before `:1448`; body `:1464`; DB `:1472`; также `5.own.repeat` `:1558`, `5.own.parallel` `:1670` | `eventBefore.attempts=2`, ответ и DB дают `attempts=0` | A: 33/33; source mapping | `PASS`* |
| 3 | `5.own`: замена `lastError` | `:1442`; `:1449`, `:1473` | до retry `lastError="test failure"`, после `own.lastError !== "test failure"`; `null` не требуется | A: 33/33; source mapping | `PASS`* |
| 4 | `5.own`: сохранение `idempotencyKey` и отсутствие нового события | `:1442`; `:1451`, `:1474`, `:1476-1479`, `:1498`; repeat `:1560-1562`; parallel `:1672-1674` | ключ не изменился; `metadata.idempotencyKey` совпадает; число событий не выросло; `automationEvent.count({ where: { idempotencyKey } }) === 1` | A: 33/33; source mapping | `PASS`* |
| 5 | `5.own`: ровно один `ActivityLog` | `:1442`; `:1455`, `:1481-1498` | `countRetryLogs === retryLogsBefore + 1`; ровно одна отфильтрованная запись; `actorId`, `workspaceId`, `entityId`, `entityType`, `action`, `metadata`; нового события нет | A: 33/33; source mapping; отдельного verbose-имени теста нет | `PASS`* |
| 6 | `5.own.sent`: `SENT → 409` | `:1506`; `:1511-1520` | `createRetryEvent({ status: "SENT" })`; `expectDenied(... ["CONFLICT"])`; `CONFLICT=409`; событие не изменилось; `countRetryLogs=0` | A: 33/33; source mapping | `PASS`* |
| 7 | `5.own.expired`: истёкшие 24 часа → `409` | `:1523`; `:1525-1539` | `createdAt` старше `MAX_EVENT_AGE_MS + 60_000`; `CONFLICT`/409; событие не изменилось; лога нет | A: 33/33; source mapping | `PASS`* |
| 8 | `5.own.repeat`: повторный retry → `200 + 409` | `:1542`; `:1549-1562` | первый вызов `200`, второй `CONFLICT`/409; итог `RETRYING`, `attempts=0`, `countRetryLogs=1`, одна строка на `idempotencyKey` | A: 33/33; source mapping | `PASS`* |
| 9 | `5.own.operator`: OPERATOR на своём событии → `403` | `:1565`; `:1570-1579` | `asUser(OPERATOR)`, `FORBIDDEN`/403; событие не изменилось; лога нет | A: 33/33; source mapping | `PASS`* |
| 10 | `5.own.origin`: нет `Origin` → `403` | `:1582`; `:1587-1596` | `callRetryRoute(..., { origin: null })`, `FORBIDDEN`/403; событие не изменилось; лога нет | A: 33/33; source mapping | `PASS`* |
| 11 | `5.own.session`: нет сессии → `401` | `:1599`; `:1604-1617` | `requireUser.mockRejectedValueOnce(AppError("UNAUTHORIZED", ...))`, `UNAUTHORIZED`/401; событие не изменилось; лога нет | A: 33/33; source mapping | `PASS`* |
| 12 | `5.own.rate`: 31-й запрос → `429` | `:1620`; `:1630-1647` | `resetRateLimitStore()`; 30 последовательных вызовов: первый `200`, 2–30 — 29×409; 31-й — `RATE_LIMITED`/429; `Retry-After` числовой, finite, `> 0`; `countRetryLogs=1` | A: 33/33; source mapping | `PASS`* |
| 13 | `5.own.parallel`: два одновременных retry → `[200, 409]` | `:1653`; `:1661-1674` | `Promise.all`; отсортированные статусы `[200, 409]`; `RETRYING`, `attempts=0`, `countRetryLogs=1`, одна строка на `idempotencyKey` | A: 33/33; source mapping | `PASS`* |

`*` — сценарий входит в файл `http-role-matrix.integration.test.ts`, который в A завершился `33 passed (33)`, `0 failed`, `0 skipped`, exit 0, `state=PASS`. При этом исходный лог A не печатает отдельную строку с именем каждого сценария, а `summary.json` не содержит `passedNames`. Поэтому статус `PASS` в таблице означает «тест в составе успешно пройденного файла + статическое соответствие исходнику», а не отдельную runtime-строку. Это одна из причин итогового `PARTIAL PASS`.

`5.retry` (`:1417`) — отдельный тест на чужое событие: OPERATOR получает `FORBIDDEN`, ADMIN/MANAGER — `NOT_FOUND`; событие workspace B остаётся `FAILED`. Он также входит в 33 теста A, но не входит в 13 перечисленных выше сценариев.

## 5. Почему `failed=null` / `skipped=null` — не противоречие

В `summary.json` у файла:

- `failed: null`;
- `skipped: null`;
- при этом `totals.failedTests: 0`, `totals.skippedTests: 0`.

Причина в парсере `lib/test/runner-contract.ts:176-203`:

- `parseVitestSummary` ищет в строке `Tests ...` токены `(\d+)\s+failed` и `(\d+)\s+skipped`;
- Vitest печатает только ненулевые категории, поэтому в строке `Tests 33 passed (33)` этих токенов нет;
- `passed=33`, `total=33`, `failed=null`, `skipped=null`;
- `decideFileVerdict` (`:245-291`) не считает `null` падением: он падает при `failed > 0`, ненулевом exit code, timeout/spawn error или отсутствии `passed`;
- `totals` суммируют `row.failed ?? 0` и `row.skipped ?? 0`, поэтому дают `0`.

Следствие: `testsFailed: unknown` и `testsSkipped: unknown` в clean-логе — это обозначение `null`, а не доказательство падений или skip. Фактическое отсутствие skip подтверждается трейлером `33 passed (33)`: 33 из 33 прошли, категории `skipped` нет. При этом сам runner не валит прогон при наличии `skipped`; это ограничение runner, а не скрытый skip в данных.

## 6. Доказательная гранулярность

- A: `A-scenarios.txt` содержит 21 запись, `A-scenarios-list.raw.txt` — вывод `vitest list`, `A-passed-scenarios.txt` — 3 строки с файлом/сьютом/одним тестом; всё это статические списки/диагностика, а не runtime-доказательство. Фактический результат A — 33 теста.
- A: `A-runner.clean.log` печатает только файловый уровень `33 tests` и, например, `2.ADMIN...`; не все индивидуальные имена.
- A: `A-summary.json` не содержит `passedNames`; в нём только агрегаты.
- B: `B-scenarios.txt` — 6 статических записей; `B-runner.clean.log` печатает `outbox dispatcher against PostgreSQL (6)` и одну строку `scopes stale CLAIMED...`; фактический результат — 6/0/0.
- C: `C-scenarios.txt` — 19 статических записей; `C-runner.clean.log` печатает `HTTP rate limit (7)` и строки `4.post`, `4.isolation`, `4.reset`; фактический результат — 19/0/0.
- Отдельного `vitest`-репорта с per-test JSON/verbose и `passedNames` нет; таблица 13 сценариев опирается на file-level pass + исходники.

Повторных запусков и retry не было. A/B/C не перезапускались в финальной стадии.

## 7. PostgreSQL: изоляция и состояние

### 7.1. Конфигурация

- Использовался только `.env.test`; `DATABASE_URL == TEST_DATABASE_URL`; shell-override не применялся.
- Цель: `127.0.0.1:54329`, database `bizpilot_test`, user `bizpilot_test`, schema `public`. Пароль и строка подключения в отчёте не приводятся.
- `SHADOW_DATABASE_URL` указывает на `bizpilot_test_shadow` (значение redacted), но не использовался.
- Миграции, seed, `db push`, `CREATE EXTENSION`, repair/reset/recreate не выполнялись.
- Integration-тесты работали только с изолированной `bizpilot_test`, создавали и удаляли свои фикстуры; итоговые counts `workspace/user/task/lead = 7/9/18/23` совпали с исходными. Production и dev-БД не затрагивались.
- Ранее, до финальной стадии, `prisma:status:test` дал `5 migrations found`, `up to date`; `prisma validate` прошёл. В финальной стадии эти команды не повторялись.

### 7.2. Кластер

- `.pg-test/data` существует; `postmaster.pid` содержит PID `2952`; data dir — `F:/Project1/BezPilot_AI/.pg-test/data`.
- Кластер был запущен в предыдущей части; в финальной стадии он не запускался и не останавливался; на момент проверки оставлен запущенным.
- `postmaster.opts` указывает на `F:/Program Files/PostgreSQL/16/bin/postgres.exe -D F:/Project1/BezPilot_AI/.pg-test/data`.
- `PG_VERSION=16`, `PG16.16`.
- `listen_addresses='127.0.0.1'`, `port=54329`, `inet_server_addr=127.0.0.1/32`, `inet_server_port=54329`.
- `schema='$user', public`; `search_path` и `current_database`/`current_user` соответствуют `bizpilot_test`.
- `postgresql.conf`, `postgresql.auto.conf`, `pg_hba.conf`, `pg_ident.conf` не изменялись в рамках задачи.
- Тестовый кластер один; dev-кластер на `5432` (процессы 4796 и др.) не использовался и не затрагивался; production-БД не использовалась; второй тестовый кластер/инстанс не обнаружен. `.pg-test` исключён из baseline-хэшей; хэш-утверждений по `.pg-test` нет.

### 7.3. Read-only проверки

- `pg_isready` — exit 0, `127.0.0.1:54329 - accepting connections`.
- `pg_ctl status` — exit 0, `server is running (PID: 2952)`.
- `pg_controldata`:
  - `pg_control version=1300`;
  - catalog version `202307071`;
  - system identifier `7714338169575341144`;
  - `Database cluster state: in production` — штатное состояние запущенного кластера, не признак production-БД;
  - `full_page_writes=on`, `max_connections=100`;
  - checkpoint LSN `0/3A16920`, redo `0/3A168E8`, WAL `000000010000000000000003`;
  - чтение успешно, признаков повреждения не обнаружено.
- `postmasterChangedDuringCycle=false`, `postmasterRestarts=[]`, `dbUnreachable=[]`, `timedOut=[]` во всех трёх summary.

### 7.4. `pg_amcheck`: ограничение

- Утилита: `F:\Program Files\PostgreSQL\16\bin\pg_amcheck.exe`.
- `pg_available_extensions`: `amcheck`, `default_version=1.3`, `installed_version=''`; `installed_amcheck=0`.
- Команда до и после: `pg_amcheck -h 127.0.0.1 -p 54329 -U bizpilot_test -d bizpilot_test --no-password`.
- Результат: exit 1, `warning: skipping database "bizpilot_test": amcheck is not installed`, `error: no relations to check`.
- `CREATE EXTENSION` не выполнялся.
- Это не доказательство повреждения БД и не успешная проверка целостности. `pg_controldata`, `pg_isready` и `pg_ctl status` не заменяют `pg_amcheck`.

### 7.5. Activity и shutdown

После тестов `pg_stat_activity`:

- `active_on_testdb=0`;
- `other_on_testdb=0`;
- на `bizpilot_test` виден только наш `psql` (`bizpilot_test`/`bizpilot_test`, `client backend`, `127.0.0.1/32`);
- `pgtest_admin` (PID 1140) виден как другая сессия, но других сессий на `bizpilot_test` нет;
- `pg_read_all_stats=false`, `pg_read_all_settings=false`; пустые строки скрыты;
- Vitest/Prisma/test-runner процессов не обнаружено;
- доказать отсутствие других пользователей на всём кластере нельзя.

Поэтому условия безопасного shutdown не подтверждены. `db-test-stop`, `pg_ctl stop` и остановка кластера не выполнялись; кластер оставлен запущенным. `pg_amcheck` и остальные перечисленные проверки — read-only, модификаций не вносили.

## 8. Non-test warnings

В сохранённых A/B/C-логах присутствуют не-тестовые предупреждения:

- `MODULE_TYPELESS_PACKAGE_JSON`;
- `Reparsing as ES module`;
- `node --trace-warnings`;
- `NativeCommandError` — обёртка pnpm/PNPM в stderr;
- `DEP0190`;
- Vite `configLoader: 'native'`;
- `Set VITE_CONFIG_NATIVE_IGNORE_WARNING=true`;
- в общем фоне окружения также отмечался `prisma package.json#prisma deprecated`.

Ни одно из них не является падением теста. Все три файла завершились exit 0; `0 failed`, `0 skipped`.

## 9. Git и SHA-256

- Baseline: `baseline-all-hashes.utf8.txt` — 290 записей; `baseline-all-hashes.txt` не перезаписывался.
- До создания отчёта: `git status --short` — 46 modified + 61 untracked (107 строк).
- `Compare-Object` между `git-status-before.utf8.txt` и текущим статусом до отчёта — 0 различий.
- Проверка 290 записей baseline: 290/290 хэшей совпали, 0 missing, 0 diff.
- Baseline-фильтр: `git ls-files` + `git ls-files --others --exclude-standard`, `Test-Path -PathType Leaf`, `Sort-Object -Unique`, `Get-FileHash SHA256`; `.git`, `node_modules`, `.pg-test` и temp не входят. Фильтр не расширялся.
- После создания отчёта: 46 modified + 62 untracked; единственное добавление — `docs/audits/AUTOMATION_RETRY_INTEGRATION_ACCEPTANCE_2026-12-02.md`.
- Staging, commit, push, reset, checkout, clean, stash не выполнялись.

Ключевые production/contract-файлы (baseline = current, unchanged):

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

Тесты и конфигурация:

| Файл | SHA-256 | Статус |
|---|---|---|
| `tests/integration/http-role-matrix.integration.test.ts` | `B8A8200A694968753394A7D96351885C9EEC65B5CA946438469CD6FB636EC85D` | unchanged |
| `tests/integration/automation-dispatch.integration.test.ts` | `3119AD87DA6E3C13352A8A5AB092F4A03E41B30CF89B913A32FDD73B853B68FA` | unchanged |
| `tests/integration/http-auth-csrf-ratelimit.integration.test.ts` | `11B1E548B32A58576AC14FE1B224DCD89D84D2AA7F93497541D6F82DA9DF50E3` | unchanged |
| `package.json` | `7C5E61554A5210B0CD189FD3DEC5A73415470540DBF1CD34EE3815E467F6738C` | unchanged |
| `vitest.config.ts` | `A369E71FCF50369C277CBA6CF62AD3043DCFFFE0609CC58EDD24D3264E8998AA` | unchanged |

Prisma schema и 6 файлов миграций входят в baseline и не имеют diff. Миграции не применялись.

SHA-256 самого отчёта вычисляется после создания и не встраивается в документ, чтобы не создавать self-referential хэш.

## 10. Ограничения и остаточные риски

1. **`pg_amcheck` не выполнен успешно.** `amcheck` не установлен; exit 1; успешной проверки целостности нет. Это не свидетельство повреждения, но и не доказательство отсутствия повреждения.
2. **Гранулярность доказательств.** 13 сценариев не имеют отдельных runtime-строк в исходном логе; `summary.json` не хранит `passedNames`; per-test JSON/verbose-репорт отсутствует. Статус `PASS` в таблице — file-level + source mapping.
3. **Shutdown не подтверждён.** Нельзя доказать отсутствие других пользователей всего кластера; безопасные условия остановки не подтверждены; кластер оставлен запущенным.
4. **Ограниченный scope.** Проверены только 3 целевых файла (58 тестов); полный integration suite, E2E, load и соседние сценарии не запускались.
5. **Runner и skip.** `failed=null`/`skipped=null` — особенность парсера, а не падение; при этом runner не валит прогон при `skipped`. Фактический `0 skipped` подтверждается трейлером `33 passed (33)`, `6 passed (6)`, `19 passed (19)`.
6. **Рабочее дерево не чистое.** В нём есть ранее существовавшие 46 modified + 61 untracked; они сохранены. Отчёт добавил только один untracked-файл.
7. **Non-test warnings** (раздел 8) не влияют на результат, но остаются в stderr.
8. **В финальной стадии не запускались** `pnpm lint`, `pnpm typecheck`, unit-тесты и полный suite; это acceptance-этап только по сохранённым integration-артефактам.

## 11. Итоговый вердикт

- Для фактически выполненного объёма (3 файла, 58 тестов): **PASS**. Все три файла — exit 0, `state=PASS`, `33/6/19 passed`, `0 failed`, `0 skipped`, без timeout, без смены postmaster, без DB unreachable.
- Для final acceptance closure: **PARTIAL PASS**.

Причины `PARTIAL PASS`:

- `pg_amcheck` не установлен, успешная проверка целостности не получена;
- доказательство по 13 сценариям — file-level, а не per-test;
- безопасное завершение кластера не подтверждено, кластер оставлен запущенным.

Это не `FAIL`: в выполненных прогонах нет ни одного падения, skip, timeout или DB-ошибки. Это и не полный `PASS`: перечисленные ограничения не позволяют закрыть приёмку без оговорок. Production-код, тесты, конфигурация, Prisma schema и миграции в финальной стадии не изменялись.

## 12. Артефакты

Корень: `C:\Users\kisel\AppData\Local\Temp\opencode\automation-retry-acceptance`.

| Прогон | Артефакты |
|---|---|
| A | `A-http-role-matrix.full.log`, `A-original-runner.log`, `A-runner.log`, `A-runner.clean.log`, `A-summary.json`, `A.exit`, `A-scenarios.txt`, `A-scenarios-list.raw.txt`, `A-passed-scenarios.txt`; per-file: `gigatool\isolated\cycle-1\http-role-matrix.integration.test.ts.log` |
| B | `B-automation-dispatch.full.log`, `B-original-runner.log`, `B-runner.log`, `B-runner.clean.log`, `B-summary.json`, `B.exit`, `B-scenarios.txt`, `B-scenarios-list.raw.txt`; per-file: `gigatool\isolated\cycle-1\automation-dispatch.integration.test.ts.log` |
| C | `C-http-auth-csrf-ratelimit.full.log`, `C-original-runner.log`, `C-runner.log`, `C-runner.clean.log`, `C-summary.json`, `C.exit`, `C-scenarios.txt`, `C-scenarios-list.raw.txt`; per-file: `gigatool\isolated\cycle-1\http-auth-csrf-ratelimit.integration.test.ts.log` |
| PostgreSQL | `PRE-pg-amcheck-before.log`, `PRE-pg-amcheck-before.log.exit`, `PRE-pg-ctl-status-before.log`, `PRE-pg-isready-before.log`, `PRE-pg-stat-activity-before.log`; `.pg-test/data/postmaster.pid`, `.pg-test/data/PG_VERSION`, `.pg-test/data/postmaster.opts` |
| Git/SHA | `git-status-before.txt`, `git-status-before.utf8.txt`, `baseline-all-hashes.txt`, `baseline-all-hashes.utf8.txt` |

Примечание: `gigatool\isolated\cycle-1\summary.json` перезаписывается последним запуском; authoritative-копии по прогонам — `A-summary.json`, `B-summary.json`, `C-summary.json`.

## Приложение A. `git status --short` после создания отчёта

```text
 M .env.docker.example
 M .gitignore
 M app/(dashboard)/crm/[id]/edit/page.tsx
 M app/(dashboard)/crm/[id]/page.tsx
 M app/(dashboard)/crm/new/page.tsx
 M app/api/ai/analyze/route.ts
 M app/api/ai/generate-reply/route.ts
 M app/api/automation/events/[id]/retry/route.ts
 M app/api/automation/events/route.ts
 M app/api/automation/status/route.ts
 M app/api/contacts/[id]/route.ts
 M app/api/contacts/route.ts
 M app/api/leads/[id]/route.ts
 M app/api/leads/route.ts
 M app/api/tasks/[id]/route.ts
 M app/api/tasks/route.ts
 M app/api/webhooks/n8n/route.ts
 M components/contacts/contact-form.tsx
 M components/layout/header-context.tsx
 M components/layout/nav-links.tsx
 M components/ui/status-badge.tsx
 M docs/API.md
 M docs/ARCHITECTURE.md
 M docs/COMMERCIAL_CORE_ARCHITECTURE_PROPOSAL.md
 M docs/IMPLEMENTATION_PLAN.md
 M docs/SECURITY.md
 M lib/api/body-limit.ts
 M lib/api/server-handler.ts
 M lib/auth/roles.ts
 M lib/auth/session.ts
 M lib/constants.ts
 M lib/utils/labels.ts
 M package.json
 M prisma/schema.prisma
 M services/contact.service.ts
 M tests/integration/ai.integration.test.ts
 M tests/integration/automation-dispatch.integration.test.ts
 M tests/integration/dashboard-priority-tasks.integration.test.ts
 M tests/integration/dashboard-workspace-isolation.integration.test.ts
 M tests/integration/n8n-processed.integration.test.ts
 M tests/integration/workspace-isolation.integration.test.ts
 M tests/integration/workspace-read-isolation.integration.test.ts
 M tests/unit/automation-service.test.ts
 M tests/unit/constants.test.ts
 M tests/unit/roles.test.ts
 M vitest.config.ts
?? .gigatool/
?? app/(dashboard)/companies/
?? app/(dashboard)/orders/
?? app/(dashboard)/proposals/
?? app/api/companies/
?? app/api/orders/
?? app/api/proposals/
?? app/proposals/
?? components/companies/
?? components/orders/
?? components/proposals/
?? docs/AUDIT_REPORT_2026-11-30.txt
?? docs/PRIORITY_4_5_FINAL_ACCEPTANCE.md
?? docs/PRIORITY_4_6_FINAL_ACCEPTANCE.md
?? docs/audits/ASSERTION_INVESTIGATION_ADMINID_2026-12-02.md
?? docs/audits/AUTOMATION_RETRY_5_OWN_DEEP_AUDIT_2026-12-02.md
?? docs/audits/AUTOMATION_RETRY_INTEGRATION_ACCEPTANCE_2026-12-02.md
?? docs/audits/AUTOMATION_RETRY_TEST_HARDENING_2026-12-02.md
?? lib/test/
?? lib/utils/dates.ts
?? lib/utils/money-client.ts
?? lib/utils/money.ts
?? lib/utils/proposal-snapshot.ts
?? prisma/migrations/20261124000000_commercial_core/
?? prisma/migrations/20261124000100_commercial_core_workspace_guards/
?? scripts/db-test-start.mjs
?? scripts/db-test-stop.mjs
?? scripts/guard-test-db.mjs
?? scripts/run-integration-isolated.mjs
?? scripts/run-with-test-env.mjs
?? services/company.service.ts
?? services/order.service.ts
?? services/proposal.service.ts
?? tests/e2e/orders.spec.ts
?? tests/helpers/test-fixtures.ts
?? tests/integration/commercial-core-workspace-guards.integration.test.ts
?? tests/integration/fixture-cleanup.integration.test.ts
?? tests/integration/http-auth-csrf-ratelimit.integration.test.ts
?? tests/integration/http-role-matrix.integration.test.ts
?? tests/integration/multi-workspace-isolation.integration.test.ts
?? tests/integration/order-conversion.integration.test.ts
?? tests/integration/proposal-acceptance-race.integration.test.ts
?? tests/integration/proposal-client-fixation-race.integration.test.ts
?? tests/integration/proposal-edit-issue-race.integration.test.ts
?? tests/unit/commercial-core-migration-guards.test.ts
?? tests/unit/company-contact-service.test.ts
?? tests/unit/company-proposal-routes-rate-limit.test.ts
?? tests/unit/contact-routes-status.test.ts
?? tests/unit/integration-runner-contract.test.ts
?? tests/unit/leads-id-route.test.ts
?? tests/unit/leads-route.test.ts
?? tests/unit/money-preview.test.ts
?? tests/unit/money.test.ts
?? tests/unit/order-existing-check-workspace.test.ts
?? tests/unit/order-routes-rate-limit.test.ts
?? tests/unit/order-service.test.ts
?? tests/unit/proposal-issue-revisions-route.test.ts
?? tests/unit/proposal-service.test.ts
?? tests/unit/rate-limit-enforce.test.ts
?? tests/unit/status-labels-consistency.test.ts
?? tests/unit/tasks-id-route.test.ts
?? tests/unit/tasks-route.test.ts
```

В отчёте приведены только имена файлов из Git-статуса; содержимое `.env`, строки подключения с паролями, токены и секреты не включены.
