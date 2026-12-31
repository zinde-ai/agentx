import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { IBufferLine, Terminal } from "@xterm/headless";
import { hex, standard } from "../colors.js";

// Turns what a terminal emulator has drawn into a picture, for the user guide. Nothing here is part of agentx itself.

/** The 16 colours that a terminal chooses for itself. Pictures use a dark theme, so that all of them look alike. */
const named = [
  "#282c34", "#e06c75", "#98c379", "#e5c07b", "#61afef", "#c678dd", "#56b6c2", "#dcdfe4",
  "#5c6370", "#e06c75", "#98c379", "#e5c07b", "#61afef", "#c678dd", "#56b6c2", "#ffffff",
];
export const background = "#282c34";
export const foreground = "#dcdfe4";

type Cell = NonNullable<ReturnType<IBufferLine["getCell"]>>;

const colorOf = (isRgb: boolean, isPalette: boolean, value: number): string | undefined =>
  isRgb ? `#${value.toString(16).padStart(6, "0")}` : isPalette ? (value < 16 ? named[value]! : hex(standard(value))) : undefined;

const escape = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** One piece of a line: the same look for each of its letters. */
interface Piece {
  style: string;
  text: string;
}

function piecesOf(emulator: Terminal, y: number): Piece[] {
  const line = emulator.buffer.active.getLine(emulator.buffer.active.viewportY + y)!;
  const pieces: Piece[] = [];
  for (let x = 0; x < emulator.cols; x++) {
    const cell = line?.getCell(x) as Cell | undefined;
    if (!cell || cell.getWidth() === 0) continue;
    let text = cell.getChars() || " ";
    let color = colorOf(!!cell.isFgRGB(), !!cell.isFgPalette(), cell.getFgColor()) ?? foreground;
    let fill = colorOf(!!cell.isBgRGB(), !!cell.isBgPalette(), cell.getBgColor());
    if (cell.isInverse() !== 0) [color, fill] = [fill ?? background, color];
    if (cell.isInvisible() !== 0) text = " ";
    const style = [
      `color:${color}`,
      fill && fill !== background ? `background:${fill}` : "",
      cell.isBold() !== 0 ? "font-weight:700" : "",
      cell.isItalic() !== 0 ? "font-style:italic" : "",
      cell.isUnderline() !== 0 ? "text-decoration:underline" : "",
      cell.isDim() !== 0 ? "opacity:.6" : "",
    ].filter(Boolean).join(";");
    const last = pieces.at(-1);
    if (last && last.style === style) last.text += text;
    else pieces.push({ style, text });
  }
  return pieces;
}

/** The terminal as a page: a window with rounded edges, every letter in its own column. */
export function pageOf(emulator: Terminal, { fontSize = 16 }: { fontSize?: number } = {}): { html: string; rows: number } {
  const used = Array.from({ length: emulator.rows }, (_, y) => piecesOf(emulator, y));
  // Empty lines at the bottom are not part of the picture. The last line stays, because it has the keys.
  let end = used.length;
  while (end > 1 && used[end - 2]!.every(({ text }) => text.trim() === "")) end -= 1;
  const rows = [...used.slice(0, end - 1), used.at(-1)!];
  const lines = rows.map((pieces) => `<div>${pieces.map(({ style, text }) => `<span style="${style}">${escape(text)}</span>`).join("")}</div>`).join("");
  const html = `<!doctype html><meta charset="utf-8"><style>
html,body{margin:0;background:transparent}
body{display:inline-block;background:${background};border-radius:10px;padding:18px 24px;font:${fontSize}px/1.4 "JetBrains Mono","DejaVu Sans Mono",monospace;color:${foreground};font-variant-ligatures:none;font-feature-settings:"liga" 0,"calt" 0}
div{white-space:pre;height:1.4em;display:flex}
span{display:inline-block;height:1.4em;white-space:pre}
</style><body>${lines}</body>`;
  return { html, rows: rows.length };
}

/** The Chrome or Chromium to take the picture with: the one in CHROME, or the first that is installed. */
function browser(): string {
  const wanted = [process.env.CHROME, "google-chrome", "chromium", "chromium-browser", "chrome"].filter((name): name is string => !!name);
  const found = wanted.find((name) => spawnSync(name, ["--version"], { stdio: "ignore" }).status === 0);
  if (!found) throw new Error("No Chrome or Chromium was found. Install one, or set CHROME to its path.");
  return found;
}

/** Saves the picture of what the terminal shows, as a png of twice the size, so that the letters stay sharp. */
export function takePicture(emulator: Terminal, file: string, { columns = emulator.cols, fontSize = 16 }: { columns?: number; fontSize?: number } = {}) {
  const folder = mkdtempSync(join(tmpdir(), "agentx-picture-"));
  try {
    const page = join(folder, "page.html");
    const { html, rows } = pageOf(emulator, { fontSize });
    writeFileSync(page, html);
    const width = Math.ceil(columns * fontSize * 0.6) + 48;
    const height = Math.ceil(rows * fontSize * 1.4) + 36;
    const done = spawnSync(
      browser(),
      ["--headless", "--no-sandbox", "--disable-gpu", "--hide-scrollbars", "--force-device-scale-factor=2", "--default-background-color=00000000", `--window-size=${width},${height}`, `--screenshot=${file}`, `file://${page}`],
      { encoding: "utf8" },
    );
    if (done.status !== 0) throw new Error(`The picture could not be taken: ${done.stderr}`);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}
