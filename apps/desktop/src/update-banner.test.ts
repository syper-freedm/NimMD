import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { emit } from "@tauri-apps/api/event";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { mountUpdateBanner } from "./update-banner";

type Call = [string, unknown];

const app = document.createElement("div");
let current: unknown;
let calls: Call[];

beforeEach(() => {
  document.body.replaceChildren(app);
  app.replaceChildren();
  current = { kind: "hidden" };
  calls = [];
  mockIPC(
    (command, args) => {
      calls.push([command, args]);
      if (command === "get_update_banner") return current;
      return null;
    },
    { shouldMockEvents: true },
  );
});

afterEach(() => {
  clearMocks();
  document.body.replaceChildren();
});

const available = {
  kind: "available",
  version: "0.2.0",
  notes: "Исправления",
};

function banner(): HTMLElement | null {
  return document.querySelector<HTMLElement>(".banner");
}

function buttons(): string[] {
  return Array.from(
    document.querySelectorAll("button"),
    (button) => button.textContent,
  );
}

function press(label: string): void {
  const button = Array.from(document.querySelectorAll("button")).find(
    (candidate) => candidate.textContent === label,
  );
  if (!button) throw new Error(`Нет кнопки «${label}»`);
  button.click();
}

test("скрытое состояние не рисует баннер", async () => {
  await mountUpdateBanner(app);
  expect(banner()).toBeNull();
});

test("доступная версия показывает баннер с тремя кнопками перед содержимым окна", async () => {
  current = available;
  await mountUpdateBanner(app);
  expect(banner()?.textContent).toContain("Доступна NimMD 0.2.0");
  expect(buttons()).toEqual(["Обновить", "Позже", "Что нового"]);
  expect(app.previousElementSibling?.contains(banner())).toBe(true);
});

test("событие из Rust показывает и убирает баннер во всех окнах", async () => {
  await mountUpdateBanner(app);
  await emit("nimmd-update", available);
  await vi.waitFor(() => {
    expect(banner()).not.toBeNull();
  });
  await emit("nimmd-update", { kind: "hidden" });
  await vi.waitFor(() => {
    expect(banner()).toBeNull();
  });
});

test("«Позже» убирает баннер и сообщает Rust", async () => {
  current = available;
  await mountUpdateBanner(app);
  press("Позже");
  expect(banner()).toBeNull();
  expect(calls).toContainEqual(["update_dismiss", { later: true }]);
});

test("«Обновить» запускает установку в Rust", async () => {
  current = available;
  await mountUpdateBanner(app);
  press("Обновить");
  expect(calls).toContainEqual(["update_install", {}]);
});

test("«Что нового» показывает заметки текстом, а не HTML", async () => {
  const notes = '<script>alert(1)</script><img src=x onerror="alert(2)">';
  current = { ...available, notes };
  await mountUpdateBanner(app);
  press("Что нового");
  const shown = Array.from(document.querySelectorAll("pre")).find(
    (node) => node.textContent === notes,
  );
  expect(shown).toBeDefined();
  expect(document.querySelector("script, img")).toBeNull();
  expect(banner()).not.toBeNull();
});

test("пустые заметки заменяются сообщением", async () => {
  for (const notes of [null, "", "  \n"]) {
    current = { ...available, notes };
    app.replaceChildren();
    document.body.replaceChildren(app);
    await mountUpdateBanner(app);
    press("Что нового");
    expect(document.body.textContent).toContain("В этом выпуске нет заметок.");
  }
});

test("после установки предлагает перезапуск и не перезапускает сам", async () => {
  current = { kind: "installed", version: "0.2.0" };
  await mountUpdateBanner(app);
  expect(buttons()).toEqual(["Перезапустить", "Закрыть"]);
  expect(calls.some(([command]) => command === "update_restart")).toBe(false);
  press("Перезапустить");
  expect(calls).toContainEqual(["update_restart", {}]);
});

test("«Закрыть» не заглушает автопроверку", async () => {
  current = { kind: "notice", message: "Установлена последняя версия." };
  await mountUpdateBanner(app);
  expect(banner()?.textContent).toContain("Установлена последняя версия.");
  press("Закрыть");
  expect(banner()).toBeNull();
  expect(calls).toContainEqual(["update_dismiss", { later: false }]);
});

test("нет прав на запись: сообщение и открытие страницы выпуска через Rust", async () => {
  const releaseUrl =
    "https://github.com/syper-freedm/NimMD/releases/tag/v0.2.0";
  current = {
    kind: "failed",
    message:
      "Нет прав на запись в папку приложения. Переустановите NimMD вручную.",
    releaseUrl,
  };
  await mountUpdateBanner(app);
  expect(banner()?.textContent).toContain(
    "Нет прав на запись в папку приложения. Переустановите NimMD вручную.",
  );
  press("Открыть страницу выпуска");
  expect(calls).toContainEqual(["open_external", { url: releaseUrl }]);
});

test("ошибка без ссылки на выпуск не предлагает открыть страницу", async () => {
  current = {
    kind: "failed",
    message: "Обновление отклонено: подпись недействительна.",
    releaseUrl: null,
  };
  await mountUpdateBanner(app);
  expect(banner()?.textContent).toContain(
    "Обновление отклонено: подпись недействительна.",
  );
  expect(buttons()).toEqual(["Закрыть"]);
});

test("«Что нового» сбрасывается после перехода в другое состояние", async () => {
  current = available;
  await mountUpdateBanner(app);
  press("Что нового");
  expect(document.querySelector("pre")).not.toBeNull();

  await emit("nimmd-update", { kind: "installing", version: "0.2.0" });
  await vi.waitFor(() => {
    expect(banner()?.textContent).toContain("Устанавливается NimMD 0.2.0…");
  });

  await emit("nimmd-update", available);
  await vi.waitFor(() => {
    expect(buttons()).toContain("Что нового");
  });
  expect(document.querySelector("pre")).toBeNull();
});

test("недоступный Rust не ломает окно", async () => {
  mockIPC(
    () => {
      throw new Error("IPC недоступен");
    },
    { shouldMockEvents: true },
  );
  await mountUpdateBanner(app);
  expect(banner()).toBeNull();
});
