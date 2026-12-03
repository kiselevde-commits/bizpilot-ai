# BizPilot AI — DEEP AUDIT: Automation Retry / Ownership Contract / Section 5.own

**Дата:** 2026-12-02
**Режим:** STRICT READ-ONLY (изменён только этот отчёт)
**Target:** `tests/integration/http-role-matrix.integration.test.ts`, секции `5.retry` / `5.own`
**HEAD на момент аудита:** `2311b8db16f4ea3c08edf61957ee95b6b0af93a4` (master)

---

## 1. Executive Summary

Спорная проверка — `expect(["RETRYING", "PENDING", "FAILED", "SENT"]).toContain(own?.status)`
(`http-role-matrix.integration.test.ts:1361`) — **не является доказательством того, что ручной retry
сработал**. Она допускает статус, который был у события *до* вызова (`FAILED`), то есть проходит и в
случае, когда операция фактически ничего не изменила.

При этом сама реализация retry корректна и соответствует задокументированному контракту:

* роль проверяется в сервисе (`services/automation.service.ts:633`, `AUTOMATION_ROLES = ADMIN|MANAGER`,
  `lib/auth/roles.ts:4,18-20`);
* выборка события всегда ограничена `workspaceId` сессии (`automation.service.ts:636-639`), обновление —
  тоже (`:654-659`), поэтому кросс-workspace доступ через retry невозможен (IDOR/BOLA не обнаружен);
* retry разрешён только из `FAILED` (`:645-647`) и только до 24 часов (`:649-651`);
* переход выполняется в транзакции с условным `updateMany ... WHERE status = 'FAILED'`
  (`:653-672`), поэтому конкурентный второй retry получает `409 CONFLICT`, а не дублирует операцию;
* побочные эффекты контракта: `attempts=0`, `nextRetryAt=now`, `lastError=null`, сброс lease,
  `ActivityLog(automation.retry_requested)` (`:660-684`).

В стандартной конфигурации интеграционных тестов (`N8N_WEBHOOK_URL`, `N8N_WEBHOOK_SECRET` не заданы —
проверено по ключам `.env`, `.env.local`, `.env.test`) статус после retry **детерминированно равен
`RETRYING`**: маршрут вызывает `dispatchPendingEvents`, dispatcher не находит конфигурацию n8n и
сохраняет статус без изменения, лишь откладывая `nextRetryAt` на 60 секунд
(`app/api/automation/events/[id]/retry/route.ts:38-47` → `automation.service.ts:458-467`).

Следовательно `FAILED` в списке допустимых значений — либо избыточная защита на случай настроенного
n8n, либо просто ослабление проверки. В текущем окружении он **не может возникнуть легально**, а тест
при этом не проверяет ни сброс `attempts`, ни `ActivityLog`, ни неизменность `idempotencyKey`, ни тело
ответа. Итог: реализация корректна, тест — слабый (вариант **B**), дефектов реализации не найдено.

---

## 2. Verdict

**WEAK TEST — IMPROVEMENT RECOMMENDED.**

* `CONFIRMED DEFECT` в production-коде не подтверждён.
* `BLOCKED` не применим: контракт установлен по коду и документации.
* Пункт «`FAILED` допустим по контракту» верен для системы в целом, но не для данной точки выполнения
  в данной тестовой среде. Именно это делает assertion неотличимым от проверки «статус — любое
  значение, кроме DELIVERED».

---

## 3. Scope

Исследованные файлы (полный список — §16):

| Слой | Файлы |
|---|---|
| Тест | `tests/integration/http-role-matrix.integration.test.ts` |
| HTTP | `app/api/automation/events/[id]/retry/route.ts`, `app/api/automation/events/route.ts`, `app/api/automation/status/route.ts` |
| Application | `services/automation.service.ts`, `services/lead.service.ts` |
| Policy | `lib/integrations/retry.ts`, `lib/integrations/n8n.ts`, `lib/auth/roles.ts`, `lib/constants.ts` |
| Ошибки/security | `lib/api/handle-error.ts`, `lib/api/origin.ts`, `lib/api/server-handler.ts`, `lib/auth/session.ts` |
| Data | `prisma/schema.prisma` (модель `AutomationEvent`, enum `AutomationEventStatus`) |
| Инфраструктура тестов | `tests/helpers/test-fixtures.ts`, `tests/helpers/test-database-guard.ts`, `tests/integration/helpers/enforce-test-database.ts`, `lib/test/runner-contract.ts`, `scripts/run-integration-isolated.mjs`, `vitest.config.ts`, `package.json` |
| Документация | `docs/API.md`, `docs/ARCHITECTURE.md`, `docs/N8N.md`, `docs/PRIORITY_4_6_FINAL_ACCEPTANCE.md` |
| UI-контракт | `app/(dashboard)/settings/page.tsx`, `components/automation/retry-button.tsx` |

Границы: n8n-workflow (внешняя система) и фактическая дедупликация на стороне n8n не проверялись —
это внешняя система, её поведение в репозитории не описано исполняемым кодом.

---

## 4. Test Scenario

### 4.1. Где начинаются секции

| Секция | Строки | Содержание |
|---|---|---|
| `5.retry` | `1324-1347` | чужое (`workspace B`) событие нельзя повторить; состояние B не меняется |
| `5.own` | `1349-1367` | своё (`workspace A`) событие повторяется MANAGER'ом; чужое остаётся `FAILED` |

Обе секции — в `describe("HTTP role matrix — automation retry isolation")` (`:1323`). Связь: один и тот
же фикстурный набор A/B, один и тот же helper `callRetryRoute` (`:175-184`), один и тот же endpoint.

### 4.2. Создание пользователей и automation-объектов

* Workspace A и B создаются в `createWorkspaceFixture` (`:449-699`); для каждого — ADMIN, MANAGER,
  OPERATOR (`:461-484`).
* `AutomationEvent` создаётся по одному на workspace (`:667-680`):

```ts
const automationEvent = await prisma.automationEvent.create({
  data: {
    workspaceId: workspace.id,
    eventType: "lead.created",
    entityId: lead.id,
    payload: { leadId: lead.id, title: isB ? secrets.projectB : `${prefix} event A` },
    status: "FAILED",
    idempotencyKey: `hrm-${tag}-${suffix}`,
    lastError: "test failure",
  },
});
```

`attempts` не задан → берётся default `0` (`prisma/schema.prisma:393`). Это важно: сброс `attempts` в 0
в таком фикстуре ненаблюдаем.

### 4.3. Что означает `own`

`own` — не «владелец-пользователь» и не «результат автоматизации», а **строка `AutomationEvent`
workspace A**, перечитанная из БД после вызова endpoint'а (`:1358-1360`). Смысл: «собственное событие
текущего workspace против чужого». Проверка идёт по `fxA.automationEventId`, поэтому подмена объекта
исключена — но и принадлежность результата пользователю отдельно не проверяется (§9).

### 4.4. Запрос

`callRetryRoute` (`:175-184`) вызывает **экспортированный Route Handler** напрямую, а не по сети:

* метод `POST`, URL `/api/automation/events/{id}/retry`;
* заголовки: `content-type: application/json`, `origin: http://localhost:3000` (`:145-159`);
* тело: отсутствует (`body === undefined`);
* контекст: `{ params: Promise.resolve({ id }) }` — ровно та форма, которую передаёт App Router;
* сессия: `requireUser` замокан через `asUser` (`:366-379`), `requireRole` восстанавливает реальную
  семантику (бросает `AppError("FORBIDDEN")`).

Проверяется: `response.status` (`:1356`) и затем статус строки в БД (`:1358-1366`). Тело ответа **не
читается**.

### 4.5. Схема сценария

```
Test Setup                Fx A/B: workspace, users(ADMIN|MANAGER|OPERATOR), AutomationEvent(status=FAILED, attempts=0)
   │                      tests/integration/http-role-matrix.integration.test.ts:449-699, 667-680
   ▼
Initial Entity            fxB.event = FAILED (чужое); fxA.event = FAILED (своё)
   │                      :667-680
   ▼
Retry Request             POST /api/automation/events/{fxA.id}/retry, MANAGER A
   │                      callRetryRoute :175-184 ; asUser :1350
   ▼
HTTP Layer                requireUser → assertSameOrigin → enforceRateLimit(30/60s)
   │                      app/api/automation/events/[id]/retry/route.ts:22,25,26-32
   ▼
Application               retryAutomationEvent:
   │                      requireAutomationRole → scoped findFirst → status===FAILED → <24h
   │                      → $transaction{ updateMany WHERE status=FAILED; activityLog }
   │                      → re-read event
   │                      services/automation.service.ts:628-697
   ▼
Dispatch (side effect)    dispatchPendingEvents({eventId, limit:1})
   │                      route:38-47 ; service:563-617 ; claim:317-355 ; process:458-467
   ▼
Persisted State           A: status=RETRYING, attempts=0, nextRetryAt=now+60s,
   │                      lastError="n8n не настроен: ...", lockedAt/lockToken=null
   │                      B: FAILED, без изменений
   ▼
API Response              200, { success: true, data: { event, dispatched }, error: null }
   │                      route:49-51
   ▼
Assertion                 200 ; status ∈ {RETRYING,PENDING,FAILED,SENT} ; B.status==="FAILED"
                          :1356, :1361, :1366
```

---

## 5. End-to-End Call Graph

```
callRetryRoute(eventId)                                  test:175-184
  └─ automationRetry(request, {params})                  route:20
       ├─ requireUser()                                  route:22   (в тесте замокан)
       ├─ await context.params                           route:23
       ├─ assertSameOrigin(request, APP_BASE_URL|origin) route:25 → lib/api/origin.ts:40-...
       ├─ enforceRateLimit("automation-retry", ip, user) route:26-32 → lib/api/server-handler.ts:41-61
       ├─ retryAutomationEvent(user, id)                 route:34 → service:628
       │    ├─ requireAutomationRole(user)               service:633 → roles.ts:4,18-20
       │    ├─ parseEventId(id)                          service:635 → validation/automation.ts:6 (uuid)
       │    ├─ prisma.automationEvent.findFirst({id, workspaceId}) service:636-639
       │    ├─ if (!event) NOT_FOUND                     service:641-643
       │    ├─ if (status !== "FAILED") CONFLICT         service:645-647
       │    ├─ if (isEventExpired(createdAt, now)) CONFLICT service:649-651
       │    ├─ prisma.$transaction:
       │    │    ├─ updateMany({id, workspaceId, status:"FAILED"}, {RETRYING, attempts:0, ...}) :654-668
       │    │    ├─ if count===0 → CONFLICT              :670-672
       │    │    └─ activityLog.create(automation.retry_requested, actorId=user.id) :674-684
       │    └─ findFirst({id, workspaceId}) → EVENT_SELECT :687-696
       ├─ dispatchPendingEvents({eventId, limit:1})       route:38-47 → service:563
       │    ├─ claimEvents(FOR UPDATE SKIP LOCKED)         service:317-355
       │    └─ processClaimedEvent                         service:447
       │         └─ !config || !client → finishEvent(status=event.status, nextRetryAt=+60s) :458-467
       ├─ getAutomationEvent(user, id)                    route:49 → service:203-220
       └─ jsonSuccess({event, dispatched})                route:51
```

Ошибки: `handleApiError` (`lib/api/handle-error.ts:15-19`) отдаёт `error.status` из `AppError`;
`FORBIDDEN` → 403, `NOT_FOUND` → 404, `CONFLICT` → 409 (`lib/errors.ts`, используется в `5.retry/5.own`).
Коды `STATUS_BY_CODE` в тесте покрывают только `FORBIDDEN`/`NOT_FOUND` (`:202-212`), поэтому `5.own`
проверяет 200 напрямую, а не через `expectDenied`.

---

## 6. Business Contract

Источники: `docs/API.md:536-567`, `docs/ARCHITECTURE.md:808,854`, `docs/N8N.md:180-182`,
`docs/PRIORITY_4_6_FINAL_ACCEPTANCE.md:137,144,149`, код `automation.service.ts:628-697`.

| Условие | Значение | Доказательство |
|---|---|---|
| Роли | ADMIN, MANAGER | `roles.ts:4` `AUTOMATION_ROLES`, проверка `service:633` |
| Workspace | событие обязано принадлежать workspace сессии | `service:636-639` (`where: {id, workspaceId: user.workspaceId}`) |
| Исходный статус | только `FAILED` | `service:645-647`; иначе `CONFLICT` 409 |
| Возраст | `< 24h` от `createdAt` | `service:649-651`, `retry.ts:53-55` (`MAX_EVENT_AGE_MS`) |
| Идентичность | тот же `AutomationEvent` и тот же `idempotencyKey` | update только полей статуса/попыток, `idempotencyKey` не меняется (`:660-667`); `idempotencyKey @unique` (`schema:391`) |
| Сброс попыток | `attempts=0`, `nextRetryAt=now`, `lastError=null`, `lockedAt/lockToken=null` | `service:660-667` |
| Аудит | `ActivityLog(action="automation.retry_requested", entityType="automation", entityId=event.id, actorId=user.id, workspaceId=user.workspaceId)` | `service:674-684` |
| Немедленная доставка | dispatcher пытается отправить событие сразу; при отсутствии n8n событие остаётся `RETRYING` | `route:38-47`, `service:458-467`, `docs/ARCHITECTURE.md:989` |
| Ответ | 200 `{success:true, data:{event, dispatched}, error:null}`; `event.status` = фактическое состояние после dispatch | `route:49-51`, `docs/API.md:553-564` |
| Ошибки | 404 (чужое/нет), 403 (роль/Origin), 409 (не FAILED, >24h, конкурентное изменение), 429 (rate limit) | `service:641-672`, `handle-error.ts`, `server-handler.ts:41-61` |
| UI | кнопка retry отображается только для `FAILED` и `<24h` | `app/(dashboard)/settings/page.tsx:564-571,610-616` |

Контракт **не** обещает, что после ручного retry статус будет именно `RETRYING`: при настроенном n8n
немедленный dispatch может привести к `SENT` (2xx) или `FAILED` (терминальный ответ). Но при
ненастроенном n8n статус остаётся `RETRYING` — это и есть текущая тестовая среда.

---

## 7. State Machine

### 7.1. Статусы

Единственный источник истины — Prisma enum (`prisma/schema.prisma:87-93`) и производная константа
(`lib/constants.ts:38-44`): `PENDING`, `SENT`, `DELIVERED`, `FAILED`, `RETRYING`.
Отдельных сущностей attempt/job/execution нет: попытки хранятся счётчиком `attempts` в той же строке
(`schema:384-406`). Таблица `n8n_processed` — SQL-объект для дедупликации callback'ов, не attempt-таблица.

### 7.2. Кто и когда устанавливает статус

| Статус | Кто устанавливает | Условие | Терминальный | Допустим до retry | Допустим после retry (текущая env) |
|---|---|---|---|---|---|
| `PENDING` | `lead.service.ts:300` при создании outbox; `schema:390` default | создание Lead в одной транзакции с событием | нет | нет | **нет** (retry не выставляет PENDING) |
| `RETRYING` | `recordTransientFailure` `service:437-442`; dispatcher crash `:601`; ручной retry `:660-667` | network/timeout/429/5xx и `attempts<4`, `nextRetryAt` в пределах 24h; либо ручной retry; либо внутренняя ошибка dispatcher | нет | нет | **да, детерминированно** |
| `SENT` | `processClaimedEvent` `service:517-528` | n8n ответил 2xx | нет (ждёт callback) | нет | только при настроенном n8n |
| `DELIVERED` | `handleN8nCallback` `service:750-760` | подписанный callback `delivered` | да | нет | нет |
| `FAILED` | `recordTransientFailure` `service:416-435`; expiry `:470-476`; терминальный HTTP `:548-556`; callback `failed` `:712-760` | исчерпан лимит 4 попыток; возраст ≥24h; постоянный 4xx; callback `failed` | терминальный для автоматики, обратимый ручным retry | **да — единственный допустимый** | в текущей env недостижим |

### 7.3. Переходы

| # | Из | Операция | Условие | В | Side effects |
|---|---|---|---|---|---|
| 1 | `PENDING`/`RETRYING` | `claimEvents` (`:317-355`) | `nextRetryAt` наступил, lease свободен | без смены статуса | `lockedAt`, `lockToken` |
| 2 | `PENDING`/`RETRYING` | `processClaimedEvent` (`:517-528`) | HTTP 2xx | `SENT` | `attempts`, `externalEventId`, `Integration.status=ACTIVE` |
| 3 | `PENDING`/`RETRYING` | `recordTransientFailure` (`:403-445`) | network/timeout/429/5xx, `attempts<4`, `nextRetryAt<createdAt+24h` | `RETRYING` | `attempts`, `lastError`, `nextRetryAt` |
| 4 | `PENDING`/`RETRYING` | `recordTransientFailure` (`:415-435`) | `attempts>=4` или `wouldExceedMaxAge` | `FAILED` | `lastError`, `nextRetryAt=null` |
| 5 | `PENDING`/`RETRYING` | `processClaimedEvent` (`:469-477`) | `createdAt` старше 24h | `FAILED` | `nextRetryAt=null` |
| 6 | `PENDING`/`RETRYING` | `processClaimedEvent` (`:548-556`) | постоянный 4xx/3xx | `FAILED` | `lastError`, `Integration.status=ERROR` |
| 7 | `PENDING`/`RETRYING` | `processClaimedEvent` (`:458-467`) | n8n не настроен | без смены | `nextRetryAt=+60s`, `Integration=NOT_CONFIGURED` |
| 8 | `PENDING`/`RETRYING` | `dispatchPendingEvents` catch (`:593-613`) | исключение в обработке | `PENDING`→`PENDING`, `RETRYING`→`RETRYING` | `lastError`, `nextRetryAt=+60s` |
| 9 | `SENT`/`PENDING`/`RETRYING` | `handleN8nCallback` (`:711-760`) | callback `delivered` | `DELIVERED` | `externalEventId`, integrations `ACTIVE`, `ActivityLog` |
| 10 | `SENT`/`PENDING`/`RETRYING` | `handleN8nCallback` (`:711-760`) | callback `failed` | `FAILED` | `lastError`, integrations `ERROR`; `DELIVERED` не понижается (`:744`) |
| 11 | `FAILED` | **`retryAutomationEvent`** (`:653-685`) | роль ADMIN/MANAGER, workspace совпал, `status=FAILED`, `<24h`, условный `updateMany` успешен | `RETRYING` | `attempts=0`, `nextRetryAt=now`, `lastError=null`, lease сброшен, `ActivityLog` |
| 12 | `FAILED` | `retryAutomationEvent` guard | `status!==FAILED` (`:645`), `>=24h` (`:649`), конкурентное изменение (`:670`) | без смены | `AppError CONFLICT` → 409 |

### 7.4. Диаграмма

```
            создание Lead
                 │
                 ▼
             PENDING ──────────────┐
                 │ claim            │ 24h / attempts=4 / terminal 4xx
                 ▼                  ▼
   ┌──────── RETRYING ◄─────── FAILED ──── ручной retry (<24h) ──► RETRYING
   │             │                  ▲                                  │
   │  2xx        │ 5xx/429/timeout  │ callback failed                  │ 2xx
   ▼             ▼                  │                                  ▼
  SENT ◄─────────┘            (callback)                            SENT
   │                                                                  │
   │ callback delivered                                               │ callback delivered
   ▼                                                                  ▼
 DELIVERED (terminal)                                          DELIVERED (terminal)
```

---

## 8. Ownership Analysis

### 8.1. Как определяется владелец

Владелец — не пользователь, а **Workspace**. У `AutomationEvent` нет `ownerId`/`createdById`: связь
только `workspaceId` (`schema:386,401`). Пользователь получает доступ к событиям своего workspace.

### 8.2. Три уровня проверки

| Уровень | Код | Результат для чужого события |
|---|---|---|
| Роль | `service:633` → `roles.ts:4,18-20` | OPERATOR → `FORBIDDEN` 403 **до** любого чтения БД (важно: 403 не раскрывает существование строки) |
| Workspace-scoped read | `service:636-639` | ADMIN/MANAGER → `NOT_FOUND` 404 (тот же ответ, что для несуществующего id) |
| Workspace-scoped write | `service:654-659` (`where {id, workspaceId, status:"FAILED"}`) | даже при гонке запись не выйдет за workspace |

Порядок «роль → затем scoped-чтение» подтверждён тестом `5.retry` (`:1330-1339`): OPERATOR получает
`FORBIDDEN`, ADMIN/MANAGER — `NOT_FOUND`. Это соответствует `docs/PRIORITY_4_6_FINAL_ACCEPTANCE.md:137`
(«GET/retry → 403 / 404»).

### 8.3. IDOR/BOLA

* Подмена `id` в пути: чужая строка не находится (`service:636-639`), запись не выполняется.
* Подмена `workspaceId`: клиент его не передаёт вовсе — endpoint не принимает body (`route:20-56`),
  `workspaceId` берётся из сессии (`user.workspaceId`).
* Подмена роли: `requireAutomationRole` читает роль из `SessionUser`, полученного сервером
  (`lib/auth/session.ts:52-60`).
* Побочный `ActivityLog` создаётся с `workspaceId: user.workspaceId` (`service:676`), то есть не может
  «приписать» чужому тенанту запись.
* Dispatch после retry вызывается **без** `workspaceId` (`route:39`), только с `eventId`. Это не
  уязвимость: `id` — UUID, уже провалидированный и проверенный на принадлежность; фильтр по `id`
  глобально уникален (`schema:385`, `@id`). Но это ослабление defense-in-depth: scoped-вариант
  существует (`service:112-120,326-328,575`) и в теории был бы строже. Отмечено как LOW.

**Вывод: ownership-контракт реализован корректно, признаков IDOR/BOLA не найдено.**

---

## 9. Assertion Analysis

### 9.1. Что именно проверяется

```ts
asUser(fxA.users.MANAGER);                        // :1350
const response = await callRetryRoute(fxA.automationEventId);  // :1353
expect([200]).toContain(response.status);         // :1356
const own = await prisma.automationEvent.findUnique({ where: { id: fxA.automationEventId } }); // :1358
expect(["RETRYING","PENDING","FAILED","SENT"]).toContain(own?.status);  // :1361
const foreign = await prisma.automationEvent.findUnique({ where: { id: fxB.automationEventId } }); // :1363
expect(foreign?.status).toBe("FAILED");           // :1366
```

### 9.2. Ответы на вопросы задания

1. **Что должен доказывать assertion?** По названию теста — «flips to RETRYING» (`:1349`), то есть факт
   перехода `FAILED → RETRYING` после принятого запроса.
2. **Какой контракт тестирует `5.own`?** «Свой`FAILED`-event MANAGER'а принимается (200) и меняет
   состояние; чужой остаётся `FAILED`». Ownership-часть здесь вторична — её основную нагрузку несёт
   `5.retry`.
3. **Почему выбраны эти четыре значения?** Из кода не выводится. Список не совпадает ни с enum, ни с
   достижимыми состояниями: это «любое состояние после dispatch, кроме `DELIVERED`».
4. **Откуда список?** Явно заданная литеральная константа в тесте; генерации из
   `AUTOMATION_EVENT_STATUSES` (`lib/constants.ts:38-44`) нет. Git-истории у файла нет (§12), поэтому
   происхождение восстановить нельзя.
5. **Совпадает ли с enum?** Нет. Enum содержит 5 значений, включая `DELIVERED`; список содержит 4 и
   `DELIVERED` исключает.
6. **Совпадает ли с допустимыми переходами?** Нет. `PENDING` после retry недостижим: retry пишет
   `RETRYING` (`service:661`), dispatcher сохраняет `event.status` (`service:459-463`). `FAILED`
   достижим только при настроенном n8n и терминальном ответе (`service:548-556`).
7. **Может ли `FAILED` возникнуть здесь без нарушения контракта?** Да — но только в окружении с
   настроенным n8n. В текущем `.env.test` `N8N_WEBHOOK_URL`/`N8N_WEBHOOK_SECRET` пусты, поэтому
   `getN8nDispatchConfig()` вернёт `null` (`lib/integrations/n8n.ts:74-90`) и ветка «терминальный
   ответ n8n» недостижима.
8. **Может ли объект не пройти retry, а тест пройти?** **Да.** Минимальный регресс: из `data` в
   `service:660-667` убрать `status: "RETRYING"` (оставив `attempts/lastError`). `updateMany` вернёт
   `count=1`, `ActivityLog` создастся, ответ будет 200, строка останется `FAILED` — текущий assertion
   пройдёт.
9. **Проверяется ли фактическое изменение состояния?** Нет, только принадлежность статуса к широкому
   списку, включающему исходное значение.
10. **Проверяется ли создание нового attempt?** Ни новых сущностей, ни счётчика: `attempts` не
    читается, `ActivityLog` не проверяется. Более того, фикстура создаёт `attempts=0`, поэтому даже
    добавление `expect(own?.attempts).toBe(0)` было бы тавтологией.
11. **Проверяется ли принадлежность результата пользователю?** Нет. `findUnique({where:{id}})` без
    `workspaceId`; `ActivityLog.actorId/workspaceId` не проверяются. Принадлежность косвенно следует из
    того, что `id` взят из `fxA`, поэтому это не дефект, но и не доказательство.
12. **Может ли `own` быть старым объектом до retry?** Нет — чтение выполняется после вызова (`:1358`).
13. **Может ли ответ содержать корректный статус, но относиться к другому ресурсу?** Теоретически да:
    тело ответа не проверяется вовсе (`response.status` — единственное, что читается). Но фактическая
    проверка идёт по БД и по `fxA.automationEventId`, поэтому это не влияет на assertion.
14. **Существует ли отдельная проверка успешного результата?** Нет.

### 9.3. Соседние проверки

* `expect([200]).toContain(response.status)` (`:1356`) — сильная в том смысле, что отсекает
  `409 CONFLICT` (например, если retry не увидел `FAILED` или событие «протухло»). Но `200` не
  доказывает бизнес-результат — это прямо оговорено в `docs/API.md:553-564` (статус в теле — истина).
* `expect(foreign?.status).toBe("FAILED")` (`:1366`) — корректно, но избыточно: `5.retry` уже
  проверяет чужое событие полным снапшотом workspace B (`:1332-1339`) и `attempts` (`:1346`).

Итог: соседние проверки **не компенсируют** слабость `:1361`.

### 9.4. Классификация

| Вариант | Вердикт | Обоснование |
|---|---|---|
| A — корректная проверка | ✗ | `FAILED` — исходное состояние; тест проходит при no-op |
| **B — слабая проверка** | **✓ подтверждён** | контракт требует перехода, assertion его не проверяет |
| C — не тот объект | ✗ | `own` читается по `fxA.automationEventId` после вызова |
| D — неполный ownership | частично (LOW) | принадлежность не доказывается явно, но не искажается |
| E — дефект реализации | ✗ | код соответствует контракту |
| F — проблема не подтверждена | ✗ | проблема воспроизводима логически (см. п. 8) |

---

## 10. Related Test Coverage

| Сценарий | Ожидаемый результат | Что реально проверяется | Сила |
|---|---|---|---|
| retry своего `FAILED` | 200, `RETRYING`, `attempts=0`, `ActivityLog`, тот же key | 200 + статус ∈ 4 значений | **слабая** (`5.own:1349-1367`) |
| retry чужого (`ADMIN/MANAGER`) | 404 `NOT_FOUND`, B не изменён | 404 + полный снапшот B + `attempts` | сильная (`5.retry:1330-1346`) |
| retry чужим OPERATOR | 403 `FORBIDDEN`, B не изменён | 403 + снапшот B | сильная (`5.retry:1330-1339`) |
| retry своего OPERATOR | 403 `FORBIDDEN` | только unit: `automation-service.test.ts:464-468` | HTTP: **NOT COVERED** |
| retry без авторизации | 401 `UNAUTHORIZED` | — | **NOT COVERED** (в `http-auth-csrf-ratelimit` retry-POST отсутствует, `:146-175`) |
| retry без `Origin` / чужой `Origin` | 403 `FORBIDDEN` | — | **NOT COVERED** для retry-route |
| rate limit retry (31-й запрос) | 429 + `Retry-After` | — | **NOT COVERED** (покрыт только GET events, `http-auth-csrf-ratelimit:559-563`) |
| retry после `SENT`/`DELIVERED`/`PENDING`/`RETRYING` | 409 `CONFLICT` | только unit (`automation-service.test.ts:484-495`) | HTTP: **NOT COVERED** |
| retry старше 24h | 409 `CONFLICT` | только unit (`:496-505`) | HTTP: **NOT COVERED** |
| повторный retry того же события | 409 `CONFLICT` | — | **NOT COVERED** |
| параллельный retry | один 200, второй 409 | — | **NOT COVERED** |
| retry события без n8n | остаётся `RETRYING`, `Integration=NOT_CONFIGURED` | косвенно в `5.own` | слабая |
| конкурентная запись статуса | lease/`FOR UPDATE SKIP LOCKED` | `automation-dispatch.integration.test.ts:190-234` | средняя (dispatch, не retry) |

`docs/PRIORITY_4_6_FINAL_ACCEPTANCE.md:253` уже фиксировал «M1 частичный ассерт в `5.own`» как
остаточный Medium; данный аудит подтверждает это независимо и уточняет, почему именно проверка слаба.

---

## 11. Concurrency / Reliability

| # | Потенциальная проблема | Точка | Условия | Ущерб | Защита | Статус |
|---|---|---|---|---|---|---|
| C1 | Двойной retry | `service:653-672` | два параллельных POST | второй 409, дублей нет | условный `updateMany` + `count===0` | **защищено** |
| C2 | Retry во время dispatch | `service:636-651` + `317-355` | dispatcher уже захватил событие | событие в `PENDING/RETRYING` → retry 409 | статусный guard | **защищено** |
| C3 | Дублирование отправки в n8n | `service:330-355` | два dispatcher'а | один claim | `FOR UPDATE SKIP LOCKED` + lease | **защищено** (в рамках процесса/БД) |
| C4 | Callback гоняет с dispatch после retry | `service:750-760` vs `357-379` | late callback во время отправки | callback сбрасывает `lockToken`; `finishEvent` не найдёт lease и не перезапишет статус (`:371-376`) | lease token | **корректно, но исход отправки теряется** (лог) |
| C5 | `DELIVERED` понижается до `FAILED` | `service:744-746` | поздний failure-callback | нет | явная защита | **защищено** |
| C6 | Ручной retry «бесконечно» | `service:662` (`attempts: 0`) | повторные ручные retry в пределах 24h | сброс бюджета попыток | документированное поведение | **риск-принятие**, не дефект |
| C7 | Устаревший `externalEventId` после retry | `service:660-667` | событие было `SENT`, затем callback `failed`, затем retry без n8n | в журнале остаётся старый `externalEventId` | не сбрасывается | **потенциальная неточность**, INFO |
| C8 | Retry вызывает реальный n8n в тестах | `route:38-47` | у разработчика задан `N8N_WEBHOOK_URL/SECRET` | сетевой POST из теста, статус может стать `SENT/FAILED` | `.env.test` пуст; раннер не пропускает n8n-переменные (`CHILD_ENV_ALLOWLIST`, `buildChildEnv`) | **условный риск тестовой изоляции**, LOW |
| C9 | Dispatch после retry не ограничен workspace | `route:39` | — | нет (id уникален и уже проверен) | косвенная | **defense-in-depth gap**, LOW |
| C10 | Ошибка dispatcher'а после успешного retry | `route:42-47` | исключение в dispatch | событие остаётся `RETRYING`, `dispatched:false` | try/catch + lazy dispatch | **корректно** |

Гонок, приводящих к изменению чужого workspace или к двойной отправке через retry-endpoint, не
обнаружено. C4/C7 — потенциальные, не подтверждённые дефекты; требуют отдельного runtime-исследования
n8n.

---

## 12. Git History

* `tests/integration/http-role-matrix.integration.test.ts` **не отслеживается git**
  (`git ls-files --error-unmatch` → «did not match any file(s) known to git»). История секций
  `5.retry`/`5.own`, списка статусов и assertion восстановлению не подлежит. Это ограничение
  доказательной базы: нельзя установить, был ли assertion когда-либо строже.
* `app/api/automation/events/[id]/retry/route.ts` — один коммит `8fec27a` (Stage 4 outbox/HMAC),
  затем правка `enforceRateLimit` (незакоммиченная, рабочая копия). Семантика retry не менялась.
* `services/automation.service.ts` — `8fec27a` и `e7e7eac` («scope automation dispatch»: добавлен
  опциональный `workspaceId` в `DispatchOptions`/`claimEvents`, `automation.service.ts:112-120,326-328,575`).
  Маршрут retry этот параметр не использует.
* Признаков «теста от старого контракта» нет: тест создан вместе с текущей реализацией (оба untracked/
  свежие), противоречий с `docs/API.md:536-567` не найдено.

---

## 13. Test Infrastructure

### 13.1. Безопасность запуска

| Механизм | Файл | Что гарантирует |
|---|---|---|
| Fail-fast guard до импорта Prisma | `tests/integration/helpers/enforce-test-database.ts:1-8` | проверка выполняется при импорте, до первого запроса |
| Требование отдельной БД | `tests/helpers/test-database-guard.ts:69-115` | `TEST_DATABASE_URL` обязателен; `DATABASE_URL === TEST_DATABASE_URL`; `NODE_ENV !== production`; хост только localhost/127.0.0.1/`postgres`; имя БД/схемы обязано содержать `test`; `prod/dev/demo/seed` запрещены |
| Жёсткая привязка фикстур | `tests/helpers/test-fixtures.ts:23-75` | удаление разрешено только для `127.0.0.1:54329/bizpilot_test` |
| Реальный ping БД | `test-fixtures.ts:122-150` | `SELECT current_database()` должен совпасть |
| Scoped cleanup | `test-fixtures.ts:186-276` | `deleteMany` только по `workspaceId IN (зарегистрированные)`; дочерние таблицы раньше родительских; `automationEvent` — `:248` |
| Уборка после сбоя | `test-fixtures.ts:724-735` (тест) + `:285-321` | `beforeAll` при ошибке вызывает cleanup; `afterAll` всегда чистит |
| Остатки упавших прогонов | `test-fixtures.ts:330-361` | `purgeStaleFixtures` только по зарезервированным префиксам (`HTTP Matrix A/B`, `hrm-a-`, `hrm-b-`) |
| Изолированный раннер | `scripts/run-integration-isolated.mjs` | один файл = один процесс; env только из `.env.test` + allowlist; отказ при «протёкшем» parent `DATABASE_URL` |
| Evidence | `lib/test/runner-contract.ts:15-24,249-288` | exit 0 только при наличии Vitest-сводки и 0 failed; timeout 10 мин → exit 124 |

Текущая цель: `postgresql://127.0.0.1:54329/bizpilot_test`, `DATABASE_URL === TEST_DATABASE_URL`
(проверено без вывода креденшелов). `N8N_WEBHOOK_URL/SECRET/CALLBACK_SECRET` пусты в `.env`,
`.env.local`, `.env.test`.

### 13.2. Что создаёт целевой тест

2 workspace, 6 пользователей, 2 company, 2 contact, 2 lead, 2 task, 2 draft proposal + 2 revision +
2 item, 2 issued proposal + 2 revision + 2 item, 2 order, 2 automationEvent, activityLog — по мере
выполнения сценариев. Всё удаляется `cleanupFixtureScope` по двум `workspaceId`.

### 13.3. Риски инфраструктуры

1. Если процесс убит по таймауту (10 мин), `afterAll` не выполнится — остатки уберёт `purgeStaleFixtures`
   следующего прогона. Риск загрязнения агрегатов между прогонами — низкий, механизм есть.
2. `purgeStaleFixtures(["HTTP Matrix A","HTTP Matrix B","hrm-a-","hrm-b-"])` (`тест:720`) не может
   задеть чужие workspace: фильтр по префиксу slug/name.
3. Параллельный запуск файлов: `vitest.config.ts` не задаёт `fileParallelism: false`, но штатные скрипты
   (`test:integration:test`, `run-integration-isolated.mjs`) запускают `--no-file-parallelism --maxWorkers=1`.
   Запуск «голым» `vitest run tests/integration` теоретически допустим (разные workspace), но не
   рекомендуется.
4. `NODE_ENV` в `.env.test` не задан (замечание M5 приёмки). Guard проверяет только `=== "production"`;
   на поведение retry это не влияет.

### 13.4. Рекомендуемый безопасный план динамической проверки (следующий этап)

```powershell
# 0. предусловия (не изменяют код/схему)
pnpm db:test:start
node scripts/guard-test-db.mjs
pnpm prisma:status:test

# 1. минимальный набор после правки теста
pnpm test:unit:test -- tests/unit/automation-service.test.ts tests/unit/automation-retry.test.ts
pnpm test:integration:test -- tests/integration/http-role-matrix.integration.test.ts

# 2. контроль изоляции/соседей
pnpm test:integration:test -- tests/integration/automation-dispatch.integration.test.ts tests/integration/http-auth-csrf-ratelimit.integration.test.ts
```

Перед прогоном убедиться, что `N8N_WEBHOOK_URL`/`N8N_WEBHOOK_SECRET` не заданы в родительском shell
(раннер это не блокирует — в allowlist только `PATH/PATHEXT/...`, но `enforce`-проверка есть лишь для
`*DATABASE_URL*`). Альтернативно — стабилизировать тест через `vi.stubEnv`, чтобы среда не влияла.

---

## 14. Findings

| ID | Проблема | Слой | Доказательства | Severity | Confidence | Рекомендация |
|---|---|---|---|---|---|---|
| F1 | `5.own` допускает исходный `FAILED`; assertion не доказывает переход | Test quality | `http-role-matrix...:1361`, контракт `service:660-667`, `docs/API.md:549` | **MEDIUM** | HIGH | заменить на `toBe("RETRYING")` |
| F2 | Не проверяются side effects контракта: `attempts=0`, `lastError=null`, `ActivityLog(retry_requested)`, неизменность `idempotencyKey` | Test quality | `service:660-684`; assertion `:1358-1361` | **MEDIUM** | HIGH | добавить 3-4 точных assertion |
| F3 | Фикстура создаёт `attempts=0` — сброс попыток ненаблюдаем | Test quality | `:667-680`, `schema:393` | LOW | HIGH | создать A-event c `attempts: 2` |
| F4 | Retry-dispatch не ограничен `workspaceId` | Application (defense-in-depth) | `route:39` vs `service:112-120,326-328,575` | LOW | HIGH (код), LOW (риск) | передать `workspaceId: user.workspaceId` |
| F5 | Исход теста зависит от env (`N8N_*`): при настроенном n8n возможен реальный HTTP и `SENT/FAILED` | Test infra | `n8n.ts:74-90`, `service:458-467,548-556` | LOW | MEDIUM | стабилизировать через `vi.stubEnv("N8N_WEBHOOK_URL", "")` |
| F6 | Нет HTTP-покрытия: retry не-`FAILED`, `>24h`, повторный, OPERATOR-own, без auth/Origin, rate limit | Coverage gap | §10; `http-auth-csrf-ratelimit:131-175` не содержит retry-POST | **MEDIUM** | HIGH | добавить 4-6 HTTP-тестов |
| F7 | Таблица переходов в `docs/ARCHITECTURE.md:458` неполна (нет `PENDING→FAILED` по expiry, `RETRYING→RETRYING`, `RETRYING→FAILED` при 4 попытках) | Docs | `service:416-435,458-467` | INFO | HIGH | обновить при следующей правке docs |
| F8 | Тело ответа retry не проверяется (`event.id`, `dispatched`) | Test quality | `route:49-51`, тест читает только `status` | LOW | HIGH | проверять `data.event.id === fxB/...` |
| S1 | Доступ к чужому событию через retry | Security | `service:633-659`; тест `5.retry` | **INFO (не найдено)** | HIGH | — |
| R1 | Гонка callback vs dispatch после retry теряет исход отправки (лог), статус остаётся консистентным | Reliability | `service:357-379,750-760` | INFO (потенциальная) | LOW | наблюдение, не править без доказательств |

Оценка направлений:

* **Correctness:** реализация соответствует контракту (`FAILED`-only, `<24h`, тот же key, `attempts=0`,
  `RETRYING`, аудит, dispatcher). Подтверждённых дефектов нет.
* **Security:** ownership проверяется трижды; OPERATOR получает 403 до чтения; чужой id → 404; запись
  workspace-scoped; cross-tenant записи в `ActivityLog` невозможны. Дефектов не найдено.
* **Test quality:** `5.own` может пропустить регресс «retry не меняет статус»; side effects контракта не
  покрыты; HTTP-ветки ошибок (409/401/403/429) не покрыты.

---

## 15. Recommendations

Приоритет — только доказанное; production-код не трогать без отдельного решения.

**P1 (тест, минимально достаточно).** В `5.own`:

1. `expect(own?.status).toBe("RETRYING")` вместо списка из 4 значений.
2. Добавить `expect(own?.attempts).toBe(0)`, `expect(own?.lastError).not.toBe("test failure")`
   (dispatch без n8n перезапишет `lastError`, поэтому сравнивать с исходным значением, а не с `null`),
   `expect(own?.idempotencyKey).toBe(before.idempotencyKey)`.
3. Добавить проверку `activityLog`:
   `where { workspaceId: fxA.workspaceId, entityType:"automation", entityId: fxA.automationEventId, action:"automation.retry_requested" }`
   → ровно одна запись, `actorId === fxA.userIds.MANAGER`.
4. Сделать тест герметичным: `vi.stubEnv("N8N_WEBHOOK_URL",""); vi.stubEnv("N8N_WEBHOOK_SECRET","")`
   перед вызовом (или `expect(getN8nDispatchConfig()).toBeNull()` как явное предусловие), затем
   `vi.unstubAllEnvs()`.
5. Проверить тело ответа: `data.event.id === fxA.automationEventId`, `success === true`.

**P2 (фикстура).** Для workspace A создавать событие с `attempts: 2`, чтобы сброс в `0` был
наблюдаемым. Для B оставить `FAILED`/`0` — `5.retry` сравнивает `attempts` до/после.

**P3 (покрытие).** Добавить в `http-role-matrix` (или отдельный файл):
`retry SENT → 409`, `retry >24h → 409`, `двойной retry → 409`, `OPERATOR own → 403`,
`без Origin → 403`, `без сессии → 401`, `31-й retry → 429`.

**P4 (production, опционально, требует согласования).** Передать `workspaceId: user.workspaceId` в
`dispatchPendingEvents` внутри retry-route (defense-in-depth, поведение не меняется).

**P5 (docs).** Дополнить таблицу переходов `docs/ARCHITECTURE.md:458` фактическими ветками.

**P6 (проверка).** После правок прогнать план §13.4 и зафиксировать exit-коды/сводку.

---

## 16. Integrity Report

### 16.1. Git baseline

| Метрика | Начало аудита | Конец аудита | Δ |
|---|---|---|---|
| HEAD | `2311b8db16f4ea3c08edf61957ee95b6b0af93a4` | `2311b8db16f4ea3c08edf61957ee95b6b0af93a4` | 0 |
| Branch | `master` | `master` | 0 |
| Modified | 45 | 45 | 0 |
| Untracked | 59 | 60 | +1 (этот отчёт) |
| Deleted | 0 | 0 | 0 |
| `tests/integration/*.test.ts` | 16 | 16 | 0 |

Исторический baseline предыдущего задания (45/58–59/0) совпал по HEAD/ветке/Modified; расхождение
«58 vs 59 untracked» объясняется появлением `docs/audits/ASSERTION_INVESTIGATION_ADMINID_2026-12-02.md`
в предыдущем задании, а не изменением исходников.

### 16.2. SHA-256 исследованных файлов (до аудита = после аудита)

| SHA-256 | Файл |
|---|---|
| `2FC56B20…9D35D0` | `tests/integration/http-role-matrix.integration.test.ts` |
| `D7486C02…AB68A3` | `app/api/automation/events/[id]/retry/route.ts` |
| `8B80B3C7…57503A` | `app/api/automation/events/route.ts` |
| `B67502BF…B906E3` | `app/api/automation/status/route.ts` |
| `6C59CD5A…DC9771` | `services/automation.service.ts` |
| `27BCA6A0…38FFB6` | `lib/integrations/retry.ts` |
| `F98FECEC…6DECE8` | `lib/integrations/n8n.ts` |
| `9D973098…0FB71C` | `lib/auth/roles.ts` |
| `A39E7626…735B30` | `lib/auth/session.ts` |
| `41DEA97E…D450C18` | `lib/constants.ts` |
| `F0B797AE…E68820` | `lib/api/handle-error.ts` |
| `C92B4338…4CACE5` | `lib/api/origin.ts` |
| `87B8A6AF…00FD71` | `lib/api/server-handler.ts` |
| `1E05CDE0…187ADC` | `prisma/schema.prisma` |
| `5C102EED…4270A` | `tests/helpers/test-fixtures.ts` |
| `2A52A737…2F0B8A` | `tests/helpers/test-database-guard.ts` |
| `B538EB02…1F1CD` | `tests/integration/helpers/enforce-test-database.ts` |
| `8271035A…8EF6D` | `tests/unit/automation-service.test.ts` |
| `3119AD87…3B68FA` | `tests/integration/automation-dispatch.integration.test.ts` |
| `E81A7518…FFD70B` | `lib/test/runner-contract.ts` |
| `D3165A94…FA4E11` | `scripts/run-integration-isolated.mjs` |
| `A369E71F…E8998AA` | `vitest.config.ts` |
| `7C5E6155…F6738C` | `package.json` |
| `814A41F5…76793D` | `tests/setup.ts` |
| `BC16B732…C14BB1` | `services/lead.service.ts` |
| `3233B602…4B6AE3` | `components/automation/retry-button.tsx` |
| `C57D52BC…A6A076` | `docs/API.md` |
| `F43A0134…3BE93EB3` | `docs/ARCHITECTURE.md` |
| `842C760C…C67C89` | `docs/N8N.md` |

Полные хеши зафиксированы в ходе аудита; повторная проверка после записи отчёта показала те же
значения. Исходники, тесты, конфигурация, Prisma schema и миграции не изменялись. Тесты не
запускались. Секреты не выводились (значения `.env*` не печатались — только факт заполненности и
host/port/имя БД).

### 16.3. Что изменено

Единственное новое изменение — этот файл
`docs/audits/AUTOMATION_RETRY_5_OWN_DEEP_AUDIT_2026-12-02.md`.

---

## 17. Final Decision

Контракт automation retry **корректен** и подтверждён реализацией:

* ownership enforcement — в трёх точках, cross-workspace доступ невозможен;
* state machine — `FAILED → RETRYING` только через ручной retry, с условным обновлением и аудитом;
* отсутствие `FAILED`-дефекта: `FAILED` — легальное системное состояние, но в текущей тестовой среде
  после retry недостижимо.

`5.own` — **слабая проверка**, а не подтверждение корректности: она пропускает no-op retry и не
проверяет заявленные побочные эффекты. Это не блокирует дальнейшую работу, но должно быть исправлено
в рамках отдельной задачи (P1–P3), с последующим прогоном по плану §13.4.

**Переход к следующему пункту допустим; исправления в этом задании не выполнялись.**
