# QALA Atlas 0.25.0 REVIEW2 QA

4 декабря 2026 года, Asia/Oral. Принятая база REVIEW1: 953 исходника, tree `72667ff223e9aad2c80b16317baa5692f025f5670291db93ce17893135d0aa92`, решение `LOCAL_ACCEPTED_WITH_QA_NOTES`. Три блокера архива закрыты независимой проверкой. REVIEW2 является кандидатом закрытия отдельного замечания к совместимости прежних QA-сценариев, а не новым продуктовым выпуском.

Рабочая папка: `C:\Users\User\Desktop\QALA_Atlas\codex-work\qa-v025-review2`, ветка `codex/qa-v025-review2`, исторический HEAD `e9c89288fa020070cd2dd3b3669ba2b7e310da94`. Все команды выполняются в видимом локальном чате Codex. Семь принятых roots, прежний handoff и входы используются только для чтения.

## Соответствие fixtures действующим контрактам

| Прежнее ожидание | Действующий контракт и проверка REVIEW2 |
| --- | --- |
| Искать участника по principalId в публичном списке | Сохранять точный membershipId из `/api/invitations/accept`, искать по ID, проверять email, организацию и точный scope. Публичные principalId и createdBy должны отсутствовать. |
| Chairman owner-only detail целиком равен публичному списку | Вся публичная часть detail точно равна строке списка. Разрешённые владельцу principalId и createdBy отдельно равны известным synthetic identities. Прежний 403 председателю сохранён. |
| Смена organizationId переносит существующее A | Ровно 422 MEMBERSHIP_ORGANIZATION, без изменения A, revision и D1 материалов. Для B требуется отдельное приглашение тому же principal. При двух действующих membership отсутствие выбора даёт 409 MEMBERSHIP_REQUIRED. |
| Создание B заменяет или отзывает A | B получает другой ID; A сохраняется и действует. Явные контексты workspace/export/actions/inbox/records/download изолируют материалы. Отзыв A выполняется отдельной командой. |
| member.update реактивирует отозванное A | Update сам не возвращает доступ. Новое приглашение в A и accept того же principal реактивируют прежний A.id с сохранением immutable identity и увеличением версии. B не меняется. |

Request и chairman завершают свои lifecycle и настоящий restart. Mandate сохраняет прежние проверки двух домов, history redaction, assignment/member revoke, owner return, независимого решения, future/expired, receipts и оригиналов. Полная карта — [REVIEW2_MANDATE_COVERAGE.md](REVIEW2_MANDATE_COVERAGE.md). Отрицательные assertions не заменяются диапазонами; новые точные множества и counts объяснены в карте.

## Исполнение и доказательства

Product/runtime source, app/lib/components/worker/public/drizzle, package/lock, local-project/archive/lock/package helpers и конфигурация побайтно равны REVIEW1. Меняются только три сценария, отдельные REVIEW2 QA-инструменты и документация. Worker wrappers и контрольный multi-organization suite сохранены. Новых зависимостей или миграций нет.

Новая сборка не выполняется: используется физическая копия принятого dist. Worker: 97 файлов, tree `4f24e87c12d1a286784d77ce92d11fdf094f27c01b6f0c17bc80305b935eea47`, entry `4564396c6e70b6c4b23c28a891f082dd1c9d193388a2dda04c6c91eb8e3887cd`. Client: 306 файлов, tree `6223a5fcd66ecb2b363a5ce45b740469f0a846d81e72c327c168cf43885ba48e`.

Runner `scripts/review2-qa-verify.mjs` создаёт отдельную точную копию текущих source/harness под новым `outputs/qa-r2-*`, рядом с разрешённым synthetic state и TEMP. Зависимости через junction и принятый Node используются read-only. Request/chairman хранят state/proofs рядом с tool, mandate/multi — внутри tool/outputs согласно неизменным guards. HTTP направлен только в изолированный Worker/D1/R2, outbound запрещён.

Обязательный gate: четыре полных worker suites (request, mandate, chairman, неизменённый multi), один полный npm test без fail/skip/cancel/todo, targeted lint с отделением baseline diagnostics, before/after preservation и полный source ZIP с CRC/безопасными путями/побайтовой чистой распаковкой. Фактические counts, команды/exit codes, исходники/артефакт и сырые журналы находятся во внешнем `codex-result`. Повторы и неполные попытки сохраняются отдельно и не прибавляются к числу уникальных тестов. Multi не выдаёт общего HTTP-счётчика; его число запросов не выводится из числа групп.

Статус: **локальный кандидат 0.25 REVIEW2 QA, ожидает независимой проверки по команде пользователя**. Browser HOLD, визуальная приёмка, исполнение JS в браузере, hosted authentication, production и живые данные остаются вне этого локального QA-этапа. Независимая проверка начнётся только после отдельной команды пользователя.
