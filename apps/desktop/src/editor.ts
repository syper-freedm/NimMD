import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { syntaxTree } from "@codemirror/language";
import {
  Compartment,
  EditorState,
  StateEffect,
  StateField,
} from "@codemirror/state";
import {
  Decoration,
  EditorView,
  ViewPlugin,
  keymap,
  type DecorationSet,
  type ViewUpdate,
} from "@codemirror/view";
import { blockPreview } from "./block-preview";
import { codePreview } from "./code-preview";
import { dataHighlight } from "./data-highlight";
import { editorText, normalizeCrlf, type FileKind } from "./editor-file";
import { editorSearchExtension } from "./editor-search";
import { editorLinks, inlineDecorations } from "./inline-preview";
import { markdownLanguage } from "./markdown";
import { isDarkTheme, watchTheme } from "./theme";

const editability = new Compartment();
const darkTheme = new Compartment();

export function setEditorLocked(view: EditorView, locked: boolean): void {
  if (view.state.readOnly === locked) return;
  view.dispatch({
    effects: editability.reconfigure([
      EditorState.readOnly.of(locked),
      EditorView.editable.of(!locked),
    ]),
  });
}

const togglePreview = StateEffect.define();
const previewEnabled = StateField.define({
  create: () => true,
  update(enabled, transaction) {
    return transaction.effects.some((effect) => effect.is(togglePreview))
      ? !enabled
      : enabled;
  },
});

function previewDecorations(view: EditorView): DecorationSet {
  return view.state.field(previewEnabled)
    ? inlineDecorations(view)
    : Decoration.none;
}

const livePreview = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;

    constructor(view: EditorView) {
      this.decorations = previewDecorations(view);
    }

    update(update: ViewUpdate): void {
      if (
        update.docChanged ||
        update.selectionSet ||
        update.viewportChanged ||
        syntaxTree(update.state) !== syntaxTree(update.startState) ||
        update.state.field(previewEnabled) !==
          update.startState.field(previewEnabled)
      ) {
        this.decorations = previewDecorations(update.view);
      }
    }
  },
  { decorations: (plugin) => plugin.decorations },
);

const syncDarkTheme = ViewPlugin.fromClass(
  class {
    private readonly stop: () => void;

    constructor(view: EditorView) {
      this.stop = watchTheme((dark) => {
        view.dispatch({
          effects: darkTheme.reconfigure(EditorView.darkTheme.of(dark)),
        });
      }, view.dom.ownerDocument);
    }

    destroy(): void {
      this.stop();
    }
  },
);

const editorTheme = EditorView.theme({
  "&": { minHeight: "12rem" },
  "&.cm-focused": { outline: "none" },
  ".cm-scroller": { fontFamily: "inherit" },
  ".cm-content": {
    padding: "1rem 0",
    caretColor: "var(--fg)",
  },
  ".cm-lineWrapping": {
    wordBreak: "normal",
    overflowWrap: "normal",
    minWidth: "0",
  },
  ".cm-cursor, .cm-dropCursor": { borderLeftColor: "var(--fg)" },
  ".cm-selectionBackground": { backgroundColor: "var(--selection-bg)" },
  "&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground": {
    backgroundColor: "var(--selection-bg-focused)",
  },
  ".cm-line": { padding: "0" },
});

const editorLabels: Readonly<Record<FileKind, string>> = {
  markdown: "Исходный текст Markdown",
  toml: "Исходный текст TOML",
  yaml: "Исходный текст YAML",
  json: "Исходный текст JSON",
  csv: "Исходный текст CSV",
  makefile: "Исходный текст Makefile",
  justfile: "Исходный текст Justfile",
  text: "Исходный текст",
};

export function mountEditor(
  parent: HTMLElement,
  source: string,
  {
    kind = "markdown",
    windowLabel,
    onChange,
    onSave,
  }: {
    kind?: FileKind;
    windowLabel?: string;
    onChange?: () => void;
    onSave?: () => void;
  } = {},
): EditorView {
  const doc = editorText(source);
  const isMarkdown = kind === "markdown";
  const saveKey = {
    key: "Mod-s",
    run() {
      if (!onSave) return false;
      onSave();
      return true;
    },
  };
  const modeExtensions = isMarkdown
    ? [
        markdownLanguage(doc),
        previewEnabled,
        blockPreview(windowLabel, (state) => state.field(previewEnabled)),
        codePreview((state) => state.field(previewEnabled)),
        livePreview,
        editorLinks,
        keymap.of([
          saveKey,
          {
            key: "Mod-/",
            run(view) {
              view.dispatch({ effects: togglePreview.of(null) });
              return true;
            },
          },
          ...defaultKeymap.filter((binding) => binding.key !== "Mod-/"),
          ...historyKeymap,
        ]),
      ]
    : [
        ...(kind === "text" ? [] : [dataHighlight(kind)]),
        keymap.of([saveKey, ...defaultKeymap, ...historyKeymap]),
      ];

  return new EditorView({
    parent,
    state: EditorState.create({
      doc,
      extensions: [
        editability.of([]),
        darkTheme.of(
          EditorView.darkTheme.of(isDarkTheme(parent.ownerDocument)),
        ),
        syncDarkTheme,
        EditorState.lineSeparator.of("\n"),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) onChange?.();
        }),
        EditorView.clipboardInputFilter.of(normalizeCrlf),
        EditorView.editorAttributes.of({ "data-kind": kind }),
        EditorView.contentAttributes.of({
          "aria-label": editorLabels[kind],
        }),
        EditorView.lineWrapping,
        history(),
        editorTheme,
        editorSearchExtension(),
        ...modeExtensions,
      ],
    }),
  });
}
