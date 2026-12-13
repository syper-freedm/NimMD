test: desktop-deps
    cargo test --workspace
    node --test "scripts/*.test.mjs"
    pnpm -C apps/desktop test

# Зависимости frontend закреплены в lockfile; install-скрипты отключены в pnpm-workspace.yaml.
desktop-deps:
    pnpm -C apps/desktop install --frozen-lockfile

desktop-check: desktop-deps
    cargo check -p nimmd-desktop
    pnpm -C apps/desktop run build

# Проверка компиляции Quick Look-расширения (Swift + FFI-заголовок без подписи и DMG).
quicklook-check:
    #!/usr/bin/env bash
    set -euo pipefail
    if [[ ! -f packages/vendor/dist/katex.min.css || ! -f packages/vendor/dist/katex.min.js || ! -f packages/vendor/dist/mermaid.min.js || ! -d packages/vendor/dist/fonts ]]; then
        just vendor
    fi
    stage=$(mktemp -d)
    trap 'rm -rf "$stage"' EXIT
    target=$(rustc -vV | sed -n 's/^host: //p')
    case "$target" in
        aarch64-apple-darwin) arch=arm64 ;;
        x86_64-apple-darwin) arch=x86_64 ;;
        *) echo "Не поддерживается нативная цель Rust $target." >&2; exit 1 ;;
    esac
    target_dir=$(cargo metadata --no-deps --format-version 1 | node -p \
        'JSON.parse(require("node:fs").readFileSync(0, "utf8")).target_directory')
    cargo build --locked -p nimmd-ffi
    mkdir "$stage/ffi"
    ln -s "$target_dir/debug/libnimmd_ffi.a" "$stage/ffi/libnimmd_ffi.a"
    cbindgen --config crates/nimmd-ffi/cbindgen.toml --crate nimmd-ffi --output "$stage/ffi/nimmd_ffi.h"
    xcodebuild -project apps/macos-quicklook/NimMDQuickLook.xcodeproj \
        -scheme NimMDQuickLook -configuration Debug -destination 'generic/platform=macOS' \
        -derivedDataPath "$stage/xcode" ARCHS="$arch" ONLY_ACTIVE_ARCH=NO CODE_SIGNING_ALLOWED=NO \
        CONFIGURATION_BUILD_DIR="$stage/products" NIMMD_FFI_DIR="$stage/ffi" build
    [[ -d "$stage/products/NimMDQuickLook.appex" ]]

# Подписанный бандл, архив обновления и образ для установки на macOS.
build-macos:
    bash scripts/build-macos.sh

frontend-lint: desktop-deps
    pnpm -C apps/desktop exec tsc --noEmit
    pnpm -C apps/desktop run lint

bench:
    cargo bench -p nimmd-core

# Порог: медиана рендера каждого входа 1 МиБ ≤ 100 мс × NIMMD_BENCH_FACTOR (по умолчанию 1)
bench-check:
    cargo test --release -p nimmd-core --test perf -- --ignored --nocapture

# Установка: cargo install cargo-insta
snap:
    cargo insta test --accept -p nimmd-core

# Все проверки кода: стиль, линтеры, инварианты проекта, зависимости, секреты, CI
lint: desktop-deps fmt-check clippy doc semgrep deny vendor npm-licenses unused-deps secrets workflows frontend-lint agnix

fmt-check:
    cargo fmt --all -- --check

clippy:
    cargo clippy --workspace --all-targets -- -D warnings

# rustdoc без предупреждений: битые и приватные ссылки в документации
doc:
    RUSTDOCFLAGS="-D warnings" cargo doc --workspace --no-deps

# Инварианты проекта из .semgrep.yml (сеть не нужна) и тесты самих правил в tests/semgrep
# (semgrep --test не принимает каталог при одном файле правил, поэтому по файлу; обычный scan пропускает tests/)
semgrep:
    semgrep scan --config .semgrep.yml --metrics=off --disable-version-check --error --quiet
    for f in tests/semgrep/*; do semgrep --test --config .semgrep.yml --metrics=off --disable-version-check "$f" || exit 1; done

# Уязвимости RustSec, лицензии, источники crates (deny.toml); база RustSec скачивается при запуске
deny:
    cargo deny check

# KaTeX и Mermaid без elkjs в packages/vendor/dist; npm-реестр нужен для установки
vendor:
    bash packages/vendor/fetch.sh

# Лицензии npm-зависимостей по тому же белому списку deny.toml; KaTeX и Mermaid в packages/vendor — devDependencies
npm-licenses:
    node scripts/check-npm-licenses.mjs apps/desktop --prod
    node scripts/check-npm-licenses.mjs packages/vendor

unused-deps:
    cargo machete

# Секреты во всей истории git, в выводе значения скрыты
secrets:
    gitleaks git --redact --no-banner

# GitHub Actions
workflows:
    actionlint
    zizmor --offline .github/workflows

# Инструкции и конфигурации агентов (AGENTS.md, .agnix.toml)
agnix:
    agnix .

# Встроенный дамп синтаксисов ядра: стандартный набор syntect и crates/nimmd-core/assets/syntaxes/
syntaxes:
    cargo run -p nimmd-core --example build_syntaxes
