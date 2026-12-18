import type { SearchStatus, SearchTarget } from "./search-match";

export interface FindBarController {
  open(): void;
  close(restoreFocus?: boolean): void;
  refresh(): void;
  destroy(): void;
}

function isCmdShortcut(event: KeyboardEvent, letter: string): boolean {
  if (!event.metaKey || event.ctrlKey || event.altKey) return false;
  const code = `Key${letter.toUpperCase()}`;
  return event.key.toLowerCase() === letter.toLowerCase() || event.code === code;
}

function formatCounter(query: string, status: SearchStatus): string {
  if (!query) return "";
  if (status.total === 0) return "Нет совпадений";
  const suffix = status.capped ? "+" : "";
  return `${String(status.current)} из ${String(status.total)}${suffix}`;
}

export function attachFindBar(
  root: HTMLElement,
  getTarget: () => SearchTarget | null,
): FindBarController {
  const doc = root.ownerDocument;
  let bar: HTMLElement | null = null;
  let input: HTMLInputElement | null = null;
  let counter: HTMLSpanElement | null = null;
  let prevButton: HTMLButtonElement | null = null;
  let nextButton: HTMLButtonElement | null = null;
  let currentQuery = "";
  let destroyed = false;

  const updateStatus = (status: SearchStatus) => {
    if (!counter || !prevButton || !nextButton) return;
    counter.textContent = formatCounter(currentQuery, status);
    counter.classList.toggle(
      "nimmd-search-empty",
      currentQuery.length > 0 && status.total === 0,
    );
    const disabled = status.total === 0;
    prevButton.disabled = disabled;
    nextButton.disabled = disabled;
  };

  const runSearch = (query: string) => {
    currentQuery = query;
    const target = getTarget();
    if (!target) {
      updateStatus({ total: 0, current: 0, capped: false });
      return;
    }
    updateStatus(target.search(query));
  };

  const step = (delta: 1 | -1) => {
    const target = getTarget();
    if (!target) return;
    if (!currentQuery) return;
    updateStatus(target.step(delta));
  };

  const close = (restoreFocus = true) => {
    if (!bar) return;
    getTarget()?.clear();
    bar.remove();
    bar = null;
    input = null;
    counter = null;
    prevButton = null;
    nextButton = null;
    if (restoreFocus) {
      getTarget()?.focusDocument();
    }
  };

  const mountBar = () => {
    const container = doc.createElement("div");
    container.className = "nimmd-search-bar";
    container.setAttribute("role", "search");
    container.setAttribute("aria-label", "Поиск по документу");

    const field = doc.createElement("input");
    field.type = "text";
    field.className = "nimmd-search-input";
    field.placeholder = "Найти…";
    field.setAttribute("aria-label", "Найти в документе");
    field.spellcheck = false;
    field.autocomplete = "off";
    field.value = currentQuery;

    const status = doc.createElement("span");
    status.className = "nimmd-search-count";
    status.setAttribute("aria-live", "polite");

    const prev = doc.createElement("button");
    prev.type = "button";
    prev.className = "nimmd-search-prev";
    prev.textContent = "↑";
    prev.setAttribute("aria-label", "Предыдущее совпадение");
    prev.title = "Предыдущее совпадение (⇧↵)";
    prev.disabled = true;

    const next = doc.createElement("button");
    next.type = "button";
    next.className = "nimmd-search-next";
    next.textContent = "↓";
    next.setAttribute("aria-label", "Следующее совпадение");
    next.title = "Следующее совпадение (↵)";
    next.disabled = true;

    const closeBtn = doc.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "nimmd-search-close";
    closeBtn.textContent = "×";
    closeBtn.setAttribute("aria-label", "Закрыть поиск");
    closeBtn.title = "Закрыть (Esc)";

    field.addEventListener("input", () => {
      runSearch(field.value);
    });
    field.addEventListener("keydown", (event) => {
      if (event.isComposing) return;
      if (event.key === "Enter") {
        event.preventDefault();
        step(event.shiftKey ? -1 : 1);
      } else if (event.key === "Escape") {
        event.preventDefault();
        close(true);
      }
    });
    prev.addEventListener("click", () => {
      step(-1);
    });
    next.addEventListener("click", () => {
      step(1);
    });
    closeBtn.addEventListener("click", () => {
      close(true);
    });

    container.append(field, status, prev, next, closeBtn);
    root.append(container);

    bar = container;
    input = field;
    counter = status;
    prevButton = prev;
    nextButton = next;
  };

  const open = () => {
    if (destroyed) return;
    const target = getTarget();
    if (!target) return;

    const wasOpen = bar !== null;
    const wasInsideBar = wasOpen && bar !== null && bar.contains(doc.activeElement);
    const selected = wasInsideBar ? "" : target.selectedText();
    if (selected) currentQuery = selected;

    if (!bar) mountBar();
    if (input) {
      if (!wasOpen || selected) {
        input.value = currentQuery;
        runSearch(currentQuery);
      }
      input.focus();
      input.select();
    }
  };

  const refresh = () => {
    if (!bar) return;
    const target = getTarget();
    if (!target) {
      updateStatus({ total: 0, current: 0, capped: false });
      return;
    }
    updateStatus(target.refresh(currentQuery));
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (destroyed || event.defaultPrevented || event.isComposing) return;
    if (!event.shiftKey && isCmdShortcut(event, "f")) {
      if (!getTarget()) return;
      event.preventDefault();
      open();
      return;
    }
    if (!bar) return;
    if (isCmdShortcut(event, "g")) {
      event.preventDefault();
      step(event.shiftKey ? -1 : 1);
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      close(true);
    }
  };

  root.addEventListener("keydown", onKeyDown);
  doc.addEventListener("keydown", onKeyDown);

  return {
    open,
    close,
    refresh,
    destroy(): void {
      if (destroyed) return;
      destroyed = true;
      close(false);
      root.removeEventListener("keydown", onKeyDown);
      doc.removeEventListener("keydown", onKeyDown);
    },
  };
}
