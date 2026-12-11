# Node/Docker · локальный кандидат 0.29.0

Принятая локальная база 0.27 и прежний Cloudflare Worker/D1/R2 сохраняются. Профиль `standalone-node` использует production entrypoint установленного vinext **1.0.0-beta.5**, Node **24.22.3**, физическую SQLite и локальные originals. Кандидат 0.28 ожидает независимой проверки; наличие учебных fixtures в source не включает их в пустую operational-установку. Linux/Docker image и server apply не выполнены в Windows-среде Codex. Честные результаты конкретной поставки — `CODEX_RESULT.md`, `summary.json` и evidence, а не наличие Dockerfile.

Серверный source bundle содержит точный `server/RELEASE.json` и `SOURCE_MANIFEST.json`. Все перечисленные bytes/SHA и общий tree проверяются до сборки. Внутри Linux build layer выполняется `npm ci` с принятым lock; изменение lock отклоняется. Windows `node_modules`, junctions, прежний dist, базы, пароли и журналы не входят в build context. Base image закреплён версией `node:24.22.3-bookworm-slim`; фактический image ID и source SHA сохраняются после build. Побайтная воспроизводимость OS layer не заявляется; проверяется конкретный image ID.

## Первое размещение после независимого решения

Координатор сначала сверяет SHA ZIP и распаковывает server bundle в **новую** папку. Ниже команды выполняются там, где находится Dockerfile; они не были выполнены Codex на сервере. Пример не задаёт отсутствующий домен.

```bash
cd /ПУТЬ/К/НОВОЙ/РАСПАКОВАННОЙ/QALA_Atlas
bash server/qala-server.sh preflight
bash server/qala-server.sh stage
bash server/qala-server.sh check
bash server/qala-server.sh setup operator@example.invalid
bash server/qala-server.sh start
bash server/qala-server.sh status
```

В `setup` заменяют `operator@example.invalid` настоящим выбранным логином. Пароль вводится интерактивно дважды в закрытом вводе; общего пароля нет. Пароль нельзя включать в командную строку, shell history или журнал. CLI также поддерживает защищённый regular secret file вместо терминала; см. `standalone-bootstrap.mjs --secret-file` и [руководство аккаунтов](ACCOUNTS_STANDALONE.md).

`preflight` только читает ОС, Docker, свободное место, пути и порт. Compose не нужен; скрипты ничего не устанавливают и не меняют firewall, SSH, DNS, Docker daemon или system packages. `stage` проверяет bundle, сохраняет build log и image ID в `/opt/qala-atlas/releases/SOURCE_SHA`. `check` обязан завершить настоящую проверку точного Linux image. Без её PASS `setup` запрещён. Неудавшиеся сборки/этапы сохраняются, а их существующие каталоги не очищаются.

Приложение работает как UID/GID **1000:1000**, с read-only image, ограничениями capabilities/PIDs/памяти и отдельными bind mounts. Persistent данные: `/var/lib/qala-atlas`; операторская конфигурация: `/etc/qala-atlas/config.json`; релизы/журналы: `/opt/qala-atlas`. Внутри container listener `0.0.0.0:3000`, единственное host publishing — **127.0.0.1:3000**. SQLite и originals не публикуются отдельно. Отсутствие/чужая принадлежность target, ссылки в путях, занятый порт, недостаток места, другой image ID или неизвестная совместимость приводят к ненулевому exit code.

Успешный повтор `setup` сохраняет пароль, principal, grants и данные. Собственная незавершённая попытка распознаётся по private marker и может продолжить bootstrap; чужие папки не принимаются за пустую установку. `start/status/stop` проверяют label и точные mounts собственного контейнера. Остановка штатная:

```bash
bash server/qala-server.sh stop
```

## Доступ через tunnel

С клиентского компьютера оператор самостоятельно открывает tunnel:

```powershell
ssh -N -L 3000:127.0.0.1:3000 root@89.207.251.157
```

Затем браузер открывает `http://127.0.0.1:3000/admin/login` или `/login`. Пароль передаётся внутри SSH tunnel; публичный HTTP login не открывается. Локальный порт 3000 должен быть свободен. Если выбран другой local port, оператор согласованно меняет доверенный `baseUrl`; поддельный Host не является способом обойти эту проверку.

В режиме `loopback` cookie HttpOnly/SameSite/Path=/ работает по HTTP без Secure. `Host`, `Origin` и базовый URL заданы доверенной конфигурацией, внешние identity/proxy headers не предоставляют права. Профиль и transport не выбираются запросом. `/api/health/live` подтверждает живой процесс; `/api/health/ready` дополнительно проверяет SQLite, originals и наличие активного admin. Для приёмки нужны успешный login и прикладные проверки: одного 200 health недостаточно.

## Конфигурация и будущий HTTPS

Начальная конфигурация:

```json
{"transport":"loopback","baseUrl":"http://127.0.0.1:3000","host":"0.0.0.0","port":3000}
```

`QALA_CONFIG` задаёт путь JSON, `QALA_DATA_DIR` — каталог данных, `QALA_DIST_DIR` — точный build output. Значения выставляет оператор/контейнер, не UI. Файл конфигурации private 0600, каталог 0700. В source ZIP отсутствуют рабочие конфигурация и secrets.

`server/https.nginx.template.conf` — **неактивный** шаблон с `__DOMAIN_REQUIRED__` и незаполненными путями сертификата. До включения оператор выбирает домен, получает сертификат, закрывает прямой backend и согласует HTTPS baseUrl/trusted Host/Origin. Переключение `transport:"https"` требует Secure cookie и не понижает защиту автоматически. Reverse proxy удаляет внешние Forwarded/X-Forwarded-*; backend их не принимает и не использует для определения transport/identity. Шаблон сам по себе не активирует HTTPS.

### Проверка прокси перед HTTPS

Первый запуск обслуживает tunnel/loopback. Для будущего TLS оператор останавливает приложение, задаёт `transport:"https"` и `baseUrl:"https://ФАКТИЧЕСКИЙ_ДОМЕН"` в private config. Backend остаётся закрыт на host loopback; доступен только выделенному reverse proxy/локальному оператору. Прокси задаёт фиксированный Host выбранного домена, сохраняет браузерный Origin и удаляет все Forwarded/X-Forwarded-*; transport берётся из config, поэтому автоматического fallback к HTTP нет. В приложении нет неявного доверия ко всем локальным прокси и нет необходимости доверять forwarded IP/protocol.

Перед HTTPS оператор проводит отдельный gate для выбранного домена/прокси и проверяет Host/Origin/Secure cookie, cross-site отказы и закрытый backend. Пока gate не принят, сохраняется loopback/tunnel. Нельзя включать произвольные `VINEXT_TRUST_PROXY`/`VINEXT_TRUSTED_HOSTS` в обход общего standalone guard. Сертификаты и домен не выдуманы и не применены этой поставкой.

## Обновление и возврат кода

Сначала отдельный candidate bundle проходит stage/check, затем приложение останавливают. `update` принимает новый абсолютный путь backup, создаёт и проверяет снимок, сверяет точный совместимый `standalone-node-v1/schemaVersion=1/version=0.29.0`, сохраняет прежний остановленный контейнер и переключает **только код**. Данные не восстанавливаются поверх рабочего каталога.

```bash
bash server/qala-server.sh stop
bash server/qala-server.sh update /var/backups/qala-atlas/pre-update-UNIQUE.zip
bash server/qala-server.sh start
bash server/qala-server.sh status
```

Без предыдущего совместимого Node image rollback завершается понятным отказом. После совместимого обновления допускается `rollback ABS_NEW_BACKUP` с теми же backup/schema guards. Cloudflare 0.26 имеет другой storage/auth profile и не является Node code rollback. Будущие несовместимые схемы/версии этим скриптом не допускаются; им нужна отдельная проверенная процедура.

## Остановка, backup и аварийная блокировка

[Поддерживаемый offline archive/import](STANDALONE_ARCHIVE.md) работает только после остановки. Общая runtime.lock исключает штатный сервер и обслуживание. Host installer дополнительно удерживает scope-specific `flock`.

После аварийного завершения контейнера PID из lock нельзя проверять в другом PID namespace. Скрипт не считает чужой PID1 доказательством живого/мёртвого QALA. Явная команда `recover-lock` сначала проверяет собственный stopped container и **все** running Docker mounts на этот data root под host flock, затем сохраняет исходные lock bytes в private `/etc/qala-atlas/lock-recovery` и снимает только этот технический lock. Она не меняет БД, accounts и originals:

```bash
bash server/qala-server.sh stop
bash server/qala-server.sh recover-lock
```

Если другой процесс вне штатных команд вручную открыл data root/SQLite, оператор обязан отдельно его остановить; такая произвольная работа не может быть доказана по Docker mounts. Живые блокировки не удаляют вручную. Незавершённые каталоги и recovery receipts сохраняют для разбора.
