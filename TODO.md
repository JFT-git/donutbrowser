# TODO

## P1
- [ ] Сертификат Apple Developer ID и нотаризация: без них macOS требует «Всё равно открыть».
- [ ] Удалить неиспользуемую упаковку upstream: `scripts/publish-*.sh`, `scripts/update-portable.ps1`, `scripts/build-macos-dmg.sh`, `packaging/flatpak`, `snap/`, `flake.nix`.
- [x] Локальный API: `run`, `kill`, `open-url`, `batch/*` работают для Chromium без тарифа.
- [ ] Вернуть «Отправить отзыв» с отправкой на JFT Server (сейчас отключено: отправляло в облако вендора).
- [x] Chromium в REST API, шаблонах и массовом создании профилей.
- [ ] Chromium в MCP, менеджере cookies, импорте профилей и агентских эндпоинтах (сейчас они завязаны на команды CDP Wayfern).
- [ ] Ссылки-подписки (`https://…`) для VLESS и других протоколов.
- [x] Шифровать учётные данные прокси с миграцией существующих файлов.
- [ ] Хранить ключ установки в системном keychain (macOS Keychain / Credential Manager / Secret Service).
- [ ] Импорт прокси из CSV; срок действия подключения и уведомление.
- [ ] Отдельный порт локального API по умолчанию (сейчас 10108, как у Donut).
- [ ] Переименовать строку лога `Donut started` → `JFT Browser started` (с обновлением тестов/доков).

## P2
- [ ] Запустить Docker-стек `deploy/` целиком и проверить HTTPS, SeaweedFS, Grafana, скрипты.
- [ ] `jft-server`: шифрование TOTP-секретов, Valkey для rate limit, реестр расширений.
- [x] Enterprise-вход в desktop-приложении, получение sync-токена от JFT Server.
- [ ] Переводы строк Enterprise-входа на de/es/fr/ja/ko/pt/tr/vi/zh (сейчас английский текст).
- [ ] Политики организации (обязательный маршрут, запрет прямого подключения) из JFT Server.

## P3
- [x] Локальный Cookie Bot.
- [ ] Cookie Bot: открыть UI в запущенном приложении, прогнать `pnpm e2e:entities`; удалить мёртвые motion-тесты вендорского Cookie Bot.
- [ ] Swagger UI и `/api/v1` для локального API; квоты и права API-ключей.
- [ ] Переименовать SDK (`jftbrowser`, `@jft/sdk`).
- [ ] Корпоративные allow/deny-списки расширений.

## P4–P5
- [x] Web Admin Panel.
- [ ] Собрать образ Caddy с панелью и поднять Docker-стек; QR-код для TOTP в панели.
- [ ] CPU/RAM на профиль, очередь и задержка запусков.
- [x] JFT-workflows созданы. - [ ] Прогнать их на GitHub (включить Actions в форке), настроить секреты подписи.
- [ ] Проверка цифровой подписи обновлений.
