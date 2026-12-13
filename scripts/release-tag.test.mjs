import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createReleaseTag } from "./release-tag.mjs";
import { WORKSPACE_CRATES } from "./version.mjs";

function writeRepoFile(rootDir, relPath, content) {
  const fullPath = join(rootDir, relPath);
  mkdirSync(dirname(fullPath), { recursive: true });
  writeFileSync(fullPath, content, "utf8");
}

function git(cwd, args) {
  return execFileSync("git", args, { cwd, encoding: "utf8" });
}

function buildCargoLock(version, overrides = {}) {
  return WORKSPACE_CRATES.map((name) => {
    const pkgVersion = overrides[name] ?? version;
    return `[[package]]\nname = "${name}"\nversion = "${pkgVersion}"\n`;
  }).join("\n");
}

function createFixtureRepo(version = "0.11.0") {
  const dir = mkdtempSync(join(tmpdir(), "nimmd-release-tag-"));
  const bare = mkdtempSync(join(tmpdir(), "nimmd-release-bare-"));

  git(bare, ["init", "--bare"]);
  git(dir, ["init"]);
  git(dir, ["config", "user.name", "NimMD Test"]);
  git(dir, ["config", "user.email", "test@example.invalid"]);
  git(dir, ["config", "commit.gpgsign", "false"]);
  git(dir, ["config", "tag.gpgsign", "false"]);
  git(dir, ["remote", "add", "origin", bare]);

  writeRepoFile(
    dir,
    "Cargo.toml",
    `[workspace]\nmembers = ["crates/nimmd-core"]\n\n[workspace.package]\nversion = "${version}"\nedition = "2024"\n`,
  );
  writeRepoFile(dir, "Cargo.lock", buildCargoLock(version));
  writeRepoFile(
    dir,
    "apps/desktop/src-tauri/tauri.conf.json",
    JSON.stringify({ productName: "NimMD" }, null, 2) + "\n",
  );

  git(dir, ["add", "."]);
  git(dir, ["commit", "-m", "init"]);
  return { dir, bare };
}

test("берёт версию из Cargo.toml, создаёт аннотированный тег и отправляет его в origin", () => {
  const { dir, bare } = createFixtureRepo("0.11.0");
  try {
    const res = createReleaseTag({ rootDir: dir, stdio: "ignore" });
    assert.deepEqual(res, {
      tag: "v0.11.0",
      version: "0.11.0",
      message: "Выпуск NimMD 0.11.0 для macOS.",
      remote: "origin",
    });
    const info = git(bare, [
      "for-each-ref",
      "--format=%(objecttype)|%(contents)",
      "refs/tags/v0.11.0",
    ]).trim();
    assert.equal(info, "tag|Выпуск NimMD 0.11.0 для macOS.");
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(bare, { recursive: true, force: true });
  }
});

test("отправляет тег с пользовательскими NOTES и спецсимволами", () => {
  const { dir, bare } = createFixtureRepo("0.11.0");
  try {
    const notes = 'Релиз "NimMD" с символами $HOME и `backticks`';
    const res = createReleaseTag({
      rootDir: dir,
      notes,
      stdio: "ignore",
    });
    assert.equal(res.tag, "v0.11.0");
    assert.equal(res.message, notes);
    const contents = git(bare, [
      "for-each-ref",
      "--format=%(contents)",
      "refs/tags/v0.11.0",
    ]).trim();
    assert.equal(contents, notes);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(bare, { recursive: true, force: true });
  }
});

test("отвергает устаревшие версии в Cargo.lock", () => {
  const { dir, bare } = createFixtureRepo("0.11.0");
  try {
    writeRepoFile(
      dir,
      "Cargo.lock",
      buildCargoLock("0.11.0", { "nimmd-desktop": "0.10.0" }),
    );
    git(dir, ["add", "Cargo.lock"]);
    git(dir, ["commit", "-m", "stale lock"]);

    assert.throws(
      () => createReleaseTag({ rootDir: dir, stdio: "ignore" }),
      /Cargo\.lock[\s\S]*nimmd-desktop: 0\.10\.0/,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(bare, { recursive: true, force: true });
  }
});

test("отвергает расходящееся поле version в tauri.conf.json", () => {
  const { dir, bare } = createFixtureRepo("0.11.0");
  try {
    writeRepoFile(
      dir,
      "apps/desktop/src-tauri/tauri.conf.json",
      JSON.stringify({ productName: "NimMD", version: "0.10.0" }, null, 2) +
        "\n",
    );
    git(dir, ["add", "apps/desktop/src-tauri/tauri.conf.json"]);
    git(dir, ["commit", "-m", "stray tauri version"]);

    assert.throws(
      () => createReleaseTag({ rootDir: dir, stdio: "ignore" }),
      /tauri\.conf\.json расходится с Cargo\.toml/,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(bare, { recursive: true, force: true });
  }
});

test("отвергает создание тега при грязном рабочем дереве", () => {
  const { dir, bare } = createFixtureRepo("0.11.0");
  try {
    writeRepoFile(dir, "dirty.txt", "change\n");
    assert.throws(
      () => createReleaseTag({ rootDir: dir, stdio: "ignore" }),
      /незафиксированные изменения/,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(bare, { recursive: true, force: true });
  }
});

test("отвергает повторное создание уже существующего локального тега", () => {
  const { dir, bare } = createFixtureRepo("0.11.0");
  try {
    createReleaseTag({ rootDir: dir, stdio: "ignore" });
    assert.throws(
      () => createReleaseTag({ rootDir: dir, stdio: "ignore" }),
      /уже существует/,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(bare, { recursive: true, force: true });
  }
});

test("удаляет локальный тег при ошибке отправки в origin", () => {
  const { dir, bare } = createFixtureRepo("0.11.0");
  try {
    rmSync(bare, { recursive: true, force: true });
    assert.throws(() => createReleaseTag({ rootDir: dir, stdio: "ignore" }));

    const localCheck = spawnSync(
      "git",
      ["rev-parse", "-q", "--verify", "refs/tags/v0.11.0"],
      { cwd: dir, stdio: "ignore" },
    );
    assert.equal(localCheck.status, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(bare, { recursive: true, force: true });
  }
});
