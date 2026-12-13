import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  WORKSPACE_CRATES,
  readCargoLockWorkspaceVersions,
  readWorkspaceVersion,
} from "./version.mjs";

test("читает версию только из секции [workspace.package] Cargo.toml", () => {
  const dir = mkdtempSync(join(tmpdir(), "nimmd-version-"));
  try {
    writeFileSync(
      join(dir, "Cargo.toml"),
      [
        "[workspace]",
        'members = ["crates/nimmd-core"]',
        "",
        "[package]",
        'version = "9.9.9"',
        "",
        "[workspace.package]",
        'edition = "2024"',
        'version = "1.2.3" # основная версия',
        "",
        "[workspace.dependencies]",
        'serde = "1"',
        "",
      ].join("\n"),
      "utf8",
    );
    assert.equal(readWorkspaceVersion(dir), "1.2.3");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("отвергает отсутствие или неверный формат версии в Cargo.toml", () => {
  const dir = mkdtempSync(join(tmpdir(), "nimmd-version-bad-"));
  try {
    writeFileSync(
      join(dir, "Cargo.toml"),
      '[workspace.package]\nedition = "2024"\n',
      "utf8",
    );
    assert.throws(() => readWorkspaceVersion(dir), /Не найдена версия/);

    for (const bad of ["0.10", "0.10.0-rc1", "v0.10.0"]) {
      writeFileSync(
        join(dir, "Cargo.toml"),
        `[workspace.package]\nversion = "${bad}"\n`,
        "utf8",
      );
      assert.throws(() => readWorkspaceVersion(dir), /вид X\.Y\.Z/);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("читает версии workspace-крейтов из Cargo.lock и возвращает null без lock-файла", () => {
  const dir = mkdtempSync(join(tmpdir(), "nimmd-version-lock-"));
  try {
    assert.equal(readCargoLockWorkspaceVersions(dir), null);

    writeFileSync(
      join(dir, "Cargo.lock"),
      [
        "[[package]]",
        'name = "nimmd-core"',
        'version = "0.12.0"',
        "",
        "[[package]]",
        'name = "serde"',
        'version = "1.0.230"',
        'source = "registry+https://github.com/rust-lang/crates.io-index"',
        "",
        "[[package]]",
        'name = "nimmd-assets"',
        'version = "0.12.0"',
        "",
        "[[package]]",
        'name = "nimmd-ffi"',
        'version = "0.12.0"',
        "",
        "[[package]]",
        'name = "nimmd-desktop"',
        'version = "0.12.0"',
        "",
      ].join("\n"),
      "utf8",
    );

    assert.deepEqual(readCargoLockWorkspaceVersions(dir), {
      "nimmd-core": "0.12.0",
      "nimmd-assets": "0.12.0",
      "nimmd-ffi": "0.12.0",
      "nimmd-desktop": "0.12.0",
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("CLI: читает версию и Cargo.lock текущего репозитория", () => {
  const repoRoot = fileURLToPath(new URL("..", import.meta.url));
  const script = fileURLToPath(new URL("./version.mjs", import.meta.url));
  const out = execFileSync(process.execPath, [script], {
    cwd: repoRoot,
    encoding: "utf8",
  }).trim();
  const expected = readWorkspaceVersion(repoRoot);
  assert.equal(out, expected);

  const lockVersions = readCargoLockWorkspaceVersions(repoRoot);
  assert.ok(lockVersions !== null);
  for (const crate of WORKSPACE_CRATES) {
    assert.equal(lockVersions[crate], expected);
  }
});
