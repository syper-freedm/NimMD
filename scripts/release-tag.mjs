// Создание аннотированного тега релиза vX.Y.Z по версии из Cargo.toml и отправка его в origin.
// Запуск: node scripts/release-tag.mjs (необязательный параметр: RELEASE_NOTES).
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  WORKSPACE_CRATES,
  readCargoLockWorkspaceVersions,
  readWorkspaceVersion,
} from "./version.mjs";

function checkOptionalTauriVersion(rootDir, expectedVersion) {
  const tauriConfPath = join(rootDir, "apps/desktop/src-tauri/tauri.conf.json");
  if (!existsSync(tauriConfPath)) return;
  const parsed = JSON.parse(readFileSync(tauriConfPath, "utf8"));
  if (
    typeof parsed.version === "string" &&
    parsed.version !== expectedVersion
  ) {
    throw new Error(
      `Версия ${parsed.version} в apps/desktop/src-tauri/tauri.conf.json расходится с Cargo.toml (${expectedVersion}). Удалите version из tauri.conf.json.`,
    );
  }
}

function checkCargoLockVersions(rootDir, expectedVersion) {
  const lockVersions = readCargoLockWorkspaceVersions(rootDir);
  if (lockVersions === null) return;
  const mismatches = WORKSPACE_CRATES.filter(
    (crate) => lockVersions[crate] !== expectedVersion,
  );
  if (mismatches.length > 0) {
    const details = mismatches
      .map(
        (crate) => `  - ${crate}: ${lockVersions[crate] ?? "не найдена"}`,
      )
      .join("\n");
    throw new Error(
      `Версии в Cargo.lock расходятся с Cargo.toml (${expectedVersion}):\n${details}\nОбновите lock-файл: cargo check --workspace`,
    );
  }
}

export function createReleaseTag(options = {}) {
  const {
    rootDir = process.cwd(),
    notes = "",
    remote = "origin",
    stdio = "inherit",
  } = options;

  if (
    typeof remote !== "string" ||
    remote.trim() === "" ||
    remote.trim().startsWith("-")
  ) {
    throw new Error(`Некорректное имя remote: ${JSON.stringify(remote)}.`);
  }
  const normalizedRemote = remote.trim();

  const targetVersion = readWorkspaceVersion(rootDir);
  checkOptionalTauriVersion(rootDir, targetVersion);
  checkCargoLockVersions(rootDir, targetVersion);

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
    throw new Error(
      `Не удалось проверить наличие тега ${tag} (код git: ${tagCheck.status}).`,
    );
  }

  const message =
    typeof notes === "string" && notes.trim() !== ""
      ? notes
      : `Выпуск NimMD ${targetVersion} для macOS.`;

  execFileSync("git", ["tag", "-a", tag, "-m", message], { cwd: rootDir });

  try {
    execFileSync("git", ["push", normalizedRemote, `refs/tags/${tag}`], {
      cwd: rootDir,
      stdio,
    });
  } catch (error) {
    spawnSync("git", ["tag", "-d", tag], { cwd: rootDir, stdio: "ignore" });
    throw error;
  }

  return {
    tag,
    version: targetVersion,
    message,
    remote: normalizedRemote,
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const result = createReleaseTag({
      rootDir: process.cwd(),
      notes: process.env.RELEASE_NOTES ?? "",
    });
    process.stdout.write(
      `Создан и отправлен тег ${result.tag} в ${result.remote}.\n`,
    );
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
