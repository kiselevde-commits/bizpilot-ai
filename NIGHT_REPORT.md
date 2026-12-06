# NIGHT_REPORT — 2026-12-06 (автономная ночь, цель №1: http-live в merge-gate)

Статус: В РАБОТЕ. Файл не коммитить.

---

## 1. Baseline (зафиксировано до изменений)

- UTC старта: 2026-12-05T21:43:29Z (локально 2026-12-06 02:43 +05:00)
- `git rev-parse HEAD`: `da6d06a493090a169937de8755e2d6ca140cc020`
- `git log --oneline -5`:
  ```
  da6d06a ci: add workflow_dispatch trigger
  c3a17f8 feat(ai): apply-analysis null semantics UI, score breakdown progress bars on lead card, P1-B1 docs sync
  703728d feat(ai): P1-A backend + P1-B1 backend (ai.service.ts + ai-service.test.ts, hunks indivisible); P1-B1 UI/docs deferred to C2
  fe98331 docs(memory): record owner decisions execution and http-live CI job
  6aaa16d ci: add isolated http-live job with failure artifacts (temporary non-blocking)
  ```
- `git status --porcelain`: ` M TASK_STATE.md` (только; TASK_STATE ждёт Phase 2)
- Версии: node v24.20.0, pnpm 9.15.9, `pnpm exec playwright --version` → 1.65.1,
  `pnpm why @playwright/test` → devDependency @playwright/test 1.65.1 (peer от next 15.5.29 / next-auth 5.0.0-beta.32)
- remote: `https://github.com/kiselevde-commits/bizpilot-ai.git`, gh авторизован как `kiselevde-commits`

### Открытые пункты TASK_STATE.md (кроме CI)
1. Независимый security sign-off n8n — production n8n gate заблокирован до аудита (пункт «г»; только флаг для человека).
2. Retention/purge AI-истории — отдельная задача (пункт «б»).
3. Retry-After/backoff для провайдерских 429 (пункт «в»).
4. Ужесточение promptHash (сейчас остаётся в ответе).
5. Prettier-косметика pre-existing.
6. push 6+N локальных коммитов — уже выполнен для C1/C2/C3; остаётся push будущих коммитов.

---

## 2. Шаг 1 — диагностика C5a (предварительный разбор run 47571027333)

### 2.1. Собранные факты
- `gh run view 47571027333 --log` — полный лог сохранён локально (`$env:TEMP\http-live-job.log`, 1 270 строк), лог полный (содержит env-блок, шаги 1-13, post-steps).
- `gh run view 47571027333 --log --job 145833825693` — отдельно скачан (346 926 B).
- `gh api /repos/.../actions/runs/47571027333/jobs` — 7 job'ов: Lint/Typecheck/Unit/Integration/Build/Docker — success; **Live HTTP security — failure** (21:25:25 → 21:26:19, 54 s job; шаг «Run live HTTP suite» 21:25:54 → 21:26:16 = 22 s).
- `gh run download 47571027333 -D C:\Users\kisel\AppData\Local\Temp\gigatool\run1-artifacts` — артефакт `http-live-artifacts` (36 670 B `http-live.log`, 26 `error-context.md`): содержит только stdout шага (tee-вывод Playwright) — stderr `[WebServer]` там отсутствует.

### 2.2. Первопричинный факт из node_modules (первоисточник)
Файл `node_modules/.pnpm/playwright@1.65.1/node_modules/playwright/lib/runner/index.js`:
- L884-L1085 — webServerPlugin;
- L978-987: stdout дочернего процесса печатается **только** при `debugWebServer.enabled` (`DEBUG=pw:webserver`) **или** `webServer.stdout === "pipe"`; stderr печатается по умолчанию;
- L929: `if (isAlreadyAvailable) { if (reuseExistingServer) return; throw is already used }`;
- L939: `debugWebServer("Starting WebServer process ...")`;
- L1054: `Timed out waiting ${launchTimeout}ms from config.webServer.` (launchTimeout = webServer.timeout = 300 000 у нас);
- L1071-1085: `webServerPluginsForConfig` создаёт плагины только из `config.webServer`; при `undefined` — 0 плагинов.

**Корректировка прежнего вывода:** моя прежняя претензия «нет `[WebServer]` в логе = webServer не запускался» была ослаблена — stdout ребёнка не логируется без DEBUG. Но stderr-линии Playwright (onExit / isAlreadyAvailable / timeout) логируются всегда; их в логе нет, что исключает сценарии «упал на старте» и «timeout 300s». Требуется точный трейс `pw:webserver`.

### 2.3. Прогноз ДО C5a (зафиксирован, чтобы не подгонять)
- **A**: `Starting WebServer process ...` → плагин есть, стартовал; дальше `Waiting for availability` + timeout (но шаг бы длился 300 s) ИЛИ `onExit` с exit code.
- **B**: `WebServer is already available` → что-то слушало 3101; через 22 s `ECONNREFUSED` → сервер был и умер.
- **C**: нет ни одной `pw:webserver` / `pw:config` строки → `config.webServer === undefined` на момент подготовки плагинов (кэш транспиляции / другой resolve / silent strip).

---

## 3. Шаг 2 — C5a (✔ создан и запушен)

### 3.1. Правка
`.github/workflows/ci.yml`, job `http-live`, шаг «Run live HTTP suite»:
```yaml
      - name: Run live HTTP suite
        # API-only Playwright tests: no browser binary is required.
        env:
          DEBUG: "pw:webserver,pw:config"
        timeout-minutes: 25
        run: |
          set -o pipefail
          echo "DEBUG=$DEBUG"
          pnpm exec playwright test --config=playwright.http.config.ts 2>&1 | tee http-live.log
```
Ничего больше. `continue-on-error: true` сохранён. `stdout: "pipe"` не добавлен.

(дальше — заполню фактическими результатами после прогона)

---

## 13. Диагностика C: vs F: (sandbox) — 2026-12-06

Тест: C:\test-bizpilot (4 файла) — readdir стабилен 4/4/4/4/4, `pnpm install` exit=0, `pnpm --version`=9.15.9.

F:\Project1_BezPilot_AI — readdir флапает 14/16/16/16/64, `pnpm --version`=9.15.9 vs 12.16.1 (соседние вызовы!), `pnpm ls` читает чужой манифест Project1_BezPilot_AI из F-корня.

Вывод: (б) sandbox глобальный, флап между вызовами, не детерминизм. Retry не помогает. Тихая потеря данных — реальный риск. Оговорка: C: чист при 4 файлах; полный масштаб не тестирован.

Решение владельца: вариант C — API-loop (см. §14).

---

## 14. Переход на API-loop (2026-12-06, решение владельца)

Причина: флап shell-канала делает локальную валидацию ненадёжной. Retry не помогает, потеря записей — реальна.

Протокол:

- Чтение: `git show HEAD:<path>` / `git cat-file`. Не `fs.readFileSync`.
- Правка существующих файлов: edit tool. Не `fs.writeFileSync`.
- Создание новых файлов: `hash-object -w --stdin` + `update-index --add --cacheinfo 100644,<sha>,<path>`. Не fs.
- Валидация: ТОЛЬКО CI (`gh run view`/`watch`). Локально `pnpm`/`npx`/`tsc`/`eslint`/`vitest` — запрещены.
- Git: `git --git-dir=F:/Project1_BezPilot_AI/.git --work-tree=F:/Project1_BezPilot_AI <cmd>`. `gh` — с `GIT_DIR`/`GIT_WORK_TREE`.
- Запрещено: `git add .`, `git add -A`, `git commit -a`, `git stash`, `git checkout -- .`, `Get-Content`/`Set-Content`, `fs.writeFileSync`.
- Лимит попыток на задачу: 2. При превышении — S2, стоп до утра.
- Одна задача = один CI-run (если возможно). Не гонять по одному assert'у — читать тест целиком, прогонять мысленную модель, пушить один раз.

Цена: каждая итерация 3-5 мин CI. Принято осознанно.
