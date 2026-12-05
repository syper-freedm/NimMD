import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

// Состояние приходит из Rust (app/update.rs): сеть обновления только там.
type Banner =
  | { kind: "hidden" }
  | { kind: "available"; version: string; notes: string | null }
  | { kind: "installing"; version: string }
  | { kind: "installed"; version: string }
  | { kind: "notice"; message: string }
  | { kind: "failed"; message: string; releaseUrl: string | null };

const noNotes = "В этом выпуске нет заметок.";

function send(command: string, args?: Record<string, unknown>): void {
  void invoke(command, args).catch(() => {
    // Rust сам публикует итог операции; ошибка IPC не должна ломать окно.
  });
}

/** Сообщает Rust, что документ показан: он запускает таймер автопроверки. */
export function documentShown(): void {
  send("document_shown");
}

function text(tag: "p" | "pre", value: string): HTMLElement {
  const node = document.createElement(tag);
  node.textContent = value;
  return node;
}

export async function mountUpdateBanner(root: HTMLElement): Promise<void> {
  const host = document.createElement("div");
  host.id = "update-banner";
  root.before(host);
  let notesOpen = false;

  const button = (label: string, action: () => void): HTMLButtonElement => {
    const node = document.createElement("button");
    node.type = "button";
    node.textContent = label;
    node.addEventListener("click", action);
    return node;
  };

  const render = (state: Banner): void => {
    if (state.kind !== "available") {
      notesOpen = false;
    }
    if (state.kind === "hidden") {
      host.replaceChildren();
      return;
    }
    const close = button("Закрыть", () => {
      render({ kind: "hidden" });
      send("update_dismiss", { later: false });
    });
    const box = document.createElement("div");
    box.className = "banner";
    box.setAttribute("role", "status");
    switch (state.kind) {
      case "available": {
        box.append(
          text("p", `Доступна NimMD ${state.version}`),
          button("Обновить", () => {
            send("update_install");
          }),
          button("Позже", () => {
            render({ kind: "hidden" });
            send("update_dismiss", { later: true });
          }),
          button("Что нового", () => {
            notesOpen = !notesOpen;
            render(state);
          }),
        );
        if (notesOpen) {
          box.append(text("pre", state.notes?.trim() ? state.notes : noNotes));
        }
        break;
      }
      case "installing":
        box.append(text("p", `Устанавливается NimMD ${state.version}…`));
        break;
      case "installed":
        box.append(
          text(
            "p",
            `NimMD ${state.version} установлена. Перезапустите приложение, чтобы начать работать с новой версией.`,
          ),
          button("Перезапустить", () => {
            send("update_restart");
          }),
          close,
        );
        break;
      case "notice":
        box.append(text("p", state.message), close);
        break;
      case "failed": {
        const { releaseUrl } = state;
        box.append(text("p", state.message));
        if (releaseUrl !== null) {
          box.append(
            button("Открыть страницу выпуска", () => {
              send("open_external", { url: releaseUrl });
            }),
          );
        }
        box.append(close);
        break;
      }
    }
    host.replaceChildren(box);
  };

  try {
    await listen<Banner>("nimmd-update", (event) => {
      render(event.payload);
    });
    render(await invoke<Banner>("get_update_banner"));
  } catch {
    // Без Rust-части обновлений окно работает как обычно.
  }
}
