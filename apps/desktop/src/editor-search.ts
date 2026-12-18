import {
  StateEffect,
  StateField,
  type Extension,
  type Range,
} from "@codemirror/state";
import {
  Decoration,
  EditorView,
  ViewPlugin,
  type DecorationSet,
  type ViewUpdate,
} from "@codemirror/view";
import {
  MAX_SEARCH_MATCHES,
  findTextMatches,
  normalizeSelectionQuery,
  type SearchMatch,
  type SearchStatus,
  type SearchTarget,
} from "./search-match";

interface SearchState {
  query: string;
  matches: SearchMatch[];
  capped: boolean;
  currentIndex: number;
}

const emptySearchState: SearchState = {
  query: "",
  matches: [],
  capped: false,
  currentIndex: -1,
};

const setSearchState = StateEffect.define<{
  query: string;
  currentIndex?: number;
  nearestFrom?: number;
}>();

const searchStateField = StateField.define<SearchState>({
  create: () => emptySearchState,
  update(value, tr) {
    let nextQuery = value.query;
    let nextIndex = value.currentIndex;
    let nearestFrom: number | undefined;
    let hasEffect = false;
    for (const effect of tr.effects) {
      if (effect.is(setSearchState)) {
        nextQuery = effect.value.query;
        if (effect.value.currentIndex !== undefined) {
          nextIndex = effect.value.currentIndex;
        }
        nearestFrom = effect.value.nearestFrom;
        hasEffect = true;
      }
    }
    if (!hasEffect && !tr.docChanged) return value;
    if (!nextQuery) return emptySearchState;

    const unchangedMatches = !tr.docChanged && nextQuery === value.query;
    const { matches, capped } = unchangedMatches
      ? { matches: value.matches, capped: value.capped }
      : findTextMatches(tr.state.doc.toString(), nextQuery, MAX_SEARCH_MATCHES);
    if (matches.length === 0) {
      return { query: nextQuery, matches, capped, currentIndex: -1 };
    }
    let currentIndex: number;
    if (nearestFrom !== undefined) {
      const nearest = matches.findIndex((match) => match.from >= nearestFrom);
      currentIndex = nearest >= 0 ? nearest : 0;
    } else if (nextIndex >= 0 && nextIndex < matches.length) {
      currentIndex = nextIndex;
    } else {
      currentIndex = Math.min(Math.max(nextIndex, 0), matches.length - 1);
    }
    return { query: nextQuery, matches, capped, currentIndex };
  },
});

const matchMark = Decoration.mark({ class: "nimmd-search-match" });
const currentMatchMark = Decoration.mark({
  class: "nimmd-search-match nimmd-search-match-current",
});

function firstMatchEndingAfter(matches: SearchMatch[], pos: number): number {
  let low = 0;
  let high = matches.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    const item = matches[mid];
    if (item && item.to <= pos) low = mid + 1;
    else high = mid;
  }
  return low;
}

function buildSearchDecorations(view: EditorView): DecorationSet {
  const { matches, currentIndex } = view.state.field(searchStateField);
  if (matches.length === 0) return Decoration.none;

  const ranges: Range<Decoration>[] = [];
  for (const visible of view.visibleRanges) {
    let index = firstMatchEndingAfter(matches, visible.from);
    while (index < matches.length) {
      const match = matches[index];
      if (!match || match.from >= visible.to) break;
      const from = Math.max(match.from, visible.from);
      const to = Math.min(match.to, visible.to);
      if (from < to) {
        ranges.push(
          (index === currentIndex ? currentMatchMark : matchMark).range(
            from,
            to,
          ),
        );
      }
      index += 1;
    }
  }
  return Decoration.set(ranges, true);
}

const searchDecorationsPlugin = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;

    constructor(view: EditorView) {
      this.decorations = buildSearchDecorations(view);
    }

    update(update: ViewUpdate): void {
      if (
        update.docChanged ||
        update.viewportChanged ||
        update.state.field(searchStateField) !==
          update.startState.field(searchStateField)
      ) {
        this.decorations = buildSearchDecorations(update.view);
      }
    }
  },
  { decorations: (plugin) => plugin.decorations },
);

export function editorSearchExtension(): Extension {
  return [searchStateField, searchDecorationsPlugin];
}

function statusOf(state: SearchState): SearchStatus {
  return {
    total: state.matches.length,
    current: state.matches.length > 0 ? state.currentIndex + 1 : 0,
    capped: state.capped,
  };
}

function revealMatch(view: EditorView, match: SearchMatch): void {
  view.dispatch({
    selection: { anchor: match.from, head: match.to },
    effects: EditorView.scrollIntoView(match.from, { y: "center" }),
  });
}

export function editorSearchTarget(view: EditorView): SearchTarget {
  const getState = () => view.state.field(searchStateField);

  return {
    search(query: string): SearchStatus {
      if (!query) {
        view.dispatch({
          effects: setSearchState.of({ query: "", currentIndex: -1 }),
        });
        return statusOf(getState());
      }
      view.dispatch({
        effects: setSearchState.of({
          query,
          nearestFrom: view.state.selection.main.from,
        }),
      });
      const current = getState();
      const targetMatch =
        current.currentIndex >= 0
          ? current.matches[current.currentIndex]
          : undefined;
      if (targetMatch) {
        revealMatch(view, targetMatch);
      }
      return statusOf(current);
    },

    step(delta: 1 | -1): SearchStatus {
      const state = getState();
      if (state.matches.length === 0) return statusOf(state);
      const nextIndex =
        (state.currentIndex + delta + state.matches.length) %
        state.matches.length;
      view.dispatch({
        effects: setSearchState.of({
          query: state.query,
          currentIndex: nextIndex,
        }),
      });
      const nextState = getState();
      if (nextState.matches[nextIndex]) {
        revealMatch(view, nextState.matches[nextIndex]);
      }
      return statusOf(nextState);
    },

    refresh(query: string): SearchStatus {
      if (!query) return { total: 0, current: 0, capped: false };
      const state = getState();
      if (state.query !== query) return this.search(query);
      return statusOf(state);
    },

    clear(): void {
      if (!getState().query) return;
      view.dispatch({
        effects: setSearchState.of({ query: "", currentIndex: -1 }),
      });
    },

    selectedText(): string {
      const { from, to } = view.state.selection.main;
      if (from === to) return "";
      return normalizeSelectionQuery(view.state.sliceDoc(from, to));
    },

    focusDocument(): void {
      view.focus();
    },
  };
}
