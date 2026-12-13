SHELL := /bin/bash
.DEFAULT_GOAL := help

VERSION ?=
NOTES ?=
PUSH ?=
REMOTE ?= origin
SIGNING_KEY ?=

.PHONY: help test desktop-deps desktop-check quicklook-check build-macos \
	release release-local release-tag frontend-lint bench bench-check snap \
	lint fmt-check clippy doc semgrep deny vendor npm-licenses unused-deps \
	secrets workflows agnix syntaxes

help: ## Показать список команд
	@awk 'BEGIN {FS = ":.*## "} /^[a-zA-Z0-9_-]+:.*## / {printf "  %-16s %s\n", $$1, $$2}' $(MAKEFILE_LIST)

test: desktop-deps ## Запустить тесты Rust, скриптов и frontend
	cargo test --workspace
	node --test "scripts/*.test.mjs"
	pnpm -C apps/desktop test

# Зависимости frontend закреплены в lockfile; install-скрипты отключены в pnpm-workspace.yaml.
desktop-deps: ## Установить зависимости frontend из lockfile
	pnpm -C apps/desktop install --frozen-lockfile

desktop-check: desktop-deps ## Проверить сборку Rust-приложения и frontend
	cargo check -p nimmd-desktop
	pnpm -C apps/desktop run build

# Проверка компиляции Quick Look-расширения (Swift + FFI-заголовок без подписи и DMG).
quicklook-check: ## Проверить сборку Quick Look-расширения
	bash scripts/check-quicklook.sh

# Подписанный бандл, архив обновления и образ для установки на macOS.
build-macos: ## Собрать подписанный бандл, архив обновления и DMG
	bash scripts/build-macos.sh

release: export SIGNING_KEY_OVERRIDE = $(SIGNING_KEY)
release: ## Собрать релиз macOS (ключ из env или SIGNING_KEY=/путь)
	@if [[ -n "$$SIGNING_KEY_OVERRIDE" ]]; then \
		env -u TAURI_SIGNING_PRIVATE_KEY TAURI_SIGNING_PRIVATE_KEY_PATH="$$SIGNING_KEY_OVERRIDE" bash scripts/build-macos.sh; \
	else \
		bash scripts/build-macos.sh; \
	fi

release-local: ## Собрать релиз macOS локально с временным ключом
	bash scripts/build-macos-local.sh

release-tag: export RELEASE_VERSION = $(VERSION)
release-tag: export RELEASE_NOTES = $(NOTES)
release-tag: export RELEASE_PUSH = $(PUSH)
release-tag: export RELEASE_REMOTE = $(REMOTE)
release-tag: ## Создать аннотированный тег релиза vX.Y.Z (VERSION=, NOTES=, PUSH=1)
	node scripts/release-tag.mjs

frontend-lint: desktop-deps ## Проверить TypeScript и ESLint frontend
	pnpm -C apps/desktop exec tsc --noEmit
	pnpm -C apps/desktop run lint

bench: ## Запустить бенчмарк рендера (criterion)
	cargo bench -p nimmd-core

# Порог: медиана рендера каждого входа 1 МиБ <= 100 мс * NIMMD_BENCH_FACTOR (по умолчанию 1)
bench-check: ## Проверить порог производительности ядра в release
	cargo test --release -p nimmd-core --test perf -- --ignored --nocapture

# Установка: cargo install cargo-insta
snap: ## Принять снапшоты insta для nimmd-core
	cargo insta test --accept -p nimmd-core

# Все проверки кода: стиль, линтеры, инварианты проекта, зависимости, секреты, CI
lint: desktop-deps fmt-check clippy doc semgrep deny vendor npm-licenses unused-deps secrets workflows frontend-lint agnix ## Запустить все проверки проекта

fmt-check: ## Проверить форматирование Rust
	cargo fmt --all -- --check

clippy: ## Запустить clippy для всего workspace
	cargo clippy --workspace --all-targets -- -D warnings

# rustdoc без предупреждений: битые и приватные ссылки в документации
doc: ## Проверить документацию rustdoc без предупреждений
	RUSTDOCFLAGS="-D warnings" cargo doc --workspace --no-deps

# Инварианты проекта из .semgrep.yml (сеть не нужна) и тесты самих правил в tests/semgrep
# (semgrep --test не принимает каталог при одном файле правил, поэтому по файлу; обычный scan пропускает tests/)
semgrep: ## Проверить инварианты .semgrep.yml и тесты правил
	semgrep scan --config .semgrep.yml --metrics=off --disable-version-check --error --quiet
	for f in tests/semgrep/*; do semgrep --test --config .semgrep.yml --metrics=off --disable-version-check "$$f" || exit 1; done

# Уязвимости RustSec, лицензии, источники crates (deny.toml); база RustSec скачивается при запуске
deny: ## Проверить уязвимости, лицензии и источники crates
	cargo deny check

# KaTeX и Mermaid без elkjs в packages/vendor/dist; npm-реестр нужен для установки
vendor: ## Собрать бандлы KaTeX и Mermaid в packages/vendor/dist
	bash packages/vendor/fetch.sh

# Лицензии npm-зависимостей по тому же белому списку deny.toml; KaTeX и Mermaid в packages/vendor — devDependencies
npm-licenses: ## Проверить лицензии npm-зависимостей
	node scripts/check-npm-licenses.mjs apps/desktop --prod
	node scripts/check-npm-licenses.mjs packages/vendor

unused-deps: ## Найти неиспользуемые Rust-зависимости
	cargo machete

# Секреты во всей истории git, в выводе значения скрыты
secrets: ## Проверить историю git на секреты (gitleaks)
	gitleaks git --redact --no-banner

# GitHub Actions
workflows: ## Проверить GitHub Actions (actionlint и zizmor)
	actionlint
	zizmor --offline .github/workflows

# Инструкции и конфигурации агентов (AGENTS.md, .agnix.toml)
agnix: ## Проверить инструкции и конфигурации агентов
	agnix .

# Встроенный дамп синтаксисов ядра: стандартный набор syntect и crates/nimmd-core/assets/syntaxes/
syntaxes: ## Пересобрать встроенный дамп синтаксисов syntect
	cargo run -p nimmd-core --example build_syntaxes
