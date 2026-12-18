import { invoke } from "@tauri-apps/api/core";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import type { EditorView } from "@codemirror/view";
import { domSearchTarget } from "./dom-search";
import { documentFragment } from "./document-fragment";
import { attachFindBar, type FindBarController } from "./find-bar";
import { documentShown } from "./update-banner";
import type { EditorFile, EditorDocument, ReadOnlyReason } from "./editor-file";
import type { SearchTarget } from "./search-match";

export interface Launch {
  mode: "edit" | "view";
  path: string | null;
  errors: string[];
}

function readOnlyFrame(
  document: Document,
  reason: ReadOnlyReason,
  source: string,
): HTMLElement {
  const main = document.createElement("main");
  main.className = "nimmd editor-document";
  const banner = document.createElement("p");
  banner.className = "banner";
  banner.setAttribute("role", "alert");
  banner.textContent =
    reason === "tooLarge"
      ? "Файл слишком большой для редактирования. Показаны первые 10 МиБ."
      : "Кодировка не UTF-8. Редактирование недоступно.";
  const text = document.createElement("pre");
  text.tabIndex = 0;
  text.textContent = source;
  main.append(banner, text);
  return main;
}

const launchFindBars = new WeakMap<HTMLElement, FindBarController>();

async function openEditor(
  root: HTMLElement,
  content: HTMLElement,
): Promise<void> {
  const status = document.createElement("p");
  status.setAttribute("role", "status");
  status.textContent = "Загрузка документа…";
  content.replaceChildren(status);
  let file: EditorFile | undefined;
  let externalPending = false;
  let closingBeforeMount = false;
  const finishClose = async (confirmed: boolean): Promise<void> => {
    await invoke("finish_editor_close", { confirmed });
  };
  const isClosing = () => closingBeforeMount;
  const hasPendingChange = () => externalPending;
  try {
    const webview = getCurrentWebview();
    await Promise.all([
      webview.listen("nimmd-editor-external", () => {
        if (file) void file.refresh();
        else externalPending = true;
      }),
      webview.listen("nimmd-editor-close", () => {
        if (file) {
          void file.close(finishClose);
        } else if (!closingBeforeMount) {
          closingBeforeMount = true;
          void finishClose(true).catch(() => {
            closingBeforeMount = false;
          });
        }
      }),
    ]);
    if (isClosing()) return;

    const payload = await invoke<EditorDocument>("get_editor");
    if (isClosing()) return;
    const firstFrame =
      payload.source === null
        ? readOnlyFrame(
            content.ownerDocument,
            payload.readOnlyReason,
            payload.readOnlyText,
          )
        : documentFragment(payload);
    status.replaceWith(firstFrame);

    if (payload.source !== null) {
      // Между двумя callback WebView успевает показать HTML ядра.
      await new Promise<void>((resolve) => {
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            resolve();
          });
        });
      });
    }
    if (isClosing()) return;
    // Первый кадр уже в DOM: теперь Rust может запускать таймер автопроверки.
    documentShown();
    const [{ mountEditor, setEditorLocked }, { EditorFile }, { editorSearchTarget }] =
      await Promise.all([
        import("./editor"),
        import("./editor-file"),
        import("./editor-search"),
      ]);
    if (isClosing()) return;
    const notice = document.createElement("div");
    const editorRoot = document.createElement("div");
    editorRoot.className = "nimmd editor-document";
    let view: EditorView | undefined;
    let searchTarget: SearchTarget | null = null;
    launchFindBars.get(root)?.destroy();
    const findBar: FindBarController = attachFindBar(root, () => searchTarget);
    launchFindBars.set(root, findBar);
    let titleUpdate = Promise.resolve();
    const show = (next: EditorDocument, frame?: HTMLElement) => {
      const focused = view?.hasFocus ?? true;
      searchTarget?.clear();
      searchTarget = null;
      view?.destroy();
      view = undefined;
      if (next.source === null) {
        const readOnlyNode =
          frame ??
          readOnlyFrame(
            content.ownerDocument,
            next.readOnlyReason,
            next.readOnlyText,
          );
        content.replaceChildren(notice, readOnlyNode);
        const pre = readOnlyNode.querySelector("pre");
        searchTarget = pre ? domSearchTarget(pre) : null;
        findBar.refresh();
        return;
      }
      content.replaceChildren(editorRoot);
      editorRoot.replaceChildren(notice);
      view = mountEditor(editorRoot, next.source, {
        kind: next.kind,
        windowLabel: next.windowLabel,
        onChange: () => {
          file?.changed();
          findBar.refresh();
        },
        onSave: () => {
          void file?.save();
        },
      });
      searchTarget = editorSearchTarget(view);
      findBar.refresh();
      if (focused) view.focus();
    };
    show(payload, firstFrame);
    file = new EditorFile(notice, payload, {
      read: () => view?.state.doc ?? null,
      replace: show,
      dirty: (dirty) => {
        titleUpdate = titleUpdate
          .then(async () => {
            await invoke("set_document_edited", { edited: dirty });
          })
          .catch(() => {
            // Состояние файла не зависит от того, успело ли окно обновить заголовок.
          });
      },
      lock: (locked) => {
        if (view) setEditorLocked(view, locked);
      },
      focus: () => {
        view?.focus();
      },
    });
    root.addEventListener("keydown", (event) => {
      if (
        !event.defaultPrevented &&
        event.metaKey &&
        !event.ctrlKey &&
        !event.altKey &&
        !event.shiftKey &&
        (event.key.toLowerCase() === "s" || event.code === "KeyS") &&
        view &&
        file
      ) {
        event.preventDefault();
        void file.save();
      }
    });
    if (hasPendingChange()) await file.refresh();
  } catch (error) {
    launchFindBars.get(root)?.destroy();
    launchFindBars.delete(root);
    status.setAttribute("role", "alert");
    status.textContent =
      typeof error === "string"
        ? error
        : "Не удалось открыть редактор. Закройте окно и откройте файл снова.";
    content.append(status);
  }
}

function renderEmptySummary(
  summary: HTMLElement,
  errorList: HTMLUListElement | null,
): void {
  const doc = summary.ownerDocument;
  summary.className = "launch-summary empty-state";

  const heading = doc.createElement("h1");
  heading.textContent = "Файл не открыт";

  const lead = doc.createElement("p");
  lead.className = "empty-state-lead";
  lead.textContent =
    "NimMD открывает каждый файл в отдельном окне. Чтобы начать работу, выберите удобный способ:";

  const hints = doc.createElement("ul");
  hints.className = "empty-state-hints";
  const plainHints = [
    "Перетащите файл в это окно или на иконку NimMD в Dock.",
    "В Finder откройте файл через «Открыть в программе → NimMD» или двойным щелчком, если NimMD выбран приложением по умолчанию.",
    "Для быстрого просмотра в Finder выделите файл и нажмите пробел — в окне Quick Look доступна кнопка «Открыть в NimMD».",
  ];
  for (const text of plainHints) {
    const item = doc.createElement("li");
    item.textContent = text;
    hints.append(item);
  }
  const cliItem = doc.createElement("li");
  const cliCode = doc.createElement("code");
  cliCode.textContent = "open -a NimMD файл.md";
  cliItem.append("Из терминала: ", cliCode, ".");
  hints.append(cliItem);

  const note = doc.createElement("p");
  note.className = "empty-state-note";
  note.textContent =
    "Для редактирования подходят Markdown (.md, .markdown, .mdown, .mkd), TOML (.toml), YAML (.yaml, .yml), JSON (.json, .jsonc, .jsonl, .ndjson, .geojson), CSV (.csv), Makefile (Makefile, .mk, .mak, .make), Justfile (Justfile, .just, .justfile) и текст (.txt); сохранение — по ⌘S, поиск — по ⌘F.";

  const nodes: HTMLElement[] = [heading];
  if (errorList !== null) nodes.push(errorList);
  nodes.push(lead, hints, note);
  summary.replaceChildren(...nodes);
}

export async function showLaunch(root: HTMLElement): Promise<void> {
  const summary = document.createElement("header");
  summary.className = "launch-summary";
  const content = document.createElement("div");
  let opening = false;
  let generation = 0;
  async function refresh(): Promise<void> {
    const request = ++generation;
    try {
      const launch = await invoke<Launch>("get_launch");
      if (request !== generation) return;

      let errorList: HTMLUListElement | null = null;
      if (launch.errors.length > 0) {
        errorList = document.createElement("ul");
        errorList.setAttribute("role", "alert");
        for (const error of launch.errors) {
          const item = document.createElement("li");
          item.textContent = error;
          errorList.append(item);
        }
      }

      root.dataset.mode = launch.mode;
      root.removeAttribute("role");
      if (!summary.parentNode) root.replaceChildren(summary, content);

      if (launch.path === null) {
        renderEmptySummary(summary, errorList);
      } else {
        summary.className = "launch-summary";
        const heading = document.createElement("h1");
        heading.textContent =
          launch.mode === "view" ? "Просмотр" : "Редактирование";
        const path = document.createElement("p");
        path.className = "document-path";
        path.textContent = launch.path;
        summary.replaceChildren(heading, path);
        if (errorList !== null) {
          summary.append(errorList);
        }
      }

      if (launch.mode === "edit" && launch.path !== null && !opening) {
        opening = true;
        await openEditor(root, content);
      }
    } catch {
      if (request !== generation) return;
      const error =
        "Не удалось получить параметры запуска. Перезапустите NimMD.";
      if (opening) {
        const warning = document.createElement("p");
        warning.setAttribute("role", "alert");
        warning.textContent = error;
        summary.replaceChildren(warning);
      } else {
        root.setAttribute("role", "alert");
        root.textContent = error;
      }
    }
  }

  root.addEventListener("nimmd-launch-changed", () => {
    void refresh();
  });
  await refresh();
}
