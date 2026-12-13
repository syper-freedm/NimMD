// Диаграммы Mermaid: elkjs не завендорен, поэтому layout elk заменяется на dagre
document.addEventListener("DOMContentLoaded", () => {
  const blocks = [...document.querySelectorAll("pre.mermaid")].map((el) => {
    const source = el.textContent.replace(/layout:\s*elk/g, "layout: dagre");
    el.textContent = source;
    return [el, source];
  });
  if (!blocks.length) return;
  const theme = document.documentElement.dataset.theme;
  const media =
    theme !== "dark" && theme !== "light" && window.matchMedia
      ? window.matchMedia("(prefers-color-scheme: dark)")
      : null;
  const render = (dark) => {
    mermaid.initialize({
      startOnLoad: false,
      layout: "dagre",
      securityLevel: "strict",
      theme: dark ? "dark" : "default",
    });
    mermaid.run({ querySelector: "pre.mermaid" });
  };
  render(theme === "dark" || Boolean(media && media.matches));
  if (media && media.addEventListener) {
    media.addEventListener("change", (event) => {
      for (const [el, source] of blocks) {
        el.removeAttribute("data-processed");
        el.textContent = source;
      }
      render(event.matches);
    });
  }
});
