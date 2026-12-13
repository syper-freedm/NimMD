// Создание аннотированного тега релиза vX.Y.Z после проверки версий и состояния Git.
// Запуск: node scripts/release-tag.mjs (параметры через RELEASE_VERSION, RELEASE_NOTES, RELEASE_PUSH, RELEASE_REMOTE).
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const SEMVER_RE = /^\d+\.\d+\.\d+$/;
const VERSION_ARG_RE = /^v?\d+\.\d+\.\d+$/;

const CARGO_MANIFESTS = [
  "apps/desktop/src-tauri/Cargo.toml",
  "crates/nimmd-core/Cargo.toml",
  "crates/nimmd-assets/Cargo.toml",
  "crates/nimmd-ffi/Cargo.toml",
];

function readJsonVersion(rootDir, relPath) {
  const raw = readFileSync(join(rootDir, relPath), "utf8");
  const parsed = JSON.parse(raw);
  return typeof parsed.version === "string" ? parsed.version : null;
}

function readCargoPackageVersion(rootDir, relPath) {
  const raw = readFileSync(join(rootDir, relPath), "utf8");
  let inPackage = false;
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed.startsWith("[")) {
      inPackage = /^\[package\](?:\s*(?:#.*)?)?$/.test(trimmed);
      continue;
    }
    if (inPackage) {
      const match = /^version\s*=\s*"([^"]+)"/.exec(trimmed);
      if (match) return match[1];
    }
  }
  return null;
}

function readXcconfigVersions(rootDir, relPath) {
  const raw = readFileSync(join(rootDir, relPath), "utf8");
  const result = {
    MARKETING_VERSION: null,
    CURRENT_PROJECT_VERSION: null,
  };
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    const marketing = /^MARKETING_VERSION\s*=\s*(.+?)\s*$/.exec(trimmed);
    if (marketing) result.MARKETING_VERSION = marketing[1];
    const project = /^CURRENT_PROJECT_VERSION\s*=\s*(.+?)\s*$/.exec(trimmed);
    if (project) result.CURRENT_PROJECT_VERSION = project[1];
  }
  return result;
}

export function readProjectVersions(rootDir) {
  const tauriConfPath = "apps/desktop/src-tauri/tauri.conf.json";
  const packageJsonPath = "apps/desktop/package.json";
  const xcconfigPath = "apps/macos-quicklook/NimMDQuickLook.xcconfig";

  const tauriVersion = readJsonVersion(rootDir, tauriConfPath);
  const xcconfig = readXcconfigVersions(rootDir, xcconfigPath);

  return [
    { source: tauriConfPath, version: tauriVersion },
    { source: packageJsonPath, version: readJsonVersion(rootDir, packageJsonPath) },
    ...CARGO_MANIFESTS.map((relPath) => ({
      source: relPath,
      version: readCargoPackageVersion(rootDir, relPath),
    })),
    {
      source: `${xcconfigPath} (MARKETING_VERSION)`,
      version: xcconfig.MARKETING_VERSION,
    },
    {
      source: `${xcconfigPath} (CURRENT_PROJECT_VERSION)`,
      version: xcconfig.CURRENT_PROJECT_VERSION,
    },
  ];
}

function parsePushOption(push) {
  if (typeof push === "boolean") return push;
  if (push === undefined || push === null) return false;
  if (typeof push === "string") {
    const normalized = push.trim().toLowerCase();
    if (normalized === "" || normalized === "0" || normalized === "false") {
      return false;
    }
    if (normalized === "1" || normalized === "true") {
      return true;
    }
  }
  throw new Error(
    `Некорректное значение PUSH: ${JSON.stringify(push)}. Допустимы 1, true, 0, false или пустая строка.`,
  );
}

export function createReleaseTag(options = {}) {
  const {
    rootDir = process.cwd(),
    version = "",
    notes = "",
    push = false,
    remote = "origin",
    stdio = "inherit",
  } = options;

  const shouldPush = parsePushOption(push);
  if (typeof remote !== "string" || remote.trim() === "" || remote.trim().startsWith("-")) {
    throw new Error(`Некорректное имя remote: ${JSON.stringify(remote)}.`);
  }
  const normalizedRemote = remote.trim();

  const entries = readProjectVersions(rootDir);
  const tauriEntry = entries[0];
  if (typeof tauriEntry.version !== "string" || !SEMVER_RE.test(tauriEntry.version)) {
    throw new Error(
      `Версия в ${tauriEntry.source} должна иметь вид X.Y.Z, получено: ${JSON.stringify(tauriEntry.version)}.`,
    );
  }
  const targetVersion = tauriEntry.version;

  if (typeof version !== "string") {
    throw new Error(`Параметр VERSION должен быть строкой, получено: ${typeof version}.`);
  }
  const trimmedVersion = version.trim();
  if (trimmedVersion !== "") {
    if (!VERSION_ARG_RE.test(trimmedVersion)) {
      throw new Error(
        `Версия ${JSON.stringify(trimmedVersion)} должна иметь вид X.Y.Z или vX.Y.Z.`,
      );
    }
    const normalizedVersion = trimmedVersion.replace(/^v/, "");
    if (normalizedVersion !== targetVersion) {
      throw new Error(
        `Указанная версия ${normalizedVersion} не совпадает с версией ${targetVersion} в ${tauriEntry.source}.`,
      );
    }
  }

  const mismatches = entries
    .slice(1)
    .filter((entry) => entry.version !== targetVersion);
  if (mismatches.length > 0) {
    const details = mismatches
      .map((entry) => `  - ${entry.source}: ${entry.version ?? "не найдена"}`)
      .join("\n");
    throw new Error(
      `Версии в файлах проекта расходятся с ${tauriEntry.source} (${targetVersion}):\n${details}`,
    );
  }

  const gitStatus = execFileSync("git", ["status", "--porcelain"], {
    cwd: rootDir,
    encoding: "utf8",
  });
  if (gitStatus.trim() !== "") {
    throw new Error(
      "Рабочее дерево Git содержит незафиксированные изменения. Зафиксируйте или уберите их перед созданием тега.",
    );
  }

  const tag = `v${targetVersion}`;
  const tagCheck = spawnSync(
    "git",
    ["rev-parse", "-q", "--verify", `refs/tags/${tag}`],
    { cwd: rootDir, stdio: "ignore" },
  );
  if (tagCheck.error) throw tagCheck.error;
  if (tagCheck.status === 0) {
    throw new Error(`Тег ${tag} уже существует.`);
  }
  if (tagCheck.status !== 1) {
    throw new Error(`Не удалось проверить наличие тега ${tag} (код git: ${tagCheck.status}).`);
  }

  const message =
    typeof notes === "string" && notes.trim() !== ""
      ? notes
      : `Выпуск NimMD ${targetVersion} для macOS.`;

  execFileSync("git", ["tag", "-a", tag, "-m", message], { cwd: rootDir });

  if (shouldPush) {
    execFileSync("git", ["push", normalizedRemote, `refs/tags/${tag}`], {
      cwd: rootDir,
      stdio,
    });
  }

  return {
    tag,
    version: targetVersion,
    message,
    pushed: shouldPush,
    remote: normalizedRemote,
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const result = createReleaseTag({
      rootDir: process.cwd(),
      version: process.env.RELEASE_VERSION ?? "",
      notes: process.env.RELEASE_NOTES ?? "",
      push: process.env.RELEASE_PUSH ?? "",
      remote: process.env.RELEASE_REMOTE || "origin",
    });
    if (result.pushed) {
      process.stdout.write(`Создан и отправлен тег ${result.tag} в ${result.remote}.\n`);
    } else {
      process.stdout.write(
        `Создан тег ${result.tag}.\nДля публикации выпуска выполните: git push ${result.remote} ${result.tag}\n`,
      );
    }
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
