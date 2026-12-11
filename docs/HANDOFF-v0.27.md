# Передача QALA Atlas 0.27.0

Рабочий каталог этапа — `codex-work/accounts-v027`, ветка `codex/accounts-v027`. Принятая база: 974 файла, tree SHA-256 `8a897f218cc34bc78c41748984f6e16c4cabeb738c2d58308ee972178c4ed63f`. Исторический HEAD не заменяет накопленный рабочий набор. Установка/commit/merge/push/deploy не выполняются.

Единственный новый комплект — `codex-work/handoff-v027/codex-result`: CODEX_RESULT.md, summary.json, changed-files.json относительно 974 файлов, source-manifest.json, SHA256SUMS.txt, source ZIP, Node server ZIP, server manifest и evidence index. ZIP не содержит dependencies, сборок, локальных баз, originals, паролей, cookie или raw runtime outputs. Серверный RELEASE manifest указывает точную source identity и профиль schema1/standalone-node-v1. Чистая распаковка, CRC и все размеры/SHA проверяются упаковщиком.

Node и Cloudflare сборки создаются в новых коротких `work/n-*` и `work/c-*`; прежний `dist` остаётся baseline. `outputs/latest-build-node.json` и `latest-build-cloudflare.json` указывают конкретный проверенный artifact. Node включает entrypoint рядом с RSC index, запускается через `standalone-server.mjs`; dev server и Miniflare не используются как standalone production.

Для повторения проверок используйте Node 24.22.3 и существующие зависимости:

```powershell
node scripts/accounts-protection.mjs after <НОВЫЙ_ПОЛНЫЙ_ПУТЬ_JSON>
node scripts/accounts-build.mjs node
node scripts/accounts-build.mjs cloudflare
node scripts/accounts-cloudflare-regressions.mjs all
node tests/standalone-auth-http.mjs --output <НОВЫЙ_ПОЛНЫЙ_ПУТЬ>
node tests/standalone-http-smoke.mjs
node tests/standalone-archive-smoke.mjs
node scripts/accounts-lint.mjs
node --experimental-strip-types --test tests/*.test.ts
node node_modules/typescript/bin/tsc --noEmit
```

Команды проверок запускаются через `scripts/accounts-evidence.mjs LABEL PROFILE SCRIPT...` с сырыми stdout/stderr, временами, кодами, source/artifact identity. Тестовые данные и архивы приватны и не включаются в evidence. Повторные прогоны не увеличивают число уникальных сценариев. Промежуточные ошибки сохраняются и отделяются от окончательных результатов.

Для ручного теста: `npm run start-selfhost-test`, URL `http://127.0.0.1:3027/admin/login`, email `admin@synthetic.invalid`. Приватный retained data root `.selfhost-test-v027` отделён от автоматических suites. `npm run start-selfhost-test -- --set-admin-password` интерактивно задаёт новый пароль существующему тестовому администратору, сохраняя principal и данные. Обычный повтор запуска ничего не сбрасывает. Остановка — Ctrl+C.

Координатор после независимой проверки использует точные [серверные команды](NODE_SERVER_SETUP.md). Обязательный Linux gate — `bash server/qala-server.sh stage` и `check` на точном image; до него setup блокируется. Домен пока не выбран. Первая проверка только loopback и SSH tunnel; HTTPS-шаблон отдельно заполняют и включают позже. Исходный read-only server snapshot не доказывает внешние 80/443, Compose или готовность HTTPS.

Этот комплект не означает независимую приёмку, Linux image PASS, рабочее размещение или живой пилот. Конкретные выполненные/NOT_RUN gates приведены только в итоговом отчёте. После передачи Codex останавливается до сообщения пользователя и независимой проверки координатором.
