// Манифест обновления latest.json для плагина updater (спек 5.6).
// Запуск: node scripts/latest-json.mjs <тег> <цель Rust> <файл .sig> [файл заметок] > latest.json
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const PLATFORMS = {
  "aarch64-apple-darwin": "darwin-aarch64",
  "x86_64-apple-darwin": "darwin-x86_64",
};
const FIELDS = ["tag", "target", "signature", "notes", "pubDate"];

// Подпись берётся как есть: плагин сам декодирует содержимое .sig.
export function latestJson(options) {
  const extra = Object.keys(options).filter((key) => !FIELDS.includes(key));
  if (extra.length) throw new Error(`лишние поля: ${extra.join(", ")}`);
  const { tag, target, signature, notes = "", pubDate = new Date() } = options;
  if (!/^v\d+\.\d+\.\d+$/.test(tag)) {
    throw new Error(`тег ${JSON.stringify(tag)} не похож на vX.Y.Z`);
  }
  if (!Object.hasOwn(PLATFORMS, target)) {
    throw new Error(`цель сборки ${JSON.stringify(target)} не поддерживается`);
  }
  if (typeof signature !== "string" || signature === "") {
    throw new Error("подпись архива пуста");
  }
  return {
    version: tag.slice(1),
    notes,
    pub_date: pubDate.toISOString(),
    platforms: {
      [PLATFORMS[target]]: {
        signature,
        url: `https://github.com/syper-freedm/NimMD/releases/download/${tag}/NimMD.app.tar.gz`,
      },
    },
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [tag, target, signatureFile, notesFile] = process.argv.slice(2);
  try {
    const manifest = latestJson({
      tag,
      target,
      signature: readFileSync(signatureFile, "utf8"),
      notes: notesFile ? readFileSync(notesFile, "utf8") : "",
    });
    process.stdout.write(`${JSON.stringify(manifest, null, 2)}\n`);
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
