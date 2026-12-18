import {
  StateEffect,
  type ChangeDesc,
  type Range,
  type Text,
} from "@codemirror/state";
import {
  Decoration,
  ViewPlugin,
  type DecorationSet,
  type EditorView,
  type ViewUpdate,
} from "@codemirror/view";
import { invoke } from "@tauri-apps/api/core";

export type DataHighlightKind =
  | "toml"
  | "yaml"
  | "json"
  | "csv"
  | "makefile"
  | "justfile";

interface Span {
  start: number;
  end: number;
  class: string;
}

const repaint = StateEffect.define();
const limit = 64 * 1024;
const encoder = new TextEncoder();

function highlightHead(doc: Text): string {
  const raw = doc.sliceString(0, limit);
  const fits = encoder.encode(raw).length <= limit;
  if (doc.length <= raw.length && fits) return raw;
  let head = raw;
  if (!fits) {
    const buffer = new Uint8Array(limit);
    const { read } = encoder.encodeInto(raw, buffer);
    head = raw.slice(0, read);
    const last = head.charCodeAt(head.length - 1);
    if (last >= 0xd800 && last <= 0xdbff) head = head.slice(0, -1);
  }
  const newline = head.lastIndexOf("\n");
  return newline >= 0 ? head.slice(0, newline + 1) : head;
}

export function dataHighlight(kind: DataHighlightKind) {
  return ViewPlugin.fromClass(
    class {
      decorations: DecorationSet = Decoration.none;
      private cachedCode: string | undefined;
      private cachedSpans: Span[] | undefined;
      private pendingCode: string | undefined;
      private latestCode = "";
      private destroyed = false;

      constructor(private readonly view: EditorView) {
        this.decorations = this.build();
      }

      update(update: ViewUpdate): void {
        if (
          update.docChanged ||
          update.viewportChanged ||
          update.transactions.some((transaction) =>
            transaction.effects.some((effect) => effect.is(repaint)),
          )
        ) {
          this.decorations = this.build(
            update.docChanged ? update.changes : undefined,
          );
        }
      }

      destroy(): void {
        this.destroyed = true;
      }

      private build(changes?: ChangeDesc): DecorationSet {
        const { state, viewport } = this.view;
        const code = highlightHead(state.doc);
        this.latestCode = code;
        if (!code) {
          this.cachedCode = "";
          this.cachedSpans = [];
          this.pendingCode = undefined;
          return Decoration.none;
        }
        if (this.cachedCode !== code) {
          this.requestHighlight(code);
          // Сохраняем прежнюю разметку со сдвигом до прихода нового ответа IPC.
          return changes ? this.decorations.map(changes) : this.decorations;
        }
        const spans = this.cachedSpans ?? [];
        if (!spans.length || viewport.from >= code.length)
          return Decoration.none;

        const maxEnd = Math.min(code.length, viewport.to);
        const ranges: Range<Decoration>[] = [];
        for (const span of spans) {
          if (span.end <= viewport.from) continue;
          if (span.start >= maxEnd) break;
          const start = Math.max(span.start, viewport.from);
          const end = Math.min(span.end, maxEnd);
          if (start < end && span.class) {
            ranges.push(
              Decoration.mark({ class: span.class }).range(start, end),
            );
          }
        }
        return Decoration.set(ranges, true);
      }

      private requestHighlight(code: string): void {
        if (this.pendingCode === code) return;
        this.pendingCode = code;
        void Promise.resolve()
          .then(() => invoke<Span[]>("highlight", { lang: kind, code }))
          .then((spans) => {
            if (this.pendingCode === code) this.pendingCode = undefined;
            if (this.destroyed || this.latestCode !== code) return;
            this.cachedCode = code;
            this.cachedSpans = spans;
            this.view.dispatch({ effects: repaint.of(null) });
          })
          .catch(() => {
            if (this.pendingCode === code) this.pendingCode = undefined;
          });
      }
    },
    { decorations: (plugin) => plugin.decorations },
  );
}
