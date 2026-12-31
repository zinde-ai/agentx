import stringWidth from "string-width";

// Loaded only when there is a diagram, because the library is large.
const library = () => import("beautiful-mermaid");

/** What an agent wrote must not be able to steer the terminal. */
const withoutControls = (text: string) => text.replaceAll("\t", "  ").replace(/[^\P{Cc}\n]/gu, "");

/** Draws a diagram with text. Returns nothing when its source is not usable. */
async function draw(source: string): Promise<string[] | undefined> {
  const { renderMermaidASCII } = await library();
  try {
    const text = renderMermaidASCII(withoutControls(source), { colorMode: "none", paddingX: 4, paddingY: 3, boxBorderPadding: 0 });
    // The library turns codes such as &#27; into characters, so the result is cleaned as well.
    const lines = withoutControls(text)
      // It also leaves a gap where a labelled line starts at a diamond.
      .replaceAll("│ ├─", "├───")
      .split("\n")
      .map((line) => line.trimEnd());
    const isDrawn = (line: string) => line !== "";
    return lines.some(isDrawn) ? lines.slice(lines.findIndex(isDrawn), lines.findLastIndex(isDrawn) + 1) : undefined;
  } catch {
    return undefined;
  }
}

/** One drawing, and a narrower one of the same diagram where that is possible. */
export async function drawings(source: string): Promise<string[][]> {
  const downwards = source.replace(/^(\s*(?:flowchart|graph)\s+)(?:LR|RL)\b/, "$1TD");
  const drawn = await Promise.all([draw(source), ...(downwards === source ? [] : [draw(downwards)])]);
  return drawn.filter((lines) => lines !== undefined);
}

export const widthOf = (drawing: string[]) => Math.max(...drawing.map((line) => stringWidth(line)));

const escape = (text: string) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

/** A page that shows a diagram in the browser. It loads nothing and runs nothing. */
export async function diagramPage(title: string, source: string): Promise<string> {
  const { renderMermaidSVG } = await library();
  const svg = renderMermaidSVG(withoutControls(source), { bg: "light-dark(#ffffff, #18181b)", fg: "light-dark(#27272a, #f4f4f5)" });
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>${escape(title)}</title>
<style>
  :root { color-scheme: light dark; font-family: system-ui, sans-serif; background: light-dark(#ffffff, #18181b); color: light-dark(#27272a, #f4f4f5); }
  body { margin: 2rem; }
  h1 { font-size: 1.25rem; font-weight: 600; }
  svg { max-width: 100%; height: auto; }
</style>
</head>
<body>
<h1>${escape(title)}</h1>
${svg.replace(/^\s*@import .*$/gm, "")}
</body>
</html>
`;
}
