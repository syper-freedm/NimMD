import { mockIPC, clearMocks } from "@tauri-apps/api/mocks";
import { afterEach, expect, test, vi } from "vitest";
import { EditorFile, editorText } from "./editor-file";

afterEach(() => {
  clearMocks();
  vi.useRealTimers();
});

function fixture() {
  const view = document.createElement("div");
  let text = "исходный";
  let revision = "a";
  let disk = text;
  let externalVersion = 0;
  let nextConfirm:
    "save" | "discard" | "cancel" | (() => "save" | "discard" | "cancel") =
    "save";
  const dirtyChanges: boolean[] = [];
  let focused = 0;
  const calls: string[] = [];
  const file = new EditorFile(
    view,
    { revision, watchWarning: null },
    {
      read: () => editorText(text),
      replace: (doc) => {
        text = doc.source ?? "";
      },
      dirty: (value) => {
        dirtyChanges.push(value);
      },
      focus: () => {
        focused += 1;
      },
    },
  );
  mockIPC((command, value) => {
    calls.push(command);
    if (command === "confirm_editor_close") {
      return typeof nextConfirm === "function" ? nextConfirm() : nextConfirm;
    }
    if (command === "read_editor") return { source: disk, revision };
    if (command === "save_editor") {
      const args = value as { source: string; revision: string };
      if (args.revision !== revision) return { status: "conflict" };
      revision = "updated";
      disk = args.source;
      return { status: "saved", revision };
    }
    throw new Error(command);
  });
  return {
    file,
    view,
    calls,
    dirtyChanges,
    focused: () => focused,
    disk: () => disk,
    setConfirm: (
      choice:
        "save" | "discard" | "cancel" | (() => "save" | "discard" | "cancel"),
    ) => {
      nextConfirm = choice;
    },
    edit: (next: string) => {
      text = next;
      file.changed();
    },
    external: (next: string) => {
      disk = next;
      revision = `external-${String(++externalVersion)}`;
    },
  };
}

function clickButton(view: HTMLElement, label: string): void {
  const button = [...view.querySelectorAll("button")].find(
    (item) => item.textContent === label,
  );
  expect(button, label).toBeDefined();
  button?.click();
}

test("не сохраняет автоматически и пишет только по явному save()", async () => {
  vi.useFakeTimers();
  const { file, calls, dirtyChanges, disk, edit } = fixture();
  await file.save();
  expect(calls).toEqual([]);
  edit("правка");
  expect(dirtyChanges).toEqual([true]);
  await vi.advanceTimersByTimeAsync(5000);
  expect(calls).toEqual([]);
  expect(disk()).toBe("исходный");
  await file.save();
  expect(calls).toEqual(["save_editor"]);
  expect(disk()).toBe("правка");
  expect(dirtyChanges).toEqual([true, false]);
});

test("чистый документ закрывается без запроса подтверждения", async () => {
  const { file, calls } = fixture();
  const closed = vi.fn();
  await file.close(closed);
  expect(closed).toHaveBeenCalledExactlyOnceWith(true);
  expect(calls).toEqual([]);
});

test("закрытие изменённого файла вызывает нативный запрос и обрабатывает Сохранить, Закрыть без сохранения и Отменить", async () => {
  const { file, calls, disk, edit, focused, setConfirm } = fixture();
  edit("правка");
  const answer = vi.fn();

  setConfirm("cancel");
  await file.close(answer);
  expect(answer).toHaveBeenCalledExactlyOnceWith(false);
  expect(focused()).toBe(1);
  expect(calls).toEqual(["confirm_editor_close"]);

  answer.mockClear();
  calls.length = 0;
  setConfirm("discard");
  await file.close(answer);
  expect(answer).toHaveBeenCalledExactlyOnceWith(true);
  expect(calls).toEqual(["confirm_editor_close"]);
  expect(disk()).toBe("исходный");
});

test("закрытие с ответом save сохраняет изменения и закрывает окно", async () => {
  const { file, calls, disk, edit, setConfirm } = fixture();
  edit("новая правка");
  setConfirm("save");
  const answer = vi.fn();
  await file.close(answer);
  expect(calls).toEqual(["confirm_editor_close", "save_editor"]);
  expect(disk()).toBe("новая правка");
  expect(answer).toHaveBeenCalledExactlyOnceWith(true);
});

test("конфликт при закрытии оставляет правку и позволяет осознанно сохранить её", async () => {
  const { file, view, disk, edit, external, calls, setConfirm } = fixture();
  edit("моя правка");
  external("чужая правка");
  setConfirm("save");
  const closed = vi.fn();
  await file.close(closed);
  expect(closed).not.toHaveBeenCalled();
  expect(disk()).toBe("чужая правка");
  expect(view.textContent).toContain("Файл изменён на диске");
  expect(view.textContent).toContain("Закрыть без сохранения");
  clickButton(view, "Оставить моё");
  await vi.waitFor(() => {
    expect(disk()).toBe("моя правка");
  });
  expect(calls).toEqual([
    "confirm_editor_close",
    "save_editor",
    "read_editor",
    "save_editor",
  ]);
  expect(closed).toHaveBeenCalledExactlyOnceWith(true);
});

test("закрытие после записи в полёте запрашивает подтверждение на свежую правку и блокирует ввод", async () => {
  const view = document.createElement("div");
  let draft = editorText("исходный");
  let locked = false;
  const calls: unknown[] = [];
  let confirms = 0;
  let completeFirst!: (reply: { status: "saved"; revision: string }) => void;
  const first = new Promise((resolve) => {
    completeFirst = resolve;
  });
  mockIPC((command, value) => {
    if (command === "confirm_editor_close") {
      confirms += 1;
      return "save";
    }
    expect(command).toBe("save_editor");
    calls.push(value);
    return calls.length === 1 ? first : { status: "saved", revision: "c" };
  });
  const file = new EditorFile(
    view,
    { revision: "a", watchWarning: null, format: { bom: true, crlf: true } },
    {
      read: () => draft,
      replace: () => {},
      dirty: () => {},
      lock: (value) => {
        locked = value;
      },
    },
  );
  draft = editorText("первая правка");
  file.changed();
  const writing = file.save();
  await vi.waitFor(() => {
    expect(calls).toHaveLength(1);
  });

  draft = editorText("вторая правка\nпродолжение");
  file.changed();
  const closed = vi.fn((confirmed: boolean) => {
    expect(confirmed).toBe(true);
    expect(locked).toBe(true);
  });
  const closing = file.close(closed);
  completeFirst({ status: "saved", revision: "b" });
  await Promise.all([writing, closing]);
  expect(confirms).toBe(1);
  expect(closed).toHaveBeenCalledOnce();
  expect(calls).toEqual([
    {
      source: "первая правка",
      revision: "a",
      format: { bom: true, crlf: true },
    },
    {
      source: "вторая правка\nпродолжение",
      revision: "b",
      format: { bom: true, crlf: true },
    },
  ]);
});

test("перечитывает чистый документ и сохраняет локальный текст при следующем внешнем изменении", async () => {
  const { file, view, calls, edit, external } = fixture();
  external("обновлённый файл");
  await file.refresh();
  await file.save();
  expect(calls).toEqual(["read_editor"]);
  expect(view.textContent).toBe("");

  edit("локальные правки");
  external("ещё одна внешняя версия");
  await file.refresh();
  expect(view.textContent).toContain("Файл изменён на диске");
  expect(view.textContent).toContain("Перечитать");
  expect(view.textContent).toContain("Сохранить копию");
});

test("после ошибки записи сохраняет резервную копию и отменяет закрытие", async () => {
  const { file, view, edit } = fixture();
  mockIPC((command, args) => {
    if (command === "confirm_editor_close") return "save";
    if (command === "save_editor")
      return { status: "failed", message: "нет места", recovery: null };
    if (command === "recover_editor") {
      expect(args).toEqual({ source: "важная правка" });
      return "/tmp/копия.md";
    }
    throw new Error(command);
  });
  edit("важная правка");
  const answer = vi.fn();
  await file.close(answer);
  expect(view.textContent).toContain("нет места");
  clickButton(view, "Сохранить копию");
  await vi.waitFor(() => {
    expect(view.textContent).toContain("/tmp/копия.md");
  });
  clickButton(view, "Отменить");
  await vi.waitFor(() => {
    expect(answer).toHaveBeenCalledExactlyOnceWith(false);
  });
  expect(view.textContent).not.toContain("Закрыть без сохранения");
});
