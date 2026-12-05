import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { latestJson } from "./latest-json.mjs";

const base = {
  tag: "v1.2.3",
  target: "aarch64-apple-darwin",
  signature: "c2lnbmF0dXJl\n",
  notes: "Исправления",
  pubDate: new Date("2026-12-03T10:00:00Z"),
};

test("манифест: версия без префикса, одна платформа, подпись и ссылка из тега", () => {
  assert.deepEqual(latestJson(base), {
    version: "1.2.3",
    notes: "Исправления",
    pub_date: "2026-12-03T10:00:00.000Z",
    platforms: {
      "darwin-aarch64": {
        signature: "c2lnbmF0dXJl\n",
        url: "https://github.com/syper-freedm/NimMD/releases/download/v1.2.3/NimMD.app.tar.gz",
      },
    },
  });
});

test("платформа выбирается по цели сборки, заметки по умолчанию пустые", () => {
  const { notes, platforms } = latestJson({
    ...base,
    target: "x86_64-apple-darwin",
    notes: undefined,
  });
  assert.equal(notes, "");
  assert.deepEqual(Object.keys(platforms), ["darwin-x86_64"]);
});

test("чужая цель отвергается", () => {
  for (const target of [
    "x86_64-unknown-linux-gnu",
    "aarch64-pc-windows-msvc",
    "darwin-aarch64",
    "",
  ])
    assert.throws(() => latestJson({ ...base, target }), /цель/, target);
});

test("тег только вида vX.Y.Z", () => {
  for (const tag of [
    "1.2.3",
    "v1.2",
    "v1.2.3-rc1",
    "v1.2.3/../x",
    "v1.2.3 ",
    "",
  ])
    assert.throws(() => latestJson({ ...base, tag }), /тег/, tag);
});

test("пустая подпись отвергается", () => {
  assert.throws(() => latestJson({ ...base, signature: "" }), /подпис/);
});

test("лишние поля отвергаются", () => {
  assert.throws(
    () => latestJson({ ...base, url: "https://evil.example" }),
    /url/,
  );
});

test("CLI: подпись совпадает с файлом .sig байт в байт", () => {
  const dir = mkdtempSync(join(tmpdir(), "nimmd-latest-"));
  try {
    const signature = "dGVzdC1zaWduYXR1cmU=";
    const sampleNotes = "<script>alert(1)</script>";
    writeFileSync(join(dir, "NimMD.app.tar.gz.sig"), signature);
    // nosemgrep: javascript.lang.security.audit.unknown-value-with-script-tag.unknown-value-with-script-tag -- тестовая строка заметок релиза, не HTML
    writeFileSync(join(dir, "notes.txt"), sampleNotes);
    const script = fileURLToPath(new URL("./latest-json.mjs", import.meta.url));
    const out = execFileSync(
      process.execPath,
      [
        script,
        "v0.2.0",
        "x86_64-apple-darwin",
        join(dir, "NimMD.app.tar.gz.sig"),
        join(dir, "notes.txt"),
      ],
      { encoding: "utf8" },
    );
    const manifest = JSON.parse(out);
    assert.equal(manifest.version, "0.2.0");
    // nosemgrep: javascript.lang.security.audit.unknown-value-with-script-tag.unknown-value-with-script-tag -- тестовая строка заметок релиза, не HTML
    assert.equal(manifest.notes, sampleNotes);
    assert.equal(manifest.platforms["darwin-x86_64"].signature, signature);
    assert.match(
      manifest.pub_date,
      /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z$/,
    );
  } finally {
    rmSync(dir, { recursive: true });
  }
});
