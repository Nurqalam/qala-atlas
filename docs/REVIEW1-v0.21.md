# QALA Atlas v0.21 · исправление независимых C1–C4

Дата: 2 декабря 2026 года. Рабочая папка `C:\Users\User\Desktop\QALA_Atlas\codex-work\accounts-v021`, ветка `codex/accounts-v021`, версия **0.21.0**. Git HEAD остаётся `e9c89288fa020070cd2dd3b3669ba2b7e310da94`; принятая рабочая v0.20 и первый результат v0.21 сохранены. Основной проект, main/Site v0.19, их данные и runtime не изменялись. Commit/push/merge/publish не выполнялись.

## Основание и граница доказательств

Прочитаны неизменённые `handoff-v021/root-review/context/CONTEXT_REVIEW.md`, `final-callbacks-01.json`, `callback-probes.mjs` и `final-context-01.json`. Независимый снимок CityApp имел SHA-256 `425c4dfe2a192b7299f11a7c7852dea7a58251dada5fb8abfdefa180123ab319`. Чистые модули дали 20/20, реальные извлечённые callback-функции 8/14; шесть FAIL представляли четыре клиентских механизма. Прежние 782 теста и Worker не закрывали эти механизмы. Независимые файлы, отчёты и `snapshot-final-codex*` не редактировались.

Новые регрессии извлекают актуальные функции и initializer/cleanup/effect через TypeScript AST, транспилируют их и исполняют с управляемыми Promise, fetch/setter/history spies. Используются реальные функции продукта и реальная политика принятия проекции, а не grep или копия реализации. Это **кодовые пробы**, не браузер и не полноценный React renderer/lifecycle.

## Исправления

**C1 — ревизия проекции.** В CityApp все GET, root mutate/upload, child onCommitted и refresh проходят через `commitResponse` и одну синхронную `projection.current`; `canApplyWorkspaceResponse` проверяет пару и монотонность ревизии. После принятой 13 ответ 12 не откатывает UI в обоих порядках root/child, включая upload. Child commit не отнимает у уже начатого root POST его mutation epoch: отклонённый поздний ответ корректно освобождает busy. Отказ доступа инвалидирует всё поколение и очищает эталон, данные и формы; старое завершение не может их восстановить. Явный retry создаёт новое поколение и не оживляет старые функции.

**C2 — начало новой стадии.** `isContextCurrent` захватывает workspace, membership и отдельное поколение контекста. Load/mutate/upload проверяют его до изменения epoch/busy/error и до fetch. После каждого await проверяются актуальность и владение операцией, включая conflict refresh, catch и finally. Старые функции после A→Б или A→Б→A не начинают запрос и не меняют активное окно. В OrganizationPortal защищена полная цепочка schema → refresh/commit → onSubmit и отзыв закрепления. При размонтировании собственные запросы отменяются. Уже успешно сохранённая серверная запись не откатывается клиентом.

**C3 — полное завершение карты и родительские действия.** AktauExplorer проверяет компонент, AbortSignal и захваченное поколение перед запросом, после ответа/JSON/refresh, перед commit и перед навигацией; cleanup отменяет запросы. `false` от родительского commit останавливает дальнейший переход. Аналогично защищено приготовление раздела дома. Родительские navigation/selection/form callbacks проверяют то же поколение, поэтому старый вызов не меняет URL, pending record, выбранный объект, форму, ошибки или busy. Дополнительно закрыта такая же цепочка принятия приглашения: поздний accept не переключает новое окно и не отправляет глобальное обновление.

**C4 — неполный адрес.** Выбрана семантика **явного отказа**: `membershipId` в маршруте требует явного корректного `workspace`. Проверяется исходный hash до fallback парсеров и восстановления sessionStorage. Первое открытие, hashchange и popstate одинаково очищают старую проекцию/форму и показывают объяснение, не открывая запись под А. Пустой/неверный/повторённый workspace блокируется; синтаксически корректный неизвестный workspace передаётся серверу и получает отказ без fallback. Прежние malformed/duplicate membership selectors и запрет переписывания явного workspace в native URL сохранены.

## Проверки окончательного результата

| Команда | Фактический результат |
| --- | --- |
| `node --experimental-strip-types --test tests/review1-client-callbacks.test.ts tests/review1-map-chains.test.ts tests/review1-invitation-chain.test.ts` | **67/67**: 40 root/navigation + 19 map/portal + 8 invitation; входят в полный набор |
| `npm.cmd test` | **849/849**, 0 fail/cancelled/skipped; `outputs/review1-tests-final-2.log` |
| `npm.cmd run typecheck` | exit 0; `outputs/review1-typecheck-final-3.log` |
| `npm.cmd run build` | exit 0; `outputs/review1-build-final-2.log` |
| `node outputs/review1-lint.mjs` | Все **10** изменённых/новых исполняемых файлов; baseline **3 errors + 8 warnings**, current **3 + 8**, introduced **0**; `outputs/review1-lint-final.json` |
| `node node_modules/eslint/bin/eslint.js components/WorkspaceAccessPanel.tsx components/useWorkspaceLiveSync.ts lib/workspace-context.ts lib/workspace-client-projection.ts tests/review1-client-callbacks.test.ts tests/review1-map-chains.test.ts tests/review1-invitation-chain.test.ts` | exit 0, без диагностик; `outputs/review1-eslint-clean-target.log` |
| `node tests/multi-organization-worker-smoke.mjs --state C:\Users\User\Desktop\QALA_Atlas\codex-work\accounts-v021\outputs\review1-worker-state-20261202-131015-354 --output-prefix C:\Users\User\Desktop\QALA_Atlas\codex-work\accounts-v021\outputs\review1-worker-20261202-131015-354` | **21/21 + 3/3**, новый persistent state и новый runtime; `outputs/review1-worker-20261202-131015-354-summary.json`, checkpoint и `.log` |
| `git diff --check` | exit 0 |

ESLint сравнивается с точными байтами первого `snapshot-final-codex.json.gz`; полные старые/новые диагностики сохранены, нормализованы только compiler source frames с изменившимися номерами строк. Исторический общий baseline v0.19 **7 errors + 9 warnings** не объявлен исправленным. Набор review1 затрагивает три старых компонента с прежними сообщениями; новые файлы и ранее чистые затронутые файлы чистые.

Матрица C1–C4 включает root13/child12 и обратный порядок, финальный busy=false, поздние success/error и новые вызовы после переключения, A→Б→A, отказ/явный retry, initial/hashchange/popstate, неизвестное пространство, unmount abort, отдельную стадию после schema/refresh, возврат boolean commit и родительскую навигацию. Красный исходный прогон собственных root-проб сохранён в `outputs/review1-client-callbacks-before.log` (9/23); финальная матрица расширена. Полный набор повторён после заключительного аудита двух setter-обёрток. Typecheck сначала обнаружил только ошибочное TS narrowing в новом тесте, оно исправлено без изменения утверждений. Серверная схема и правила membership/privacy в review1 не менялись; прежние независимые 25/25, 15/15 и стандартная миграция 4/4 остаются историческими результатами. Новый Worker повторил HTTP/сохранность на новой базе. Ошибка внешней wrapper-сводки migration `completed`/`status` продуктом не исправлялась.

## Артефакт и сохранность

Финальный CityApp SHA-256: `8bbda6815e93c1278c92ca35fe730bedd23f8ed1149ff2d96bf84b294b6e9cb0`.

Worker entry SHA-256: `f907f4e00b0171d1a7759c3886f19944e618ae994db8db2ce19c4301028039e0`.

Worker дерево **80 файлов** SHA-256: `05be6c2a0c968f00da7aac772bd0b24d993bb34b636c35fe491c00339c2d1955`.

Все исходные hashes, список review1 изменений и сверка независимых исходных доказательств: `outputs/review1-source-manifest.json`. Снимок diff с наследуемой v0.20/v0.21: `outputs/review1-final.json.gz`. Пофайловые hashes сборки: `outputs/review1-build-manifest.json`. Старые снимки, QA state и отчёты не перезаписаны. Токены приглашений в отчёт и новые source-снимки не включены.

## Что не проверено

**Browser UI acceptance не выполнена.** Сохраняются ранее полученные `Computer Use was not approved to use Google Chrome` и недоступный browser access host. В review1 не делалось новых попыток, не запускались browser-driver, браузерный хост, headless/CDP, другой браузер или управление Chrome через shell. Новые тесты не выдаются за браузерный pass. Визуальная работа React, две настоящие вкладки, карта/формы/история переходов и polling в браузере требуют отдельной независимой приёмки при разрешённом доступе.

Настоящий hosted sign-in, реальные пользователи/данные, ЭЦП и юридическая действительность полномочий не проверялись. Версия существует только в изолированной рабочей папке; перенос, установка и публикация остаются отдельным этапом.
