# API BizPilot AI

**Версия:** Commercial Core phases 1–4 (2026-11-24).

**Base URL:** `APP_BASE_URL` (локально `http://localhost:3000`).

## 1. Общие правила

### 1.1. Envelope

Успех:

```json
{ "success": true, "data": {}, "error": null }
```

Ошибка:

```json
{
  "success": false,
  "data": null,
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "Некорректный запрос",
    "details": []
  }
}
```

`details` необязателен. Stack trace, SQL, секреты, prompt и raw AI response не
возвращаются.

### 1.2. Аутентификация

- Бизнес-endpoints используют сессию Auth.js (httpOnly cookie).
- Пользователь и его роль/`workspaceId` повторно загружаются из PostgreSQL.
- `workspaceId` никогда не принимается из body/query/headers.
- Cookie-authenticated mutations требуют корректный `Origin`.
- `POST /api/webhooks/n8n` не использует сессию: только HMAC + timestamp.

### 1.3. Роли

| Действие                                                         |     ADMIN |   MANAGER | OPERATOR |
| ---------------------------------------------------------------- | --------: | --------: | -------: |
| Leads/Contacts/Tasks/Companies: чтение, создание, изменение      |        да |        да |       да |
| Leads/Contacts/Tasks/Companies: удаление                         |        да |        да |      нет |
| Proposals: создание, изменение черновика, выпуск, новая редакция |        да |        да |       да |
| Proposals: принятие, отклонение, истечение срока                 |        да |        да |      нет |
| Orders: список, карточка, создание из КП, статус, срок           |        да |        да |      нет |
| Orders: связанные заказы в Company/Contact/Proposal (read-only)  |        да |        да |      нет |
| AI-анализ                                                        |        да |        да |       да |
| Automation events/status/retry                                   |        да |        да |      нет |
| Настройки интеграций                                             | read-only | read-only |      нет |

### 1.4. Пагинация и сортировка

Query: `page=1`, `limit=20` (1–100), `search`, `status`, `priority`, `sort`.

`sort` — только allow-list `field:direction`; неизвестное значение заменяется
безопасным default. Ответ списка:

```json
{
  "items": [],
  "pagination": { "page": 1, "limit": 20, "total": 0, "totalPages": 0 }
}
```

Allow-list:

- Leads: `createdAt`, `updatedAt`, `title`, `status`, `priority`, `leadScore`.
- Contacts: `createdAt`, `updatedAt`, `name`, `company`, `status`.
- Companies: `createdAt`, `updatedAt`, `name`, `status`.
- Proposals: `createdAt`, `updatedAt`, `number`, `title`, `status`.
- Orders: `createdAt`, `updatedAt`, `number`, `title`, `status`, `totalAmount`,
  `dueDate`.
- Tasks: `createdAt`, `updatedAt`, `title`, `status`, `priority`, `dueDate`.
- Automation events: `createdAt`, `updatedAt`, `status`, `attempts`.

### 1.5. Лимиты body

| Группа                                                       |  Лимит |
| ------------------------------------------------------------ | -----: |
| `/api/leads`, `/api/ai/*`                                    | 256 KB |
| `/api/proposals`, `/api/proposals/:id` (JSON)                |   1 MB |
| `/api/proposals/:id/{issue,accept,decline,expire,revisions}` |  16 KB |
| `/api/orders` (POST), `/api/orders/:id` (PATCH)              |  16 KB |
| Остальные бизнес-endpoints                                   |  64 KB |
| `/api/webhooks/n8n`                                          |  64 KB |

Проверяется `Content-Length` и фактическое число прочитанных байт. Превышение —
`413 PAYLOAD_TOO_LARGE`. JSON endpoints требуют
`Content-Type: application/json`.

### 1.6. Rate limits

| Группа                   |      Лимит | Ключ    |
| ------------------------ | ---------: | ------- |
| Auth                     | 5 / 15 мин | IP      |
| AI                       |   10 / час | user id |
| CRUD                     |  100 / мин | user id |
| Automation events/status |  100 / мин | user id |
| Automation retry         |   30 / мин | user id |
| Apply analysis           |   30 / мин | user id |
| n8n webhook              | 1000 / мин | IP      |

Ответ `429 RATE_LIMITED` содержит `Retry-After`. Create/update Company и
Proposal (`POST /api/companies`, `PATCH /api/companies/:id`,
`POST /api/proposals`, `PATCH /api/proposals/:id`) используют группу CRUD:
100 запросов/мин на пользователя.

`POST /api/leads/:id/apply-analysis` использует отдельный bucket
`ai:apply:user:<userId>`: 30 запросов за 60 секунд на пользователя. Лимит
проверяется после аутентификации и origin, но до чтения body, и не расходует
квоту группы AI (10/час). Счётчики — in-memory, per-process.

## 2. Аутентификация Auth.js

| Метод    | Path             | Назначение                               |
| -------- | ---------------- | ---------------------------------------- |
| GET/POST | `/api/auth/*`    | Auth.js (csrf, signin, signout, session) |
| GET      | `/api/ai/health` | Публичный healthcheck                    |

`GET /api/ai/health` → `{ "status": "ok", "configured": true }`. Не раскрывает provider/model/секреты.

## 3. Leads

| Метод  | Path             | Роли          | Описание                  |
| ------ | ---------------- | ------------- | ------------------------- |
| GET    | `/api/leads`     | все           | Список                    |
| POST   | `/api/leads`     | все           | Создание + outbox-событие |
| GET    | `/api/leads/:id` | все           | Карточка                  |
| PATCH  | `/api/leads/:id` | все           | Изменение                 |
| DELETE | `/api/leads/:id` | ADMIN/MANAGER | Удаление                  |

Query `GET /api/leads`: `page`, `limit`, `search`, `status`, `priority`,
`assignedToId`, `contactId`, `sort`.

Создание:

```json
{
  "title": "Нужна автоматизация продаж",
  "message": "Текст заявки",
  "source": "website",
  "priority": "HIGH",
  "category": "business_automation",
  "contactId": null,
  "assignedToId": null
}
```

Создание при `ENABLE_N8N_INTEGRATION=true` в одной транзакции создаёт `Lead`,
`ActivityLog` и `AutomationEvent(PENDING)` с
`idempotencyKey=lead.created:<leadId>`. При `PATCH` с непустым diff создаётся
`lead.updated:<leadId>:<uuid>` или `lead.status_changed:<leadId>:<uuid>` (если
изменён статус). После commit запускается best-effort dispatcher. При
`ENABLE_N8N_INTEGRATION=false` события не создаются.

`contactId` и `assignedToId` проверяются до записи: связанные Contact/User
должны принадлежать текущему Workspace. Несуществующий или чужой ID даёт
`404 NOT_FOUND` без раскрытия существования записи. При `PATCH` отсутствующее
поле не меняет связь, явный `null` очищает её.

При чтении `contact`/`assignedTo` возвращаются только из текущего Workspace.
Историческая некорректная связь даёт `null` в relation и в соответствующем
scalar ID; `tasks` в карточке Lead также фильтруются по Workspace.

`DELETE`:

- `AIAnalysis` удаляется каскадом;
- `Task.leadId` становится `NULL`;
- `Contact` не удаляется;
- `AutomationEvent` не имеет FK на Lead и сохраняется для аудита/доставки;
- при исторической Task другого Workspace удаление отклоняется с `409 CONFLICT` до любых изменений; чужие задачи не изменяются.

## 4. Companies и Contacts

### 4.1. Companies

| Метод            | Path                 | Роли                       |
| ---------------- | -------------------- | -------------------------- |
| GET/POST         | `/api/companies`     | все                        |
| GET/PATCH/DELETE | `/api/companies/:id` | все / delete ADMIN/MANAGER |

Query: `page`, `limit`, `search`, `status`, `sort`. Поиск — по `name`,
`legalName`, `inn`, `email`, `phone`.

Создание/изменение: `name` (обязательно), `legalName`, `inn`, `kpp`, `ogrn`,
`email`, `phone`, `website` (`http://`/`https://`), `legalAddress`,
`actualAddress`, `bankName`, `bik`, `correspondentAccount`,
`checkingAccount`, `notes`, `status` (`ACTIVE`/`INACTIVE`).

Email/phone нормализуются, поиск по ним ограничен Workspace. Автоматическое
объединение дублей Company не выполняется. Числовой ИНН принимается только
длиной 10 или 12 цифр. При смене `name` у связанных контактов обновляется
legacy-поле `Contact.company`; связь задаётся через `companyId`, а не текстом.

`GET /api/companies/:id` возвращает `contacts` и `proposals` только из текущего
Workspace. Связанные `orders` и счётчик `_count.orders` в списке возвращаются
только ADMIN/MANAGER; для OPERATOR relation и счётчик не запрашиваются и
отсутствуют в JSON. Остальные счётчики ограничены Workspace.

Удаление организации, связанной с контактом, предложением или заказом, —
`409 ENTITY_IN_USE`; сначала требуется явная отвязка. Чужой/несуществующий ID —
`404 NOT_FOUND`.

### 4.2. Contacts

| Метод            | Path                | Роли                       |
| ---------------- | ------------------- | -------------------------- |
| GET/POST         | `/api/contacts`     | все                        |
| GET/PATCH/DELETE | `/api/contacts/:id` | все / delete ADMIN/MANAGER |

Query: `page`, `limit`, `search`, `status`, `sort`.

Создание/изменение: `name` (обязательно), `company`, `companyId`, `position`,
`inn`, `address`, `email`, `phone`, `notes`, `status`, `force`. Для создания
нужен хотя бы один из `email`/`phone`.

`companyId` проверяется до записи и должен принадлежать текущему Workspace;
несуществующая или чужая организация даёт `404 NOT_FOUND`. Явный `null`
очищает связь. При чтении `companyEntity` возвращается только из текущего
Workspace, иначе `companyId`/`companyEntity` равны `null`.

Дубли проверяются внутри Workspace по нормализованным email/phone. При
совпадении — `409 DUPLICATE_CONTACT` с кандидатами; повтор с `force=true`
разрешён только после явного решения пользователя. Удаление контакта, связанного
с заявкой, задачей, предложением или заказом, — `409 ENTITY_IN_USE`.

`GET /api/contacts/:id` возвращает `leads`, `tasks` и `proposals` только из
текущего Workspace. Связанные `orders` и счётчик `_count.orders` в списке
возвращаются только ADMIN/MANAGER; для OPERATOR order relation не запрашивается
и отсутствует в JSON. Исторические связи с чужими записями не раскрываются.

## 5. Коммерческие предложения

### 5.1. Endpoints

| Метод | Path                           | Роли          | Описание                         |
| ----- | ------------------------------ | ------------- | -------------------------------- |
| GET   | `/api/proposals`               | все           | Список                           |
| POST  | `/api/proposals`               | все           | Создание черновика и редакции #1 |
| GET   | `/api/proposals/:id`           | все           | Карточка, редакции, история      |
| PATCH | `/api/proposals/:id`           | все           | Изменение текущего черновика     |
| POST  | `/api/proposals/:id/issue`     | все           | Выпуск редакции                  |
| POST  | `/api/proposals/:id/revisions` | все           | Новая редакция из выпущенной     |
| POST  | `/api/proposals/:id/accept`    | ADMIN/MANAGER | Фиксация принятия                |
| POST  | `/api/proposals/:id/decline`   | ADMIN/MANAGER | Отклонение                       |
| POST  | `/api/proposals/:id/expire`    | ADMIN/MANAGER | Отметка истечения срока          |

### 5.2. Создание и изменение

Query `GET /api/proposals`: `page`, `limit`, `search` (по `number` и `title`),
`status`, `companyId`, `contactId`, `sort`. `status`: `DRAFT`, `ISSUED`,
`ACCEPTED`, `DECLINED`, `EXPIRED`.

Создание:

```json
{
  "number": null,
  "title": "Внедрение CRM",
  "description": "Комментарий для клиента",
  "companyId": "uuid",
  "contactId": "uuid",
  "currency": "RUB",
  "issueDate": "2026-11-24",
  "validUntil": "2026-12-08",
  "paymentTerms": "Оплата в течение 5 рабочих дней",
  "notes": "Внутренние примечания",
  "discountType": "PERCENT",
  "discountValue": "5",
  "taxMode": "EXCLUDED",
  "taxRate": "20",
  "items": [
    {
      "name": "Лицензия",
      "description": null,
      "unit": "шт.",
      "quantity": "1",
      "unitPrice": "120000",
      "discountPercent": "0"
    }
  ]
}
```

Правила:

- обязателен хотя бы один из `companyId`/`contactId`; если указаны оба, контакт
  должен принадлежать выбранной организации, иначе `400 VALIDATION_ERROR`;
- `number` необязателен; иначе генерируется `КП-<год>-NNNN` в пределах Workspace;
- `items` — от 1 до 100 позиций; итоги считаются на сервере;
- `currency`: `RUB`, `USD`, `EUR`; по умолчанию — валюта Workspace;
- `discountType`: `NONE`, `PERCENT`, `FIXED`; `taxMode`: `NONE`, `INCLUDED`,
  `EXCLUDED`.

`PATCH` принимает те же поля без `number` и применяется только к текущей
`DRAFT`-редакции; выпущенная, принятая или завершённая редакция не редактируется
(`409 CONFLICT`). Для защиты от потерянных обновлений PATCH требует обязательный
`expectedUpdatedAt` — значение `currentRevision.updatedAt`, полученное при
открытии формы. Сервер сравнивает его с заблокированной редакцией до любых
записей; если черновик уже изменился другим запросом, возвращается
`409 CONFLICT` со `stale`-сообщением и ничего не записывается. Ответ — обновлённая
редакция; её новый `updatedAt` строго больше предыдущего и используется для
следующего сохранения.

### 5.3. Жизненный цикл

`POST /issue` не принимает тело. Выпустить можно только черновик с хотя бы одной
позицией; фиксируются `issuedAt` (серверное время), `clientSnapshot` и состав
позиций. После выпуска `GET` возвращает редакцию с `status=ISSUED`. Статус,
клиент и позиции проверяются внутри одной транзакции после блокировки
Proposal → ProposalRevision → Company → Contact (SHARE), поэтому параллельное
редактирование не может подменить выпускаемую редакцию, а параллельная смена
компании контакта не создаёт противоречивый снимок клиента.

`POST /revisions` не принимает тело и создаёт следующую `DRAFT`-редакцию копией
текущей. Запрещено, если уже есть активный черновик или по КП создан заказ
(`409 CONFLICT`). Проверка заказа и создание редакции выполняются в одной
транзакции после блокировки Proposal → ProposalRevision, в том же порядке, что и
конвертация в заказ. Для OPERATOR сообщение о блокировке не раскрывает
существование заказа.

Оба endpoint (`issue` и `revisions`) не принимают payload: непустое тело или
`Content-Type`, отличный от `application/json`, возвращают
`400 VALIDATION_ERROR` до вызова сервиса. Отсутствие `Content-Type` допустимо для
совместимости с текущим UI.

Заказ создаётся только из принятой редакции через `POST /api/orders` (см. §10);
после создания заказа новые редакции этого КП запрещены.

`GET /api/proposals` и `GET /api/proposals/:id` возвращают сводку `order` и
`orders` только ADMIN/MANAGER. Для OPERATOR эти relation-поля не запрашиваются и
отсутствуют в JSON, поэтому ID, номер, статус, оплата и суммы заказа не
раскрываются.

`POST /accept`:

```json
{
  "revisionId": "uuid",
  "acceptedAt": "2026-11-24T10:15:00.000Z",
  "method": "EMAIL",
  "comment": "Согласовано с директором",
  "confirmationUrl": "https://example.com/confirmation"
}
```

`revisionId` необязателен: по умолчанию принимается текущая редакция. Принять
можно только `ISSUED`-редакцию, у которой ещё нет `ProposalAcceptance`.
`acceptedAt` — фактический момент подтверждения; он не может быть в будущем и
должен попадать в срок действия (включительно по UTC-дате `validUntil`).
Серверное `createdAt` записи принятия фиксируется отдельно. `method`:
`IN_PERSON`, `PHONE`, `EMAIL`, `MESSENGER`. `confirmationUrl` допускает
`http://`/`https://` или произвольные реквизиты без схемы; иные схемы
отклоняются. Ответ — созданная `ProposalAcceptance` (`201`).

`POST /decline`: `{ "revisionId": "uuid", "reason": "..." }`; `reason`
обязателен (≤2000). Отклонить можно только выпущенную непринятую редакцию.
Ответ — редакция со `status=DECLINED`.

`POST /expire`: `{ "revisionId": "uuid" }`; только для выпущенной непринятой
редакции с `validUntil`, срок которой уже истёк по UTC (начиная с 00:00 UTC
следующего дня). Иначе `409 CONFLICT`.

Переходы статусов сериализуются блокировкой строк Proposal и ProposalRevision
в одной транзакции в порядке Proposal → ProposalRevision: редактирование
черновика, выпуск, accept/decline/expire, новая редакция и конвертация в заказ
конкурируют за одну редакцию. Конкурирующие accept/decline/expire не могут оба
изменить одну редакцию. Агрегат `Proposal.status` повторяет статус текущей
редакции. Принятая редакция неизменяема; дальнейшие изменения — только через
новую редакцию (если заказ ещё не создан).

## 6. Tasks

| Метод            | Path             | Роли                       |
| ---------------- | ---------------- | -------------------------- |
| GET/POST         | `/api/tasks`     | все                        |
| GET/PATCH/DELETE | `/api/tasks/:id` | все / delete ADMIN/MANAGER |

Query: `page`, `limit`, `search`, `status`, `priority`, `assignedToId`,
`leadId`, `contactId`, `overdue`, `sort`.

Поля: `title` (обязательно), `description`, `status`, `priority`, `dueDate`,
`assignedToId`, `leadId`, `contactId`.

`leadId`, `contactId` и `assignedToId` проверяются до записи и должны
принадлежать текущему Workspace; несуществующий или чужой ID даёт
`404 NOT_FOUND`. При `PATCH` отсутствующее поле не меняет связь, явный `null`
очищает её.

При чтении `lead`/`contact`/`assignedTo` возвращаются только из текущего
Workspace; историческая некорректная связь даёт `null` в relation и scalar ID.

## 7. AI

| Метод | Path                            | Роли   | Описание                      |
| ----- | ------------------------------- | ------ | ----------------------------- |
| POST  | `/api/ai/analyze`               | все    | Реальный AI-анализ            |
| POST  | `/api/leads/:id/apply-analysis` | все    | Применить результат           |
| POST  | `/api/ai/generate-reply`        | все    | Черновик ответа, без отправки |
| GET   | `/api/ai/history`               | все    | История попыток               |
| GET   | `/api/ai/health`                | public | Healthcheck                   |

### 7.1. Analyze

```json
{ "text": "Текст заявки", "leadId": "uuid" }
```

Ответ содержит `analysis` (summary, leadScore, category, intent, priority,
scoreBreakdown, justification, factors, recommendations, risks, missingInfo,
extractedContacts), `provider`, `model`, `tokensInput`, `tokensOutput`,
`durationMs`. `extractedContacts` — контактные данные (name/company/email/phone,
nullable), оставшиеся после серверной проверки `filterExtractedContacts` по
тексту заявки; не упомянутые LLM значения обнуляются. Lead не изменяется.

### 7.2. Apply analysis

```json
{
  "summary": "Краткое резюме",
  "leadScore": 75,
  "category": "business_automation",
  "intent": "request",
  "customerType": "b2b", // только вручную; AI-анализ это поле не возвращает
  "priority": "HIGH",
  "scoreBreakdown": { "relevance": 80, "urgency": 60 }
}
```

`scoreBreakdown` необязателен: не более 10 ключей, ключ ≤100 символов,
значения — целые 0–100; явный `null` очищает разбивку, отсутствие поля
сохраняет прежнее значение.

Поле `customerType` не входит в результат AI-анализа и в UI; его можно задать
вручную через API (или форму редактирования лида). Из AI-производных полей
через apply обновляются только те, что вернула модель в ответе. Изменение
AI-схемы для классификации `customerType` — отдельное продуктовое решение.

В одной транзакции обновляются поля Lead и создаётся `ActivityLog`. Если
`AutomationEvent` ещё `PENDING`/`RETRYING` и не захвачен dispatcher, в payload
обновляются `lead.priority` и `lead.category` (category не записывается как
`null`). Summary в payload события не передаётся. Уже отправленное событие не
изменяется.

### 7.3. Generate reply

```json
{ "text": "Текст заявки", "leadId": "uuid" }
```

Возвращает `draftReply` (≤800) и метрики. Сообщение не отправляется и не
сохраняется.

### 7.4. History

`GET /api/ai/history?leadId=<uuid>&page=1&limit=20`. Workspace scope, сортировка
`createdAt DESC`. Не возвращает raw prompt/response.

Ответ содержит только метаданные попытки — `id`, `leadId`, `provider`, `model`,
`status`, `promptHash`, `tokensInput`, `tokensOutput`, `durationMs`,
`errorMessage`, `createdAt` — и `pagination`. Полный `resultJson` в историю не
возвращается: извлечённые контакты, черновик ответа и остальной AI-вывод через
этот endpoint недоступны. Это ограничение API-контракта, а не хранилища:
завершённые анализы по-прежнему сохраняются в БД в полном виде.

## 8. Automation

### 8.1. `GET /api/automation/events`

ADMIN/MANAGER. Query: `page`, `limit`, `status`, `sort`.

События: `lead.created`, `lead.updated`, `lead.status_changed`. Payload —
строгий allowlist без `data`-обёртки и без персональных данных:

```json
{
  "success": true,
  "data": {
    "items": [
      {
        "id": "uuid",
        "eventType": "lead.status_changed",
        "entityId": "lead-uuid",
        "payload": {
          "lead": {
            "title": "Название",
            "status": "QUALIFIED",
            "priority": "HIGH",
            "category": "business_automation"
          },
          "url": "https://crm.example.com/leads/lead-uuid",
          "oldStatus": "NEW",
          "newStatus": "QUALIFIED"
        },
        "status": "PENDING",
        "idempotencyKey": "lead.status_changed:lead-uuid:uuid",
        "externalEventId": null,
        "attempts": 0,
        "lastError": null,
        "nextRetryAt": null,
        "lockedAt": null,
        "createdAt": "2026-11-19T12:00:00.000Z",
        "updatedAt": "2026-11-19T12:00:00.000Z"
      }
    ],
    "pagination": { "page": 1, "limit": 20, "total": 1, "totalPages": 1 }
  },
  "error": null
}
```

`lockToken` не возвращается. Запрос также запускает lazy dispatcher (max 10).

### 8.2. `GET /api/automation/status`

ADMIN/MANAGER.

```json
{
  "success": true,
  "data": {
    "n8n": {
      "enabled": true,
      "configured": true,
      "callbackConfigured": true,
      "integrationStatus": "ACTIVE",
      "lastCheckedAt": "2026-11-19T12:00:00.000Z"
    },
    "telegram": {
      "configured": true,
      "integrationStatus": "ACTIVE",
      "lastCheckedAt": "2026-11-19T12:00:00.000Z"
    },
    "counts": {
      "PENDING": 0,
      "SENT": 0,
      "DELIVERED": 1,
      "RETRYING": 0,
      "FAILED": 0
    },
    "total": 1,
    "lastEventAt": "2026-11-19T12:00:00.000Z",
    "staleClaims": [
      {
        "idempotencyKey": "lead.created:uuid",
        "claimedAt": "2026-11-19T11:40:00.000Z",
        "externalEventId": null,
        "lastError": "timeout"
      }
    ],
    "policy": {
      "maxBatch": 10,
      "leaseMinutes": 5,
      "staleClaimMinutes": 15,
      "maxAutomaticAttempts": 4,
      "maxAgeHours": 24
    }
  },
  "error": null
}
```

`n8n.enabled` — значение `ENABLE_N8N_INTEGRATION`. Четыре состояния:
`enabled=false` — интеграция выключена; `enabled=true` + `configured=false` —
неполная конфигурация (нет URL/secret); `configured=true` +
`callbackConfigured=true` — активна; `configured=true` +
`callbackConfigured=false` — активна, но callback-секрет не настроен или
совпадает с webhook secret.

`staleClaims` — строки `n8n_processed` в `CLAIMED` старше 15 минут. Они требуют
ручной сверки; автоматическая переотправка отключена.

### 8.3. `POST /api/automation/events/:id/retry`

ADMIN/MANAGER. Требуется `Origin`. Тело не требуется.

Условия:

- событие принадлежит Workspace пользователя;
- статус `FAILED`;
- возраст < 24 часов.

Действие:

- тот же `AutomationEvent` и тот же `idempotencyKey`;
- `attempts=0`, `status=RETRYING`, `nextRetryAt=now`;
- создаётся `ActivityLog(automation.retry_requested)`;
- dispatcher пытается отправить событие сразу.

Ответ:

```json
{
  "success": true,
  "data": {
    "event": { "id": "uuid", "status": "RETRYING" },
    "dispatched": true
  },
  "error": null
}
```

Ошибки: `404 NOT_FOUND`, `409 CONFLICT` (не FAILED, истекли 24 часа,
конкурентное изменение), `403 FORBIDDEN`.

## 9. Webhook n8n

### 9.1. `POST /api/webhooks/n8n`

Аутентификация: HMAC, без cookie. Лимит body 64 KB, rate limit 1000/мин/IP.

Заголовки:

```
X-N8N-Signature: <lowercase hex HMAC-SHA256>
X-N8N-Timestamp: <unix seconds>
Content-Type: application/json
```

Подпись:

```text
HMAC-SHA256(N8N_CALLBACK_SECRET, timestamp + "." + rawBody)
```

Проверки:

1. `N8N_CALLBACK_SECRET` настроен и отличается от `N8N_WEBHOOK_SECRET`.
2. Timestamp в пределах ±5 минут (прошлое и будущее).
3. HMAC по исходным байтам raw body, constant-time.
4. Zod-валидация payload.
5. Поиск события по `idempotencyKey` с `FOR UPDATE`.
6. Workspace берётся только из сохранённого события.

Payload:

```json
{
  "idempotencyKey": "lead.status_changed:<leadId>:<uuid>",
  "status": "delivered",
  "externalEventId": "n8n-execution-id",
  "error": null
}
```

`idempotencyKey` — ключ исходного события (`lead.created`, `lead.updated` или
`lead.status_changed`). `status`: `delivered` | `failed` (регистр нормализуется).
Дополнительные поля, включая `workspaceId`, игнорируются.

Переходы:

- `PENDING`/`SENT`/`RETRYING` → `DELIVERED` или `FAILED`;
- `FAILED` → `DELIVERED` (ручной retry);
- `DELIVERED` → `FAILED` запрещён (no downgrade);
- повтор с тем же целевым статусом → `duplicate=true` без изменений.

Ответ:

```json
{
  "success": true,
  "data": {
    "received": true,
    "eventId": "uuid",
    "status": "DELIVERED",
    "duplicate": false
  },
  "error": null
}
```

Ошибки:

| HTTP | code                | Причина                             |
| ---: | ------------------- | ----------------------------------- |
|  400 | `VALIDATION_ERROR`  | не JSON / невалидный payload        |
|  401 | `INVALID_SIGNATURE` | нет заголовков или неверная подпись |
|  401 | `STALE_TIMESTAMP`   | timestamp вне ±5 минут              |
|  404 | `NOT_FOUND`         | событие с таким ключом не найдено   |
|  413 | `PAYLOAD_TOO_LARGE` | тело > 64 KB                        |
|  429 | `RATE_LIMITED`      | > 1000 запросов/мин/IP              |
|  503 | `INTERNAL_ERROR`    | callback secret не настроен         |

`POST /api/webhooks/lead-created` не существует.

## 10. Заказы

Заказы реализованы в рамках Commercial Core Phase 4: список, карточка, создание
из принятой редакции КП и ограниченное управление статусом/сроком. Платежи,
возвраты и финансовая аналитика по-прежнему **не реализованы**.

### 10.1. Endpoints

| Метод | Path              | Роли          | Описание                                  |
| ----- | ----------------- | ------------- | ----------------------------------------- |
| GET   | `/api/orders`     | ADMIN/MANAGER | Список заказов с фильтрами                |
| POST  | `/api/orders`     | ADMIN/MANAGER | Создание заказа из принятой редакции КП   |
| GET   | `/api/orders/:id` | ADMIN/MANAGER | Карточка заказа, позиции, история         |
| PATCH | `/api/orders/:id` | ADMIN/MANAGER | Только `status` и/или `dueDate`           |

`OPERATOR` не имеет доступа к Order API: `403 FORBIDDEN` возвращается до любого
запроса к БД, включая список и карточку. UI `/orders` и `/orders/:id` также
показывает состояние «Недостаточно прав», сервер остаётся источником истины.

### 10.2. Создание из принятого КП

`POST /api/orders` принимает строго два поля; любые другие ключи (позиции, суммы,
клиент, валюты) отклоняются `400 VALIDATION_ERROR`. Ручное создание заказа
невозможно.

```json
{
  "proposalId": "uuid",
  "revisionId": "uuid"
}
```

`revisionId` необязателен: без него сервер берёт текущую редакцию предложения.
Правила:

- предложение и редакция должны принадлежать текущему Workspace;
- целевая редакция обязана иметь `status=ACCEPTED` и `ProposalAcceptance` в том же
  Workspace;
- `revisionId` может указывать на любую принятую редакцию этого предложения, а не
  только на текущую;
- один accepted revision → максимум один Order: повторный запрос, гонка или
  нарушение уникального `acceptedRevisionId` возвращают `409 CONFLICT`;
- `clientSnapshot`, `title`, `description`, `paymentTerms`, `notes`, `currency`,
  скидки, налоги, итоги и все поля `ProposalItem` копируются в Order/OrderItem без
  пересчёта и без float;
- новый заказ получает `status=NEW`, `paymentStatus=UNPAID`, нулевые
  `paidAmount/refundedAmount/netPaidAmount` и `outstandingAmount=totalAmount`;
- `dueDate` при создании не задаётся;
- номер генерируется в формате `ЗК-<год>-NNNN` внутри Workspace; строка Workspace
  блокируется в транзакции после Proposal/ProposalRevision, поэтому конкурентные
  создания не получают одинаковый номер;
- Order, OrderItem и ActivityLog (`order.created_from_proposal`) создаются в одной
  PostgreSQL-транзакции.

Ответ `201` — безопасная сводка созданного заказа (`id`, `number`, `status`,
`paymentStatus`, `currency`, `totalAmount`, `outstandingAmount`).

### 10.3. Список и карточка

Query `GET /api/orders`: `page`, `limit`, `search` (номер и название), `status`,
`paymentStatus`, `companyId`, `contactId`, `sort` (`createdAt`, `updatedAt`,
`number`, `title`, `status`, `totalAmount`, `dueDate`).

Ответ списка содержит клиента, номер, статус, `currency`, `totalAmount`,
`paidAmount`, `outstandingAmount` и `dueDate`. Карточка дополнительно возвращает
позиции, снимок клиента, исходное предложение/редакцию/принятие, финансовую сводку
и ActivityLog.

Связанные `proposal`, `revision`, `company` и `contact` читаются отдельными
Workspace-scoped запросами. Если историческая связь указывает в другой Workspace,
соответствующее поле и `companyId`/`contactId` равны `null`; чужие скалярные ID не
раскрываются. Идентификаторы внутри `clientSnapshot` в ответ не попадают — снимок
отдаётся как документ без `id`.

### 10.4. Статус и срок

`PATCH /api/orders/:id` принимает только:

```json
{
  "status": "IN_PROGRESS",
  "dueDate": "2026-12-15"
}
```

- переходы только вперёд: `NEW → IN_PROGRESS | CANCELLED`,
  `IN_PROGRESS → COMPLETED | CANCELLED`; `COMPLETED` и `CANCELLED` терминальны;
- повтор текущего статуса, переход назад, из терминального статуса или
  недопустимый переход — `409 CONFLICT`;
- `COMPLETED` проставляет `completedAt`; `CANCELLED` сохраняет уже заполненный
  `completedAt` без изменений;
- `dueDate` — необязательный срок исполнения; `null` очищает срок; изменение срока
  не требует смены статуса и разрешено в любом статусе;
- коммерческий снимок, позиции и финансовые поля через PATCH не изменяются;
- каждое фактическое изменение статуса/срока пишется в ActivityLog
  (`order.status_changed`, `order.due_date_changed`) в той же транзакции;
- строка заказа блокируется `FOR UPDATE` перед проверкой перехода.

### 10.5. Платежи, возвраты и финансы

Реализованы `Payment`, `Refund`, `FinancialLedgerEvent` и 6 финансовых роутов.
Все суммы — точные `Decimal`, в JSON отдаются строками с двумя знаками
(`"37800.00"`). Принимаемый `amount` — строка в десятичной форме; число в JSON
тоже допускается и нормализуется через `toMoneyDecimal`, но в сервис всегда
попадает `Prisma.Decimal`, поэтому float-округлений в реестре нет.

| Метод | Path | Роли | Описание |
| ----- | ---- | ---- | -------- |
| GET | `/api/orders/:id/payments` | ADMIN/MANAGER | Реестр платежей заказа (+`refundedAmount`, `refunds`) |
| POST | `/api/orders/:id/payments` | ADMIN/MANAGER | Запись платежа, `201` |
| POST | `/api/payments/:id/refunds` | ADMIN/MANAGER | Возврат по платежу, `201` |
| GET | `/api/orders/:id/finance` | ADMIN/MANAGER | Финансовая сводка заказа: агрегаты, платежи, возвраты, реестр |
| GET | `/api/finance/summary` | ADMIN/MANAGER | Сводка по Workspace за период |

Тело `POST /api/orders/:id/payments`:

```json
{
  "amount": "37800.00",
  "paidAt": "2026-11-24T09:00:00.000Z",
  "method": "BANK_TRANSFER",
  "currency": "RUB",
  "comment": "Оплата по ЗК-2026-0001",
  "idempotencyKey": "optional-unique-key"
}
```

- `amount` обязателен, строго больше нуля, не более двух знаков после запятой и
  не больше `99999999999.99`; иначе `400 VALIDATION_ERROR`.
- `paidAt` обязателен: ISO-строка (принимается и `Date` при повторной валидации
  внутри сервиса). Будущее время сверх допуска 5 минут — `400 VALIDATION_ERROR`.
- `method` — `BANK_TRANSFER`, `CARD`, `CASH`, `OTHER`.
- `currency` необязателен; несовпадение с валютой заказа — `409 CONFLICT`.
- Неизвестные поля отклоняются (`.strict()`) — `400 VALIDATION_ERROR`.
- `idempotencyKey` уникален в пределах Workspace: повтор возвращает тот же платёж
  без двойного начисления.

Тело `POST /api/payments/:id/refunds`: `amount` (те же ограничения), `reason`
(3–500 символов), `refundedAt` (ISO, не в будущем), необязательные `comment` и
`idempotencyKey`. Возврат сверх остатка платежа или заказа — `409 CONFLICT`.

Типовые коды: `400 VALIDATION_ERROR` (форма/схема), `403 FORBIDDEN` (OPERATOR и
любая роль вне ADMIN/MANAGER), `404 NOT_FOUND` (заказ/платёж чужого или
несуществующего Workspace — без раскрытия существования), `409 CONFLICT`
(переплата, превышение возврата, несовпадение валюты, повторный переход статуса).

Чтение и запись сериализуются блокировкой строки заказа `FOR UPDATE`, поэтому
конкурентные платежи не проходят проверку переплаты дважды. Каждое изменение
пишет `FinancialLedgerEvent` в той же транзакции.

Карточки Company/Contact/Proposal показывают связанные `orders` как read-only
relation только ADMIN/MANAGER. Для OPERATOR связанные заказы, счётчики и суммы
не запрашиваются и не возвращаются. Order API и финансовые роуты ограничены
100 (orders/payments/refunds) и 60 (finance) запросами в минуту на пользователя;
при превышении — `429 RATE_LIMITED` с заголовком `Retry-After`.

## 11. Коды ошибок

`VALIDATION_ERROR` (400), `UNAUTHORIZED` (401), `FORBIDDEN` (403),
`NOT_FOUND` (404), `CONFLICT` (409), `ENTITY_IN_USE` (409),
`DUPLICATE_CONTACT` (409), `PAYLOAD_TOO_LARGE` (413), `RATE_LIMITED` (429),
`AI_NOT_CONFIGURED` (503), `AI_PROVIDER_ERROR` (502), `AI_TIMEOUT` (504),
`AI_INVALID_RESPONSE` (502), `INVALID_SIGNATURE` (401),
`STALE_TIMESTAMP` (401), `INTERNAL_ERROR` (500/503).

## 12. Примеры

### 12.1. Создание заявки

```bash
curl -X POST http://localhost:3000/api/leads \
  -H "Content-Type: application/json" \
  -H "Origin: http://localhost:3000" \
  -H "Cookie: authjs.session-token=<session>" \
  -d '{
    "title": "Нужна автоматизация",
    "message": "Просим настроить обработку заявок",
    "priority": "HIGH",
    "category": "business_automation"
  }'
```

### 12.2. Ручной callback

```bash
pnpm test:webhook -- \
  --idempotency-key "lead.created:<leadId>" \
  --status delivered
```

Скрипт читает `APP_BASE_URL` и `N8N_CALLBACK_SECRET`, подписывает тело и не
печатает секрет.

### 12.3. Журнал автоматизации

```bash
curl "http://localhost:3000/api/automation/events?status=FAILED&page=1&limit=20" \
  -H "Cookie: authjs.session-token=<session>"
```
