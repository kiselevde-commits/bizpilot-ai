# Priority 4.6 — Final Hardening & Extended Acceptance

Дата: 2026-12-02. Проект: `F:/Project1/BezPilot_AI`.

Метки достоверности:
`[тесты]` — доказано выполненным прогоном с зафиксированным exit code;
`[код]` — подтверждено чтением исходников или артефактов;
`[частично]` — покрытие есть, но не полное;
`[не проверено]` — не запускалось;
`[не удалось]` — заблокировано.

---

## 1. Executive summary

Priority 4.6 был миссией проверки и укрепления, а не добавления функций. Production-код (`services/`, `app/`, `lib/auth/`, `lib/api/`) не изменялся: mtime-скан не нашёл ни одного файла этих каталогов, изменённого после начала миссии `[код]`, и независимый Reviewer подтвердил это отдельно `[код]`.

Заявленная проблема «рассогласование лога и summary в run 973» оказалась ошибкой отчёта Priority 4.5, а не дефектом runner: артефакт `cycle-973/summary.json` содержит `exitCode 0`, 14 файлов, 95 пройденных тестов, и все 14 файловых логов дают `# exitCode: 0` с суммой 95 `[код]`.

Runner укреплён: добавлен таймаут на файл с принудительным убийством дерева процессов, изолированный env дочернего процесса с отказом при утечке connection-переменных, запись summary в failure-path `[код]`. FixtureScope перестал удалять строки чужих workspace через sweep по `createdById`/`updatedById` `[код]`.

Добавлено 3 новых тестовых файла (ролевая матрица, CSRF/rate-limit, контракт runner) — совокупно 70 тестов `[тесты]`. Выполнены 4 полных интеграционных прогона, последний после исправлений Reviewer — 16 файлов / 140 тестов / exit 0 `[тесты]`. Playwright E2E `tests/e2e/orders.spec.ts` прошёл 2/2 `[тесты]`.

Независимый Reviewer выдал 3 находки уровня high и 6 medium, 3 low; critical не обнаружено. Все high исправлены, затронутые проверки повторены `[тесты]`.

Ограничения остались: сетевая HTTP-приёмка (route handlers вызывались in-process), живой тест таймаута с реальным killTree, немокированный `auth()`.

## 2. Общий вердикт

**PASS WITH LIMITATIONS.**

Основание `[тесты]`: runner стабилен в четырёх последовательных полных прогонах, summary согласуется с логами, ролевая матрица и HTTP-изоляция проверены, E2E выполнен, неисправленных critical/high находок нет.

Основание для ограничения, а не чистого PASS `[частично]`: реальный сетевой HTTP-запуск против тестовой БД не выполнялся; живой тест таймаута не прогонялся; `auth()` замокан.

## 3. Исходное состояние HEAD и Git

- HEAD: `2311b8db16f4ea3c08edf61957ee95b6b0af93a4` — совпал с ожидаемым `[код]`.
- Ветка: `master` `[код]`.
- `git status --short` до миссии: 98 записей (44 modified, 54 untracked) `[код]`.
- Снимок сохранён во временный каталог: `p46_status_before.txt`, `p46_head_before.txt`.
- Накопленные изменения предыдущих этапов не перемежались и не перезаписывались.

## 4. Состояние после миссии

- HEAD ТОТ ЖЕ: `2311b8db16f4ea3c08edf61957ee95b6b0af93a4`, не изменён `[код]`.
- `git status --short` после: 102 записи `[код]`.
- Разница с исходным снимком — ровно 4 новые untracked-записи: `lib/test/`, `tests/integration/http-auth-csrf-ratelimit.integration.test.ts`, `tests/integration/http-role-matrix.integration.test.ts`, `tests/unit/integration-runner-contract.test.ts` `[код]`.
- Ни одна существовавшая запись не исчезла и не сменила статус `[код]`.

## 5. Полный перечень файлов, изменённых текущей миссией

Новые (4):
1. `lib/test/runner-contract.ts`
2. `tests/unit/integration-runner-contract.test.ts` — 26 тестов
3. `tests/integration/http-role-matrix.integration.test.ts` — 25 тестов
4. `tests/integration/http-auth-csrf-ratelimit.integration.test.ts` — 19 тестов

Изменённые (7):
5. `scripts/run-integration-isolated.mjs`
6. `tests/helpers/test-fixtures.ts`
7. `tests/integration/fixture-cleanup.integration.test.ts` — 7 тестов
8. `tests/integration/multi-workspace-isolation.integration.test.ts` — только `legalName`/`number`
9. `tests/integration/dashboard-priority-tasks.integration.test.ts` — снят BOM
10. `tests/integration/dashboard-workspace-isolation.integration.test.ts` — снят BOM
11. `tests/integration/commercial-core-workspace-guards.integration.test.ts` — снят BOM

Все 11 подтверждены mtime-сканом `[код]`. Production-код: 0 изменённых файлов `[код]`.

## 6. Причина и решение проблемы run 973

Артефакт существует: `%TEMP%\gigatool\isolated\cycle-973\summary.json` `[код]`.

Фактическое содержимое `[код]`:

| Показатель | Значение |
|---|---|
| exitCode | 0 |
| files | 14 |
| passedTests | 95 |
| failedFiles | 0 |
| dbUnreachableFiles | [] |

Все 14 файловых логов содержат `# exitCode: 0`; сумма `Tests N passed (N)` равна 95 `[код]`.

**Вывод:** расхождение «лог exit 0 / summary exit 1», заявленное в отчёте Priority 4.5, является ошибкой самого отчёта. Runner записал корректный агрегат. Причина расхождения кода runner не найдена потому, что её не было `[код]`.

Независимый Reviewer воспроизвёл это же заключение независимым чтением артефактов `[код]`.

Дополнительно зафиксировано `[код]`: артефакты `cycle-1001..1003` показывают реальные падения (`exit=1`, `failedTests=1`, рост `countsAtEnd` 2→4→6 workspace) — это исторические прогоны до правки cleanup, подтверждающие, что регрессия фикстур была реальной и исправлена.

## 7. Результаты стабилизации runner

`[код]` — по `lib/test/runner-contract.ts` и `scripts/run-integration-isolated.mjs`:

- `FILE_TIMEOUT_MS = 10 мин`, `TIMEOUT_GRACE_MS = 10 с`, `TIMEOUT_EXIT_CODE = 124`, `INFRA_FAILURE_EXIT_CODE = 1`.
- `decideFileVerdict` fail-closed: PASS только при `exitCode === 0 && passed !== null && !timedOut && failed === 0`. Таймаут → 124 → файл считается failed и в `summary` попадает в `failedFiles` и `timedOutFiles`.
- Таймаут дочернего процесса: `setTimeout(FILE_TIMEOUT_MS)` → `child.kill("SIGTERM")` → на Windows `taskkill /PID <pid> /T /F` → через `TIMEOUT_GRACE_MS` принудительный dry и фиксация результата.
- Env дочернего процесса: `buildChildEnv` собирает allowlist системных переменных + `.env.test` поверх + принудительно `DATABASE_URL`, `TEST_DATABASE_URL`, `DIRECT_URL`, `SHADOW_DATABASE_URL` из `.env.test`.
- `detectEnvLeaks`: родительский `DATABASE_URL`, отличающийся от `.env.test`, → отказ `exit 1` ещё до запуска файлов.
- `summary.json` пишется идемпотентно (`summaryWritten`) и в failure-path; при падении `exitCode !== 0` и `aborted: true`.
- Порт 5432 запрещён на уровне guard и продублирован в env-политике.

Исправления по Reviewer:
- H1 — `snapshotB` в `http-role-matrix` переписан на полный `findMany` по 18 тенантным таблицам с полным набором полей `[код]`.
- H2 — `spawnError` мержится в `finish` независимо от порядка событий `close`/`error`; при `spawn: ENOENT` фиксируется `INFRA_FAILURE_EXIT_CODE`, а не «no Vitest tests summary» `[код]`.
- H3 — добавлены 2 теста: `timedOut: true` + `exitCode: 3` → 124; `spawnError: "ENOENT"` + `exitCode: null` → infra 1. Файл вырос с 24 до 26 тестов `[тесты]`.

Не покрыто `[частично]`: живой тест, физически спавнящий зависший процесс и реальный `taskkill`, не выполнялся — потребовал бы 10-минутного прогона. Логика проверяется контрактными тестами и чтением кода.

## 8. Результаты проверок PostgreSQL

- Тестовый кластер: `.pg-test` на `127.0.0.1:54329` — физически отдельный от dev `127.0.0.1:5432` `[код]`.
- `scripts/guard-test-db.mjs` проверяет: host `127.0.0.1`, port `54329`, db `bizpilot_test`, user `bizpilot_test`, schema `public`, `DATABASE_URL === TEST_DATABASE_URL`, отказ на порту 5432, live-проверку `current_database()` / `current_user()` / `COMMENT ON DATABASE = "bizpilot-test-env v1"` `[код]`.
- Guard запускался перед каждым прогоном миссии, все — exit 0 `[тесты]`.
- В начале миссии кластер был остановлен (guard fail, кластер не отвечал); поднят `node scripts/db-test-start.mjs` → exit 0 `[тесты]`.
- `pg_postmaster_start_time` до и после каждого полного прогона: не изменялся (`postmasterChangedDuringCycle = false`) `[тесты]`.
- `DB_UNREACHABLE` в прогонах 2001, 3001, 3002, 5001: пустой список `[тесты]`.
- В четырёх последовательных полных прогонах этой миссии `DB_UNREACHABLE` не воспроизведён `[тесты]`.
- Исторические причины инцидентов 910/912/950/run-C: не доказаны `[не проверено]`. Подтверждено лишь, что в текущей конфигурации (`--no-file-parallelism --maxWorkers=1`, один файл на процесс) сбой не возникает `[тесты]`.

## 9. Ролевая матрица

Источник — `lib/auth/roles.ts` и маршруты `app/api/**` `[код]`.

| Сущность | ADMIN | MANAGER | OPERATOR | Чужая workspace |
|---|---|---|---|---|
| Company | GET/POST/PATCH/DELETE | GET/POST/PATCH/DELETE | GET/POST/PATCH | 404 |
| Contact | GET/POST/PATCH/DELETE | GET/POST/PATCH/DELETE | GET/POST/PATCH | 404 |
| Lead | GET/POST/PATCH/DELETE | GET/POST/PATCH/DELETE | GET/POST/PATCH | 404 |
| Task | GET/POST/PATCH/DELETE | GET/POST/PATCH/DELETE | GET/POST/PATCH | 404 |
| Proposal | GET/POST/PATCH | GET/POST/PATCH | GET/POST/PATCH | 404 |
| ProposalRevision | GET (через Proposal), POST revisions | то же | то же | 404 |
| ProposalItem | GET (через Proposal) | то же | то же | 404 |
| ProposalAcceptance | accept/decline/expire | accept/decline/expire | 403 | 404 |
| Order | GET/POST/PATCH | GET/POST/PATCH | 403 | 404 |
| AutomationEvent | GET/retry | GET/retry | 403 | 404 |
| ActivityLog | GET (своё) | GET (своё) | GET (своё) | не возвращается |
| Dashboard | метрики своей workspace | то же | то же | не влияет |

Примечания:
- DELETE на Company/Contact/Lead/Task гейтится `DELETE_ROLES = [ADMIN, MANAGER]`; OPERATOR получает 403 `[код]`.
- `ORDER_MANAGE_ROLES = [ADMIN, MANAGER]`; OPERATOR получает 403 на GET и POST orders `[код]`.
- `AUTOMATION_ROLES = [ADMIN, MANAGER]` `[код]`.
- `COMMERCIAL_ACCEPT_ROLES = [ADMIN, MANAGER]` — accept/decline/expire `[код]`.
- `issue` и `POST revisions` не имеют ролевого гейта в сервисе: OPERATOR может выполнить их для своего черновика. Это текущее поведение продукта, зафиксировано тестом как контракт, не исправлялось `[код]` — требует продуктового решения.
- Payments / refunds / finance analytics: HTTP-контура в репозитории нет, роли объявлены, но маршрутов нет `[код]`.

Матрица проверена вызовами реальных route handlers `[тесты]` — 25 тестов в `http-role-matrix`, exit 0.

## 10. Результаты workspace isolation

`[тесты]` — по `multi-workspace-isolation` (11 тестов), `http-role-matrix` (25), `commercial-core-workspace-guards` (18), `workspace-read-isolation` (12), `workspace-isolation` (5), `dashboard-workspace-isolation` (8):

- Все операции с чужой сущностью дают 404 NOT_FOUND и не оставляют побочных изменений `[тесты]`.
- Чужой существующий UUID и несуществующий UUID неотличимы по статусу и телу `[тесты]`.
- Проверены чтение, списки, создание с чужим FK (`companyId`, `contactId`, `leadId`, `assignedToId`, `proposalId`), PATCH и DELETE чужих записей, полный lifecycle предложения в чужом workspace (issue, POST revisions, accept, decline, expire) `[тесты]`.
- DB-level триггеры отклоняют кросс-workspace ссылки, включая прямые SQL-перемещения `workspaceId` и `ON UPDATE CASCADE` на `Workspace` `[тесты]`.
- Dashboard-метрики workspace A не содержат B; ActivityLog и AutomationEvent не пересекаются `[тесты]`.

## 11. Результаты HTTP-проверок

Метод `[код]`: вызов экспортированных route handlers (`GET`/`POST`/`PATCH`/`DELETE`) с `NextRequest` — реальный слой Next App Router. Мок только `@/lib/auth/session`. `assertSameOrigin`, `enforceRateLimit`, `requireRole` и сервисы — реальные.

- `http-role-matrix.integration.test.ts`: 25 тестов, exit 0 `[тесты]`.
- `http-auth-csrf-ratelimit.integration.test.ts`: 19 тестов, exit 0 `[тесты]`.
- 401 без сессии (8 GET + 6 POST), без записи в БД `[тесты]`.
- 403 при отсутствии или чужом `Origin`; 400 `VALIDATION_ERROR` при корректном `Origin` `[тесты]`.
- 400 при `text/plain` и при отсутствующем content-type; 201 при `application/json; charset=utf-8`; 400 при битом JSON `[тесты]`.

Ограничение `[частично]`: настоящий сетевой сервер против тестовой БД не поднимался. Проверка выполнена in-process через route handlers, что не заменяет полноценную сетевую приёмку. Реальный сетевой HTTP-запуск возможен (Playwright поднимает сервер), но отдельный HTTP-набор против поднятого сервера не создавался.

## 12. Результаты CSRF и rate limiting

`[тесты]`:

- `assertSameOrigin` реально вызывается в роутах; тесты проверяют отказ без `Origin` и с чужим `Origin` (403) и прохождение с корректным (400 `VALIDATION_ERROR`).
- Rate limit: 101-й POST companies/proposals, GET orders, GET automation-events → 429 с `Retry-After` `[тесты]`.
- Изоляция бакетов между сущностями: исчерпание лимита одной сущности не блокирует другую `[тесты]`.
- `resetRateLimitStore()` используется в тестах корректно.
- Лимиты не отключались для облегчения тестов `[код]`.

Ограничение `[частично]`: `APP_BASE_URL` в тестах не переопределён, поэтому CSRF-ветка «`APP_BASE_URL` задан и отличается от `Host`» не покрыта. Reviewer отнёс это к low.

## 13. Результаты Playwright E2E

`[тесты]`:

- Файл: `tests/e2e/orders.spec.ts` — 2 теста: OPERATOR получает «Недостаточно прав» на `/orders`; ADMIN видит «Список заказов».
- Команда: `node scripts/run-with-test-env.mjs pnpm exec playwright test tests/e2e/orders.spec.ts --reporter=list`.
- Результат: `2 passed (1.1m)`, exit 0.
- Playwright 1.65.1, chromium установлен, `baseURL` = `http://localhost:3000`, `webServer` запускается самим Playwright с `DATABASE_URL = TEST_DATABASE_URL`, `reuseExistingServer: false` `[код]`.
- Перед запуском в `bizpilot_test` не было seed-данных (остатки fixture sweep без `@demo.local`), поэтому выполнен `node scripts/run-with-test-env.mjs pnpm exec prisma db seed` → exit 0. Seed идемпотентен (upsert) `[тесты]`.
- E2E работал против изолированной БД `bizpilot_test`; dev/prod не использовались `[код]`.

## 14. Результаты полного набора тестов

Полные интеграционные прогоны `[тесты]`:

| Цикл | Файлов | Тестов | passed | failed | skipped | exit | DB_UNREACHABLE | postmaster changed |
|---|---|---|---|---|---|---|---|---|
| 2001 | 14 | 96 | 96 | 0 | 0 | 0 | [] | false |
| 3001 | 16 | 140 | 140 | 0 | 0 | 0 | [] | false |
| 3002 | 16 | 140 | 140 | 0 | 0 | 0 | [] | false |
| 5001 (после фиксов H1–H3) | 16 | 140 | 140 | 0 | 0 | 0 | [] | false |

Имена файлов в прогонах 3001 и 5001 совпадают полностью `[тесты]`. `countsAtEnd` во всех прогонах: workspace=7, user=9, task=18, lead=23 — стабильно `[тесты]`. Логи каждого файла и `summary.json` согласуются `[тесты]`.

Точечные прогоны `[тесты]`: 2100 (http-role-matrix, 25 тестов, exit 0), 2101 (http-auth-csrf, 19 тестов, exit 0), 4001 (http-role-matrix после H1, 25 тестов, exit 0).

Прочие проверки `[тесты]`:

| Команда | exit | Результат |
|---|---|---|
| `pnpm typecheck` | 0 | без ошибок |
| `pnpm lint` | 0 | без ошибок и предупреждений |
| unit-тесты (до H3) | 0 | 44 файла / 639 тестов |
| unit-тесты (после H3) | 0 | 44 файла / 641 тест |
| `prisma validate` | 0 | «The schema at prisma\schema.prisma is valid» |
| `prisma generate` | 0 | выполнено |
| `next build` | 0 | Middleware 87.3 kB |

Нестабильные тесты из прогонов не исключались `[код]`.

## 15. Состояние тестовой БД

`[код]` после всех прогонов:

- workspace=7, user=9, task=18, lead=23, company=0, contact=10, proposal=0, order=0, automationEvent=0, activityLog=0.
- В БД остаются 6 workspace «Fixture sweep A/B» с пользователями ADMIN (`...@example.test`) — остатки прогонов до сужения sweep, не созданные этой миссией. Не удалялись: удаление чужих данных вне scope миссии `[код]`.
- Seed-workspace «Demo» с `admin@demo.local`, `manager@demo.local`, `operator@demo.local` — создан этой миссией для E2E идемпотентным seed `[тесты]`.
- Незапланированных изменений в бизнес-данных не обнаружено `[код]`.
- Соединения и процессы, оставленные текущей миссией: не обнаружены — postmaster не перезапускался, прогоны завершались штатно `[тесты]`.

## 16. Результаты Reviewer

Независимый Reviewer работал только чтением: исходники, read-only git, артефакты на диске, mtime `[код]`.

Находки:

| Severity | Кол-во | Статус |
|---|---|---|
| critical | 0 | — |
| high | 3 | все исправлены, проверки повторены |
| medium | 6 | не исправлены, зафиксированы как остаточные |
| low | 3 | не исправлены, зафиксированы как остаточные |

High:
- **H1** — снапшот-гвард в `http-role-matrix` проверял только 10 адресных строк и 4 счётчика. Исправлено: полный `findMany` по 18 тенантным таблицам с полным набором полей `[тесты]`.
- **H2** — диагностика spawn-ошибки терялась при порядке событий `close` раньше `error`. Исправлено: `spawnError` мержится в `finish` `[код]`.
- **H3** — не покрыты ветки `timedOut`+`exitCode != 0` и `spawnError` с `exitCode: null`. Исправлено: 2 новых теста, файл вырос с 24 до 26 `[тесты]`.

Medium (остаточные): M1 частичный ассерт в `5.own`; M2 мёртвая ветка `Number(entry)` в `expectDenied`; M3 устаревший комментарий «safe to call twice» в `test-fixtures.ts`; M4 префикс `purgeStaleFixtures` «hacr-»; M5 `NODE_ENV` не задан в `.env.test`; M6 тавтологичный ассерт в `5.session` `[код]`.

Low (остаточные): L1 `APP_BASE_URL` не переопределён в CSRF-тестах; L2 нет проверки создания строки на 100-м запросе; L3 нет живого теста `killTree` `[код]`.

Reviewer независимо подтвердил: run 973 корректен; fail-closed сохраняется; production-код не менялся; sweep сужен; существующие ассерты не ослаблены `[код]`.

## 17. Все оставшиеся риски

1. `[частично]` Сетевая HTTP-приёмка не выполнялась — route handlers вызывались in-process. Регрессы на уровне сети, middleware и сериализации ответа могут остаться незамеченными.
2. `[частично]` Живой тест таймаута с реальным `taskkill /T /F` не прогонялся; логика проверена контрактными тестами.
3. `[частично]` `requireUser`/`auth()` замокан — ветка «сессия указывает на удалённого пользователя» не проверена против реальной БД.
4. `[код]` `issue` и `POST revisions` предложения доступны OPERATOR для своего черновика — текущий контракт, требует продуктового решения.
5. `[код]` 6 остаточных «Fixture sweep» workspace в тестовой БД — артефакт ранних прогонов, не убирались.
6. `[не проверено]` Исторические причины `DB_UNREACHABLE` в 910/912/950 не доказаны; подтверждено лишь отсутствие воспроизведения.
7. `[частично]` Medium-находки Reviewer (M1–M6) не исправлены — часть из них ослабляет силу доказательств отдельных тестов.

## 18. Непроверенные области

- `[не проверено]` Payments, refunds, financial ledger, finance analytics на HTTP-уровне — маршрутов в репозитории нет.
- `[не проверено]` Фактическая доставка в n8n и HMAC-цепочка в живом режиме; retry проверяется только на неизменность события.
- `[не проверено]` Поведение при реальном сетевом наборе HTTP в dev-режиме поднятого сервера вне Playwright.
- `[не запускалось]` Миграции на чистой БД (`prisma migrate deploy`) в этой миссии.
- `[не проверено]` Проведение деструктивных сценариев на dev/production — запрещено условиями миссии.

## 19. Подтверждение отсутствия операций Git

`[код]`:

- `git add`, `git commit`, `git push`, `git reset`, `git clean`, `git checkout`, `git stash` не выполнялись.
- Ветка не менялась (`master` до и после).
- История Git не изменялась.
- HEAD до и после: `2311b8db16f4ea3c08edf61957ee95b6b0af93a4` — идентичен.
- Все существовавшие ранее незакоммиченные изменения сохранены: 98 записей до миссии присутствуют и после, плюс 4 новые записи, созданные миссией.

## 20. Рекомендации следующего этапа

1. Создать набор реальных сетевых HTTP-тестов против поднятого сервера на `bizpilot_test` — закрыть основной пробел приёмки.
2. Добавить живой тест таймаута с подменённым `FILE_TIMEOUT_MS` в тестовой конфигурации или с фиктивным «зависающим» процессом — закрыть L3.
3. Добавить тест `auth()` против реальной БД с удалённым пользователем — снять ограничение мока.
4. Устранить M1–M6 и L1–L2 из отчёта Reviewer, где это дешно и не ослабляет существующие ассерты.
5. Принять продуктовое решение по `issue`/`POST revisions` для OPERATOR.
6. Перед коммитом — отдельное ревью всего накопленного набора изменений коммерческого ядра; сейчас работа уязвима к потере при локальной ошибке.
7. Поддерживать чистоту тестовой БД: добавить скрипт очистки «Fixture sweep» по префиксу с защитой, аналогичной `guard-test-db.mjs`.
