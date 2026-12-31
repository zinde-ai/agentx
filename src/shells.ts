import { createRequire } from "node:module";
import type { IPty } from "@lydell/node-pty";
import type { IBufferCell, IBufferLine, Terminal } from "@xterm/headless";
import stringWidth from "string-width";
import { UserError } from "./types.js";

/** A line on the screen of a shell, with its colours. */
export interface ShellLine {
  text: string;
  /** Set when it goes on with the line above, which was full. */
  joins?: { indent: 0; space: false };
}
export interface ShellView {
  folder: string;
  about: string;
  lines: ShellLine[];
  /** Whether the keys go to the shell. */
  isFocused: boolean;
  /** How many lines the user has scrolled up. */
  above: number;
}

interface Shell {
  folder: string;
  about: string;
  program: IPty;
  screen: Terminal;
  hidesCursor: boolean;
  /** Whether the user has typed something in it. */
  isUsed: boolean;
}

/** The key that opens a shell and leaves it again, ctrl+s, as a terminal sends it. */
export const shellKey = "\u0013";
/** How much output may wait to be drawn before the program has to wait. */
const mostWaiting = 500_000;
const frameTime = 16;

/**
 * The user's own shells inside agentx. Each folder has one, which goes on while it is not on screen, so that whatever runs in it is
 * still there when they come back. Only the user's keys and mouse reach it. Agents have no way to it.
 */
export class Shells {
  private readonly open = new Map<string, Shell>();
  private shown?: Shell;
  private isFocused = false;
  /** Settles the promise of whoever showed the shell. */
  private left?: { resolve(): void; reject(error: Error): void };
  private size = { columns: 80, rows: 12 };
  private view?: ShellView;
  private timer?: NodeJS.Timeout;
  private drawnAt = 0;
  private readonly listeners = new Set<() => void>();
  private libraries?: { spawn: typeof import("@lydell/node-pty").spawn; Terminal: typeof Terminal };

  constructor(private readonly options: { shell: string; onBell(): void }) {}

  // Shaped for React's useSyncExternalStore.
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };
  current = () => this.view;

  /**
   * Shows the shell of a folder and gives it the keys.
   * @returns What resolves when the user leaves it. Nothing when this computer cannot run a shell inside another program.
   */
  show(folder: string, about: string): Promise<void> | undefined {
    const shell = this.open.get(folder) ?? this.start(folder, about);
    if (!shell) return undefined;
    this.left?.resolve();
    this.shown = shell;
    this.isFocused = true;
    this.fit(this.size.columns, this.size.rows);
    this.draw();
    return new Promise((resolve, reject) => (this.left = { resolve, reject }));
  }

  hide() {
    const { left } = this;
    this.shown = this.left = undefined;
    this.isFocused = false;
    this.draw();
    left?.resolve();
  }

  focus(isFocused: boolean) {
    if (!this.shown || this.isFocused === isFocused) return;
    this.isFocused = isFocused;
    this.draw();
  }

  /** Sets the room that a shell has on the screen. */
  fit(columns: number, rows: number) {
    this.size = { columns: Math.max(2, columns), rows: Math.max(1, rows) };
    const { shown, size } = this;
    if (!shown || (shown.screen.cols === size.columns && shown.screen.rows === size.rows)) return;
    shown.screen.resize(size.columns, size.rows);
    try {
      shown.program.resize(size.columns, size.rows);
    } catch {
      // It has just ended.
    }
    this.draw();
  }

  /** Takes keys as the terminal sent them, if they are for the shell. Returns whether they were. */
  take(keys: string): boolean {
    if (!this.shown || !this.isFocused) return false;
    if (keys === shellKey) this.hide();
    else this.type(keys);
    return true;
  }

  /** @param by Lines to go down, or up when it is negative. */
  scroll(by: number, at: { x: number; y: number }) {
    if (!this.shown) return;
    const { screen, program } = this.shown;
    if (this.wantsMouse) program.write(mouseReport(by < 0 ? 64 : 65, at, "M"));
    // Such a program, for example less, fills the screen and scrolls by itself.
    else if (screen.buffer.active.type === "alternate") this.type((by < 0 ? "\u001b[A" : "\u001b[B").repeat(Math.abs(by)));
    else {
      screen.scrollLines(by);
      this.draw();
    }
  }

  click(at: { x: number; y: number }) {
    this.focus(true);
    if (this.wantsMouse) this.shown!.program.write(mouseReport(0, at, "M") + mouseReport(0, at, "m"));
  }

  /** Ends all shells and what runs in them. */
  close() {
    for (const { program } of this.open.values()) program.kill();
    this.open.clear();
    this.hide();
  }

  private get wantsMouse() {
    return this.shown !== undefined && this.shown.screen.modes.mouseTrackingMode !== "none";
  }

  private type(keys: string) {
    if (!keys) return;
    const { screen, program } = this.shown!;
    const { applicationCursorKeysMode, bracketedPasteMode } = screen.modes;
    // The terminal around agentx does not know in which mode the program in the shell expects its keys.
    let text = applicationCursorKeysMode ? keys.replace(/\u001b\[([ABCDHF])/g, "\u001bO$1") : keys;
    if (!bracketedPasteMode) text = text.replace(/\u001b\[20[01]~/g, "");
    this.shown!.isUsed = true;
    screen.scrollToBottom();
    program.write(text);
  }

  private start(folder: string, about: string): Shell | undefined {
    const { columns: cols, rows } = this.size;
    let program: IPty;
    try {
      this.libraries ??= load();
      const { TERM_PROGRAM_VERSION: _, ...env } = process.env;
      program = this.libraries.spawn(this.options.shell, [], { cols, rows, cwd: folder, name: "xterm-256color", env: { ...env, TERM: "xterm-256color", TERM_PROGRAM: "agentx" } });
    } catch {
      return undefined;
    }
    const screen = new this.libraries.Terminal({ cols, rows, scrollback: 5000, allowProposedApi: true });
    screen.unicode.register(widths);
    screen.unicode.activeVersion = widths.version;
    const shell: Shell = { folder, about, program, screen, hidesCursor: false, isUsed: false };
    this.open.set(folder, shell);

    for (const final of ["h", "l"]) {
      screen.parser.registerCsiHandler({ prefix: "?", final }, (modes) => {
        if (modes.includes(25)) shell.hidesCursor = final === "l";
        return false; // The screen has to know about it too.
      });
    }
    // Programs ask the terminal things, such as where the cursor is.
    screen.onData((answer) => program.write(answer));
    screen.onBell(this.options.onBell);
    let waiting = 0;
    program.onData((output) => {
      waiting += output.length;
      if (waiting > mostWaiting) program.pause();
      screen.write(output, () => {
        waiting -= output.length;
        if (waiting < mostWaiting / 5) program.resume();
        if (shell === this.shown) this.timer ??= setTimeout(() => this.draw(), Math.max(1, this.drawnAt + frameTime - Date.now()));
      });
    });
    program.onExit(({ exitCode }) => {
      if (this.open.get(folder) !== shell) return;
      this.open.delete(folder);
      if (shell !== this.shown) return;
      const { left } = this;
      // The user has not left it, so it could not start.
      if (exitCode !== 0 && !shell.isUsed) left?.reject(new UserError(`Your shell ${this.options.shell} did not start.`));
      this.hide();
    });
    return shell;
  }

  private draw() {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.drawnAt = Date.now();
    const { shown, isFocused } = this;
    this.view = shown && { folder: shown.folder, about: shown.about, isFocused, ...linesOf(shown, isFocused) };
    for (const listener of this.listeners) listener();
  }
}

/** Loaded only when the user opens a shell. The first one is missing on computers that it was not built for. */
function load() {
  const require = createRequire(import.meta.url);
  return { spawn: require("@lydell/node-pty").spawn, Terminal: require("@xterm/headless").Terminal };
}

const mouseReport = (button: number, { x, y }: { x: number; y: number }, end: "M" | "m") => `\u001b[<${button};${x + 1};${y + 1}${end}`;

/** Gives letters the same width as the rest of agentx does. Otherwise a line with an emoji would not fit its row. */
const known = new Map<number, 0 | 1 | 2>();
const widths = {
  version: "agentx",
  wcwidth(letter: number): 0 | 1 | 2 {
    if (letter >= 32 && letter < 127) return 1;
    let width = known.get(letter);
    if (width === undefined) known.set(letter, (width = Math.min(2, stringWidth(String.fromCodePoint(letter))) as 0 | 1 | 2));
    return width;
  },
  /** The format that xterm.js expects: the lowest bit says that the letter joins the one before, and the next two are the width. */
  charProperties(letter: number, before: number): number {
    const width = widths.wcwidth(letter);
    const widthBefore = (before >> 1) & 3;
    return width === 0 && widthBefore > 0 ? (widthBefore << 1) | 1 : width << 1;
  },
};

function linesOf({ screen, hidesCursor }: Shell, isFocused: boolean): Pick<ShellView, "lines" | "above"> {
  const { active } = screen.buffer;
  const cell = active.getNullCell();
  const lines = Array.from({ length: screen.rows }, (_, row): ShellLine => {
    const line = active.getLine(active.viewportY + row);
    if (!line) return { text: "" };
    const hasCursor = isFocused && !hidesCursor && active.viewportY + row === active.baseY + active.cursorY;
    const text = textOf(line, cell, hasCursor ? Math.min(active.cursorX, screen.cols - 1) : -1);
    return line.isWrapped && row > 0 ? { text, joins: { indent: 0, space: false } } : { text };
  });
  return { lines, above: active.baseY - active.viewportY };
}

/** A line with the codes for its colours, up to the last thing on it. */
function textOf(line: IBufferLine, cell: IBufferCell, cursor: number): string {
  let text = "";
  /** The text up to the last thing on the line. */
  let shown = "";
  let style = "";
  for (let x = 0; x < line.length; x++) {
    line.getCell(x, cell);
    if (cell.getWidth() === 0) continue; // The second half of a wide letter.
    const next = styleOf(cell, x === cursor);
    if (next !== style) text += `${style && "\u001b[0m"}${next}`;
    style = next;
    text += (!cell.isInvisible() && cell.getChars()) || " ";
    if (cell.getChars() || next) shown = next ? `${text}\u001b[0m` : text;
  }
  return shown;
}

function styleOf(cell: IBufferCell, isCursor: boolean): string {
  if (cell.isAttributeDefault() && !isCursor) return "";
  const codes = [
    ...(cell.isBold() ? [1] : []),
    ...(cell.isDim() ? [2] : []),
    ...(cell.isItalic() ? [3] : []),
    ...(cell.isUnderline() ? [4] : []),
    ...(Boolean(cell.isInverse()) !== isCursor ? [7] : []),
    ...(cell.isStrikethrough() ? [9] : []),
    ...(cell.isFgDefault() ? [] : [colorCode(cell.getFgColor(), cell.isFgRGB(), 30)]),
    ...(cell.isBgDefault() ? [] : [colorCode(cell.getBgColor(), cell.isBgRGB(), 40)]),
  ];
  return codes.map((code) => `\u001b[${code}m`).join("");
}

/** @param base 30 for the text, 40 for what is behind it. */
function colorCode(color: number, isRgb: boolean, base: 30 | 40): string | number {
  if (isRgb) return `${base + 8};2;${color >> 16};${(color >> 8) & 255};${color & 255}`;
  if (color < 8) return base + color;
  return color < 16 ? base + 52 + color : `${base + 8};5;${color}`;
}
