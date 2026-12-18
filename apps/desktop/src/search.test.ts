import { EditorView } from "@codemirror/view";
import { clearMocks, mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { afterEach, expect, test, vi } from "vitest";
import { domSearchTarget } from "./dom-search";
import { mountEditor } from "./editor";
import { editorSearchTarget } from "./editor-search";
import { attachFindBar } from "./find-bar";
import { showLaunch } from "./launch";
import { findTextMatches } from "./search-match";
import { showView } from "./view";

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

function pressKey(
  target: EventTarget,
  init: KeyboardEventInit,
): KeyboardEvent {
  const event = new KeyboardEvent("keydown", {
    bubbles: true,
    cancelable: true,
    ...init,
  });
  target.dispatchEvent(event);
  return event;
}

function setInputValue(input: HTMLInputElement, value: string): void {
  input.value = value;
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

function requireElement(parent: ParentNode, selector: string): HTMLElement {
  const element = parent.querySelector<HTMLElement>(selector);
  expect(element, selector).not.toBeNull();
  if (!element) throw new Error(`Element not found: ${selector}`);
  return element;
}

function requireInput(parent: ParentNode, selector: string): HTMLInputElement {
  const element = requireElement(parent, selector);
  if (!(element instanceof HTMLInputElement)) {
    throw new Error(`Expected HTMLInputElement for ${selector}`);
  }
  return element;
}

function requireButton(
  parent: ParentNode,
  selector: string,
): HTMLButtonElement {
  const element = requireElement(parent, selector);
  if (!(element instanceof HTMLButtonElement)) {
    throw new Error(`Expected HTMLButtonElement for ${selector}`);
  }
  return element;
}

test("findTextMatches находит вхождения без учёта регистра, включая кириллицу и лимит", () => {
  const result = findTextMatches("Привет, мир! привет ПРИВЕТ", "привет");
  expect(result).toEqual({
    capped: false,
    matches: [
      { from: 0, to: 6 },
      { from: 13, to: 19 },
      { from: 20, to: 26 },
    ],
  });

  const capped = findTextMatches("a a a a", "a", 2);
  expect(capped).toEqual({
    capped: true,
    matches: [
      { from: 0, to: 1 },
      { from: 2, to: 3 },
    ],
  });

  expect(findTextMatches("abc", "")).toEqual({ matches: [], capped: false });
  expect(findTextMatches("abc", "zzz")).toEqual({ matches: [], capped: false });

  // Символ İ меняет длину при toLowerCase в JS (2 UTF-16 code units).
  const plainDotted = findTextMatches("xİy İ", "İ");
  expect(plainDotted).toEqual({
    capped: false,
    matches: [
      { from: 1, to: 2 },
      { from: 4, to: 5 },
    ],
  });
});

test("Cmd+F в редакторе подсвечивает совпадения, переходит стрелками и горячими клавишами и закрывается по Esc", () => {
  const root = document.createElement("div");
  document.body.append(root);
  const source = "alpha beta\nAlpha gamma\nALPHA delta";
  view = mountEditor(root, source, { kind: "makefile" });
  const target = editorSearchTarget(view);
  const bar = attachFindBar(root, () => target);

  // Работает и для русской раскладки через code: "KeyF".
  pressKey(view.contentDOM, { key: "а", code: "KeyF", metaKey: true });

  const searchBar = root.querySelector(".nimmd-search-bar");
  expect(searchBar).not.toBeNull();
  const input = requireInput(root, ".nimmd-search-input");
  const count = requireElement(root, ".nimmd-search-count");
  const prev = requireButton(root, ".nimmd-search-prev");
  const next = requireButton(root, ".nimmd-search-next");
  const close = requireButton(root, ".nimmd-search-close");
  expect(document.activeElement).toBe(input);
  expect(prev.disabled).toBe(true);
  expect(next.disabled).toBe(true);

  setInputValue(input, "alpha");
  expect(count.textContent).toBe("1 из 3");
  expect(prev.disabled).toBe(false);
  expect(next.disabled).toBe(false);
  expect(view.contentDOM.querySelectorAll(".nimmd-search-match")).toHaveLength(
    3,
  );
  expect(
    view.contentDOM.querySelector(".nimmd-search-match-current")?.textContent,
  ).toBe("alpha");

  next.click();
  expect(count.textContent).toBe("2 из 3");
  expect(
    view.contentDOM.querySelector(".nimmd-search-match-current")?.textContent,
  ).toBe("Alpha");

  pressKey(input, { key: "Enter" });
  expect(count.textContent).toBe("3 из 3");
  expect(
    view.contentDOM.querySelector(".nimmd-search-match-current")?.textContent,
  ).toBe("ALPHA");

  // Повторное нажатие Cmd+F при открытой панели сохраняет текущее совпадение.
  pressKey(input, { key: "f", metaKey: true });
  expect(count.textContent).toBe("3 из 3");

  // События во время композиции IME игнорируются.
  pressKey(input, { key: "Enter", isComposing: true });
  expect(count.textContent).toBe("3 из 3");
  pressKey(input, { key: "Escape", isComposing: true });
  expect(root.querySelector(".nimmd-search-bar")).not.toBeNull();

  // Зацикливание вперёд и назад.
  next.click();
  expect(count.textContent).toBe("1 из 3");
  prev.click();
  expect(count.textContent).toBe("3 из 3");

  pressKey(input, { key: "Enter", shiftKey: true });
  expect(count.textContent).toBe("2 из 3");

  pressKey(input, { key: "п", code: "KeyG", metaKey: true });
  expect(count.textContent).toBe("3 из 3");
  pressKey(input, { key: "п", code: "KeyG", metaKey: true, shiftKey: true });
  expect(count.textContent).toBe("2 из 3");

  // Отсутствие совпадений отключает стрелки.
  setInputValue(input, "missing");
  expect(count.textContent).toBe("Нет совпадений");
  expect(count.classList.contains("nimmd-search-empty")).toBe(true);
  expect(prev.disabled).toBe(true);
  expect(next.disabled).toBe(true);
  expect(view.contentDOM.querySelectorAll(".nimmd-search-match")).toHaveLength(
    0,
  );

  // Восстановление совпадений выбирает ближайшее к курсору (второе совпадение) и закрывается по Esc.
  setInputValue(input, "alpha");
  expect(count.textContent).toBe("2 из 3");
  pressKey(input, { key: "Escape" });
  expect(root.querySelector(".nimmd-search-bar")).toBeNull();
  expect(view.contentDOM.querySelectorAll(".nimmd-search-match")).toHaveLength(
    0,
  );

  // Повторное открытие через Cmd+F и закрытие кнопкой ×.
  pressKey(document.body, { key: "f", metaKey: true });
  expect(root.querySelector(".nimmd-search-bar")).not.toBeNull();
  root.querySelector<HTMLButtonElement>(".nimmd-search-close")?.click();
  expect(root.querySelector(".nimmd-search-bar")).toBeNull();
  expect(close.isConnected).toBe(false);

  bar.destroy();
});

test("подставляет однострочное выделение при Cmd+F и обновляет счётчик при правке", () => {
  const root = document.createElement("div");
  document.body.append(root);
  view = mountEditor(root, "build: test\necho build\n", { kind: "justfile" });
  view.dispatch({ selection: { anchor: 0, head: 5 } });
  const target = editorSearchTarget(view);
  const bar = attachFindBar(root, () => target);

  pressKey(view.contentDOM, { key: "f", metaKey: true });
  const input = requireInput(root, ".nimmd-search-input");
  const count = requireElement(root, ".nimmd-search-count");
  expect(input.value).toBe("build");
  expect(count.textContent).toBe("1 из 2");

  view.dispatch({ changes: { from: view.state.doc.length, insert: "build\n" } });
  bar.refresh();
  expect(count.textContent).toBe("1 из 3");

  bar.destroy();
});

test("поиск в Markdown live preview раскрывает активное совпадение внутри форматирования", () => {
  const root = document.createElement("div");
  document.body.append(root);
  view = mountEditor(root, "Первая строка\n\n**секрет** и снова секрет\n", {
    kind: "markdown",
  });
  const target = editorSearchTarget(view);
  const bar = attachFindBar(root, () => target);

  pressKey(view.contentDOM, { key: "f", metaKey: true });
  const input = requireInput(root, ".nimmd-search-input");
  const count = requireElement(root, ".nimmd-search-count");
  setInputValue(input, "секрет");
  expect(count.textContent).toBe("1 из 2");
  expect(
    view.contentDOM.querySelector(".nimmd-search-match-current")?.textContent,
  ).toBe("секрет");
  // Строка с активным совпадением раскрыта, видны маркеры **.
  expect(view.contentDOM.textContent).toContain("**секрет**");

  bar.destroy();
});

test("поиск в DOM работает сквозь вложенные теги, переходит ↑/↓ и чисто снимает mark", () => {
  const root = document.createElement("div");
  document.body.append(root);
  const article = document.createElement("main");
  const p = document.createElement("p");
  const part1 = document.createTextNode("foo ");
  const strong = document.createElement("strong");
  strong.textContent = "bar";
  const part2 = document.createTextNode(" baz and foo bar again");
  p.append(part1, strong, part2);
  const p2 = document.createElement("p");
  p2.textContent = "end";
  const p3 = document.createElement("p");
  p3.textContent = "start";
  article.append(p, p2, p3);
  root.append(article);

  const scrolled: Element[] = [];
  const originalDescriptor = Object.getOwnPropertyDescriptor(
    HTMLElement.prototype,
    "scrollIntoView",
  );
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
    configurable: true,
    value(this: HTMLElement) {
      scrolled.push(this);
    },
  });
  try {
    const target = domSearchTarget(article);
    const bar = attachFindBar(root, () => target);
    pressKey(root, { key: "f", metaKey: true });
    const input = requireInput(root, ".nimmd-search-input");
    const count = requireElement(root, ".nimmd-search-count");
    const prev = requireButton(root, ".nimmd-search-prev");
    const next = requireButton(root, ".nimmd-search-next");

    setInputValue(input, "foo bar");
    expect(count.textContent).toBe("1 из 2");
    expect(
      article.querySelectorAll("mark.nimmd-search-match-current").length,
    ).toBeGreaterThanOrEqual(2);
    // Прокручивается первый фрагмент совпадения ("foo "), а не последний ("bar").
    expect(scrolled[0]?.textContent).toBe("foo ");
    expect(article.textContent).toBe("foo bar baz and foo bar againendstart");

    // Поиск не склеивает текст соседних абзацев.
    setInputValue(input, "endstart");
    expect(count.textContent).toBe("Нет совпадений");

    setInputValue(input, "foo bar");
    next.click();
    expect(count.textContent).toBe("2 из 2");
    prev.click();
    expect(count.textContent).toBe("1 из 2");

    pressKey(input, { key: "Escape" });
    expect(article.querySelectorAll("mark")).toHaveLength(0);
    expect(article.textContent).toBe("foo bar baz and foo bar againendstart");

    bar.destroy();
  } finally {
    if (originalDescriptor) {
      Object.defineProperty(
        HTMLElement.prototype,
        "scrollIntoView",
        originalDescriptor,
      );
    } else {
      Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
    }
  }
});

test("showView и read-only редактор поддерживают поиск по Cmd+F", async () => {
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  const viewRoot = document.createElement("div");
  document.body.append(viewRoot);
  mockIPC((command) => {
    if (command === "get_view") {
      return {
        body: '<main class="nimmd nimmd-data" data-kind="makefile"><pre class="data"><span class="entity">all</span>: build\nbuild:\n\techo build</pre></main>',
        windowLabel: "nimmd-window-1",
      };
    }
    if (command === "get_launch") {
      return { mode: "view", path: "Makefile", errors: [] };
    }
    throw new Error(command);
  });

  await showView(viewRoot);
  pressKey(viewRoot, { key: "f", metaKey: true });
  const viewInput = requireInput(viewRoot, ".nimmd-search-input");
  setInputValue(viewInput, "build");
  expect(
    viewRoot.querySelector(".nimmd-search-count")?.textContent,
  ).toBe("1 из 3");
  pressKey(viewInput, { key: "Escape" });
  expect(viewRoot.querySelectorAll("mark")).toHaveLength(0);
  viewRoot.remove();
  clearMocks();

  // Read-only режим редактора (например, слишком большой файл).
  const editRoot = document.createElement("div");
  document.body.append(editRoot);
  mockWindows("nimmd-window-2");
  mockIPC(
    (command) => {
      if (command === "get_launch") {
        return { mode: "edit", path: "big.txt", errors: [] };
      }
      if (command === "get_editor") {
        return {
          kind: "text",
          body: "",
          windowLabel: "nimmd-window-2",
          source: null,
          revision: null,
          watchWarning: null,
          format: null,
          readOnlyReason: "tooLarge",
          readOnlyText: "needle one\nneedle two",
        };
      }
      return null;
    },
    { shouldMockEvents: true },
  );

  await showLaunch(editRoot);
  pressKey(editRoot, { key: "f", metaKey: true });
  const roInput = requireInput(editRoot, ".nimmd-search-input");
  setInputValue(roInput, "needle");
  expect(editRoot.querySelector(".nimmd-search-count")?.textContent).toBe(
    "1 из 2",
  );
  pressKey(roInput, { key: "Escape" });
  expect(editRoot.querySelectorAll("mark")).toHaveLength(0);
});
