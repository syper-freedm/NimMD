import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createReleaseTag, readProjectVersions } from "./release-tag.mjs";

function writeRepoFile(rootDir, relPath, content) {
  const fullPath = join(rootDir, relPath);
  mkdirSync(dirname(fullPath), { recursive: true });
  writeFileSync(fullPath, content, "utf8");
}

function git(cwd, args) {
  return execFileSync("git", args, { cwd, encoding: "utf8" });
}

function createFixtureRepo(version = "0.11.0") {
  const dir = mkdtempSync(join(tmpdir(), "nimmd-release-tag-"));
  git(dir, ["init"]);
  git(dir, ["config", "user.name", "NimMD Test"]);
  git(dir, ["config", "user.email", "test@example.invalid"]);
  git(dir, ["config", "commit.gpgsign", "false"]);
  git(dir, ["config", "tag.gpgsign", "false"]);

  writeRepoFile(
    dir,
    "apps/desktop/src-tauri/tauri.conf.json",
    JSON.stringify({ productName: "NimMD", version }, null, 2) + "\n",
  );
  writeRepoFile(
    dir,
    "apps/desktop/package.json",
    JSON.stringify({ name: "nimmd-desktop", version }, null, 2) + "\n",
  );
  for (const cargoPath of [
    "apps/desktop/src-tauri/Cargo.toml",
    "crates/nimmd-core/Cargo.toml",
    "crates/nimmd-assets/Cargo.toml",
    "crates/nimmd-ffi/Cargo.toml",
  ]) {
    writeRepoFile(
      dir,
      cargoPath,
      `[package]\nname = "pkg"\nversion = "${version}"\n\n[dependencies]\nother = { version = "1.0.0" }\n`,
    );
  }
  writeRepoFile(
    dir,
    "apps/macos-quicklook/NimMDQuickLook.xcconfig",
    `PRODUCT_NAME = NimMDQuickLook\nMARKETING_VERSION = ${version}\nCURRENT_PROJECT_VERSION = ${version}\n`,
  );

  git(dir, ["add", "."]);
  git(dir, ["commit", "-m", "init"]);
  return dir;
}

test("создаёт аннотированный тег с сообщением по умолчанию", () => {
  const dir = createFixtureRepo("0.11.0");
  try {
    const res = createReleaseTag({ rootDir: dir });
    assert.deepEqual(res, {
      tag: "v0.11.0",
      version: "0.11.0",
      message: "Выпуск NimMD 0.11.0 для macOS.",
      pushed: false,
      remote: "origin",
    });
    const info = git(dir, [
      "for-each-ref",
      "--format=%(objecttype)|%(contents)",
      "refs/tags/v0.11.0",
    ]).trim();
    assert.equal(info, "tag|Выпуск NimMD 0.11.0 для macOS.");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("принимает VERSION с префиксом v или без него и пользовательские NOTES", () => {
  const dir = createFixtureRepo("0.11.0");
  try {
    const notes = 'Релиз "NimMD" с символами $HOME и `backticks`';
    const res = createReleaseTag({
      rootDir: dir,
      version: "v0.11.0",
      notes,
    });
    assert.equal(res.tag, "v0.11.0");
    assert.equal(res.message, notes);
    const contents = git(dir, [
      "for-each-ref",
      "--format=%(contents)",
      "refs/tags/v0.11.0",
    ]).trim();
    assert.equal(contents, notes);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("отвергает неверный формат VERSION", () => {
  const dir = createFixtureRepo("0.11.0");
  try {
    for (const bad of ["0.11", "v0.11.0-rc1", "vv0.11.0", "abc"]) {
      assert.throws(
        () => createReleaseTag({ rootDir: dir, version: bad }),
        /вид X\.Y\.Z/,
      );
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("отвергает VERSION, не совпадающую с tauri.conf.json", () => {
  const dir = createFixtureRepo("0.11.0");
  try {
    assert.throws(
      () => createReleaseTag({ rootDir: dir, version: "0.12.0" }),
      /не совпадает с версией 0\.11\.0/,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("отвергает расхождение версий в манифестах проекта", () => {
  const dir = createFixtureRepo("0.11.0");
  try {
    const xcconfig = "apps/macos-quicklook/NimMDQuickLook.xcconfig";
    const original = readFileSync(join(dir, xcconfig), "utf8");
    writeRepoFile(
      dir,
      xcconfig,
      original.replace("CURRENT_PROJECT_VERSION = 0.11.0", "CURRENT_PROJECT_VERSION = 0.10.0"),
    );
    git(dir, ["add", xcconfig]);
    git(dir, ["commit", "-m", "skew version"]);

    const versions = readProjectVersions(dir);
    assert.equal(versions.length, 8);
    assert.throws(
      () => createReleaseTag({ rootDir: dir }),
      /расходятся[\s\S]*CURRENT_PROJECT_VERSION/,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("отвергает создание тега при грязном рабочем дереве", () => {
  const dir = createFixtureRepo("0.11.0");
  try {
    writeRepoFile(dir, "dirty.txt", "change\n");
    assert.throws(
      () => createReleaseTag({ rootDir: dir }),
      /незафиксированные изменения/,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("отвергает повторное создание существующего тега", () => {
  const dir = createFixtureRepo("0.11.0");
  try {
    createReleaseTag({ rootDir: dir, version: "0.11.0" });
    assert.throws(
      () => createReleaseTag({ rootDir: dir, version: "0.11.0" }),
      /уже существует/,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("отвергает некорректные PUSH и REMOTE", () => {
  const dir = createFixtureRepo("0.11.0");
  try {
    assert.throws(
      () => createReleaseTag({ rootDir: dir, push: "yes" }),
      /Некорректное значение PUSH/,
    );
    assert.throws(
      () => createReleaseTag({ rootDir: dir, remote: "--upload-pack=evil" }),
      /Некорректное имя remote/,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("отправляет тег в remote при PUSH=1", () => {
  const dir = createFixtureRepo("0.11.0");
  const bare = mkdtempSync(join(tmpdir(), "nimmd-release-bare-"));
  try {
    git(bare, ["init", "--bare"]);
    git(dir, ["remote", "add", "upstream", bare]);

    const res = createReleaseTag({
      rootDir: dir,
      push: "1",
      remote: "upstream",
      stdio: "ignore",
    });
    assert.equal(res.pushed, true);
    assert.equal(res.remote, "upstream");

    const remoteTag = git(bare, [
      "for-each-ref",
      "--format=%(refname:short)",
      "refs/tags/v0.11.0",
    ]).trim();
    assert.equal(remoteTag, "v0.11.0");
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(bare, { recursive: true, force: true });
  }
});
