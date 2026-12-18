import {
  findTextMatches,
  normalizeSelectionQuery,
  type SearchStatus,
  type SearchTarget,
} from "./search-match";

const MAX_DOM_MATCHES = 5_000;
const SKIPPED_SELECTOR = "script, style, svg, .katex-mathml, .nimmd-search-bar";
const MATCH_CLASS = "nimmd-search-match";
const CURRENT_CLASS = "nimmd-search-match-current";

interface TextSegment {
  node: Text;
  start: number;
  end: number;
}

interface NodeSlice {
  start: number;
  end: number;
  index: number;
}

const BLOCK_TAGS = new Set([
  "ADDRESS",
  "ARTICLE",
  "ASIDE",
  "BLOCKQUOTE",
  "DD",
  "DETAILS",
  "DIV",
  "DL",
  "DT",
  "FIELDSET",
  "FIGCAPTION",
  "FIGURE",
  "FOOTER",
  "FORM",
  "H1",
  "H2",
  "H3",
  "H4",
  "H5",
  "H6",
  "HEADER",
  "HR",
  "LI",
  "MAIN",
  "NAV",
  "OL",
  "P",
  "PRE",
  "SECTION",
  "TABLE",
  "TD",
  "TH",
  "TR",
  "UL",
]);

function collectText(container: HTMLElement): {
  text: string;
  segments: TextSegment[];
} {
  const doc = container.ownerDocument;
  const walker = doc.createTreeWalker(container, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      const parent = node.parentElement;
      if (!parent || parent.closest(SKIPPED_SELECTOR)) {
        return NodeFilter.FILTER_REJECT;
      }
      return NodeFilter.FILTER_ACCEPT;
    },
  });
  const segments: TextSegment[] = [];
  const parts: string[] = [];
  let offset = 0;
  let lastBlock: Element | null = null;
  let current = walker.nextNode();
  while (current !== null) {
    const textNode = current as Text;
    const value = textNode.nodeValue ?? "";
    if (value.length > 0) {
      let block: Element | null = textNode.parentElement;
      while (block && block !== container && !BLOCK_TAGS.has(block.tagName)) {
        block = block.parentElement;
      }
      if (lastBlock !== null && block !== lastBlock) {
        parts.push("\n");
        offset += 1;
      }
      lastBlock = block;
      segments.push({
        node: textNode,
        start: offset,
        end: offset + value.length,
      });
      parts.push(value);
      offset += value.length;
    }
    current = walker.nextNode();
  }
  return { text: parts.join(""), segments };
}

function unwrapMarks(container: HTMLElement): void {
  const marks = container.querySelectorAll(`mark.${MATCH_CLASS}`);
  const parents = new Set<Node>();
  for (const mark of marks) {
    const parent = mark.parentNode;
    if (!parent) continue;
    parents.add(parent);
    while (mark.firstChild) {
      parent.insertBefore(mark.firstChild, mark);
    }
    parent.removeChild(mark);
  }
  for (const parent of parents) {
    parent.normalize();
  }
}

function wrapMatches(
  doc: Document,
  segments: TextSegment[],
  matches: { from: number; to: number }[],
): HTMLElement[][] {
  const groups: HTMLElement[][] = matches.map(() => []);
  const byNode = new Map<Text, NodeSlice[]>();

  let segIdx = 0;
  for (let matchIdx = 0; matchIdx < matches.length; matchIdx += 1) {
    const match = matches[matchIdx];
    if (!match) continue;
    while (segIdx < segments.length) {
      const candidate = segments[segIdx];
      if (!candidate || candidate.end > match.from) break;
      segIdx += 1;
    }
    let scan = segIdx;
    while (scan < segments.length) {
      const seg = segments[scan];
      if (!seg || seg.start >= match.to) break;
      const start = Math.max(match.from, seg.start) - seg.start;
      const end = Math.min(match.to, seg.end) - seg.start;
      if (start < end) {
        const list = byNode.get(seg.node) ?? [];
        list.push({ start, end, index: matchIdx });
        byNode.set(seg.node, list);
      }
      if (seg.end >= match.to) break;
      scan += 1;
    }
  }

  for (const [node, slices] of byNode) {
    // Разрезаем текстовый узел с конца к началу, чтобы не сдвигать оставшиеся смещения.
    slices.sort((a, b) => b.start - a.start);
    for (const slice of slices) {
      const parent = node.parentNode;
      if (!parent) continue;
      if (slice.end < node.length) {
        node.splitText(slice.end);
      }
      const target = slice.start > 0 ? node.splitText(slice.start) : node;
      const mark = doc.createElement("mark");
      mark.className = MATCH_CLASS;
      mark.dataset.searchIndex = String(slice.index);
      parent.replaceChild(mark, target);
      mark.appendChild(target);
      groups[slice.index]?.push(mark);
    }
  }

  return groups;
}

export function domSearchTarget(container: HTMLElement): SearchTarget {
  let groups: HTMLElement[][] = [];
  let currentIndex = -1;
  let capped = false;

  const status = (): SearchStatus => ({
    total: groups.length,
    current: groups.length > 0 ? currentIndex + 1 : 0,
    capped,
  });

  const setActive = (index: number) => {
    const previous = currentIndex >= 0 ? groups[currentIndex] : undefined;
    if (previous) {
      for (const mark of previous) {
        mark.classList.remove(CURRENT_CLASS);
      }
    }
    currentIndex = index;
    const active = currentIndex >= 0 ? groups[currentIndex] : undefined;
    if (active) {
      for (const mark of active) {
        mark.classList.add(CURRENT_CLASS);
      }
      const first = active[0];
      if (first && typeof first.scrollIntoView === "function") {
        first.scrollIntoView({ block: "center", inline: "nearest" });
      }
    }
  };

  const clear = () => {
    unwrapMarks(container);
    groups = [];
    currentIndex = -1;
    capped = false;
  };

  return {
    search(query: string): SearchStatus {
      clear();
      if (!query) return status();
      const { text, segments } = collectText(container);
      const result = findTextMatches(text, query, MAX_DOM_MATCHES);
      capped = result.capped;
      if (result.matches.length === 0) return status();
      groups = wrapMatches(container.ownerDocument, segments, result.matches);
      setActive(0);
      return status();
    },

    step(delta: 1 | -1): SearchStatus {
      if (groups.length === 0) return status();
      const next = (currentIndex + delta + groups.length) % groups.length;
      setActive(next);
      return status();
    },

    refresh(query: string): SearchStatus {
      if (!query) {
        clear();
        return status();
      }
      const prev = currentIndex;
      const result = this.search(query);
      if (result.total > 0 && prev >= 0) {
        setActive(Math.min(prev, result.total - 1));
      }
      return status();
    },

    clear,

    selectedText(): string {
      const selection = container.ownerDocument.getSelection();
      if (!selection || selection.rangeCount === 0 || selection.isCollapsed) {
        return "";
      }
      const anchor = selection.anchorNode;
      const focus = selection.focusNode;
      if (
        !anchor ||
        !focus ||
        !container.contains(anchor) ||
        !container.contains(focus)
      ) {
        return "";
      }
      return normalizeSelectionQuery(selection.toString());
    },

    focusDocument(): void {
      if (typeof container.focus === "function") {
        container.focus({ preventScroll: true });
      }
    },
  };
}
