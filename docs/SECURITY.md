# Безопасность BizPilot AI

**Версия:** этап 5 (2026-11-20).  
**Статус:** обязательные механизмы реализованы и проверены (typecheck, lint,
unit, integration, E2E, build, реальный AI smoke, secret scan). Runtime-проверки
**n8n, Telegram, PostgreSQL-роль n8n_dedupe и Docker** остаются **BLOCKED**.
Таблица ниже фиксирует только фактически выполненные проверки.

## 1. Модель безопасности

- PostgreSQL — источник истины для бизнес-данных и outbox.
- Все бизнес-запросы ограничены `workspaceId`, полученным из пользователя,
  загруженного из БД. `workspaceId` из body/query/заголовков не принимается.
- Роль и Workspace перечитываются из БД; JWT не является источником истины для
  прав.
- Cookie-auth mutations проверяют `Origin` (allowed set: `APP_BASE_URL`, реальный
  origin запроса, `Host`/`X-Forwarded-Host`, нормализованные http/https); Auth.js
  использует CSRF-защиту.
- Внешний webhook не использует сессию: только HMAC + timestamp.
- Секреты хранятся только в ENV / n8n Credentials. В Git, клиентский bundle,
  workflow JSON и логи они не попадают.
- Ошибки клиенту безопасны; stack trace, SQL, секреты, prompt и raw provider
  response не раскрываются.
- AI не имеет tools/functions, не выполняет SQL/команды и не инициирует
  внешние действия. Ответ валидируется Zod.
- AI не меняет бизнес-поля Lead до подтверждения пользователем.
- Контакты, извлечённые LLM из текста заявки, проверяются сервером
  (`filterExtractedContacts`): в ответ попадают только значения, реально
  упомянутые в тексте; выдуманные данные не сохраняются и не показываются.

## 2. Аутентификация и роли

- Auth.js v5 `5.0.0-beta.32`, Credentials, JWT-сессии, bcryptjs cost 12.
- Сессия в httpOnly cookie; `secure` в production; `sameSite=lax`.
- `middleware.ts` — первый барьер; Route Handlers и сервисы повторно проверяют
  пользователя, роль и Workspace.
- Матрица: удаление Lead/Contact/Company/Task — ADMIN/MANAGER; проверка
  выполняется и в Route Handler, и в сервисе (`DELETE_ROLES` / `requireRole`),
  поэтому OPERATOR получает `403 FORBIDDEN` и при прямом вызове сервиса;
  automation events/status/retry — ADMIN/MANAGER.
- IDOR: объекты ищутся по `id + workspaceId`; чужая запись → `404`.
- Tenant ownership неизменяем на уровне БД: `BEFORE UPDATE` triggers отклоняют
  смену `workspaceId` у коммерческих сущностей и `User`, а `Workspace.id`
  защищён отдельно, чтобы `ON UPDATE CASCADE` не переписал tenant-ключи
  (SQLSTATE `23503`). `ProposalItem` не имеет собственного `workspaceId`, поэтому
  его tenant выводится через `ProposalRevision`; отдельный trigger запрещает
  менять `revisionId` (перенос позиции в другую редакцию, включая чужой
  Workspace). INSERT в любую редакцию разрешён — позиция принадлежит именно ей.
- OPERATOR не видит раздел автоматизации в `/settings`; серверный API всё равно
  возвращает 403.

> **Статус PostgreSQL runtime: PASS на изолированной тестовой БД.** Триггеры из
> миграции `20261124000100_commercial_core_workspace_guards` (включая запрет
> смены `ProposalItem.revisionId`) применены на изолированной тестовой БД
> `127.0.0.1:54329/bizpilot_test` (5 миграций, `Database schema is up to date!`),
> integration-тесты guards и коммерческого ядра прошли: 16 файлов / 148 тестов
> PASS (2026-12-03). SQLSTATE `23503` и поведение триггеров подтверждены на
> реальном PostgreSQL. К seed/production тесты не направлялись.
>
> **dev-БД:** миграции Commercial Core применены и на `127.0.0.1:5432/bizpilot`
> (`pnpm prisma migrate status` — `Database schema is up to date!`, 5 миграций,
> включая `20261124000000_commercial_core` и
> `20261124000100_commercial_core_workspace_guards`). Защита активна на обеих БД.

## 3. HMAC и защита webhook

### 3.1. Исходящий BizPilot → n8n

```text
HMAC-SHA256(N8N_WEBHOOK_SECRET, timestamp + "." + rawBody)
```

Заголовки `X-BizPilot-Signature`, `X-BizPilot-Timestamp`. Timestamp — Unix
seconds, окно ±5 минут. `eventId`, `eventType`, `idempotencyKey` и `occurredAt`
передаются в подписанном envelope тела; отдельного заголовка с event id нет.
Секрет не логируется.

### 3.2. Исходящий allowlist, feature flag и карантин

- Payload валидируется строгой Zod-схемой (`z.strictObject`): разрешены только
  `lead.title` (≤255), `lead.status`, `lead.priority`, `lead.category`, `url`,
  `oldStatus`, `newStatus`. Неизвестные ключи и обёртка `data` отклоняются.
- `oldStatus`/`newStatus` не-null только у `lead.status_changed`; у
  `lead.created`/`lead.updated` — `null`.
- В исходящих данных нет `summary`, текста заявки, email, телефона,
  `workspaceId`, `actor`, `lead.id`, `leadScore`, `changedFields`. Состав
  минимален: только поля уведомления (title/status/priority/category/url и
  переход статуса).
- `ENABLE_N8N_INTEGRATION=false` (по умолчанию) — единственный источник истины:
  события не создаются, dispatcher не claim-ит outbox, HTTP-вызов не выполняется.
- Legacy-события с несовместимым payload не отправляются: dispatcher переводит
  их в `FAILED` с `lastError=INCOMPATIBLE_PAYLOAD: <причина>` без HTTP, не меняя
  payload и не удаляя строку. Причина санитизируется и не содержит данных заявки.

### 3.3. Входящий n8n → BizPilot

```text
HMAC-SHA256(N8N_CALLBACK_SECRET, timestamp + "." + rawBody)
```

Заголовки `X-N8N-Signature`, `X-N8N-Timestamp`.

- Подпись проверяется по **исходным байтам** тела до `JSON.parse`; тело не
  пересобирается через `JSON.stringify`.
- `crypto.timingSafeEqual` используется после проверки формата/длины.
- Timestamp проверяется на прошлое и будущее ±5 минут.
- `N8N_CALLBACK_SECRET` обязан отличаться от `N8N_WEBHOOK_SECRET`; при
  совпадении callback считается не настроенным (503).
- Повторный callback идемпотентен по `idempotencyKey`; `DELIVERED` не
  понижается до `FAILED`.
- Workspace берётся из сохранённого `AutomationEvent`; присланный `workspaceId`
  игнорируется.

## 4. Outbox и БД

- Lead + `AutomationEvent(PENDING)` — одна транзакция при `ENABLE_N8N_INTEGRATION=true`.
- Gate `ENABLE_N8N_INTEGRATION=false`: события не создаются; dispatcher не
  claim-ит outbox и не выполняет HTTP.
- Legacy payload при включённом флаге quarantined (`INCOMPATIBLE_PAYLOAD`) без
  HTTP и без изменения сохранённого payload.
- Захват события — атомарный SQL с `FOR UPDATE SKIP LOCKED`; lease
  `lockedAt`/`lockToken` 5 минут; in-memory lock отсутствует.
- `attempts` увеличивается только при фактическом HTTP-вызове.
- Retry: 1 + 3 (1/5/30 минут), максимум 24 часа; 4xx кроме 429 — терминально.
- `n8n_processed`: основной механизм `INSERT ... ON CONFLICT DO NOTHING
RETURNING`; `FAILED` переотправляется только ручным retry через атомарный
  `UPDATE ... WHERE status='FAILED'`. `CLAIMED` старше 15 минут не
  переотправляется автоматически.
- SQL injection: Prisma/параметризованные запросы; raw SQL только tagged
  template; пользовательские строки не конкатенируются в SQL.
- Особенность: Prisma `DateTime` — `timestamp(3)` без timezone; dispatcher
  использует `AT TIME ZONE 'UTC'`, чтобы lease не зависел от timezone сессии.

## 5. Rate limiting и лимиты body

| Группа                   |      Лимит | Ключ    |
| ------------------------ | ---------: | ------- |
| Auth                     | 5 / 15 мин | IP      |
| AI                       |   10 / час | user id |
| CRUD                     |  100 / мин | user id |
| Automation events/status |  100 / мин | user id |
| Automation retry         |   30 / мин | user id |
| Apply analysis           |   30 / мин | user id |
| n8n webhook              | 1000 / мин | IP      |

- In-memory Map + TTL; сбрасывается при рестарте; один процесс.
- `429` + `Retry-After`.
- `POST /api/leads/:id/apply-analysis` — отдельный bucket
  `ai:apply:user:<userId>`, 30 запросов за 60 секунд на пользователя;
  проверяется после auth и origin, до чтения body; квоту AI (10/час) не
  расходует; счётчики in-memory, per-process.
- Body limits: 256 KB для Leads/AI, 64 KB для остальных и webhook; проверяется
  `Content-Length` и фактическое число байт; `413`.
- IP из `x-forwarded-for`/`x-real-ip`; безопасно только за доверенным proxy.

## 6. Секреты и утечки

- `.env` в `.gitignore`; отслеживаются только `.env.example` и
  `.env.docker.example` с `CHANGE_ME`/пустыми значениями.
- AI-ключ используется только в серверном `fetch`.
- Telegram bot token — только n8n Credential (или защищённый ENV n8n).
- PostgreSQL `n8n_dedupe` — отдельная роль без superuser и без доступа к CRM.
- `n8n/workflows/lead_created_notification.json` не содержит токенов,
  паролей и HMAC-секретов; используются `$env` и placeholder credentials.
- Ошибки n8n/Telegram санитизируются: URL, `bot<token>`, `Bearer`,
  `postgres://` заменяются на `[REDACTED]`/`[URL]`.
- Логи не содержат полный текст заявки, prompt, raw AI response, email/phone,
  токены и HMAC-секреты.

## 7. PostgreSQL-роли n8n

`docker/n8n/init-db.sql` создаёт:

- `n8n_app` — владелец отдельной БД `n8n`; `NOSUPERUSER NOCREATEDB
NOCREATEROLE`; доступ к CRM-БД отозван.
- `n8n_dedupe` — LOGIN, `CONNECT` к CRM-БД, `USAGE` на `public`, только
  `SELECT/INSERT/UPDATE` на `n8n_processed`; без `DELETE` и без прав на таблицы
  CRM.

Проверка прав (после создания роли):

```sql
SELECT
  has_table_privilege('n8n_dedupe', 'n8n_processed', 'SELECT') AS can_select,
  has_table_privilege('n8n_dedupe', 'n8n_processed', 'INSERT') AS can_insert,
  has_table_privilege('n8n_dedupe', 'n8n_processed', 'UPDATE') AS can_update,
  has_table_privilege('n8n_dedupe', 'n8n_processed', 'DELETE') AS can_delete,
  has_table_privilege('n8n_dedupe', '"User"', 'SELECT') AS can_read_users;
```

Ожидаемо: `true, true, true, false, false`.

## 8. Результаты проверок (2026-11-20)

> Таблица ниже — исторические результаты прогонов 2026-11-20. В ревизии
> 2026-11-22 integration/E2E не перезапускались; актуальный статус и причины —
> `docs/IMPLEMENTATION_PLAN.md` §15.4. Нельзя переносить исторический E2E PASS на
> текущую ревизию.

| Проверка                     | Команда/метод                                                | Результат              | Замечания                                                                                     | Статус  |
| ---------------------------- | ------------------------------------------------------------ | ---------------------- | --------------------------------------------------------------------------------------------- | ------- |
| Typecheck                    | `pnpm typecheck`                                             | 0 ошибок               | strict + noUncheckedIndexedAccess                                                             | PASS    |
| Lint                         | `pnpm lint`                                                  | 0 ошибок, 1 warning    | warning в `postcss.config.mjs` (pre-existing)                                                 | PASS    |
| Unit                         | `pnpm test:unit`                                             | 222 теста / 21 файл    | включая AI schema/prompt/contacts, HMAC, roles, origin, rate limit, Workspace-связи            | PASS    |
| Integration                  | `pnpm test:integration`                                      | 24 теста / 4 файла     | реальный PostgreSQL; два повторных прогона подряд                                             | PASS    |
| E2E                          | `pnpm test:e2e`                                              | 8 сценариев            | auth, CRM, AI (mock), responsive UI; Chromium                                                 | PASS    |
| Production build             | `pnpm build`                                                 | успешно                | 35 routes                                                                                     | PASS    |
| Реальный AI smoke            | `pnpm test:ai`                                               | HTTP 200, Zod PASS     | Yandex AI Studio; `extractedContacts` сверены с текстом                                      | PASS    |
| `pnpm audit --prod`          | `pnpm audit --prod`                                          | 0 известных уязвимостей | `zod@4.6.7`, `deepmerge-ts@8.0.2` (2026-11-21); см. раздел 9                                  | PASS    |
| Secret scan (исходники + вся Git-история) | `gitleaks detect --source . --redact`; `gitleaks detect --no-git` | 0 находок              | gitleaks 8.30.1; 31 коммит + рабочее дерево (кроме `.env`/deps)                              | PASS    |
| `.gitignore` и env examples  | `git ls-files`, `git check-ignore`                           | `.env` не отслеживается | в Git только `.env.example` и `.env.docker.example` с `CHANGE_ME`                            | PASS    |
| IDOR/BOLA и Workspace scope  | `tests/integration/workspace-isolation.integration.test.ts`  | 5 тестов               | A не читает/не перечисляет/не меняет/не удаляет записи B; API использует `requireUser`        | PASS    |
| Workspace-связи Lead/Task    | `tests/unit/lead-task-workspace-relations.test.ts`           | 23 теста               | `contactId`/`leadId`/`assignedToId`: чужой или несуществующий → 404; `null` очищает; отказ без ActivityLog/Outbox | PASS    |
| Read-time Workspace isolation | `tests/integration/workspace-read-isolation.integration.test.ts` | 12 тестов              | real PostgreSQL в изолированной схеме: чужие Contact/User/Lead/Task не попадают в list/get и HTTP JSON; свои записи доступны | PASS (isolated) |
| Удаление Lead с legacy Task  | тот же integration-файл                                      | 3 теста                | чужой Task → 409 без частичных изменений; свой Task отвязывается (`leadId=NULL`); FK `ON DELETE SET NULL` учтён; HTTP 409 envelope | PASS (isolated) |
| Исторический аудит связей    | `pnpm exec tsx scripts/audit-workspace-relations.ts`         | только counts          | инструмент проверен на временной схеме; на dev/seed и целевой БД не запускался; cross-workspace → exit 2 | PASS (tool) / NOT RUN (target) |
| SQL injection                | статический поиск + integration                              | нет unsafe-вызовов     | нет `$queryRawUnsafe`/`$executeRawUnsafe`; raw SQL только tagged template                      | PASS    |
| XSS                          | статический поиск                                            | нет опасных sink       | нет `dangerouslySetInnerHTML`/`innerHTML`; React экранирует; CSP не настроен                  | PASS    |
| CSRF и Same-Origin           | unit `origin.test.ts`, E2E mutations                         | отклоняет чужой/пустой Origin | Auth.js CSRF + `assertSameOrigin` на cookie-auth mutations                              | PASS    |
| Authentication bypass        | E2E: `/leads` → `/login`, `GET /api/leads` → 401             | 401/redirect           | middleware + повторная проверка в Route Handler/сервисе                                      | PASS    |
| Role bypass                  | unit `roles.test.ts`, E2E OPERATOR                           | 403                    | OPERATOR DELETE lead → 403, automation events → 403, раздел скрыт                             | PASS    |
| Rate-limit bypass            | unit `api-guards.test.ts`                                    | блокирует сверх лимита | 429 + Retry-After; in-memory на процесс                                                       | PASS    |
| HMAC и replay                | unit HMAC/route + PostgreSQL integration                     | PASS                   | raw bytes, ±5 мин, constant-time, `n8n_processed` dedupe; реальный n8n не проверен           | PASS    |
| Утечки секретов в ошибках/логах | code review + E2E console                                   | чисто                  | логируют id/name/attempt, без prompt, raw response, email/phone, URL и токенов                 | PASS    |
| Docker Compose runtime       | `docker compose ... up`                                      | не выполнялся          | Docker отсутствует локально; CI job `docker` добавлен, но ещё не запускался                    | BLOCKED |
| PostgreSQL-роль `n8n_dedupe` | Docker/psql runtime                                          | не выполнялась         | SQL подготовлен; нужен Docker/superuser                                                       | BLOCKED |
| Реальный n8n + Telegram      | manual E2E                                                   | не выполнялся          | нет n8n/Telegram credentials; workflow — draft                                                | BLOCKED |

### 8.1. API smoke (локальный PostgreSQL)

Проверено фактически:

1. login ADMIN;
2. создание заявки → `AutomationEvent(PENDING)`, `attempts=0`, n8n не настроен;
3. `GET /api/automation/status` → counts, `configured=false`;
4. подписанный callback `delivered` → событие `DELIVERED`;
5. повторный callback → `duplicate=true`;
6. неверная подпись → `401 INVALID_SIGNATURE`;
7. callback `failed` → событие `FAILED`;
8. ручной retry ADMIN → `RETRYING`;
9. OPERATOR → `403`;
10. cleanup.

### 8.2. UI smoke (Playwright)

Проверено фактически:

- `/settings` рендерит профиль, n8n/Telegram, политику доставки, журнал;
- FAILED-событие видно с ошибкой;
- кнопка «Повторить» вызывает API, показывает toast, строка становится
  `Ожидает повтора`;
- OPERATOR видит «Автоматизация недоступна» и не видит журнал.

### 8.3. Границы гарантий мини-этапа 0.2

- Write-path проверки (0.1) не позволяют создавать новые cross-workspace связи.
- Read-path проверки (0.2) возвращают `null`/пустые массивы для уже существующих некорректных связей и не раскрывают чужие поля.
- Исторические строки автоматически не исправляются и не удаляются. Аудит `scripts/audit-workspace-relations.ts` только считает связи; запуск на dev/seed/целевой БД требует отдельного разрешения.
- `deleteLead` не полагается только на FK: при legacy Task другого Workspace удаление отклоняется с общим 409 до любых изменений.
- Полная Workspace isolation не считается подтверждённой до аудита целевой БД и устранения найденных cross-workspace строк.
- Integration-файл запускать только с `DATABASE_URL`, указывающим на изолированную БД/схему:
  `DATABASE_URL=<isolated> TEST_DATABASE_URL=<same> pnpm exec vitest run tests/integration/workspace-read-isolation.integration.test.ts`.
- Все DB integration-файлы (`workspace-*.integration.test.ts`, `dashboard-*.integration.test.ts`,
  `automation-dispatch.integration.test.ts`, `n8n-processed.integration.test.ts`) импортируют
  fail-fast guard до Prisma. Задайте `TEST_DATABASE_URL` и тот же адрес в `DATABASE_URL`; имя БД
  или schema должны содержать маркер `test` (например, `bizpilot_test` или
  `?schema=test_dashboard`). Разрешены только локальные hostnames (`localhost`, `127.0.0.1`,
  IPv6 loopback) и CI alias `postgres`; удалённые hostnames, `development`, `production`, `demo`,
  `seed` и обычный `DATABASE_URL` отклоняются до первого запроса к Prisma/БД.
- E2E (`pnpm test:e2e`) также fail-closed: обязателен `TEST_DATABASE_URL` с теми же ограничениями;
  Playwright сам запускает сервер с `DATABASE_URL=TEST_DATABASE_URL` и **не** переиспользует уже
  запущенный сервер, поэтому прогон не может незаметно уйти в dev/demo БД. Внешний сервер и
  `E2E_BASE_URL` запрещены fail-closed: при заданных `E2E_BASE_URL`/`E2E_EXTERNAL_SERVER_ISOLATED`
  конфигурация падает, а base URL и health URL всегда соответствуют одному собственному серверу
  Playwright (`http://localhost:3000`). Перед прогоном тестовая БД должна быть seeded тем же
  `SEED_ADMIN_PASSWORD`; на dev/demo/seed БД E2E не запускается.
- Read-only аудит: `DATABASE_URL=<target> pnpm exec tsx scripts/audit-workspace-relations.ts`.
- Windows PowerShell (bash-синтаксис `VAR=value command` не работает):
  ```powershell
  $env:DATABASE_URL = "postgresql://<user>:<password>@<host>:5432/<target>?schema=public"
  pnpm exec tsx scripts/audit-workspace-relations.ts
  Remove-Item Env:DATABASE_URL
  ```
  Для integration-файла — та же схема с `pnpm exec vitest run tests/integration/workspace-read-isolation.integration.test.ts`.

## 9. `pnpm audit --prod` (фактический результат)

Последняя проверка (2026-11-21): **0 известных уязвимостей**
(`pnpm audit --prod`, exit code 0).

Ранее выявленные advisories закрыты:

| Пакет        | Было    | Стало                 | Advisory / решение                                      |
| ------------ | ------- | --------------------- | ------------------------------------------------------- |
| zod          | 3.25.76 | 4.6.7                 | GHSA-mrhx-c7xc-m3w5; patched `>=4.6.6`                  |
| deepmerge-ts | 7.1.5   | 8.0.2 (pnpm override) | GHSA-ggr8-5vv4-36mx; patched `>=8.0.0`                  |
| effect       | 3.21.0  | 3.22.1 (pnpm override) | ReDoS в `Schema.TemplateLiteral` (GHSA-7589-6fvf-x4pw) |
| postcss      | 8.4.31  | 8.5.33 (pnpm override) | 4 advisory (XSS/sourceMappingURL)                      |

После обновления `zod` и overrides повторно выполнены
`pnpm install --frozen-lockfile`, `pnpm typecheck`, `pnpm test:unit`,
integration 36/5 на изолированной схеме, `pnpm build` и `pnpm audit --prod`.


## 10. Что осталось проверить (BLOCKED)

1. Создать роли `n8n_app`/`n8n_dedupe` в реальном PostgreSQL и проверить
   `has_table_privilege` (нужен Docker/superuser).
2. Импортировать draft workflow в n8n 1.123.98, настроить credentials и
   выполнить реальный Telegram E2E.
3. Запустить CI job `docker` (Compose config/build/up + health) на GitHub
   Actions: локально Docker отсутствует, workflow ещё не выполнялся.


## 11. Ротация секретов и инциденты

- При компрометации `N8N_WEBHOOK_SECRET` или `N8N_CALLBACK_SECRET`:
  1. сгенерировать новые значения (≥32 байта);
  2. обновить ENV приложения и n8n;
  3. перезапустить app и n8n;
  4. старые подписи перестанут приниматься.
- Секреты должны различаться; совпадение отклоняется.
- Telegram bot token перевыпускается через `@BotFather`; обновить n8n
  Credential.
- Пароль `SEED_ADMIN_PASSWORD` не публиковать; при утечке сменить и выполнить
  seed.
- HMAC-секреты и токены не вставлять в issue, чат, workflow JSON или Git.
