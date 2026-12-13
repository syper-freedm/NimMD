interface ThemeMediaQuery {
  readonly matches: boolean;
  addEventListener?: (type: "change", listener: () => void) => void;
  removeEventListener?: (type: "change", listener: () => void) => void;
}

interface ThemeWindow {
  readonly matchMedia?: (query: string) => ThemeMediaQuery;
}

function darkMediaQuery(doc: Document): ThemeMediaQuery | null {
  const view: ThemeWindow | null = doc.defaultView;
  return view?.matchMedia?.("(prefers-color-scheme: dark)") ?? null;
}

export function isDarkTheme(doc: Document = document): boolean {
  const mode = doc.documentElement.dataset.theme;
  if (mode === "dark") return true;
  if (mode === "light") return false;
  return darkMediaQuery(doc)?.matches ?? false;
}

export function watchTheme(
  onChange: (dark: boolean) => void,
  doc: Document = document,
): () => void {
  const mode = doc.documentElement.dataset.theme;
  if (mode === "dark" || mode === "light") return () => {};
  const media = darkMediaQuery(doc);
  if (!media?.addEventListener) return () => {};
  const listener = () => {
    onChange(isDarkTheme(doc));
  };
  media.addEventListener("change", listener);
  return () => {
    media.removeEventListener?.("change", listener);
  };
}
