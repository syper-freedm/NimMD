#!/usr/bin/env bash
# Локальная сборка релиза macOS с временным одноразовым ключом подписи архива.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

"${MAKE:-make}" desktop-deps

signing=$(mktemp -d)
trap 'rm -rf "$signing"' EXIT

(
    umask 077
    pnpm -C apps/desktop tauri signer generate --ci --password '' \
        --write-keys "$signing/updater.key" > "$signing/generate.log"
)

env -u TAURI_SIGNING_PRIVATE_KEY \
    TAURI_SIGNING_PRIVATE_KEY_PATH="$signing/updater.key" \
    TAURI_SIGNING_PRIVATE_KEY_PASSWORD='' \
    bash scripts/build-macos.sh
