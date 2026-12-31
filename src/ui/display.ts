import chalk, { type ChalkInstance } from "chalk";
import { Writable } from "node:stream";
import stringWidth from "string-width";
import { look } from "./theme.js";

/** Some columns of one row of the screen, counted from 0. The last one is not included. */
export interface Range {
  y: number;
  from: number;
  to: number;
}

/** What is under the mouse. */
export interface Lit {
  ranges: Range[];
  isButton: boolean;
}

/** Switches of the terminal, such as the one for its second screen. */
const switches = /\u001b\[\?[\d;]*[hl]/g;
/** How Ink goes back to the start of its last frame and removes it. */
const moves = /^(?:\u001b\[[\d;]*[A-Z])+/;
/**
 * What Ink lets through although it is no style: a command to the terminal, such as one that fills the clipboard. agentx writes its own
 * ones directly, so one in a frame comes from a text that somebody else wrote.
 */
const commands = /(?:\u001b[\]PX^_]|[\u0090\u0098\u009d-\u009f])[^\u0007\u001b\u009c\n]*(?:\u0007|\u001b\\|\u009c)?/g;
/** A style, or text. */
const pieces = /\u001b\[[\d;:]*m|[^\u001b]+|\u001b/g;
const letters = new Intl.Segmenter();

/**
 * Stands between Ink and the terminal, and draws the frames that Ink makes. Because it knows what is on the screen,
 * it can mark a part of it and read it back. It writes only the lines that changed, so Ink does not have to.
 */
export class Display extends Writable {
  readonly isTTY = true;
  /** Whether Ink has the terminal's second screen. Outside of it, nothing is touched. */
  private isOpen = false;
  /** The newest frame. */
  private frame: string[] = [];
  /** What stays on screen while the user selects, whatever happens behind it. */
  private held?: { frame: string[]; marked: Range[] };
  /** The lines as they are on the screen now. */
  private drawn: string[] | undefined;
  /** Finds what to underline on a screen. */
  private find?: (frame: readonly string[]) => Range[];

  /** Finds what is under the mouse, which changes with what is on the screen. Not there while the mouse is not. */
  private lighting?: () => Lit | undefined;
  /** What was lit when the screen was drawn. */
  private drawnLit?: string;

  constructor(private readonly terminal: NodeJS.WriteStream) {
    super({ decodeStrings: false });
    terminal.on("resize", this.resized);
  }

  get columns() {
    return this.terminal.columns;
  }
  get rows() {
    return this.terminal.rows;
  }

  override _write(chunk: string | Buffer, _: BufferEncoding, done: () => void) {
    this.receive(chunk.toString());
    done();
  }

  /** Marks a part of the screen, which stands still until `release`. */
  mark(marked: Range[]) {
    this.held = { frame: this.held?.frame ?? this.frame, marked };
    this.draw();
  }

  release() {
    if (!this.held) return;
    this.held = undefined;
    this.draw();
  }

  /** Underlines what a function finds on each screen from now on. */
  underline(find: ((frame: readonly string[]) => Range[]) | undefined) {
    this.find = find;
    this.refresh();
  }

  /** Lights up what a function finds, now and on each screen from now on. Draws only when that is something else. */
  light(find: (() => Lit | undefined) | undefined) {
    this.lighting = find;
    if (JSON.stringify(find?.()) !== this.drawnLit) this.draw();
  }

  /** Draws the same screen again, for when there could be something else to underline. */
  refresh() {
    // Ink hands over a frame before the parts of the screen know their new places, so this waits for them.
    queueMicrotask(() => this.draw());
  }

  /** The text in a part of the screen, with spaces where nothing is. */
  read({ y, from, to }: Range): string {
    let text = "";
    let end = from;
    for (const { at, width, letter } of cellsOf((this.held?.frame ?? this.frame)[y] ?? "")) {
      if (!letter || at < from || at >= to) continue;
      text += letter;
      end = at + width;
    }
    return text + " ".repeat(Math.max(0, to - end));
  }

  private resized = () => {
    this.held = undefined;
    this.drawn = undefined;
    this.emit("resize");
    // Ink says nothing when its frame is still the same.
    if (this.lighting) this.refresh();
    else this.draw();
  };

  private receive(output: string) {
    if (!this.isOpen && !output.includes("\u001b[?1049h")) return void this.terminal.write(output);
    const frame = output
      .replace(switches, (code) => {
        if (code.startsWith("\u001b[?1049")) {
          this.isOpen = code.endsWith("h");
          this.held = undefined;
          this.drawn = undefined;
        }
        this.terminal.write(code);
        return "";
      })
      .replace(moves, "")
      .replace(commands, "");
    if (!frame) return;
    this.frame = frame.split("\n");
    if (this.find || this.lighting) this.refresh();
    else this.draw();
  }

  private draw() {
    if (!this.isOpen) return;
    const { rows, columns } = this;
    const lines = (this.held?.frame ?? this.frame).slice(0, rows);
    const mark = (ranges: Range[], style: ChalkInstance) => {
      for (const { y, from, to } of ranges) if (lines[y]) lines[y] = marked(lines[y], from, to, style);
    };
    mark(this.find?.(lines) ?? [], chalk.underline);
    const lit = this.lighting?.();
    this.drawnLit = JSON.stringify(lit);
    for (const { y, from, to } of lit?.ranges ?? []) {
      // All of it, also where the line has no text, so it is filled up with spaces.
      if (y < rows) lines[y] = marked(lines[y] ?? "", from, Math.min(to, columns), lightStyle(lit!.isButton), true);
    }
    mark(this.held?.marked ?? [], look.selection ? chalk.bgHex(look.selection) : chalk.inverse);
    const before = this.drawn;
    let output = before ? "" : "\u001b[2J";
    for (let y = 0; y < Math.max(lines.length, before?.length ?? 0); y++) {
      const line = lines[y] ?? "";
      if (line === (before?.[y] ?? "")) continue;
      // Erasing after a line that fills the row would take its last letter.
      output += `\u001b[${y + 1};1H${line}${stringWidth(line) < columns ? "\u001b[K" : ""}`;
    }
    this.drawn = lines;
    // A line from before the window became smaller must not run on into the next row.
    if (output) this.terminal.write(`\u001b[?7l${output}\u001b[?7h`);
  }
}

/** The letters of a line with their columns, and what stands between them, which has no letter. */
function* cellsOf(line: string): Generator<{ at: number; width: number; letter?: string; code?: string }> {
  let at = 0;
  for (const [piece] of line.matchAll(pieces)) {
    if (piece.startsWith("\u001b")) {
      yield { at, width: 0, code: piece };
      continue;
    }
    for (const { segment: letter } of letters.segment(piece)) {
      const width = stringWidth(letter);
      yield { at, width, letter };
      at += width;
    }
  }
}

/** Without a fitting shade, text and background colours are swapped. A button has that already, so it gets a line below as well. */
function lightStyle(isButton: boolean): ChalkInstance {
  const color = look.hover;
  if (!color) return isButton ? chalk.inverse.underline : chalk.inverse;
  const number = /^ansi256\((\d+)\)$/.exec(color)?.[1];
  return number ? chalk.bgAnsi256(Number(number)) : chalk.bgHex(color);
}

/** @param fills Set to mark the columns after the end of the line too. */
function marked(line: string, from: number, to: number, style: ChalkInstance, fills = false): string {
  // Whatever chalk puts in front of a text in this style.
  const [mark] = style("|").split("|") as [string];
  let output = "";
  let codes = "";
  let isMarked = false;
  let end = 0;
  for (const { at, width, letter, code } of cellsOf(line)) {
    end = at + width;
    if (code) {
      codes += code;
      output += code + (isMarked ? mark : "");
      continue;
    }
    const isInside = at >= from && at < to;
    // The styles from before the mark have to come back after it.
    if (isInside !== isMarked) output += isInside ? mark : `\u001b[0m${codes}`;
    isMarked = isInside;
    output += letter;
  }
  if (fills && end < to) {
    if (end < from) output += `\u001b[0m${" ".repeat(from - end)}`;
    if (end < from || !isMarked) output += mark;
    output += " ".repeat(to - Math.max(end, from));
    isMarked = true;
  }
  return isMarked ? `${output}\u001b[0m` : output;
}
