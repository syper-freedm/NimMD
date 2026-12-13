// Чтение единого номера версии проекта X.Y.Z из [workspace.package] в корневом Cargo.toml.
// Запуск: node scripts/version.mjs
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const SEMVER_RE = /^\d+\.\d+\.\d+$/;
export const WORKSPACE_CRATES = [
  "nimmd-core",
  "nimmd-assets",
  "nimmd-ffi",
  "nimmd-desktop",
];
const WORKSPACE_CRATE_SET = new Set(WORKSPACE_CRATES);

export function readWorkspaceVersion(rootDir = process.cwd()) {
  const cargoTomlPath = join(rootDir, "Cargo.toml");
  const raw = readFileSync(cargoTomlPath, "utf8");
  let inWorkspacePackage = false;
  let version = null;

  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed.startsWith("[")) {
      inWorkspacePackage = /^\[workspace\.package\](?:\s*(?:#.*)?)?$/.test(
        trimmed,
      );
      continue;
    }
    if (inWorkspacePackage) {
      const match = /^version\s*=\s*"([^"]+)"(?:\s*(?:#.*)?)?$/.exec(trimmed);
      if (match) {
        version = match[1];
        break;
      }
    }
  }

  if (version === null) {
    throw new Error("Не найдена версия [workspace.package] в Cargo.toml.");
  }
  if (!SEMVER_RE.test(version)) {
    throw new Error(
      `Версия в Cargo.toml ([workspace.package]) должна иметь вид X.Y.Z, получено: ${JSON.stringify(version)}.`,
    );
  }
  return version;
}

export function readCargoLockWorkspaceVersions(rootDir = process.cwd()) {
  const lockPath = join(rootDir, "Cargo.lock");
  if (!existsSync(lockPath)) return null;

  const raw = readFileSync(lockPath, "utf8");
  const versions = {};
  let current = null;

  const flush = () => {
    if (
      current &&
      WORKSPACE_CRATE_SET.has(current.name) &&
      current.source === null
    ) {
      versions[current.name] = current.version;
    }
  };

  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (/^\[\[package\]\](?:\s*(?:#.*)?)?$/.test(trimmed)) {
      flush();
      current = { name: null, version: null, source: null };
      continue;
    }
    if (!current) continue;
    if (trimmed.startsWith("[")) {
      flush();
      current = null;
      continue;
    }
    const nameMatch = /^name\s*=\s*"([^"]+)"$/.exec(trimmed);
    if (nameMatch) {
      current.name = nameMatch[1];
      continue;
    }
    const versionMatch = /^version\s*=\s*"([^"]+)"$/.exec(trimmed);
    if (versionMatch) {
      current.version = versionMatch[1];
      continue;
    }
    const sourceMatch = /^source\s*=\s*"([^"]+)"$/.exec(trimmed);
    if (sourceMatch) {
      current.source = sourceMatch[1];
    }
  }
  flush();

  return versions;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    process.stdout.write(`${readWorkspaceVersion()}\n`);
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
