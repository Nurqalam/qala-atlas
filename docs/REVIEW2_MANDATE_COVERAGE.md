# 0.25 REVIEW2 QA — карта сценария оснований полномочий

Это актуализация HTTP fixture, а не изменение правил продукта. Принятые Worker, API, stored validators, migrations, membership-store и архивные helpers остаются побайтно прежними. Версия приложения — 0.25.0. Итог REVIEW2 требует отдельной независимой проверки по команде пользователя.

## Исправленные ожидания fixture

| Прежнее ожидание | Действующий контракт | Утверждения в обновлённом сценарии |
| --- | --- | --- |
| Найти участника по публичному principalId | Список скрывает principalId и createdBy; accept возвращает точный membershipId | ID сохраняется из успешного accept; список ищется по ID; точно проверяются email, организация, дома, модули, роль и отсутствие закрытых полей |
| Успешно изменить organizationId существующего A | Для другой организации требуется отдельное приглашение | Обе прежние попытки переноса дают ровно 422 MEMBERSHIP_ORGANIZATION; полный owner-detail A, workspace revision и D1 mandate/event/receipt bytes неизменны |
| Старые материалы скрываются после «переноса» A | Представительства A и B независимы | Приглашение тому же email в B создаёт другой ID, сохраняя A. B видит разрешённый дом, но не основание A, его ID/private basis, permissions, inbox и backlinks; A продолжает видеть прежние материалы |
| Выбор контекста можно опустить при двух memberships | Нужен один точный membership | Workspace и export без выбора возвращают ровно 409 MEMBERSHIP_REQUIRED; неизвестный или чужой selector — 403 MEMBERSHIP_ACCESS; явный отозванный A не переходит на B |
| Смена организации даёт владельцу право вернуть старые материалы | Возврат проверяется после настоящего отзыва A | Отдельная поданная запись A, явный revoke A при действующем B, checkMaterials=false/returnMaterials=true; checked даёт 403 MANDATE_ACCESS без записи; returned сохраняет прежний history-prefix; B не получает уведомление A |
| member.update снова включает A | Отозванный доступ подключается новым приглашением | update даёт 409 CONFLICT без изменений; accept приглашения в A сохраняет id/organizationId/validFrom/createdBy/principalId/email, увеличивает version и снимает revokedAt; B неизменен |
| В конце четыре membership | У того же principal появилось отдельное B | Точное множество из пяти принятых IDs хранится в checkpoint и проверяется при каждом полном чтении. Реактивация не создаёт шестой ID |

Тестовый транспорт применяет selector из явного контекста к workspace, action/inbox POST, export, records и download через один request helper. Для owner и own selector не отправляется. A и B используют одинаковые synthetic principal/email и разные membershipId; это не новые аккаунты и не изменение прав.

## Закрытый хвост и restart

| Проверяемая граница | Сохранённое/добавленное доказательство |
| --- | --- |
| Представительство по двум самостоятельным домам | functionKind=representative, basisKind=other, checked, точные houseIds и multiHouseBasis; records дома 18 содержит собственный original и не содержит original дома 19, и наоборот |
| Отзыв закрепления организации | Предусмотренный отказ checked и неизменный D1; returned с точным прежним history-prefix; скрытие от участника; после восстановления закрепления его returned notice доступно |
| Историческая приватность | Downscope limited до дома 18 скрывает старые basis/decision secrets, дом 19 и document ID в ответе/export, выставляет historyRestricted; owner сохраняет полную историю, D1 не переписан, чужой original даёт 404 |
| Отзыв другого участника | Workspace/export/download запрещены; запись остаётся у owner; owner может вернуть, но не подтвердить; history-prefix прежний, stale version даёт 409 CONFLICT |
| Точность основного материала | history.length === version; ровно три submitted и два checked; итоговое termState=terminated и прежняя причина; самопроверка owner запрещена; future/expired отдельны; квитанции персональны |
| Возвращённые материалы с утраченными полномочиями | Ровно ноль checked у записей после отзыва A, отзыва assignment и отзыва другого участника |
| Точный итог реестра | Девять конкретных mandate IDs: main, owner, future, expired, revoked, neutralRepresentative, orgChanged (теперь явный отзыв A), assignmentRevoked, historical |
| Точность событий и квитанций | 17 events: семь main; по два neutralRepresentative, orgChanged, assignmentRevoked, historical и revoked; owner self-submit не создаёт событие для самого себя. Две прежние receipt rows. B/реактивация не создают новый mandate/event/receipt |
| Настоящий перезапуск | Прежний wrapper уничтожает Miniflare, создаёт новый с тем же изолированным D1/R2 и снова вызывает assertFinalState, assertReviewRegressions, snapshot |
| Сравнение после restart | Точный D1 snapshot с исходными payload strings; owner/A/B/limited/otherManager workspace и export hashes, mandates/permissions/inbox/unreadCount; точное множество memberships и A/B owner-detail hashes; длина и SHA-256 всех трёх R2 originals |

HTTP-счётчик увеличивается перед каждым фактическим transport вызовом; run и verify-restart сохраняют независимые значения. Предусмотренные отрицательные ответы включены. Это число HTTP-вызовов, не число уникальных функций.

Полный обновлённый сценарий содержит 31 группу run и четыре группы verify-restart. На первом собственном targeted запуске 4 декабря 2026 года обе фазы прошли, 275+41=316 HTTP, wrapper child exit0, cleanup0. Эта промежуточная попытка не является конечным gate: общий runner отметил sourceStable=false из-за одновременно изменявшейся QA-документации/runner. Она сохранена отдельно в outputs/qa-r2-md01-mx8u41c6-9e5c. Окончательный повтор после фиксации всех QA-исходников и его идентичности приводятся в новом handoff review2/codex-result.

Браузерный runtime, реальный вход и production не использовались; внешняя сеть из изолированного Worker отключена. Независимая приёмка REVIEW2 этим документом не объявляется.
