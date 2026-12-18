# AGENTS.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Что это

NimMD — быстрый лёгкий просмотрщик и редактор Markdown для macOS. Цель — одно Rust-ядро `nimmd-core`
для двух хостов: `NimMD.app` (Tauri 2 + редактор на TS/CodeMirror 6, ядро в том же процессе)
и Quick Look-расширение на Swift (через C ABI `nimmd-ffi`). В репозитории есть ядро,
`nimmd-assets`, каркас `apps/desktop`, тема и сборка KaTeX и Mermaid.

Источники истины (локальные, `docs/` в `.gitignore`):

- спек: `docs/superpowers/specs/2026-10-19-nimmd-design.md` — в коде и комментариях на него
  ссылаются как «спек 5.1», «спек 6» и т. п.; раздел 7 — целевая структура репозитория;
- план ядра: `docs/superpowers/plans/2026-10-19-nimmd-core.md` (Task 0…N, «Global Constraints»);
- ADR: `docs/adr/`.

## Команды

```sh
make test          # cargo test --workspace + node --test scripts/*.test.mjs + pnpm -C apps/desktop test
make lint          # всё: fmt-check clippy doc semgrep deny vendor npm-licenses unused-deps secrets workflows frontend-lint agnix
make clippy        # cargo clippy --workspace --all-targets -- -D warnings
make snap          # принять снапшоты insta (cargo install cargo-insta); insta подключат к ядру в Task 3 плана
make vendor        # собрать KaTeX и Mermaid в packages/vendor/dist (нужен npm-реестр)
make release       # собрать релиз macOS (TAURI_SIGNING_PRIVATE_KEY* или SIGNING_KEY=/путь)
make release-local # локальная сборка релиза macOS с временным ключом
make release-tag   # создать тег vX.Y.Z из Cargo.toml и отправить в origin (опционально: NOTES=)
cargo test -p nimmd-core --test text strip_bom   # один тест: файл tests/text.rs, фильтр по имени
cargo fmt --all
```

`make lint` требует установленных `semgrep`, `cargo-deny`, `cargo-machete`, `gitleaks`,
`actionlint`, `zizmor`, `pnpm`, `agnix` и сети (`vendor` ставит пакеты из npm, `deny` качает базу RustSec).
В CI на push в ветки запускаются лёгкие проверки на Ubuntu (ядро Rust, frontend, скрипты, безопасность); macOS-проверки и бенчмарк выполняются локально и в Tart ВМ, а сборка выпуска macOS — в `release.yml`.

### Тестирование в виртуальной машине

Для тестов NimMD на macOS используй в Tart ВМ `nimmd-acceptance`, клонированную из
`clean-macos`. ВМ `clean-macos` служит только источником клонов. Не запускай в ней
тесты и не устанавливай в неё тестовые сборки NimMD. Для чистого прогона создай
свежий клон из `clean-macos` и проводи проверку в клоне.

## Инварианты (ловятся линтерами — не обходить)

- `nimmd-core`: `#![forbid(unsafe_code)]`, никакого `std::fs/net/process` (правило
  `nimmd-core-no-io`): строка на входе, результат на выходе. Ресурсы (KaTeX, mermaid.js) — без сети.
- Паника в ядре роняет Quick Look: `unwrap`/`expect`/`panic!`/`todo!` в рабочем коде запрещены
  workspace-линтами (в тестах разрешены через `clippy.toml`). В `text.rs` дополнительно
  запрещены индексация и срезы строк — функции тотальны на любом входе.
- Документ недоверенный: comrak только с `render.unsafe_ = false`; Mermaid только с
  `securityLevel: 'strict'`; KaTeX только с `trust: false`; в DOM — без `innerHTML` и подобных;
  CSP WebView не ослабляется; WebView не получает плагины `fs/shell/process/http`. Все правила —
  в `.semgrep.yml`.
- `unsafe` — только в будущих `nimmd-ffi` и `apps/desktop/src-tauri/src/platform/`, с `// SAFETY:`.
  Интеграция с macOS живёт в `apps/desktop/src-tauri/src/platform/`,
  `apps/macos-quicklook/` и `scripts/*-macos.sh`.
- clippy `pedantic` + `-D warnings`. Правило ослабляется только точечным `#[allow(...)]` или
  `nosemgrep: <id>` с причиной рядом.
- Лицензии: белый список в `deny.toml` общий для crates и npm (`scripts/check-npm-licenses.mjs`).
  В `packages/vendor` elkjs исключён override'ом в `pnpm-workspace.yaml`; `ignore-scripts=true`.

## Поведение ядра (план, «Global Constraints»)

- Вход — UTF-8; BOM отрезается, стиль переносов (`\n`/`\r\n`) определяется и возвращается хосту.
- Больше 10 МБ (`text::MAX_BYTES`) рендерятся первые 10 МБ по границе символа, `truncated = true`.
- Ключ `markdown:` во frontmatter побеждает эвристику детектора диалекта.
- HTML-фрагмент не зависит от `Profile`: от профиля зависят только подключаемые скрипты и
  поле `Rendered.profile`, поэтому ошибка детектора не портит отображение.
- Порог: рендер файла 1 МБ ≤ 100 мс на Apple Silicon: `make bench-check` (тест `crates/nimmd-core/tests/perf.rs`), замеры — `make bench` (criterion).

## Соглашения

- Тексты, комментарии, doc-комментарии, сообщения коммитов — на русском (идентификаторы — нет).
- В проекте один разработчик, работа ведётся без PR (напрямую в ветках и `main`); CI работает по `push`, а не по `pull_request`.
- Коммиты: `feat(#N): …`, `chore(#N): …`, где `#N` — issue в `syper-freedm/NimMD`.
- Тесты ядра — интеграционные, в `crates/nimmd-core/tests/<модуль>.rs`.
- Rust 2024 edition, stable toolchain, MSRV 1.85.

При проверке проекта используй применимые инструменты и команды из `.agents/code-checks.toml`: сначала сверь их с конфигурацией проекта и существующими проверками, не дублируй запуски, учитывай условия и побочные эффекты, а в отчёте указывай результаты, ошибки и причины пропуска. Устраняй найденные проблемы и проводи повторную проверку.
