import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { EditorView } from "@codemirror/view";
import { clearMocks, mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { afterEach, expect, test, vi } from "vitest";
import { mountEditor } from "./editor";
import type { FileKind } from "./editor-file";
import { showLaunch } from "./launch";

vi.hoisted(() => {
  Object.defineProperty(navigator, "platform", {
    value: "MacIntel",
    configurable: true,
  });
});

let view: EditorView | undefined;

afterEach(() => {
  view?.destroy();
  view = undefined;
  document.body.replaceChildren();
  clearMocks();
  vi.unstubAllGlobals();
});

test.each<[FileKind, string]>([
  ["toml", "Исходный текст TOML"],
  ["yaml", "Исходный текст YAML"],
  ["json", "Исходный текст JSON"],
  ["csv", "Исходный текст CSV"],
  ["makefile", "Исходный текст Makefile"],
  ["justfile", "Исходный текст Justfile"],
  ["text", "Исходный текст"],
])(
  "отключает Markdown-разметку для %s и выставляет data-kind и aria-label",
  (kind, label) => {
    const source =
      "# заголовок\n---\n**жирный**\n- пункт\n| a | b |\n| - | - |\n| 1 | 2 |\n";
    mockIPC(() => []);
    view = mountEditor(document.body, source, { kind });

    expect(view.dom.getAttribute("data-kind")).toBe(kind);
    expect(view.contentDOM.getAttribute("aria-label")).toBe(label);
    expect(
      view.contentDOM.querySelector(
        ".cm-heading, .cm-bullet, .cm-quote, table, strong",
      ),
    ).toBeNull();
    expect(view.contentDOM.textContent).toContain("# заголовок");
    expect(view.contentDOM.textContent).toContain("**жирный**");
  },
);

test.each<
  ["toml" | "yaml" | "json" | "csv" | "makefile" | "justfile", string]
>([
  ["toml", "a = 1\n"],
  ["yaml", "a: 1\n"],
  ["json", '{"a": 1}\n'],
  ["csv", "a,b\n1,2\n"],
  ["makefile", "all:\n\techo ok\n"],
  ["justfile", "build:\n\techo ok\n"],
])(
  "подсвечивает %s через IPC highlight, обновляет после правки и игнорирует устаревший ответ",
  async (kind, source) => {
    const calls: { lang: string; code: string }[] = [];
    let releaseFirst!: (
      spans: { start: number; end: number; class: string }[],
    ) => void;
    let firstCall = true;
    mockIPC((command, args) => {
      if (command !== "highlight") throw new Error(command);
      const payload = args as { lang: string; code: string };
      calls.push(payload);
      if (firstCall) {
        firstCall = false;
        return new Promise((resolve) => {
          releaseFirst = resolve;
        });
      }
      return [{ start: 0, end: 1, class: "c0 keyword" }];
    });

    view = mountEditor(document.body, source, { kind });
    await vi.waitFor(() => {
      expect(calls).toEqual([{ lang: kind, code: source }]);
    });

    const edited = `# ${source}`;
    view.dispatch({ changes: { from: 0, insert: "# " } });
    await vi.waitFor(() => {
      expect(calls).toHaveLength(2);
      expect(calls[1]).toEqual({ lang: kind, code: edited });
    });

    await vi.waitFor(() => {
      expect(view?.contentDOM.querySelector(".c0.keyword")?.textContent).toBe(
        "#",
      );
    });

    // Запоздавший ответ для старого текста не перетирает актуальную подсветку.
    releaseFirst([{ start: 0, end: 1, class: "stale" }]);
    await Promise.resolve();
    expect(view.contentDOM.querySelector(".stale")).toBeNull();
    expect(view.contentDOM.querySelector(".c0.keyword")?.textContent).toBe("#");
  },
);

test("не блокирует повторный запрос подсветки при откате правки до ответа IPC", async () => {
  const calls: string[] = [];
  let releasePending!: (
    spans: { start: number; end: number; class: string }[],
  ) => void;
  mockIPC((_command, args) => {
    const { code } = args as { lang: string; code: string };
    calls.push(code);
    if (calls.length === 2) {
      return new Promise((resolve) => {
        releasePending = resolve;
      });
    }
    return [{ start: 0, end: 1, class: "keyword" }];
  });

  view = mountEditor(document.body, "a = 1\n", { kind: "toml" });
  await vi.waitFor(() => {
    expect(view?.contentDOM.querySelector(".keyword")?.textContent).toBe("a");
  });

  // Вводим символ, затем откатываем до завершения второго IPC.
  view.dispatch({ changes: { from: 0, insert: "x" } });
  await vi.waitFor(() => {
    expect(calls).toHaveLength(2);
  });
  view.dispatch({ changes: { from: 0, to: 1 } });

  releasePending([{ start: 0, end: 1, class: "stale" }]);
  await new Promise((resolve) => setTimeout(resolve, 0));

  // Повторный ввод того же символа должен отправить новый запрос.
  view.dispatch({ changes: { from: 0, insert: "x" } });
  await vi.waitFor(() => {
    expect(calls).toHaveLength(3);
  });
  await vi.waitFor(() => {
    expect(view?.contentDOM.querySelector(".keyword")?.textContent).toBe("x");
  });
});

test("обрезает длинный ASCII-файл до конца строки в пределах 64 КБ", async () => {
  const calls: string[] = [];
  mockIPC((_command, args) => {
    const { code } = args as { lang: string; code: string };
    calls.push(code);
    return [];
  });

  const line = "k = 1\n";
  const prefix = line.repeat(Math.floor((64 * 1024) / line.length));
  const full = `${prefix}tail = 2\nnext = 3\n`;
  view = mountEditor(document.body, full, { kind: "toml" });
  await vi.waitFor(() => {
    expect(calls).toHaveLength(1);
  });
  expect(calls[0]).toBe(prefix);
});

test("не вызывает highlight для обычного текста и поддерживает Mod-s", async () => {
  const calls: string[] = [];
  let saved = 0;
  mockIPC((command) => {
    calls.push(command);
    return [];
  });

  view = mountEditor(document.body, "простой текст", {
    kind: "text",
    onSave: () => {
      saved += 1;
    },
  });
  await Promise.resolve();
  expect(calls).toEqual([]);

  const saveEvent = new KeyboardEvent("keydown", {
    key: "s",
    metaKey: true,
    bubbles: true,
    cancelable: true,
  });
  view.contentDOM.dispatchEvent(saveEvent);
  expect(saved).toBe(1);
});

test("пустой экран перечисляет все редактируемые форматы в подсказке", async () => {
  mockWindows("nimmd-window-1");
  mockIPC(() => ({ mode: "edit", path: null, errors: [] }));

  const root = document.createElement("div");
  await showLaunch(root);
  const note = root.querySelector(".empty-state-note")?.textContent ?? "";
  for (const ext of [
    ".md",
    ".markdown",
    ".mdown",
    ".mkd",
    ".toml",
    ".yaml",
    ".yml",
    ".json",
    ".jsonc",
    ".jsonl",
    ".ndjson",
    ".geojson",
    ".csv",
    "Makefile",
    ".mk",
    ".mak",
    ".make",
    "Justfile",
    ".just",
    ".justfile",
    ".txt",
  ]) {
    expect(note).toContain(ext);
  }
});

test("сохраняет прежнюю подсветку до прихода ответа highlight после правки", async () => {
  let releaseSecond!: (
    spans: { start: number; end: number; class: string }[],
  ) => void;
  let call = 0;
  mockIPC(() => {
    call += 1;
    if (call === 1) return [{ start: 0, end: 1, class: "keyword" }];
    return new Promise((resolve) => {
      releaseSecond = resolve;
    });
  });

  view = mountEditor(document.body, "a = 1\n", { kind: "toml" });
  await vi.waitFor(() => {
    expect(view?.contentDOM.querySelector(".keyword")?.textContent).toBe("a");
  });

  view.dispatch({ changes: { from: 0, insert: "  " } });
  await vi.waitFor(() => {
    expect(call).toBe(2);
  });
  expect(view.contentDOM.querySelector(".keyword")?.textContent).toBe("a");

  releaseSecond([{ start: 2, end: 3, class: "updated" }]);
  await vi.waitFor(() => {
    expect(view?.contentDOM.querySelector(".updated")?.textContent).toBe("a");
  });
  expect(view.contentDOM.querySelector(".keyword")).toBeNull();
});

test("редактор и уведомления используют всю ширину окна, кроме пустого экрана", () => {
  const styleCss = readFileSync(
    resolve(import.meta.dirname, "style.css"),
    "utf8",
  );
  const rule = (selector: string): string => {
    const start = styleCss.indexOf(`${selector} {`);
    expect(start, selector).toBeGreaterThanOrEqual(0);
    const bodyStart = start + selector.length + 2;
    const end = styleCss.indexOf("}", bodyStart);
    expect(end, selector).toBeGreaterThan(bodyStart);
    return styleCss.slice(bodyStart, end);
  };

  expect(rule(".launch-summary,\n.editor-document")).not.toContain(
    "max-width:",
  );
  expect(rule("#launch-notice")).not.toContain("max-width:");
  expect(rule(".launch-summary.empty-state")).toContain("max-width: 46rem");
});
