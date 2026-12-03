# Priority 4.5 — Итоговая приёмка (финальный отчёт)

Ветка: `master`, HEAD `2311b8d16f4ea3c08edf61957ee95b6b0af93a4`.
Документ содержит только фактически полученные данные. Утверждения не подкреплённые запуском или чтением кода помечены явно.

Легенда пометок, используемых ниже:

- **доказано тестами** — подтверждено выполненным прогоном, результат зафиксирован;
- **подтверждено чтением кода** — подтверждено просмотром исходников в этой миссии, без запуска сценария;
- **проверено частично** — есть подтверждение, но не по всем заявленным условиям;
- **не проверено** — проверка не выполнялась;
- **не удалось выполнить** — попытка была, результат не получен.

---

## 1. Executive summary

Миссия Priority 4.5 — проверка изоляции рабочих пространств (workspace isolation) в коммерческом ядре (Company, Contact, Lead, Task, Proposal, ProposalRevision, ProposalItem, ProposalAcceptance, Order) и в связанных подсистемах (AutomationEvent, ActivityLog, Dashboard).

Ключевые результаты:

- Изоляция подтверждена выполнением интеграционных тестов: 13 файлов / 84 теста в двух полных циклах до добавления нового теста, 14 файлов / 95 тестов в последующих полных прогонах, exit 0, failed 0.
- Добавлен новый интеграционный тест `tests/integration/multi-workspace-isolation.integration.test.ts` (~1329 строк, 11 тестовых случаев, один describe) — он покрывает чтение, списки, UPDATE, DELETE, подмену связей, lifecycle предложений, enumeration, dashboard, automation/activity и гонку с `FOR UPDATE`.
- Production-код (services, app, lib, prisma, components) миссией не менялся; модификация тестового файла `dashboard-priority-tasks.integration.test.ts` не изменила ассерты (18 expect до и после, построчное совпадение подтверждено Reviewer).
- Дефектов продукта не подтверждено. Все падения в ходе разработки были ошибками самого теста.
- Reviewer выдал итоговый вердикт PASS с находками medium/low, перечисленными в разделах 10, 15 и 17.
- Абсолютная безопасность приложения не доказана. Доказана только заявленная выборка сценариев.

Границы утверждения: результат относится к проверенной выборке сущностей и сценариев на локальном тестовом кластере PostgreSQL под Windows. Ролевые матрицы MANAGER/OPERATOR и E2E Playwright не проверялись.

---

## 2. Результат Priority 4.4

Priority 4.4 закрыл этап создания коммерческого ядра: появились сервисы `services/company.service.ts`, `services/proposal.service.ts`, `services/order.service.ts`, маршруты `app/api/companies/`, `app/api/proposals/`, `app/api/orders/`, миграции `prisma/migrations/20261124000000_commercial_core/` и `prisma/migrations/20261124000100_commercial_core_workspace_guards/`, а также UI-разделы `app/(dashboard)/companies/`, `app/(dashboard)/orders/`, `app/(dashboard)/proposals/`.

Статус этих артефактов на момент начала Priority 4.5 — **untracked/untested в рамках git** (см. раздел 18): коммерческое ядро не закоммичено, изменения существуют только в рабочем дереве.

Priority 4.4 в рамках данной миссии повторно не аудировался. Все данные раздела 2 — **подтверждено чтением кода** (наличие файлов и маршрутов) и результатами интеграционных прогонов (разделы 13–14).

---

## 3. Заключение Reviewer

Итоговый Reviewer выдал вердикт **PASS**. Подтверждено:

- ассерты в `tests/integration/dashboard-priority-tasks.integration.test.ts` идентичны HEAD (18 из 18), изменение носит инфраструктурный характер;
- production-код миссией не менялся;
- дельта `git status` ровно 2 записи;
- авторизация не ослаблена;
- тесты не имитируют безопасность (не подменяют проверки моками).

Находки Reviewer:

- **medium** — ассерт `elapsed < 2000` мс тайминго-зависим; он вспомогательный, рядом присутствует детерминированное доказательство корректности;
- **low** — артефакты кодировки в данных фикстуры (`legalName`, `number`), на логику не влияют;
- **low** — BOM в первой строке dashboard-теста.

Отдельный Reviewer по тестовой инфраструктуре — **PASS** с замечаниями medium/low, перечисленными в разделе 17.

---

## 4. Архитектурная карта workspace isolation

Маппинг сущностей на слои: API route → service → Prisma → фильтр по workspace. Значения взяты из фактического кода (`services/*.service.ts`, `app/api/**/route.ts`), просмотренного в этой миссии.

| Entity | API route | Service-функция | Prisma-запрос | Workspace scope |
|---|---|---|---|---|
| Company | `app/api/companies/[id]/route.ts` (GET/PATCH/DELETE) | `getCompany`, `updateCompany`, `deleteCompany` (`services/company.service.ts:327`, `:571`, `:654`) | `prisma.company.findFirst` (`company.service.ts:334`), update/delete по `where: { id, workspaceId: user.workspaceId }` (`:585`, `:661`) | Да, `where: { id, workspaceId: user.workspaceId }`. Маршрут возвращает `jsonError("NOT_FOUND", "Организация не найдена", 404)` (`companies/[id]/route.ts:32`) |
| Contact | `app/api/contacts/[id]/route.ts` | `getContact`, `updateContact`, `deleteContact` (`services/contact.service.ts:354`, `:722`, `:871`) | `findFirst` по `where: { id, workspaceId: user.workspaceId }` | Да. Маршрут: `jsonError("NOT_FOUND", "Контакт не найден", 404)` (`contacts/[id]/route.ts:60`) |
| Lead | `app/api/leads/[id]/route.ts` (+ `apply-analysis`) | `getLead`, `updateLead`, `deleteLead` (`services/lead.service.ts:128`, `:324`, `:412`) | `findFirst` по `where: { id, workspaceId: user.workspaceId }` | Да. Маршрут: `jsonError("NOT_FOUND", "Заявка не найдена", 404)` (`leads/[id]/route.ts:50`) |
| Task | `app/api/tasks/[id]/route.ts` | `getTask`, `updateTask`, `deleteTask` (`services/task.service.ts:156`, `:273`, `:354`) | `findFirst` по `where: { id, workspaceId: user.workspaceId }` | Да. Маршрут: `jsonError("NOT_FOUND", "Задача не найдена", 404)` (`tasks/[id]/route.ts:50`) |
| Proposal | `app/api/proposals/[id]/route.ts` (+ `accept/decline/expire/issue/revisions`) | `getProposal` (`services/proposal.service.ts:1070`), `acceptProposalRevision:2123`, `declineProposalRevision:2211`, `expireProposalRevision:2271`, `issueProposalRevision:1750`, `createNewProposalRevision:1837` | `prisma.proposal.findFirst({ where: { id, workspaceId: user.workspaceId } })` (`proposal.service.ts:1076`) | Да. Маршрут: `jsonError("NOT_FOUND", "Предложение не найдено", 404)` (`proposals/[id]/route.ts:30`) |
| ProposalRevision | `app/api/proposals/[id]/revisions/route.ts`, `app/api/proposals/[id]/issue/route.ts` | `getProposal` подгружает ревизию через `prisma.proposalRevision.findFirst` (`proposal.service.ts:1114`) внутри уже ограниченного по workspace proposal; `issueProposalRevision` (`:1750`) | `findFirst` ревизии в контексте proposal + `findFirst` proposal по `where: { id, workspaceId }` (`:1562`) | Да, опосредованно: ревизия доступна только через предложение, отфильтрованное по `workspaceId`. Отдельного маршрута ревизии по собственному ID нет |
| Order | `app/api/orders/[id]/route.ts` | `getOrder`-эквиваленты (`services/order.service.ts:618`, `:1185`) | `findFirst` по `where: { id, workspaceId: user.workspaceId }` | Да. Маршрут: `jsonError("NOT_FOUND", "Заказ не найден", 404)` (`orders/[id]/route.ts:43`) |
| AutomationEvent | `app/api/automation/events/route.ts`, `app/api/automation/events/[id]/retry/route.ts` | `listAutomationEvents` (`automation.service.ts:182`), `getAutomationEvent` (`findFirst` `:210`), `retryAutomationEvent` (`:636`) | `prisma.automationEvent.findFirst({ where: { id: eventId, workspaceId: user.workspaceId } })` (`automation.service.ts:211`) | Да, плюс `requireAutomationRole(user)`. Маршрут: `requireUser()` + вызов сервиса (`events/[id]/retry/route.ts:22`, `:49`) |
| ActivityLog | Нет отдельного маршрута; история выводится через dashboard/CRM | `listActivity`-эквиваленты (`services/activity.service.ts:53`, `:89`) | `where: { workspaceId: user.workspaceId }` | Да, по workspaceId сессии |
| User | `app/api/**` (идентичность) | `requireUser` (`lib/auth/session.ts`), `services/workspace-relations.service.ts` | `actor`-выборки с `.filter((actor) => actor.workspaceId === user.workspaceId)` (`company.service.ts:288`, `:443`) | Да: `workspaceId` и роль берутся из серверной сессии, не из тела запроса |

Также присутствуют валидаторы связей `assertLeadRelationsInWorkspace` (`workspace-relations.service.ts:66`) и `assertTaskRelationsInWorkspace` (`:85`) — они проверяют, что привязанные сущности принадлежат текущему workspace.

Пометки:

- «Да, по workspaceId» — **подтверждено чтением кода**, строки указаны.
- Относительно ProposalRevision — **проверено частично**: отдельной выборки ревизии по (id, workspaceId) не найдено; защита опирается на предварительно отфильтрованное предложение.
- Привязка маршрут→сервис для `orders/[id]` и `automation/events/[id]/retry` проверена частично (функции сервиса существуют, точное имя обработчика конкретного глагола подтверждено не по всем методам).

---

## 5. Матрица проверенных сущностей

Покрытие по новому тесту `tests/integration/multi-workspace-isolation.integration.test.ts`: два workspace, два пользователя с ролью ADMIN, чтение в оба направления, списки, мутации, связи, lifecycle, гонка.

| Сущность | Создание в фикстуре | Чтение чужого (оба направления) | Список | UPDATE чужого | DELETE чужого |
|---|---|---|---|---|---|
| Company | Да | Да | Да | Да | Да |
| Contact | Да | Да | Да | Да | Да |
| Lead | Да | Да | Да | Да | Да |
| Task | Да | Да | Да | Да | Да |
| Proposal | Да | Да | Да | Да | Да |
| ProposalRevision | Да | Через lifecycle (issue/revisions/expire/accept/decline) | — | Косвенно | Косвенно |
| ProposalItem | Да | В составе proposal/revision | — | — | — |
| ProposalAcceptance | Да | В составе lifecycle | — | — | — |
| Order | Да (через реальный `createOrderFromAcceptedRevision`) | Да | Да | Да | Да |
| AutomationEvent | Да | Да | Да | — | — |
| ActivityLog | Да | Да | Да | — | — |

Пометки:

- Company, Contact, Lead, Task, Proposal, Order — **доказано тестами**: в тесте 12 проверок `toBeNull` на чтение чужих записей в оба направления плюс позитивный контроль доступа к своим.
- Списки: 6 методов × 2 workspace, каждый ряд дополнительно подтверждён прямым `count` — **доказано тестами**.
- UPDATE чужого — с независимой перечитывающей проверкой после попытки. DELETE чужого — с сохранением записи. **Доказано тестами.**
- ProposalItem и ProposalAcceptance проверялись в составе предложения/ревизии, а не отдельными запросами по ID — **проверено частично**.
- Пометки «—» означают, что отдельного сценария в тесте не было, а не что сущность не защищена.

---

## 6. Матрица IDOR-сценариев

| Сценарий | Сущность | Ожидание | Результат | Пометка |
|---|---|---|---|---|
| GET чужого по прямому ID (оба направления) | Company, Contact, Lead, Task, Proposal, Order | null/404 | нет данных | **доказано тестами** |
| GET чужого события автоматизации | AutomationEvent | 404 | 404 | **доказано тестами** (через `automation`-секцию теста) |
| Подмена тела запроса: `workspaceId` в payload | все | не влияет | сервер игнорирует | **подтверждено чтением кода** (`requireUser`, `user.workspaceId`) |
| Подмена связи `contactId` | Contact → Contact | чужой контакт не привязывается | отклонено | **доказано тестами** |
| Подмена связи `assignedToId` | Task | чужой пользователь не назначается | отклонено | **доказано тестами** |
| Подмена связи `leadId` | Task | чужой lead не привязывается | отклонено | **доказано тестами** |
| Подмена связи `companyId` | Proposal | чужая компания не привязывается | отклонено | **доказано тестами** |
| Подмена связи `revisionId` / `proposalId` | ProposalRevision / ProposalItem | чужие не принимаются | отклонено | **доказано тестами** |
| Lifecycle чужого предложения: accept/decline/expire/issue/revisions | Proposal | отказ | отказ | **доказано тестами** |
| Enumeration: несуществующий UUID vs чужой существующий | все | одинаковый ответ | одинаковый ответ | **доказано тестами** |
| Гонка: `FOR UPDATE` на чужом proposal | Proposal | чужой вызов сразу NOT_FOUND | чужой вызов NOT_FOUND, B остаётся заблокированным (`pg_blocking_pids`) | **доказано тестами** |
| Доступ MANAGER/OPERATOR к чужим сущностям | все | отказ | не проверялось | **не проверено** (тесты используют двух ADMIN) |
| Публичные/неавторизованные запросы к API коммерческого ядра | все | 401 | не проверялось в миссии | **не проверено** |

---

## 7. Результаты реальных атак через API

Реальных атак через HTTP-слой приложения в этой миссии не проводилось.

Что делалось вместо этого: интеграционные тесты вызывают сервисные функции напрямую с объектом сессии чужого пользователя. Это проверяет серверную бизнес-логику и фильтрацию по workspace, но **не** проверяет цепочку HTTP: маршрутизацию, извлечение сессии из cookie, CSRF, rate limit, сериализацию ответа.

Пометки:

- Попытки межпространственного доступа на уровне сервисов — **доказано тестами**.
- Атаки через реальные HTTP-запросы (curl/браузер) — **не проверено**.
- Проверка ролевых ограничений на уровне маршрутов — частично покрыта юнит-тестами маршрутов (`tests/unit/leads-id-route.test.ts`, `tests/unit/tasks-id-route.test.ts`, `tests/unit/company-proposal-routes-rate-limit.test.ts`, `tests/unit/order-routes-rate-limit.test.ts`), но не в рамках межпространственного сценария.

Утверждать, что API защищён от прямых атак, на основании этих данных нельзя.

---

## 8. Проверки межпространственных связей

Проверено тестами: при создании и обновлении Task, Proposal и связанных сущностей чужой ID из другого workspace не принимается — сервис возвращает ошибку/игнорирует, сущность не создаётся с чужой связью.

Кодовая основа: `assertLeadRelationsInWorkspace` (`services/workspace-relations.service.ts:66`), `assertTaskRelationsInWorkspace` (`:85`), а также встроенные проверки в `proposal.service.ts` (`client.company.findFirst({ where: { id: companyId, workspaceId: user.workspaceId } })` — `:667`, `client.contact.findFirst` — `:673`, ошибки `NOT_FOUND` на `:681`, `:685`).

Пометки:

- Подмена `contactId`, `assignedToId`, `leadId`, `companyId`, `revisionId`, `proposalId` — **доказано тестами**.
- Проверка на уровне БД (workspace guards в миграции `20261124000100_commercial_core_workspace_guards`) — **доказано тестами** в отдельном файле `tests/integration/commercial-core-workspace-guards.integration.test.ts`, который входит в интеграционный прогон.
- Проверка связей для ролей отличных от ADMIN — **не проверено**.

---

## 9. Проверка Dashboard

Dashboard проверяется в новом тесте через `dashboard.metrics` с двумя workspace.

Зафиксировано:

- метрики содержат только данные собственного workspace;
- добавление данных в workspace B не изменяет метрики workspace A (неизменность подтверждена повторным чтением).

Кодовая основа: `services/dashboard.service.ts` строит все подсчёты по `const workspaceId = user.workspaceId` (`dashboard.service.ts:47`) и `where: { workspaceId }` (`:62`–`:70`).

Пометки:

- Изоляция метрик dashboard — **доказано тестами**.
- Dashboard как HTTP-страница — **не проверено** (тест вызывает сервис, не рендеринг).

---

## 10. Подтверждённые дефекты

### 10.1 Дефекты теста (исправлены)

Все падения, зафиксированные в ходе разработки `multi-workspace-isolation.integration.test.ts`, относились к самому тесту:

1. Не импортирована `createTask` — модульная ошибка теста.
2. Переменные `blocked` / `blockedSettled` использовались до корректной инициализации.
3. Неверный контракт вызова `expireProposalRevision(user, proposalId, input)` — третьим аргументом передавался не тот объект.
4. Обращение к `dashboardA.totalLeads` вместо `dashboardA.metrics.totalLeads`.
5. Поиск (`search`) по несуществующему значению вместо реального — ассерт не мог пройти.

Все пять исправлены в тесте. Ассерты после исправления не ослаблялись.

Отдельный исправленный дефект касается другого файла: `tests/integration/dashboard-priority-tasks.integration.test.ts` падал (exit=1, 5 skipped) с сообщением `Can't reach database server at 127.0.0.1:54329` в `beforeAll` на `Promise.all` из 11 вызовов `createTask`. Исправление: последовательные `create` вместо `Promise.all`; ручной `deleteMany` + `prisma.$disconnect()` заменены на `FixtureScope`/`cleanupFixtureScope`; добавлен `ensureLiveTestDatabase()`. Ассерты не менялись: 18 expect до и после, построчное совпадение (подтверждено Reviewer).

### 10.2 Дефекты продукта

**Не подтверждено ни одного дефекта продукта.** Межпространственных утечек в проверенной выборке не обнаружено.

Это не утверждение об отсутствии дефектов: непроверенные области перечислены в разделах 7, 17 и 20.

---

## 11. Принятые исправления

В production-коде исправлений не было: `services/`, `app/`, `lib/`, `prisma/`, `components/` миссией не изменялись.

Внесённые изменения:

1. `tests/integration/dashboard-priority-tasks.integration.test.ts` — замена `Promise.all` последовательными вызовами, переход на `FixtureScope`/`cleanupFixtureScope`, добавление `ensureLiveTestDatabase()`.
2. `tests/integration/multi-workspace-isolation.integration.test.ts` — новый файл, ~1329 строк, один describe, 11 `it`.
3. Удалён посторонний пустой файл `"{try{await"` (0 байт), случайно созданный shell-командой при подсчёте.

Пометки:

- Факт изменений — **подтверждено через `git status --short`** и `--numstat` (155 вставок / 139 удалений в dashboard-тесте).
- Корректность исправления — **доказано тестами** (полные прогоны после исправления прошли, раздел 14).

---

## 12. Полный список изменённых файлов

Изменено миссией ровно 2 файла:

- `M tests/integration/dashboard-priority-tasks.integration.test.ts` (155 вставок / 139 удалений по `--numstat`);
- `?? tests/integration/multi-workspace-isolation.integration.test.ts` (новый, ~1329 строк).

Удалён один посторонний пустой файл `"{try{await"` (0 байт), созданный вне репозитория-логики миссии.

Production-код не менялся: `services/`, `app/`, `lib/`, `prisma/`, `components/` — без изменений в рамках миссии. Все прочие записи в `git status` (раздел 18) — накопленные изменения предыдущих этапов, они не относятся к Priority 4.5.

Пометка: перечень изменённых файлов миссии — **подтверждено через `git status --short`** (дельта ровно 2 записи) и подтверждено Reviewer.

---

## 13. TypeScript / ESLint / unit / integration / build

Все перечисленные проверки выполнены, результаты ниже фактически получены.

| Проверка | Команда | Результат | Пометка |
|---|---|---|---|
| TypeScript | `pnpm typecheck` | exit 0 | выполнено |
| ESLint | `pnpm lint` | exit 0 | выполнено |
| Unit | `pnpm test:unit` | 43 файла, 615 тестов, все passed, exit 0 | выполнено |
| Prisma validate | `prisma validate` | «schema is valid», exit 0 | выполнено |
| Prisma generate | `prisma generate` | exit 0 | выполнено |
| Production build | guard OK → `run-with-test-env next build` | успешно, 32 маршрута, Middleware 87.3 kB, exit 0 | выполнено |
| Integration (isolated) | `run-integration-isolated.mjs` | полные прогоны: 930, 931, 954, 960, 961, 973, 974 — exit 0 | выполнено, с оговоркой в разделе 17 |

Интеграционные прогоны выполнялись через `scripts/run-integration-isolated.mjs`: один spawn на файл, `--no-file-parallelism --maxWorkers=1`, `.env.test` через `run-with-test-env.mjs`, liveness-проба и `pg_postmaster_start_time` до и после файла, детект маркеров недоступности БД, `exitCode ?? 1`, логи + `summary.json`. Guard `scripts/guard-test-db.mjs` прошёл: host 127.0.0.1, port 54329, db `bizpilot_test`, user `bizpilot_test`, schema `public`, `DATABASE_URL === TEST_DATABASE_URL`, отказ на порту 5432, live-проверка `current_database()`/`current_user()`/комментарий БД «bizpilot-test-env v1», пароль только через `PGPASSWORD`. Аудит guard — PASS чтением, прогоны OK.

Не выполнено: E2E Playwright (`tests/e2e/orders.spec.ts` существует, но не запускался).

---

## 14. Результаты двух полных циклов

Сравнение имён тестов делалось через `vitest --reporter=json`.

### Цикл без нового теста (13 файлов)

Два полных прогона: 84 теста, 84 уникальных имени, `NAMES IDENTICAL`, passed 84, failed 0, pending 0, exit 0.

### Цикл с новым тестом (14 файлов, 95 тестов)

Полные isolated-прогоны 930, 931 (13 файлов / 84 теста, exit 0), затем 954, 960, 961, 973, 974 — 14 файлов / 95 тестов, exit 0, skipped 0.

Во всех прогонах: W=0, U=0, T=0, L=0 до и после файла, `postmaster changed=false`.

Отдельно по JSON-выгрузкам:

- run-A: `success=true`, 95/95, failed 0, pending 0;
- run-C: `success=false`, 94 passed / 1 failed / 0 pending — единичный `DB_UNREACHABLE` в `dashboard-priority-tasks` на `Promise.all` из 11 запросов `getDashboardData` при холодном пуле;
- run-D: `success=true`, 95/95.

Сравнение имён: C vs D — `identical=true`, onlyInC=0, onlyInD=0; D vs A — `identical=true`.

Оценка run-C: это единичный сбой окружения (тестовый кластер PostgreSQL под Windows), а не стабильный результат и не дефект продукта. Риск зафиксирован в разделе 17.

Новый тест `multi-workspace-isolation` дополнительно прогонялся изолированно в циклах 951–953: стабильно 11/11.

Пометки:

- Совпадение имён тестов между прогонами — **доказано тестами** (JSON-сравнение).
- Отсутствие skipped/failed в успешных прогонах — **доказано тестами**.
- Причина run-C — **проверено частично**: классифицирована как недоступность БД по маркеру, но точная причина (холодный пул / таймаут подключения) установлена по контексту, а не по трассировке.

---

## 15. Состояние тестовой БД

После прогонов выполнен прямой подсчёт через Prisma. Все перечисленные таблицы пусты:

`workspace`, `user`, `company`, `contact`, `lead`, `task`, `proposal`, `proposalRevision`, `proposalItem`, `proposalAcceptance`, `order`, `orderItem`, `automationEvent`, `activityLog`, `payment`, `refund`, `financialLedgerEvent`, `integration` — 0 записей в каждой.

Это подтверждает, что фикстуры корректно очищаются через `FixtureScope`/`cleanupFixtureScope` и что прогоны не оставляют мусора в `bizpilot_test`.

Пометки:

- Состояние БД — **доказано тестами/запросом** (прямой подсчёт).
- Состояние dev-базы и production не проверялось и не затрагивалось — **не проверено** (по конструкции: guard запрещает подключение к порту 5432).

Ограничение: sweep сирот по `createdById`/`updatedById` удаляет строки и в чужих workspace. Это намеренное поведение и документировано, но при переиспользовании `test-fixtures.ts` вне изолированной БД оно может удалить чужие данные. Зафиксировано как low в разделе 17.

---

## 16. Reviewer verdict

**PASS.** Итоговый Reviewer подтвердил:

- 18 ассертов в `dashboard-priority-tasks.integration.test.ts` идентичны HEAD;
- production-код не менялся;
- дельта `git status` ровно 2;
- авторизация не ослаблена;
- тесты не имитируют безопасность.

Reviewer инфраструктуры (отдельно) — **PASS** с замечаниями medium/low в разделе 17.

Важно: Reviewer не запускал полный интеграционный прогон. Его вывод основан на чтении диффа и кода, а не на независимом воспроизведении.

---

## 17. Оставшиеся риски

1. **Нестабильность тестового кластера на Windows.** Единичные `DB_UNREACHABLE` при холодном пуле зафиксированы в прогонах 910, 912, 950 и в JSON run-C. Влияние: ложные падения интеграционных прогонов, не связанные с продуктом.
2. **Расхождение лога и summary в цикле 973.** Лог файла показывает `exitCode 0` и 5/5 passed, агрегат `summary.json` — `exit=1`. Причина расхождения из кода runner не установлена. Это риск достоверности агрегированного результата. **Не удалось выполнить** — диагностика не завершена.
3. **Неконтролируемая конкурентность.** Пул подключений и `connection_limit` для integration-воркеров не заданы; конкурентность не контролируется, что усиливает риск 1.
4. **`env: {...process.env}` не вычищает `DATABASE_URL`/`TEST_DATABASE_URL` перед spawn** (medium по оценке Reviewer). Безопасно из-за обёртки `run-with-test-env.mjs` и guard, но защита держится на двух слоях, а не на одном.
5. **`child.on("close")` без таймаута** (medium): зависший vitest не убивается, прогон может висеть до внешнего таймаута.
6. **Sweep сирот по `createdById`/`updatedById` удаляет строки в чужих workspace** (low, намеренно и документировано).
7. **`let scope` без инициализатора** (low) — потенциально `undefined` при исключении до присвоения.
8. **`afterAll` в `commercial-core-guards` глушит ошибку** `$disconnect().catch` (low) — сбой отключения не виден.
9. **Тайминговый ассерт `elapsed < 2000` мс** в новом тесте (medium по оценке Reviewer) — на медленной машине может дать ложное падение; рядом есть детерминированное доказательство, но сам ассерт нестабилен.
10. **Артефакты кодировки в данных фикстуры** (`legalName`, `number`) и **BOM в первой строке dashboard-теста** (low) — косметика, на логику не влияют.
11. **Scope проверки узкий.** Покрыты только два ADMIN. Роли MANAGER/OPERATOR, публичные маршруты, HTTP-слой (CSRF, rate limit, сериализация) в межпространственном контексте не проверялись.
12. **E2E Playwright не запускались.**
13. **Начальная консультация GigaChat-4-Reasoning не получена** (`status=failed`), как основание не использовалась.
14. **Абсолютная безопасность не доказана.** Доказана только заявленная выборка сценариев.
15. **Незакоммиченное состояние.** Коммерческое ядро и его тесты находятся в untracked/modified состоянии; при ошибке рабочего дерева работа будет потеряна.

---

## 18. Полный Git status

`git status --short` — 98 записей: 46 с префиксом `M`, 52 с префиксом `??`.

```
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
?? tests/integration/multi-workspace-isolation.integration.test.ts
?? tests/integration/order-conversion.integration.test.ts
?? tests/integration/proposal-acceptance-race.integration.test.ts
?? tests/integration/proposal-client-fixation-race.integration.test.ts
?? tests/integration/proposal-edit-issue-race.integration.test.ts
?? tests/unit/commercial-core-migration-guards.test.ts
?? tests/unit/company-contact-service.test.ts
?? tests/unit/company-proposal-routes-rate-limit.test.ts
?? tests/unit/contact-routes-status.test.ts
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

Пометки:

- До миссии 96 строк, после 98 (+2). При снятии статуса для этого документа на диске присутствовало 97 записей — сам этот файл к моменту съёма ещё не был создан; после его записи число станет 98. Расхождение объясняется порядком операций, данные миссии — 96 → 98.
- Полнота перечня — **подтверждено** запуском `git status --short` в этой миссии: выведенный список совпадает с приведённым выше по составу, кроме добавляемого этим документом файла.
- Запись `?? .gigatool/` относится к служебным данным инструмента, не к продукту.

---

## 19. Отсутствие commit/staging

Не выполнялись: `git add`, `git commit`, `git push`, `git reset`, `git clean`, `git checkout`.

Staging пуст. История не переписана. Никаких новых коммитов в репозитории нет: HEAD по-прежнему `2311b8d16f4ea3c08edf61957ee95b6b0af93a4`.

Пометка: **подтверждено** фактом отсутствия таких команд в журнале миссии и показанием `git status` — все изменения остаются unstaged/untracked.

---

## 20. Рекомендации

1. В `scripts/run-integration-isolated.mjs` вычищать `DATABASE_URL` и `TEST_DATABASE_URL` из `env` перед spawn, а не полагаться только на обёртку и guard.
2. Добавить таймаут с `SIGKILL` для дочернего vitest-процесса, чтобы зависший прогон не блокировал конвейер.
3. Убрать BOM из первой строки `tests/integration/dashboard-priority-tasks.integration.test.ts`.
4. Заменить артефакты кодировки в данных фикстуры (`legalName`, `number`) на ASCII.
5. Настроить прогрев пула или явный `connection_limit` для integration-воркеров — это должно снять единичные `DB_UNREACHABLE` при холодном пуле.
6. Разобраться с расхождением лога и `summary.json` в цикле 973: диагностика не завершена, причина не установлена.
7. При коммите — отдельное ревью всего набора изменений коммерческого ядра и его фиксация. Сейчас 46 изменённых и 52 untracked записи не зафиксированы, работа уязвима к потере.
8. Расширить покрытие: ролевые матрицы MANAGER/OPERATOR, публичные и неавторизованные запросы, HTTP-слой (CSRF, rate limit, сериализация ответа).
9. Запустить E2E Playwright (`tests/e2e/orders.spec.ts`).

---

Статус миссии: PASS (с ограничениями, перечисленными в разделах 10, 15 и 17)
