#!/usr/bin/env bash
# Проверка компиляции Quick Look-расширения (Swift + FFI-заголовок без подписи и DMG).
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

if [[ ! -f packages/vendor/dist/katex.min.css || ! -f packages/vendor/dist/katex.min.js || ! -f packages/vendor/dist/mermaid.min.js || ! -d packages/vendor/dist/fonts ]]; then
    bash packages/vendor/fetch.sh
fi

stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT

target=$(rustc -vV | sed -n 's/^host: //p')
case "$target" in
    aarch64-apple-darwin) arch=arm64 ;;
    x86_64-apple-darwin) arch=x86_64 ;;
    *) echo "Не поддерживается нативная цель Rust $target." >&2; exit 1 ;;
esac

version=$(node scripts/version.mjs)
target_dir=$(cargo metadata --no-deps --format-version 1 | node -p \
    'JSON.parse(require("node:fs").readFileSync(0, "utf8")).target_directory')
cargo build --locked -p nimmd-ffi
mkdir "$stage/ffi"
ln -s "$target_dir/debug/libnimmd_ffi.a" "$stage/ffi/libnimmd_ffi.a"
cbindgen --config crates/nimmd-ffi/cbindgen.toml --crate nimmd-ffi --output "$stage/ffi/nimmd_ffi.h"

xcodebuild -project apps/macos-quicklook/NimMDQuickLook.xcodeproj \
    -scheme NimMDQuickLook -configuration Debug -destination 'generic/platform=macOS' \
    -derivedDataPath "$stage/xcode" ARCHS="$arch" ONLY_ACTIVE_ARCH=NO CODE_SIGNING_ALLOWED=NO \
    CONFIGURATION_BUILD_DIR="$stage/products" NIMMD_FFI_DIR="$stage/ffi" \
    MARKETING_VERSION="$version" CURRENT_PROJECT_VERSION="$version" build
[[ -d "$stage/products/NimMDQuickLook.appex" ]]
