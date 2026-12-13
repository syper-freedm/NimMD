# NimMD

Быстрый лёгкий просмотрщик и редактор Markdown для macOS 14+. По пробелу в Finder файл сразу показывается
отформатированным: NimMD сам определяет диалект Markdown и расширения. Одно Rust-ядро
обслуживает и приложение, и Quick Look, поэтому документ выглядит одинаково.

## Установка

1. Откройте доверенный `NimMD.dmg` для вашего Mac и перетащите NimMD в папку
   «Программы». Установочный образ можно [собрать из исходников](#сборка-из-исходников).
2. Извлеките образ и откройте NimMD из папки «Программы».
3. Сборка использует ad-hoc подпись. Если macOS блокирует первый запуск
   доверенной копии, откройте «Системные настройки → Конфиденциальность и
   безопасность», нажмите «Все равно открыть» и подтвердите запуск. [Инструкция Apple по Gatekeeper](https://support.apple.com/ru-ru/102445).

Откройте документ через «Открыть в программе → NimMD» или перетащите его на окно
приложения. Для быстрого просмотра выделите файл в Finder и нажмите пробел.
Уведомления о сторонних компонентах доступны в меню «NimMD → О NimMD → Лицензии».

### NimMD по умолчанию для .md

Выделите файл `.md` в Finder и нажмите ⌘I («Свойства»). В разделе «Открывать
в программе» выберите NimMD, нажмите «Изменить все» и подтвердите выбор для
всех файлов этого типа. После этого двойной щелчок по Markdown и кнопка
«Открыть в NimMD» в Quick Look открывают файл в редакторе.

## Сборка из исходников

Понадобятся полный Xcode, стабильный Rust через rustup, `make`, Node.js 26
и pnpm 12.21.0. Для упаковки установите cbindgen и cargo-about.

```sh
cargo install --locked cbindgen --version 0.29.4
cargo install --locked cargo-about --version 0.9.3 --features cli
```

Для подписи архива передайте `TAURI_SIGNING_PRIVATE_KEY_PATH` с абсолютным
путём к закрытому ключу или `TAURI_SIGNING_PRIVATE_KEY` с самим ключом.
Для зашифрованного ключа задайте `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`. Для
локальной сборки и проверки создайте отдельный ключ вне репозитория.

```sh
make release-local
```

Или с постоянным ключом подписи:

```sh
make release SIGNING_KEY=/абсолютный/путь/к/updater.key
```

Для проверки подписи используйте открытый ключ `$signing_dir/updater.key.pub`.
Храните закрытый ключ и `generate.log` вне репозитория.

Готовые файлы появляются в `target/macos-release/<rust-target>/`
(`aarch64-apple-darwin` для Apple Silicon или `x86_64-apple-darwin` для Intel).
Каталог содержит `NimMD.app` с Quick Look, `NimMD.app.tar.gz` и его подпись
`NimMD.app.tar.gz.sig`, а также установочный образ `NimMD.dmg`.
Порядок проверки описан в [чек-листе выпуска](docs/manual-checks.md#приёмка-выпуска-macos).

### Автообновление и выпуск по тегу

Публичный ключ выпуска лежит в `apps/desktop/src-tauri/tauri.conf.json`
(`plugins.updater.pubkey`), закрытый — только в секрете CI `TAURI_SIGNING_PRIVATE_KEY`.
Файл закрытого ключа хранит сопровождающий вне репозитория, например
`~/.config/nimmd/updater.key`; секрет задаётся командой `gh secret set TAURI_SIGNING_PRIVATE_KEY`.
Локальный временный ключ по-прежнему годится для сборки артефактов, но такая подпись
не совпадёт с ключом внутри приложения, и как обновление она не установится.

Выпуск запускает тег `vX.Y.Z`, равный `v` и версии из `tauri.conf.json`
([release.yml](.github/workflows/release.yml)). Создать тег и при необходимости
отправить его в `origin` можно командой:

```sh
make release-tag                              # локальный аннотированный тег vX.Y.Z
make release-tag VERSION=0.10.0 NOTES="…"     # проверить версию и задать заметки релиза
make release-tag PUSH=1                       # создать тег и отправить его в origin
```

Он собирает подписанный `NimMD.dmg`
и публикует вместе с `NimMD.app.tar.gz`, `NimMD.app.tar.gz.sig` и `latest.json`,
который читает приложение. В манифесте одна платформа — та, на которой собран тег:
`macos-latest` даёт Apple Silicon (`darwin-aarch64`), отдельный выпуск Intel в v1 не собирается.
Проверка на dev-сборке — в
[чек-листе](docs/manual-checks.md#автообновление-на-dev-сборке).

## Структура

- `crates/nimmd-core` — ядро: Markdown и файлы данных в HTML ([README](crates/nimmd-core/README.md)).
- `crates/nimmd-assets` — безопасное чтение картинок, на которые ссылается документ.
- `crates/nimmd-ffi` — интерфейс Rust-ядра для расширения Quick Look.
- `apps/desktop` — приложение Tauri 2 с режимами просмотра и редактирования.
- `apps/macos-quicklook` — расширение Quick Look на Swift.
- `packages/theme` — CSS тем и подсветки, скрипты инициализации KaTeX и Mermaid.
- `packages/vendor` — сборка KaTeX и Mermaid без сети в рантайме.

## Команды

```sh
make help          # список всех команд Makefile
make test          # тесты Rust, скриптов и frontend (Vitest)
make lint          # форматирование, clippy, semgrep, лицензии, секреты, CI
make bench         # замеры рендера (criterion)
make vendor        # собрать KaTeX и Mermaid в packages/vendor/dist
make desktop-check # cargo check приложения и сборка frontend
make release       # собрать релиз macOS (ключ из env или SIGNING_KEY=/путь)
make release-local # собрать релиз macOS локально с временным ключом
make release-tag   # создать тег vX.Y.Z (VERSION=, NOTES=, PUSH=1)
```

## Приложение

Для приложения закреплены Tauri 2.12.7, tauri-build 2.7.6 и Tauri CLI 2.12.4.
Для `nimmd-desktop` объявлен MSRV 1.90, для workspace и ядра — 1.85.
Проект использует TypeScript 6.0.3, совместимый с текущим typescript-eslint.

```sh
make desktop-deps
pnpm -C apps/desktop tauri dev -- -- file.md
pnpm -C apps/desktop tauri dev -- -- --view file.md
pnpm -C apps/desktop tauri build --debug --no-bundle
```

Каждый файл получает отдельное окно с именем файла в заголовке.
Повторное открытие поднимает уже открытое окно и сохраняет его режим.

После сборки `target/debug/nimmd file.md` выбирает редактирование,
`target/debug/nimmd --view file.md` — просмотр. Для имени с дефисом используйте
`nimmd -- -file.md`. CLI принимает один файл. Без аргументов открывается или
активируется пустое окно. В том же сеансе macOS повторный вызов передаёт запрос
работающему NimMD. Относительный путь разрешается в каталоге вызывающего процесса.
Если CLI не дождался ответа после отправки запроса, открытие ещё может завершиться.
Проверьте окна NimMD перед повтором команды.

Режим просмотра форматирует Markdown (`.md`, `.markdown`, `.mdown`, `.mkd`), TOML,
YAML (`.yaml`, `.yml`), JSON и CSV и показывает `.txt` как обычный текст. Неизвестное
расширение обрабатывается как Markdown. Markdown без флага `--view`, из Finder
или при перетаскивании открывается в редакторе. Сохранение выполняется по ⌘S; при
несохранённых правках в кнопке закрытия окна отображается точка, а при закрытии
запрашивается подтверждение.

Штатные сборка и запуск через Tauri подготавливают KaTeX, Mermaid и шрифты по
пути `/vendor/`. Просмотр формул и диаграмм работает без сети. Просмотрщик
загружает локальные картинки из каталога документа и его вложенных каталогов.
На одну картинку отведено 5 МиБ, на уникальные картинки в одном окне — 20 МиБ.
Для удалённых и недоступных картинок показывается текст. Ссылки на сайты и
почтовые адреса открываются в системном приложении, якоря — в текущем окне.

Конфиг Tauri собирает `NimMD.app` для macOS 14 и новее. `bundle.fileAssociations` генерирует
`CFBundleDocumentTypes`: Markdown — `Editor`, TOML/YAML/JSON/CSV/текст — `Viewer`.
CI на macOS проверяет сборку приложения, тесты, производительность ядра и линтеры.
