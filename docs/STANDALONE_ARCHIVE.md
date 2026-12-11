# Offline backup, restore и перенос 0.26 → Node

Архив Node **приватен**: содержит полные рабочие данные всех пространств, originals, аккаунтные password hashes и audit. Это операторский снимок, отдельный от обычного JSON/CSV export и source/server ZIP. Пароли plaintext, session cookies, activation/reset bearer tokens и runtime caches в него не входят. Тестовый `LOCAL_TEST_CREDENTIALS.json` тоже исключён; после restore оператор использует существующие пароли либо контролируемое восстановление.

Принятая Cloudflare 0.26 остаётся читаемой прежним CLI. Три старые SQL migrations и C25 safeguards не изменены. Внутренний каталог D1/WAL **не** копируется в Node SQLite: перенос использует явный проверенный data archive.

## Согласованный backup Node

Остановите собственный процесс Ctrl+C или `bash server/qala-server.sh stop`. Дождитесь завершения; не копируйте активный `.sqlite`, WAL и отдельно меняющиеся файлы. Штатный сервер/bootstrap/backup используют один эксклюзивный `runtime.lock` в data root. Оператор обязан остановить и произвольные ручные процессы вне штатных команд.

```powershell
& 'ПУТЬ\К\node.exe' scripts\standalone-archive.mjs backup --source 'D:\QALA-data\active' --output 'D:\QALA-backups\snapshot-UNIQUE.zip'
& 'ПУТЬ\К\node.exe' scripts\standalone-archive.mjs validate --archive 'D:\QALA-backups\snapshot-UNIQUE.zip'
& 'ПУТЬ\К\node.exe' scripts\standalone-archive.mjs restore --archive 'D:\QALA-backups\snapshot-UNIQUE.zip' --target 'D:\QALA-data\restored-UNIQUE'
```

Нужен закреплённый Node **24.22.3**. Все пути абсолютны и локальны, родители уже существуют, symlink/junction/UNC/ADS/traversal/коллизии путей отклоняются. Backup output выбирают вне исходного data root. Restore target обязан отсутствовать и находиться вне доверенного дерева программы, включая её outputs; target/staging не могут совпадать, содержать исходник или быть вложены в него. Ни один существующий target не очищается и не объединяется с архивом. Повтор завершённого restore в тот же target получает отказ с сохранением данных; для новой проверки выбирают новый target.

Restore сначала валидирует весь archive, затем создаёт новое staging рядом с target, применяет только собственную доверенную schema, вставляет параметризованные строки и пишет originals через настоящий filesystem adapter. Следует полное read-back сравнение таблиц, bytes/SHA и HTTP/custom metadata. Runtime закрывается до публикации нового target. Ошибка сохраняет диагностируемый `.incomplete` и не выдаёт PASS. Unknown native tables/triggers/indexes/views/columns и неизвестные обязательные файлы data root отвергаются до публикации; они не пропускаются молча.

На Linux после независимого image gate:

```bash
bash server/qala-server.sh stop
bash server/qala-server.sh backup /var/backups/qala-atlas/snapshot-UNIQUE.zip
bash server/qala-server.sh validate /var/backups/qala-atlas/snapshot-UNIQUE.zip
bash server/qala-server.sh restore /var/backups/qala-atlas/snapshot-UNIQUE.zip /var/lib/qala-atlas-restored-UNIQUE
```

Backup parent должен существовать и быть доступен container UID1000; оператор заранее выделяет отдельную private папку. Restore публикует новый каталог, сохраняя прежний выбранный data root. Переключение на восстановленный каталог выполняют отдельно после проверки, с остановленным сервисом. Config `/etc/qala-atlas/config.json` и HTTPS keys хранят отдельно как private operator configuration; data archive не выбирает новый домен, Host, transport или сертификат и не активирует сервис автоматически.

## Формат и политика сессий

Формат `qala-standalone-data`, `formatVersion:1`, `applicationVersion:0.27.0`, `profile:standalone-node-v1`, `schemaVersion:1` строго фиксирован. ZIP32 имеет CRC, точные размеры/SHA каждого payload и безопасный состав. Доменная часть использует прежний C25 data/schema codec `qala-local-data-v1-domain-026` для **тех же** domain/lineage/link/checksum checks. Вложенный codec version 0.26 описывает совместимость доменных данных, а не утверждение о запуске Node под Miniflare. Фактический профиль находится во внешнем manifest.

Сохраняются девять legacy tables, `qala_migration_hashes`, единственная `qala_installation`, `auth_accounts` и `auth_audit`. Точные IDs, revisions, payloads, write tokens, membership versions, organization assignments, snapshots, commands и author principals сохраняются. В SQL не загружается исполняемый код из archive. Дополнительно сохраняются все опубликованные originals, включая orphan и пустые объекты, их metadata/checksums и цепочка provenance.

`auth_sessions`, `auth_tokens`, `auth_attempts` сознательно не переносятся. После restore они пусты: прежний cookie или activation/reset token не становится действующим. Аккаунтные password hashes сохраняются, поэтому новый login с существующим паролем выдаёт новую сессию. Новых bearer/runtime secrets в файле конфигурации этот профиль не использует; при будущем добавлении secrets формат/политика потребует явной версии.

Для filesystem originals каждый key однозначно отображается в digest-directory; key не является путём распаковки. Байты и metadata публикуются атомарной папкой; чтение проверяет SHA. Незафиксированные `.pending-*` после file failure не выдаются как originals и не переносятся как опубликованные объекты. Они остаются у исходной попытки, не удаляются автоматически. После restore могут измениться native upload time/version/ETag; прежние служебные значения отдельно сохраняются в `archive-provenance.json`, включая предыдущие provenance при следующем backup/restore. Прикладные document IDs/revision/author/время и исторические ссылки не перепривязываются.

Пределы прежнего C25 сохранены: ZIP ≤256 МиБ, распакованные данные ≤384 МиБ, отдельный payload/original ≤64 МиБ, manifest/provenance ≤8 МиБ, originals ≤5000, domain rows ≤200000; дополнительный консервативный memory budget действует **до inflate**. Provenance ограничен 32 восстановлениями в цепочке. Отказ по пределу не создаёт частичный успешный archive. Формат не обещает потоковый backup произвольно большого volume.

## Явный импорт принятой 0.26

Создайте genuine остановленный archive поддерживаемым `scripts/local-archive.mjs backup` из доверенной 0.26 по [старому руководству](LOCAL_ARCHIVE_AND_RESTORE.md). Он должен пройти validate. Не открывайте/не переносите raw `.wrangler/state` как Node SQLite.

```powershell
& 'ПУТЬ\К\node.exe' scripts\standalone-archive.mjs import-026 --archive 'D:\QALA-backups\accepted026.zip' --target 'D:\QALA-data\imported-UNIQUE' --workspace 'ws_ТОЧНЫЙ_ID_ИЗ_АРХИВА'
```

Команда принимает только явный существующий workspace и genuine format 0.26.0, сохраняет **все** legacy пространства/строки/originals, а выбранное пространство назначает платформенным. Остальные исторические данные не выбрасываются и не переназначаются. `mode:imported` отличает результат от новой пустой operational установки и синтетического test набора. Импорт не создаёт аккаунт из совпавшего email и не переводит историческое авторство на нового admin.

Оператор затем явно связывает credentials с **точным сохранённым principal** владельца/участника, найденным в проверенном archive. Ввод пароля интерактивен:

```powershell
& 'ПУТЬ\К\node.exe' scripts\standalone-bootstrap.mjs --data 'D:\QALA-data\imported-UNIQUE' --email 'chosen-admin@example.invalid' --bind-principal 'ТОЧНЫЙ_СОХРАНЁННЫЙ_PRINCIPAL' --bind-role admin
& 'ПУТЬ\К\node.exe' scripts\standalone-bootstrap.mjs --data 'D:\QALA-data\imported-UNIQUE' --email 'chosen-user@example.invalid' --bind-principal 'ТОЧНЫЙ_СОХРАНЁННЫЙ_PRINCIPAL' --bind-role user
```

Placeholder email/principal заменяют операторскими значениями; в репозитории готовых credentials нет. Совпадение email не даёт права занять чужой principal. После переноса проверяют новый login, exact membership, документы/историю и новый настоящий restart. Сеансы hosted Cloudflare не переносятся. Ни импорт, ни restore сами не запускают сервис и не отправляют почту.
