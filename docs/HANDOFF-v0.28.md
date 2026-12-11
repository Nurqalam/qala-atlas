# Передача локального кандидата 0.28 R1

R1 начинается с накопленных 1113 source files / d32fa680db3dd9f1e6689e9604631e82863b660820e0a3e139e1d499de54f856. Исправляются D01–D05 завершённой независимой проверки. Версия — 0.28.0. Новый комплект, source delta относительно этих 1113 файлов, command receipts, findings resolution и ZIP находятся только в `handoff-v028/codex-result-r1`. Исходные `codex-result`, `independent-review-20261208-v028` и физическая `review-v028` неизменяемы.

Существующий retained исправляется узко через authenticated versioned API после приватного native backup. У процедуры есть проверки ожидаемых значений, no-op, конфликтов и продолжения частично выполненной коррекции; reset/reseed и замена полной базы запрещены. Обычный launcher не применяет коррекцию. Все прежние IDs, пароли, истории и 47 originals сохраняются; текущая крыша Т-4 изменяется без переписывания старого снимка data review.

Координатору следует независимо повторить восемь маршрутов домов/дочерних записей, 19 поддержанных case links и девять переходов к родительскому контексту, затем проверить retained receipt, права двух ограниченных аккаунтов и восстановление. Browser и Linux/Docker требуют собственных фактических receipts; HTTP/AST не заменяют наблюдение экранов. Развёртывание не выполняется.

## Исходная передача 0.28

База 0.27 принята как LOCAL_ACCEPTED_WITH_PENDING_BROWSER_LINUX_GATES в пределах независимого решения от 08.12.2026. Точная накопленная база: 1028 файлов / d208fcc82948f0000eed46e7b1f7a9f27e65c52b54e2f79661e200d49f9f3001. Исторический HEAD не заменяет её.

Исходники кандидата находятся в district-v028 / codex/district-v028. Поставка, actual coverage, scope matrix, command receipts, геометрический proof и ZIP manifests — в соседнем handoff-v028/codex-result. Паролей и runtime state в поставке нет.

Сохраняемый профиль: district-v028/.selfhost-test-v028-caspian. Запуск: START_CASPIAN.cmd; вход http://127.0.0.1:3028/admin/login и /login. Приватный LOCAL_TEST_CREDENTIALS.json остаётся только в профиле. Инструкция: docs/CASPIAN_DISTRICT.md.

В data archive разрешены только две дополнительные записи CASPIAN_PROFILE.json и CASPIAN_COVERAGE.json с проверкой схемы, размера, SHA и workspace; неизвестные entries отклоняются. Plaintext credentials исключены. Восстановленная цель использует сохранённые auth hashes и не требует повторного seed при отсутствии приватного credentials-файла.

Проверяющий должен сопоставить source и artifact hashes из конкретных receipts, проверить текущий профиль и обе проекции карты, доступ офиса отдельно от магазина, original/галерею и сохранённое изменение. HTTP и callback тесты не являются визуальной приёмкой. Linux image и сервер 89.207.251.157 этим локальным заданием не развёртываются. Commit/merge/push/deploy не выполняются.
