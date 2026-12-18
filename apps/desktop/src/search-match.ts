export const MAX_SEARCH_MATCHES = 10_000;

export interface SearchMatch {
  from: number;
  to: number;
}

export interface SearchResult {
  matches: SearchMatch[];
  capped: boolean;
}

export interface SearchStatus {
  total: number;
  current: number;
  capped: boolean;
}

export interface SearchTarget {
  search(query: string): SearchStatus;
  step(delta: 1 | -1): SearchStatus;
  refresh(query: string): SearchStatus;
  clear(): void;
  selectedText(): string;
  focusDocument(): void;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Регистронезависимый поиск всех непересекающихся вхождений подстроки с сохранением UTF-16 смещений.
 */
export function findTextMatches(
  text: string,
  query: string,
  limit = MAX_SEARCH_MATCHES,
): SearchResult {
  if (!query || limit <= 0) {
    return { matches: [], capped: false };
  }
  const matches: SearchMatch[] = [];
  const lowerText = text.toLowerCase();
  const lowerQuery = query.toLowerCase();

  if (lowerText.length === text.length && lowerQuery.length === query.length) {
    let offset = 0;
    while (offset <= lowerText.length - lowerQuery.length) {
      const index = lowerText.indexOf(lowerQuery, offset);
      if (index === -1) break;
      if (matches.length >= limit) {
        return { matches, capped: true };
      }
      const to = index + lowerQuery.length;
      matches.push({ from: index, to });
      offset = Math.max(to, index + 1);
    }
    return { matches, capped: false };
  }

  // Символы с разной длиной при toLowerCase (например, İ) ищем через RegExp, чтобы смещения совпадали с исходником.
  const pattern = new RegExp(escapeRegExp(query), "gi");
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    const length = match[0].length;
    if (length === 0) {
      pattern.lastIndex += 1;
      continue;
    }
    if (matches.length >= limit) {
      return { matches, capped: true };
    }
    matches.push({ from: match.index, to: match.index + length });
  }
  return { matches, capped: false };
}

export function normalizeSelectionQuery(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.includes("\n") || trimmed.includes("\r")) return "";
  if (trimmed.length <= 200) return trimmed;
  let end = 200;
  const last = trimmed.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end -= 1;
  return trimmed.slice(0, end);
}
