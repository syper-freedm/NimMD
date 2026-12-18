# NimMD

Быстрый лёгкий просмотрщик и редактор Markdown для macOS 14+. По пробелу в Finder
файл сразу показывается отформатированным: NimMD сам определяет диалект Markdown
и расширения. Одно Rust-ядро обслуживает и приложение Tauri 2, и расширение
Quick Look, поэтому документ выглядит одинаково.

**Навигация:**
[Выпуск нового релиза](#выпуск-нового-релиза) ·
[Подготовка среды разработки](#подготовка-среды-разработки) ·
[Сборка из исходников](#сборка-из-исходников) ·
[Основные команды](#основные-команды) ·
[Установка](#установка) ·
[Структура репозитория](#структура-репозитория)

---

## Выпуск нового релиза

### Как работает автообновление

1. Через 5 секунд после открытия документа (далее — раз в сутки или вручную
   через «Проверить обновления…») установленный NimMD запрашивает манифест по
   адресу из [`apps/desktop/src-tauri/tauri.conf.json`](apps/desktop/src-tauri/tauri.conf.json):
   `https://github.com/syper-freedm/NimMD/releases/latest/download/latest.json`.
2. Манифест `latest.json` содержит версию `X.Y.Z`, текст для окна «Что нового»
   (до 4000 символов из сообщения аннотированного тега, показывается как обычный
   текст) и объект `platforms.darwin-aarch64` со ссылкой на `NimMD.app.tar.gz`
   и подписью из `NimMD.app.tar.gz.sig`.
3. Плагин updater (`requireSignedVersion: true`) примет обновление только при
   одновременном выполнении всех условий:
   - версия в `latest.json` строго выше версии установленного приложения;
   - архив `NimMD.app.tar.gz` подписан **боевым закрытым ключом**, пара к
     которому записана в `plugins.updater.pubkey` в `tauri.conf.json`;
   - релиз в GitHub опубликован как обычный (не Draft и не Pre-release), иначе
     `releases/latest/download/latest.json` указывает на предыдущий выпуск;
   - в `latest.json` присутствует платформа пользователя (в v1 workflow
     [release.yml](.github/workflows/release.yml) собирает на `macos-latest`
     для Apple Silicon — `aarch64-apple-darwin` → `darwin-aarch64`).

### Разовая настройка ключей и секрета GitHub

Открытый ключ уже зафиксирован в
[`apps/desktop/src-tauri/tauri.conf.json`](apps/desktop/src-tauri/tauri.conf.json)
(`plugins.updater.pubkey`). Закрытый ключ должен храниться у сопровождающего вне
репозитория (например, `~/.config/nimmd/updater.key`) и быть загружен в секрет
репозитория:

```sh
gh secret set TAURI_SIGNING_PRIVATE_KEY < ~/.config/nimmd/updater.key
```

> [!IMPORTANT]
> Workflow [release.yml](.github/workflows/release.yml) передаёт пустой
> `TAURI_SIGNING_PRIVATE_KEY_PASSWORD=""`, поэтому закрытый ключ в секрете
> GitHub должен быть без пароля. При смене пары ключей пользователи со старым
> `pubkey` не смогут обновиться автоматически и должны будут скачать новый
> `NimMD.dmg` вручную.

### Пошаговый выпуск через GitHub Actions (основной способ)

1. **Поднимите версию `X.Y.Z` в корневом [`Cargo.toml`](Cargo.toml)** — это
   единственный источник версии в проекте (строго три числа без суффиксов
   `-rc`/`-beta`, требование триггера `v[0-9]+.[0-9]+.[0-9]+` в
   [release.yml](.github/workflows/release.yml) и
   [`scripts/latest-json.mjs`](scripts/latest-json.mjs)):

   ```toml
   [workspace.package]
   version = "X.Y.Z"
   ```

   Все крейты workspace (`nimmd-core`, `nimmd-assets`, `nimmd-ffi`,
   `nimmd-desktop`), конфиг Tauri, `latest.json` и расширение Quick Look
   получают версию автоматически из этой строки. Обновите `Cargo.lock`:

   ```sh
   cargo check --workspace
   ```

2. **Проведите локальные проверки перед коммитом:**

   ```sh
   make test
   make desktop-check
   make quicklook-check
   make lint
   ```

3. **Зафиксируйте изменение версии и отправьте в `main`:**

   ```sh
   git add -A
   git commit -m "chore(#N): подготовить выпуск X.Y.Z"
   git push origin main
   ```

4. **Создайте и отправьте тег релиза `vX.Y.Z`:**

   ```sh
   make release-tag
   # или с заметками для окна «Что нового»:
   make release-tag NOTES="Краткий список изменений для окна «Что нового»."
   ```

   Команда `make release-tag` сама берёт версию из `Cargo.toml`, проверяет
   актуальность `Cargo.lock` и чистоту рабочего дерева Git, создаёт
   аннотированный тег `vX.Y.Z` и сразу отправляет его в `origin`. Сообщение тега
   попадёт в поле `notes` файла `latest.json`.

5. **Дождитесь завершения workflow [Release](.github/workflows/release.yml) и
   проверьте публикацию:**
   - убедитесь, что в GitHub Releases у `vX.Y.Z` приложены 4 файла: `NimMD.dmg`,
     `NimMD.app.tar.gz`, `NimMD.app.tar.gz.sig` и `latest.json`;
   - убедитесь, что релиз не помечен как Draft или Pre-release;
   - проверьте доступность опубликованного манифеста:

   ```sh
   gh release view vX.Y.Z
   curl -fsSL https://github.com/syper-freedm/NimMD/releases/latest/download/latest.json
   ```

### Ручная сборка и публикация в GitHub Releases

Запасной способ, если нужно собрать и опубликовать релиз с локального Mac:

1. На чистом коммите с уже созданным аннотированным тегом `vX.Y.Z` соберите
   подписанный комплект артефактов боевым ключом выпуска (для зашифрованного
   ключа дополнительно передайте `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`):

   ```sh
   make release SIGNING_KEY=/абсолютный/путь/к/updater.key
   ```

   Артефакты появятся в `target/macos-release/<rust-target>/`
   (`aarch64-apple-darwin` или `x86_64-apple-darwin`).

2. Сформируйте манифест `latest.json` из сообщения тега:

   ```sh
   TAG=vX.Y.Z
   TARGET=$(rustc -vV | sed -n 's/^host: //p')
   DIR="target/macos-release/$TARGET"
   git for-each-ref --format='%(contents)' "refs/tags/$TAG" > "$DIR/notes.txt"
   node scripts/latest-json.mjs "$TAG" "$TARGET" "$DIR/NimMD.app.tar.gz.sig" "$DIR/notes.txt" > "$DIR/latest.json"
   ```

3. Опубликуйте релиз в GitHub (без флагов `--draft` и `--prerelease`):

   ```sh
   gh release create "$TAG" --verify-tag --generate-notes \
     --title "NimMD ${TAG#v}" \
     "$DIR/NimMD.dmg" "$DIR/NimMD.app.tar.gz" "$DIR/NimMD.app.tar.gz.sig" "$DIR/latest.json"
   ```

### Если автообновление не срабатывает — что проверить

- В `latest.json` версия строго больше текущей версии у пользователя, а
  платформа `darwin-aarch64` присутствует в блоке `platforms`.
- Релиз опубликован как обычный (не Draft и не Pre-release), и адрес
  `https://github.com/syper-freedm/NimMD/releases/latest/download/latest.json`
  возвращает JSON новой версии.
- Архив `NimMD.app.tar.gz` подписан тем же закрытым ключом, что соответствует
  `plugins.updater.pubkey` в `tauri.conf.json` (а не временным ключом из
  `make release-local`).
- У пользователя открыт хотя бы один документ (в пустом окне автопроверка сама
  не запускается) либо нажата кнопка «Проверить обновления…» в меню приложения.
- Для отладки автообновления на локальной сборке используйте
  [чек-лист проверки на dev-сборке](docs/manual-checks.md#автообновление-на-dev-сборке).

---

## Подготовка среды разработки

### Системные требования и инструменты

- **macOS 14+** и полный **Xcode** с принятой лицензией и Command Line Tools
  (включают GNU `make`, `xcodebuild`, `codesign`, `hdiutil`).
- **Rust** через `rustup` — канал `stable` с компонентами `rustfmt` и `clippy`
  (закреплено в [`rust-toolchain.toml`](rust-toolchain.toml); MSRV для
  workspace и `nimmd-core` — 1.85, для `nimmd-desktop` — 1.90).
- **Node.js 26** (в CI используется `26.13.0`) и **pnpm 12.21.0**:

  ```sh
  npm install --global pnpm@12.21.0
  ```

- **Инструменты упаковки** (нужны для `make quicklook-check`, `make release` и
  `make release-local`):

  ```sh
  cargo install --locked cbindgen --version 0.29.4
  cargo install --locked cargo-about --version 0.9.3 --features cli
  ```

- **Инструменты для полного `make lint`, снапшотов и работы с GitHub**
  (по необходимости): `cargo-deny`, `cargo-machete`, `zizmor`, `agnix-cli`,
  `semgrep`, `gitleaks`, `actionlint`, `cargo-insta`, `gh`.

### Первичная настройка и запуск для разработки

```sh
make desktop-deps                                    # зависимости frontend из lockfile
make vendor                                          # собрать KaTeX и Mermaid без elkjs
make test                                            # тесты Rust, скриптов и frontend
pnpm -C apps/desktop tauri dev -- -- README.md       # открыть в режиме редактора
pnpm -C apps/desktop tauri dev -- -- --view README.md # открыть в режиме просмотра
```

---

## Сборка из исходников

Для **локальной проверки** сборки и артефактов без боевого ключа используйте:

```sh
make release-local
```

Команда устанавливает зависимости frontend, генерирует одноразовый временный
ключ во временном каталоге и запускает полную сборку macOS. Подпись временным
ключом не совпадает с `plugins.updater.pubkey` в `tauri.conf.json`, поэтому
собранный так архив не установится как автообновление на установленную у
пользователей копию.

Для сборки с **постоянным ключом** подписи:

```sh
make release SIGNING_KEY=/абсолютный/путь/к/updater.key
```

Также ключ можно передать через `TAURI_SIGNING_PRIVATE_KEY` или
`TAURI_SIGNING_PRIVATE_KEY_PATH` (и `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` для
зашифрованного ключа).

Готовые файлы появляются в `target/macos-release/<rust-target>/`
(`aarch64-apple-darwin` на Apple Silicon или `x86_64-apple-darwin` на Intel):

- `NimMD.app` — бандл приложения со вложенным `NimMDQuickLook.appex`;
- `NimMD.app.tar.gz` и `NimMD.app.tar.gz.sig` — архив обновления и его подпись;
- `NimMD.dmg` — установочный образ.

Порядок ручной проверки артефактов и установки описан в
[чек-листе выпуска](docs/manual-checks.md#приёмка-выпуска-macos).

Для быстрой отладочной сборки приложения без создания `.app`/`.dmg`:

```sh
pnpm -C apps/desktop tauri build --debug --no-bundle
```

---

## Основные команды

| Команда                | Назначение                                                                                                                                               |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `make help`            | Показать все цели `Makefile` с описанием                                                                                                                 |
| `make version`         | Вывести текущую версию проекта из `Cargo.toml`                                                                                                           |
| `make test`            | Тесты Rust (`cargo test --workspace`), скриптов (`scripts/*.test.mjs`) и frontend (Vitest)                                                               |
| `make desktop-check`   | `cargo check -p nimmd-desktop` и сборка frontend (`tsc` + `vite build`)                                                                                  |
| `make quicklook-check` | Сборка `nimmd-ffi`, генерация заголовка и сборка `NimMDQuickLook.appex`                                                                                  |
| `make lint`            | Все проверки: `fmt-check`, `clippy`, `doc`, `semgrep`, `deny`, `vendor`, `npm-licenses`, `unused-deps`, `secrets`, `workflows`, `frontend-lint`, `agnix` |
| `make bench`           | Бенчмарк рендера ядра (`criterion`)                                                                                                                      |
| `make bench-check`     | Проверка порога производительности: 1 МиБ ≤ 100 мс × `NIMMD_BENCH_FACTOR`                                                                                |
| `make vendor`          | Собрать бандлы KaTeX и Mermaid в `packages/vendor/dist`                                                                                                  |
| `make release`         | Собрать подписанный релиз macOS (ключ из env или `SIGNING_KEY=/путь`)                                                                                    |
| `make release-local`   | Собрать релиз macOS локально с временным ключом                                                                                                          |
| `make release-tag`     | Создать аннотированный тег `vX.Y.Z` из `Cargo.toml` и отправить в `origin` (опционально: `NOTES=`)                                                       |

---

## Установка

1. Откройте доверенный `NimMD.dmg` для вашего Mac и перетащите NimMD в папку
   «Программы». Образ можно [собрать из исходников](#сборка-из-исходников).
2. Извлеките образ и запустите NimMD из папки «Программы».
3. Сборка использует ad-hoc подпись. Если macOS блокирует первый запуск,
   откройте «Системные настройки → Конфиденциальность и безопасность», нажмите
   «Все равно открыть» и подтвердите запуск
   ([инструкция Apple по Gatekeeper](https://support.apple.com/ru-ru/102445)).

Уведомления о сторонних компонентах доступны в меню
«NimMD → О NimMD → Лицензии».

### NimMD по умолчанию для .md

Выделите файл `.md` в Finder и нажмите ⌘I («Свойства»). В разделе «Открывать
в программе» выберите NimMD, нажмите «Изменить все» и подтвердите выбор для
всех файлов этого типа. После этого двойной щелчок по Markdown и кнопка
«Открыть в NimMD» в Quick Look открывают файл в редакторе.

### CLI и поведение приложения

- `nimmd file.md` открывает файл в режиме редактирования,
  `nimmd --view file.md` — в режиме просмотра (для имени с дефисом используйте
  `nimmd -- -file.md`). Повторный вызов передаёт запрос уже работающему процессу.
- Поддерживаются просмотр и редактирование (сохранение по ⌘S, поиск по ⌘F с
  подсветкой всех совпадений и навигацией стрелками) файлов Markdown (`.md`,
  `.markdown`, `.mdown`, `.mkd`), TOML (`.toml`), YAML (`.yaml`, `.yml`), JSON
  (`.json`, `.jsonc`, `.jsonl`, `.ndjson`, `.geojson`), CSV (`.csv`), Makefile
  (`Makefile`, `GNUmakefile`, `BSDmakefile`, `.mk`, `.mak`, `.make`), Justfile
  (`Justfile`, `justfile`, `.justfile`, `.just`) и текста (`.txt`). В Quick Look
  файлы Markdown, TOML, YAML, JSON (включая `.jsonc`, `.jsonl`, `.ndjson`,
  `.geojson`), Makefile (`public.make-source`) и Justfile (`.just`, `.justfile`)
  открываются с оформлением и подсветкой; файлы `Justfile` без расширения macOS
  определяет как `public.data`, поэтому для них используйте открытие в NimMD
  (например, перетаскиванием или через `nimmd Justfile`). Для `.txt` сохраняется
  системный предпросмотр, а для `.csv` на новых версиях macOS встроенный
  системный Quick Look может показывать таблицу вместо расширения NimMD (кнопка
  «Открыть в NimMD» открывает файл с раскраской столбцов). Неизвестное
  расширение обрабатывается как Markdown.
- Сохранение в редакторе выполняется по ⌘S; при несохранённых изменениях в
  кнопке закрытия окна отображается точка, а при закрытии запрашивается
  подтверждение.
- Просмотр формул KaTeX, диаграмм Mermaid и подсветки синтаксиса работает
  полностью офлайн без сети. Локальные картинки загружаются только из каталога
  документа и его подкаталогов (лимит: 5 МиБ на файл, 20 МиБ на окно).

---

## Структура репозитория

- [`crates/nimmd-core`](crates/nimmd-core/README.md) — Rust-ядро рендера
  Markdown и файлов данных в HTML.
- `crates/nimmd-assets` — безопасное чтение локальных изображений рядом с
  документом.
- `crates/nimmd-ffi` — C ABI для Quick Look-расширения.
- `apps/desktop` — настольное приложение Tauri 2 с просмотрщиком (TypeScript) и
  редактором (CodeMirror 6).
- `apps/macos-quicklook` — Quick Look-расширение на Swift.
- `packages/theme` — стили тем оформления, подсветки и инициализация KaTeX /
  Mermaid.
- `packages/vendor` — сборка локальных бандлов KaTeX и Mermaid без `elkjs`.
- `scripts` — скрипты сборки macOS, лицензий, генерации `latest.json` и
  создания тегов релиза.
