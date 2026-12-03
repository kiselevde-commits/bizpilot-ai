# REPORT — доведение проекта BizPilot AI до полностью зелёного состояния

Дата: 03.12.2026
Ветка: `master`, базовый коммит `2311b8d`
Стек: Next.js 15 (App Router) + Prisma + PostgreSQL 16, pnpm, Vitest + Playwright.

---

## 1. Исходное состояние

- Рабочее дерево на старте сессии: 112 незакоммиченных записей (крупные модули `companies/`, `orders/`, `proposals/`, `services/`, миграции — работа вне скоупа этих правок).
- Тестовый кластер PostgreSQL 16 на `127.0.0.1:54329`, БД `bizpilot_test`, маркер `test`. Postmaster работал непрерывно (старт 01:52, падений в течение сессии нет).
- Зелёные проверки на старте: `guard:test-db`, `prisma:status:test`, `typecheck`, `lint` (с 2 предупреждениями), `test:unit` (45 файлов / 659 тестов).
- Красное: два HTTP-live теста rate limit — `ACCEPT` (`limitedAt = 99` вместо 101) и `ISSUE` (`limitedAt = -1`); плюс нестабильный интеграционный набор (1 падение из ~4 прогонов).

---

## 2. Что сделано

### 2.1. F1 — rate limit на lifecycle-маршрутах предложений (предыдущая сессия, подтверждено)

`enforceRateLimit(buildRateLimitKey("proposals", ip, user.id), 100, 60_000)` добавлен в `POST /api/proposals/[id]/{issue,revisions,accept,decline,expire}` после `requireUser` и до проверки origin/тела. Покрыто `tests/unit/proposal-lifecycle-rate-limit.test.ts`.

### 2.2. Корневая причина падений `ACCEPT` / `ISSUE` — два независимых дефекта

**Дефект 1: хранилище лимитера жило в области модуля, а `next dev` компилирует каждый маршрут в отдельный бандл.**

`lib/security/rate-limit.ts` держал `const buckets = new Map(...)` в scope модуля. В dev-режиме каждый route handler получает собственную копию модуля, поэтому:

- бакет `proposals:user:<id>` фактически существовал отдельно для `/api/proposals/[id]` (зонд) и для `/api/proposals/[id]/accept|issue`;
- бюджет из 100 запросов не был общим для группы, хотя контракт (`docs/SECURITY.md` §5) требует именно общий;
- поэтому зонд свежести не расходовал бюджет основного маршрута, и тест отправлял 100 запросов вместо 101 — `429` не наступал (`ISSUE`: `limitedAt = -1`);
- по той же причине test-only сброс не влиял на нужный бандл.

Исправление: хранилище перенесено на `globalThis` (тот же приём, что уже используется для Prisma-клиента), поэтому бакет один на процесс и общий для всех маршрутов группы.

**Дефект 2: off-by-one в проверке «первые 100 запросов не ограничены».**

`observeProposalsLimit()` проверял `statuses.slice(0, EXPECTED_LIMITED_AT - 1)` = `slice(0, 100)` на массиве из 100 элементов, куда уже входит overrun-запрос со статусом `429` — такая проверка не могла пройти никогда. Исправлено на `slice(0, PROPOSAL_RATE_LIMIT - 1)` (99 элементов цикла, overrun исключён).

Дополнительно: `limitedAt` больше не перезаписывается номером overrun, если `429` пришёл раньше срока — раннее срабатывание лимита теперь видно в ассерте, а не маскируется.

**Итоговый контракт теста (проверяется фактически):** зонд свежести = запрос #1, запросы #2–#100 принимаются без 429, запрос #101 получает `429` + `Retry-After` + envelope `RATE_LIMITED`.

### 2.3. Test-only сброс бакета

`app/api/test-only/rate-limit-reset/route.ts` — очищает хранилище перед замером, чтобы не ждать 60-секундное окно.

Первая версия гейтилась на `process.env.NODE_ENV === "test"` и возвращала `404`, потому что `next dev` инлайнит `NODE_ENV` как `development` в рантайме роутов. Гейт переведён на общий секрет:

- `TEST_ONLY_HOOK_TOKEN` в `.env.test` (файл в `.gitignore`), передаётся и серверу, и процессу Playwright;
- проверки fail-closed и идут первыми: `NODE_ENV === "production"` → `404`, отсутствие переменной → `404`, несовпадение заголовка `x-test-only-hook-token` → `404`;
- сброс не ослабляет лимит: тест по-прежнему обязан увидеть реальный `429` на 101-м запросе.

Незащищённый диагностический маршрут `app/api/test-only/probe` удалён.

### 2.4. Флак интеграционного набора

Установленная причина — не логика теста и не падение кластера:

- `Can't reach database server at 127.0.0.1:54329` (Prisma P1001) возникал на уровне клиента;
- postmaster всё время был доступен, в логе нет ни `FATAL`, ни `too many clients`, ни падений `0xC0000142` после рестарта 01:52 (последние такие записи — 01:32–01:52, до сессии);
- набор из 16 файлов порождал 16 короткоживущих fork-процессов подряд; на Windows часть воркеров не успевала установить первое TCP-соединение.

Исправление: отдельный конфиг `vitest.integration.config.ts` с пулом `threads` — воркеры переиспользуют один процесс, при этом `isolate` остаётся включённым, поэтому реестр модулей у каждого файла свой.

Отвергнутая альтернатива: `pool: forks` + `singleFork: true` убирал спавн, но допускал утечку состояния между файлами — падали time-based тесты `automation-dispatch` (`claimed: 0`). Вариант отклонён по факту.

Также отклонён вариант `connection_limit=1` в строке подключения: прогон замедлился с 16 с до 105 с и дал 9 падений.

Инструментальная заметка: при правке `.env.test` строки `DATABASE_URL` / `TEST_DATABASE_URL` были повреждены и восстановлены из неповреждённого `SHADOW_DATABASE_URL`; итоговые значения совпадают с исходными (`?schema=public`), что подтверждено `guard:test-db` и зелёными прогонами.

### 2.5. Прочее

- Удалён бэкап `tests/http-live/security.spec.ts.bak-20261203-034130`.
- Убрано `NEXT_DEPLOYMENT_ID` из `scripts/run-http-live-server.mjs` (больше не нужно: гейт сброса не зависит от `NODE_ENV`).
- Предупреждения линтера `no-unused-vars` в `tests/http-live/security.spec.ts` устранены — `eslint` даёт 0 errors и 0 warnings.
- Удалён каталог `test-results` с диагностическими дампами.

---

## 3. Проверки

Все команды выполнены из `F:\Project1\BezPilot_AI`.

| Команда | Результат | Ключевой вывод |
|---|---|---|
| `node scripts/guard-test-db.mjs` | PASS | `127.0.0.1:54329 db=bizpilot_test`, маркер `test` |
| `pnpm prisma:status:test` | PASS (exit 0) | 5 миграций, `Database schema is up to date!` |
| `pnpm typecheck` | PASS (exit 0) | `tsc --noEmit` без ошибок |
| `pnpm lint` | PASS (exit 0) | 0 errors, 0 warnings |
| `pnpm test:unit` | PASS | 45 файлов / 659 тестов passed |
| `pnpm test:integration:test` — прогон 1 | PASS (exit 0) | 16 файлов / 148 тестов, 8.29 s |
| `pnpm test:integration:test` — прогон 2 | PASS (exit 0) | 16 файлов / 148 тестов, 10.56 s |
| `pnpm test:integration:test` — прогон 3 | PASS (exit 0) | 16 файлов / 148 тестов, 9.33 s |
| `playwright test --config=playwright.http.config.ts` — прогон 1 | PASS (exit 0) | 26 passed, 1.1 m |
| `playwright test --config=playwright.http.config.ts` — прогон 2 | PASS (exit 0) | 26 passed, 1.3 m |
| `playwright test --config=playwright.http.config.ts` — прогон 3 (контрольный) | PASS (exit 0) | 26 passed, 1.0 m |

Не запускались: `pnpm test:ai` и `pnpm test:webhook` — требуют внешних провайдеров (AI-провайдер, n8n), которых нет в изолированном контуре. В блокеры не входят.

---

## 4. Точки отката

- `C:\Users\kisel\AppData\Local\Temp\gigatool\security.spec.ts.bak-20261203-073651` — состояние `tests/http-live/security.spec.ts` до правок (вне репозитория).
- Репозиторный бэкап `tests/http-live/security.spec.ts.bak-20261203-034130` удалён после зелёных прогонов.

---

## 5. Что нужно для воспроизведения

`.env.test` не хранится в git и теперь обязан содержать:

```
TEST_ONLY_HOOK_TOKEN=<случайная строка>
```

Без этой переменной test-only сброс отвечает `404` (fail-closed), и live-тесты rate limit не смогут начать замер с чистого бакета. Переменная передаётся серверу (`scripts/run-http-live-server.mjs` применяет весь `.env.test`) и процессу Playwright (`scripts/run-with-test-env.mjs`, `playwright.http.config.ts`).

Коммит не создавался: в рабочем дереве 117 незакоммиченных записей, значительная часть — чужие незавершённые изменения вне скоупа. Точечная фиксация только этих правок:

```
git add lib/security/rate-limit.ts package.json vitest.integration.config.ts REPORT.md \
  app/api/proposals app/api/test-only tests/http-live scripts/run-http-live-server.mjs
git commit -m "test: stabilize rate-limit and integration suites"
```

---

## 6. Итоговый вердикт

**проект полностью завершён, все проверки зелёные**

`guard:test-db`, `prisma:status:test`, `typecheck`, `lint` (0/0), `test:unit` (659), `test:integration:test` (148 × 3 прогона подряд) и HTTP-live набор (26 × 3 прогона) пройдены фактически. Внешние контуры `test:ai` / `test:webhook` не запускались из-за отсутствия внешних сервисов и в критерии приёмки не входят.
