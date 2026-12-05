# n8n, Telegram и автоматизация BizPilot AI

**Статус:** код, миграции и тесты автоматизации реализованы.  
**Контракт событий (2026-12):** `lead.created`, `lead.updated`,
`lead.status_changed`; плоский payload без `data`-обёртки и без отдельного
заголовка с идентификатором события.  
**Runtime-проверка реального n8n + Telegram: BLOCKED** — в окружении разработки нет
настроенного n8n, Telegram-бота и credentials. Workflow в
`n8n/workflows/lead_created_notification.json` является **draft для импорта**, а не
подтверждённым экспортом работающего workflow.

**Этап 5 (2026-11-20):** JSON workflow статически валидируется unit-тестом
(`tests/unit/n8n-workflow-draft.test.ts`), секреты в нём отсутствуют; импорт,
активация и реальная доставка не выполнялись. Docker Compose с профилем
`automation` локально не запускался (Docker отсутствует).

Документ описывает outbox, HMAC, дедупликацию, retry, настройку n8n/Telegram,
диагностику и ограничения.

## 1. Поток доставки

```text
POST /api/leads / PATCH /api/leads/:id
  └─ Prisma transaction
       ├─ Lead (+ ActivityLog)
       └─ ENABLE_N8N_INTEGRATION=true?
            ├─ false → AutomationEvent не создаётся
            └─ true  → AutomationEvent(PENDING):
                 lead.created:<leadId>                    (создание)
                 lead.updated:<leadId>:<uuid>             (изменение без статуса)
                 lead.status_changed:<leadId>:<uuid>      (смена статуса)
            │
            ├─ best-effort dispatcher после commit
            ├─ lazy dispatcher: Dashboard, /settings, /api/automation/*
            ▼
       dispatcher gate: ENABLE_N8N_INTEGRATION=false → claim не выполняется, HTTP нет
            ▼
       строгая Zod-валидация payload (validateLeadEventPayload)
            ├─ несовместимый legacy payload → FAILED «INCOMPATIBLE_PAYLOAD: …», без HTTP
            └─ ok
                 ▼
            PostgreSQL lease: lockedAt + lockToken (5 минут)
                 │
                 ▼
            POST N8N_WEBHOOK_URL
            HMAC(N8N_WEBHOOK_SECRET, timestamp + "." + rawBody)
                 │
                 ▼
            n8n workflow lead_created_notification
                 ├─ проверка HMAC/timestamp и строгого allowlist
                 ├─ INSERT ... ON CONFLICT DO NOTHING RETURNING в n8n_processed
                 ├─ Telegram sendMessage
                 ├─ UPDATE n8n_processed → SENT/FAILED
                 └─ POST /api/webhooks/n8n
                      HMAC(N8N_CALLBACK_SECRET, timestamp + "." + rawBody)
                           │
                           ▼
                      AutomationEvent → DELIVERED / FAILED
```

CRM работает при выключенном n8n. При `ENABLE_N8N_INTEGRATION=false` события не
создаются, dispatch не захватывает outbox и не выполняет HTTP; UI показывает
«Интеграция выключена». При флаге `true` без URL/secret события создаются,
dispatch возвращает `skipped` («n8n не настроен»), а события старше 24 часов
переводятся в `FAILED`. Подробнее — раздел 2.3.

## 2. Outbox и dispatcher

- `Lead` и `AutomationEvent(PENDING)` создаются в одной Prisma-транзакции, если
  `ENABLE_N8N_INTEGRATION=true`.
- Dispatcher за один вызов обрабатывает не более 10 событий.
- Захват события — атомарный SQL с `FOR UPDATE SKIP LOCKED` и lease:
  `lockedAt`, `lockToken`, lease 5 минут. In-memory lock не используется.
- После аварийного завершения процесса lease истекает, и событие снова доступно
  другому dispatcher.
- `attempts` увеличивается только при фактическом HTTP-вызове n8n.
- Событие старше 24 часов переводится в `FAILED` без HTTP-вызова.
- `SENT` означает «n8n принял запрос», а не «Telegram доставил». `DELIVERED`
  выставляется только по подписанному callback.

Особенность SQL: колонки Prisma `DateTime` — `timestamp(3)` без timezone, поэтому
dispatcher сравнивает их с параметром через `AT TIME ZONE 'UTC'`. Без этого
сравнение зависит от timezone PostgreSQL-сессии и lease может считаться
истёкшим раньше времени. Это проверено integration-тестом на реальном PostgreSQL.

### 2.1. Каталог событий и idempotency

| Событие               | Момент эмиссии                                                           | `idempotencyKey`                        |
| --------------------- | ------------------------------------------------------------------------ | --------------------------------------- |
| `lead.created`        | `POST /api/leads`, в транзакции создания заявки (dispatch после commit). | `lead.created:<leadId>` — стабильный.   |
| `lead.updated`        | `PATCH /api/leads/:id`, если изменились поля и `status` не менялся.      | `lead.updated:<leadId>:<uuid>`.         |
| `lead.status_changed` | `PATCH /api/leads/:id`, если среди изменённых полей есть `status`.       | `lead.status_changed:<leadId>:<uuid>`.  |

`<uuid>` — UUID v4, уникальный на каждую попытку изменения; повторный retry
использует тот же `idempotencyKey`. `lead.status_changed` имеет приоритет, если
в одном запросе изменён и статус, и другие поля. `oldStatus`/`newStatus` не-null
только у `lead.status_changed`; у `lead.created` и `lead.updated` они равны
`null`. Пустой diff (запрос ничего не изменил) событие не создаёт.

### 2.2. Payload (строгий allowlist)

Тело webhook — плоский JSON: envelope-поля и payload на одном уровне, **без**
обёртки `data`:

```json
{
  "eventId": "f1c2e3d4-0000-4000-8000-000000000001",
  "eventType": "lead.status_changed",
  "idempotencyKey": "lead.status_changed:<leadId>:<uuid>",
  "occurredAt": "2026-12-05T12:00:00.000Z",
  "lead": {
    "title": "Нужна автоматизация продаж",
    "status": "QUALIFIED",
    "priority": "HIGH",
    "category": "business_automation"
  },
  "url": "https://crm.example.com/leads/<leadId>",
  "oldStatus": "NEW",
  "newStatus": "QUALIFIED"
}
```

Разрешены только:

- `lead.title` (≤255), `lead.status`, `lead.priority`, `lead.category`;
- `url` — `string | null`; `null`, если `APP_BASE_URL` не задан;
- `oldStatus`, `newStatus` — `string | null`, только для `lead.status_changed`.

Запрещены и отвергаются строгой Zod-схемой (`validateLeadEventPayload` в
dispatcher и отдельная проверка allowlist в workflow): `summary`,
`workspaceId`, `actor`, `lead.id`, `leadScore`, `changedFields`, `message`,
`email`, `phone`, неизвестные ключи и обёртка `data`. Текст заявки,
контактные данные и персональные данные в payload не попадают. `category`
не nullable: заявка без категории передаётся как `other`.

### 2.3. Выключенная интеграция и состояния

`ENABLE_N8N_INTEGRATION` — единственный источник истины (по умолчанию `false`).

| Флаг | URL + webhook secret | Callback secret | Поведение |
| ---- | -------------------- | --------------- | --------- |
| `false` | — | — | События не создаются, dispatch не claim-ит outbox, HTTP запрещён, UI «Интеграция выключена». |
| `true` | не заданы | — | События создаются; dispatch `skipped` с `lastError` «n8n не настроен», событие остаётся `PENDING`/`RETRYING`; старше 24 часов → `FAILED`. |
| `true` | заданы | задан и отличается от webhook secret | Интеграция активна; `integrationStatus=ACTIVE`, `callbackConfigured=true`. |
| `true` | заданы | отсутствует или совпадает с webhook secret | Интеграция активна, но callback не подтверждён: `callbackConfigured=false`, UI предупреждает о проблеме callback; `DELIVERED` по callback невозможен. |

`GET /api/automation/status` возвращает `n8n.enabled`, `configured`,
`callbackConfigured` и `integrationStatus`, поэтому UI различает эти состояния.

#### Карантин legacy payload

События, созданные до введения нового контракта (плоский payload или обёртка
`data`), при claim не отправляются: строгая валидация возвращает ошибку, событие
переводится в `FAILED` с `lastError = "INCOMPATIBLE_PAYLOAD: <причина>"`.
HTTP-вызов не выполняется, payload записи не изменяется, строка не удаляется и
остаётся доступной для диагностики в `/settings`. Пример причины:
`INCOMPATIBLE_PAYLOAD: unknown_key: summary`.

## 3. HMAC

### 3.1. BizPilot → n8n

```text
signature = HMAC-SHA256(N8N_WEBHOOK_SECRET, timestamp + "." + rawBody)
```

Заголовки:

- `X-BizPilot-Signature` — lowercase hex;
- `X-BizPilot-Timestamp` — Unix epoch seconds.

Отдельного заголовка с идентификатором события нет: `eventId`,
`eventType`, `idempotencyKey` и `occurredAt` передаются в envelope внутри
подписанного тела. Workflow проверяет, что `idempotencyKey` относится к
разрешённым событиям, и использует его как ключ дедупликации.

n8n проверяет подпись constant-time и timestamp ±5 минут **до** записи в
`n8n_processed` и отправки в Telegram.

### 3.2. n8n → BizPilot

```text
signature = HMAC-SHA256(N8N_CALLBACK_SECRET, timestamp + "." + rawBody)
```

Заголовки:

- `X-N8N-Signature`;
- `X-N8N-Timestamp`.

BizPilot читает исходные байты тела, проверяет timestamp ±5 минут и подпись
constant-time, и только затем парсит JSON. Тело нельзя пересобирать через
`JSON.stringify` до проверки подписи.

`N8N_CALLBACK_SECRET` обязан отличаться от `N8N_WEBHOOK_SECRET`. Если значения
совпадают, callback считается не настроенным (503), а статус показывает
`callbackConfigured=false`.

Payload callback:

```json
{
  "idempotencyKey": "lead.status_changed:<leadId>:<uuid>",
  "status": "delivered",
  "externalEventId": "<n8n execution id>",
  "error": null
}
```

`idempotencyKey` — ключ исходного события (`lead.created`,
`lead.updated` или `lead.status_changed`).

`status`: `delivered` или `failed`. Поле `workspaceId` не передаётся и не
принимается как источник истины: workspace берётся из найденного
`AutomationEvent`.

## 4. n8n_processed и дедупликация

Таблица создаётся SQL-миграцией
`prisma/migrations/20261119000100_n8n_processed/migration.sql`:

```sql
CREATE TABLE n8n_processed (
  idempotency_key text PRIMARY KEY,
  status text NOT NULL CHECK (status IN ('CLAIMED', 'SENT', 'FAILED')),
  claimed_at timestamptz NOT NULL DEFAULT now(),
  processed_at timestamptz NULL,
  external_event_id text NULL,
  last_error text NULL
);
```

Основной механизм:

```sql
INSERT INTO n8n_processed (idempotency_key, status, claimed_at)
VALUES ($1, 'CLAIMED', now())
ON CONFLICT (idempotency_key) DO NOTHING
RETURNING idempotency_key;
```

`SELECT-then-INSERT` не используется.

### 4.1. Поведение при повторном событии

| Состояние строки          | Действие n8n                                                                                                      |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `SENT`                    | Telegram повторно не отправляется; callback `delivered` отправляется снова (восстановление потерянного callback). |
| `CLAIMED` моложе 15 минут | Считается обработкой в полёте; повторно не отправляется.                                                          |
| `CLAIMED` старше 15 минут | Ручная сверка. Автоматическая переотправка запрещена.                                                             |
| `FAILED`                  | Атомарный reclaim только строки `FAILED` и повторная отправка (ручной retry).                                     |

Reclaim `FAILED` — осознанное уточнение ТЗ 24.12: основной путь остаётся
`DO NOTHING`, а `UPDATE ... WHERE status='FAILED'` выполняется только после
конфликта и только для окончательно неуспешной строки. Это позволяет ручному
retry использовать тот же `idempotencyKey`, не создавая новый Lead или событие.
Конкурентные reclaim-запросы безопасны: `UPDATE` с условием `status='FAILED'`
выигрывает только один.

## 5. Retry

| Попытка     | Условие          | Задержка | `attempts` после вызова |
| ----------- | ---------------- | -------- | ----------------------- |
| 1 (initial) | сразу            | —        | 1                       |
| 2           | network/5xx/429  | 1 мин    | 2                       |
| 3           | network/5xx/429  | 5 мин    | 3                       |
| 4           | network/5xx/429  | 30 мин   | 4                       |
| —           | после 4-й ошибки | —        | `FAILED`                |

- HTTP 429: задержка = `max(расписание, Retry-After)`.
- Постоянные 4xx кроме 429: сразу `FAILED`.
- 5xx, timeout, network: retry.
- Максимальный возраст события: 24 часа с `createdAt`; после — `FAILED`.
- Ручной retry: ADMIN/MANAGER, только `FAILED`, только до 24 часов, тот же
  event и тот же `idempotencyKey`. `attempts` сбрасывается в 0, статус
  `RETRYING`, после чего dispatcher пытается отправить событие снова.

## 6. Настройка Docker

### 6.1. Запуск

```bash
cp .env.docker.example .env.docker
# заполните секреты; не коммитьте .env.docker

docker compose --env-file .env.docker up -d --build
docker compose --env-file .env.docker --profile automation up -d
```

Профиль `automation` запускает:

1. `n8n-db-init` — идемпотентно создаёт роли/БД и выдаёт минимальные права;
2. `n8n` — `n8nio/n8n:1.123.98` с PostgreSQL backend.

`n8n-db-init` выполняется после `migrate`, поэтому таблица `n8n_processed` уже
существует. Базовый `docker compose up` не требует n8n-секретов.

### 6.2. Переменные приложения

| Переменная                               | Назначение                                                          |
| ---------------------------------------- | ------------------------------------------------------------------- |
| `ENABLE_N8N_INTEGRATION`                 | Feature flag, по умолчанию `false`. Включает outbox-события и HTTP.  |
| `N8N_WEBHOOK_URL`                        | URL webhook n8n. В Compose: `http://n8n:5678/webhook/lead-created`. |
| `N8N_WEBHOOK_SECRET`                     | Исходящая HMAC-подпись.                                             |
| `N8N_CALLBACK_SECRET`                    | Входящая HMAC-подпись; должен отличаться от webhook secret.         |
| `N8N_TIMEOUT_MS`                         | Таймаут исходящего HTTP, по умолчанию 10000.                        |
| `APP_BASE_URL`                           | Публичный URL приложения для ссылки в Telegram.                     |
| `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID` | Только для отображения состояния; отправляет n8n.                   |

`TELEGRAM_BOT_TOKEN` в ENV приложения не используется для отправки. Если он не
задан, статус Telegram становится `ACTIVE` после первого успешного callback
(Integration), а до этого показывается «нет подтверждения». Токен для отправки
хранится в n8n Credential.

Секреты можно сгенерировать (не выводите их в Git/чат):

```bash
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

Сгенерируйте отдельно `N8N_WEBHOOK_SECRET`, `N8N_CALLBACK_SECRET` и
`N8N_ENCRYPTION_KEY`; webhook/callback секреты должны различаться.

### 6.3. Переменные n8n

| Переменная                                  | Назначение                                                                                 |
| ------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `N8N_WEBHOOK_SECRET`, `N8N_CALLBACK_SECRET` | Те же значения, что у приложения.                                                          |
| `BIZPILOT_BASE_URL`                         | URL приложения **из контейнера n8n**: `http://app:3000` в Compose или публичный HTTPS.     |
| `TELEGRAM_CHAT_ID`                          | Chat ID получателя.                                                                        |
| `NODE_FUNCTION_ALLOW_BUILTIN=crypto`        | Разрешает `require('crypto')` в Code node.                                                 |
| `N8N_BLOCK_ENV_ACCESS_IN_NODE=false`        | Разрешает `$env` в Code node.                                                              |
| `N8N_ENCRYPTION_KEY`                        | Шифрование credentials n8n; хранить постоянно.                                             |
| `N8N_BASIC_AUTH_*`                          | Совместимость с baseline; в n8n 1.x UI может использовать owner-account вместо basic auth. |

Секреты не хранятся в `n8n/workflows/*.json`.

### 6.4. PostgreSQL-роли

`docker/n8n/init-db.sql` создаёт:

- `n8n_app` — владелец отдельной БД `n8n`, без доступа к CRM-БД;
- `n8n_dedupe` — LOGIN, `CONNECT` к CRM-БД, `USAGE` на `public` и только
  `SELECT/INSERT/UPDATE` на `n8n_processed`.

Обе роли создаются с `NOSUPERUSER NOCREATEDB NOCREATEROLE`. `n8n_dedupe` не
получает прав на `User`, `Lead`, `Contact`, `Task` и другие таблицы CRM.

Проверка прав:

```sql
SELECT
  has_table_privilege('n8n_dedupe', 'n8n_processed', 'SELECT') AS can_select,
  has_table_privilege('n8n_dedupe', 'n8n_processed', 'INSERT') AS can_insert,
  has_table_privilege('n8n_dedupe', 'n8n_processed', 'UPDATE') AS can_update,
  has_table_privilege('n8n_dedupe', 'n8n_processed', 'DELETE') AS can_delete,
  has_table_privilege('n8n_dedupe', '"User"', 'SELECT') AS can_read_users;
```

Ожидаемо: `true, true, true, false, false`.

Локальная установка без Docker (от суперпользователя PostgreSQL):

```bash
psql -U postgres -d bizpilot \
  -v app_db=bizpilot \
  -v n8n_db=n8n \
  -v n8n_user=n8n_app \
  -v n8n_password='<пароль>' \
  -v dedupe_user=n8n_dedupe \
  -v dedupe_password='<пароль>' \
  -f docker/n8n/init-db.sql
```

Пароли в командной строке попадают в history; для локальной разработки
предпочтителен Docker-профиль. После создания роли примените миграции
(`pnpm prisma migrate deploy`) — миграция
`20261119000200_n8n_processed_grants` выдаст права, если роль существует.

## 7. Telegram

1. Создайте бота через `@BotFather` и получите токен.
2. Добавьте бота в нужный чат/канал; получите `chat_id`.
3. В n8n создайте credential типа **Telegram API** с именем
   `BizPilot Telegram` и токеном.
4. В Compose задайте `TELEGRAM_CHAT_ID`; токен в n8n credential, не в workflow.
5. Сообщение содержит только разрешённые поля:
   - название заявки;
   - статус;
   - приоритет;
   - категорию;
   - изменение статуса `oldStatus → newStatus` (только для
     `lead.status_changed`);
   - ссылку на заявку при наличии `APP_BASE_URL`.

Текст заявки, email, телефон, summary и другие персональные данные не
отправляются. Сообщение отправляется как plain text (без `parse_mode`), чтобы
исключить HTML-инъекции из данных заявки.

## 8. Импорт workflow

Файл: `n8n/workflows/lead_created_notification.json`. Это **DRAFT**.

Workflow принимает три события (`lead.created`, `lead.updated`,
`lead.status_changed`) и валидирует плоский payload по allowlist: envelope
(`eventId`, `eventType`, `idempotencyKey`, `occurredAt`) + `lead.{title,status,
priority,category}` + `url` + `oldStatus`/`newStatus`. Неизвестные ключи,
обёртка `data`, `summary`, контактные данные и отдельный заголовок с id события
не поддерживаются: такого заголовка нет, а неизвестные поля отклоняются.

1. Откройте n8n UI.
2. Создайте Postgres credential `BizPilot n8n dedupe`:
   host `postgres`, port `5432`, database `bizpilot`, user `n8n_dedupe`,
   password из `N8N_DEDUPE_DB_PASSWORD`.
3. Создайте Telegram credential `BizPilot Telegram`.
4. Импортируйте workflow.
5. В Postgres-нодах выберите credential `BizPilot n8n dedupe`.
6. В Telegram-ноде выберите credential `BizPilot Telegram`.
7. Проверьте env: `N8N_WEBHOOK_SECRET`, `N8N_CALLBACK_SECRET`,
   `BIZPILOT_BASE_URL`, `TELEGRAM_CHAT_ID`.
8. Активируйте workflow. Production URL:
   `http://<n8n>/webhook/lead-created`.

Порядок узлов:

1. Webhook (raw body).
2. Code: проверка HMAC и timestamp; strict allowlist payload; invalid → stop до side effect.
3. Postgres: атомарный `CLAIMED` / `DO NOTHING`.
4. Ветка дубликата: `SENT` → повторный callback; `CLAIMED < 15 мин` → duplicate;
   `CLAIMED >= 15 мин` → manual reconciliation; `FAILED` → атомарный reclaim.
5. Telegram: sendMessage (title, status, priority, category, status transition, link), plain text без `parse_mode`.
6. Postgres: `SENT`/`FAILED`.
7. Code: подписанный callback в BizPilot.
8. Error output Telegram → `FAILED` + callback `failed`.

Workflow не сохраняет execution data с payload (`saveDataSuccessExecution=none`,
`saveDataErrorExecution=none`), чтобы не накапливать персональные данные.

## 9. API и UI диагностики

- `GET /api/automation/events` — журнал (ADMIN/MANAGER), пагинация.
- `GET /api/automation/status` — состояние n8n/Telegram, `enabled`,
  `configured`, `callbackConfigured`, counts, stale claims.
- `POST /api/automation/events/:id/retry` — ручной retry (ADMIN/MANAGER).
- `/settings` — профиль, статус интеграций, журнал, ошибки, кнопка «Повторить».

UI различает четыре состояния: выключена, неполная конфигурация, активна,
активна с предупреждением о callback. В журнале заголовок события берётся из
`payload.lead.title`; для старых записей используется legacy-поле `title`.

`GET /api/automation/status` возвращает `staleClaims` — строки `n8n_processed` в
статусе `CLAIMED` старше 15 минут. Они требуют ручной сверки.

## 10. Диагностика CLAIMED

Проверить строку:

```sql
SELECT idempotency_key, status, claimed_at, processed_at,
       external_event_id, last_error
FROM n8n_processed
WHERE idempotency_key = 'lead.created:<leadId>';
```

Если Telegram-сообщение **точно доставлено**, а callback потерян:

```sql
UPDATE n8n_processed
SET status = 'SENT', processed_at = now(), last_error = NULL
WHERE idempotency_key = 'lead.created:<leadId>'
  AND status = 'CLAIMED';
```

Затем отправьте подписанный callback вручную:

```bash
pnpm test:webhook -- \
  --idempotency-key "lead.created:<leadId>" \
  --status delivered
```

Если сообщение **не доставлено** и повтор безопасен:

```sql
UPDATE n8n_processed
SET status = 'FAILED',
    processed_at = now(),
    last_error = 'manual reconciliation: safe to retry'
WHERE idempotency_key = 'lead.created:<leadId>'
  AND status = 'CLAIMED';
```

После этого нажмите «Повторить» в `/settings`. Workflow атомарно переведёт
`FAILED` в `CLAIMED` и отправит Telegram один раз.

**Не удаляйте строку `n8n_processed` вслепую**: это может привести к повторной
отправке Telegram. `CLAIMED` не переотправляется автоматически.

Если событие BizPilot в `SENT`, а callback не пришёл:

1. Проверьте execution n8n и строку `n8n_processed`.
2. Если Telegram доставлен — отправьте `delivered` через `pnpm test:webhook`.
3. Если Telegram не доставлен — переведите строку в `FAILED` (SQL выше) и
   используйте ручной retry. Событие BizPilot в `SENT` нельзя перевести в
   `FAILED` через UI; для этого нужна ручная сверка.

## 11. Ручные проверки

```bash
# 1. Подписанный callback по существующему событию
pnpm test:webhook -- --idempotency-key "lead.created:<leadId>" --status delivered

# 2. Повторный callback должен вернуть duplicate=true
pnpm test:webhook -- --idempotency-key "lead.created:<leadId>" --status delivered

# 3. Неверный секрет должен вернуть 401 INVALID_SIGNATURE
N8N_CALLBACK_SECRET=wrong pnpm test:webhook -- \
  --idempotency-key "lead.created:<leadId>" --status delivered
```

Полный сценарий:

1. Создайте заявку в UI.
2. Убедитесь, что в `/settings` появилось событие `PENDING`/`SENT`.
3. Проверьте Telegram.
4. Убедитесь, что событие стало `DELIVERED`.
5. Повторите webhook вручную — duplicate не создаёт второе сообщение.
6. Остановите n8n, создайте заявку: CRM работает, событие остаётся `PENDING`/
   `RETRYING`, ошибка видна в журнале.
7. Запустите n8n снова и откройте Dashboard/Settings — lazy dispatcher отправит
   событие.

## 12. Фактический статус проверок

| Проверка                                                                                                   | Результат                                          |
| ---------------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| HMAC sign/verify, raw body, timestamp ±5 мин                                                               | PASS (unit)                                        |
| Callback route: valid/invalid signature, stale/future, duplicate, invalid JSON                             | PASS (unit)                                        |
| Retry 1/5/30 мин, 24 ч, 429/4xx/5xx, attempts                                                              | PASS (unit)                                        |
| Outbox claim/lease/concurrency на реальном PostgreSQL                                                      | PASS (integration)                                 |
| `n8n_processed` atomic insert/concurrent dedupe/CLAIMED/FAILED reclaim                                     | PASS (integration, реальный PostgreSQL)            |
| API smoke: create lead → PENDING → signed callback → DELIVERED → duplicate → FAILED → retry → OPERATOR 403 | PASS (локальный PostgreSQL)                        |
| UI smoke: `/settings`, журнал, кнопка retry, OPERATOR permission state                                     | PASS (Playwright, локальный dev server)            |
| Реальный n8n + Telegram                                                                                    | **BLOCKED**: нет n8n/Telegram credentials и Docker |
| Импорт draft workflow в n8n                                                                                | **BLOCKED**: нет установленного n8n                |

## 13. Ограничения

- Нет математического exactly-once для Telegram API. Есть at-most-once bias:
  падение после отправки Telegram до записи `SENT` оставляет `CLAIMED` и требует
  ручной сверки.
- `SENT` без callback может «зависнуть»; автоматического reconciliation нет —
  только ручная сверка.
- Outbox — eventual delivery: без трафика приложения события ждут lazy
  dispatcher.
- n8n 1.x EOL 2026-12-31; baseline зафиксирован по ТЗ.
- Telegram — только уведомления; приём сообщений ботом вне MVP.
- Один workflow `lead_created_notification`.
- UI n8n в Compose слушает `127.0.0.1:5678`; для внешнего доступа нужен
  reverse proxy с HTTPS и надёжной аутентификацией.
- В n8n 1.x basic-auth env может игнорироваться при включённом owner-account;
  настройте владельца n8n и не публикуйте UI в интернет без защиты.
