import { Box, render } from "ink";
import { createRequire } from "node:module";
import { PassThrough } from "node:stream";
import type { Terminal } from "@xterm/headless";
import type { ReactNode } from "react";
import { afterAll, expect, vi } from "vitest";
import { Projects } from "../src/projects.js";
import { RunStore } from "../src/store.js";
import type { Shells } from "../src/shells.js";
import { App } from "../src/ui/app.js";
import { Display } from "../src/ui/display.js";
import { Mouse, MouseContext, TerminalInput } from "../src/ui/mouse.js";
import type { Opening } from "../src/ui/project.js";
import { look } from "../src/ui/theme.js";
import { drawn, hex, standard } from "./colors.js";
import { moment, questionsFor, questionsForAll, sampleRepo, workspaceFor } from "./helpers.js";

// A whole terminal around agentx: what it writes is drawn by a real terminal emulator, and the mouse sends what a terminal sends.

const { Terminal: Emulator } = createRequire(import.meta.url)("@xterm/headless") as { Terminal: typeof Terminal };

// The tests of a file run side by side, so nothing can be stopped after only one of them.
const stops: (() => void)[] = [];
afterAll(() => stops.forEach((stop) => stop()));

export const enter = "\r";
export const escape = "\u001b";
export const down = "\u001b[B";
export const ctrl = (letter: string) => String.fromCharCode(letter.charCodeAt(0) - 96);

/** The colours that this change adds, as they are drawn. Set the background of the terminal first. */
export const buttonColor = (level: 2 | 3 = 3) => drawn(look.button, level);
export const hoverColor = (level: 2 | 3 = 3) => drawn(look.hover, level);

export interface Cell {
  text: string;
  /** What is seen behind the letter, also when it is swapped with the letter's own colour. */
  background?: string;
  isInverse: boolean;
  isBold: boolean;
}
export interface Place {
  x: number;
  y: number;
}
/** Neighbouring columns with the same background. */
export interface Piece extends Place {
  text: string;
}

const soon = <T,>(check: () => T) => vi.waitFor(check, { timeout: 20_000, interval: 20 });

export type Window = Awaited<ReturnType<typeof openWindow>>;

export async function openWindow(
  children: (display: Display) => ReactNode,
  { columns = 140, rows = 40, takes }: { columns?: number; rows?: number; takes?(keys: string): boolean } = {},
) {
  const emulator = new Emulator({ cols: columns, rows, allowProposedApi: true });
  /** How often something was drawn. */
  let writes = 0;
  const output = Object.assign(new PassThrough(), {
    isTTY: true,
    columns,
    rows,
    write(text: string) {
      writes += 1;
      emulator.write(text);
      return true;
    },
  });
  const keyboard = Object.assign(new PassThrough(), { isTTY: true, setRawMode: vi.fn(), ref: vi.fn(), unref: vi.fn() });
  const mouse = new Mouse();
  const input = new TerminalInput(keyboard as unknown as NodeJS.ReadStream, output as unknown as NodeJS.WriteStream, mouse, takes);
  input.start();
  const display = new Display(output as unknown as NodeJS.WriteStream);
  const app = render(<MouseContext value={mouse}>{children(display)}</MouseContext>, {
    stdin: input,
    stdout: display as unknown as NodeJS.WriteStream,
    alternateScreen: true,
    interactive: true,
    patchConsole: false,
    exitOnCtrlC: false,
    maxFps: 60,
  });
  let isClosed = false;
  const close = () => {
    if (isClosed) return;
    isClosed = true;
    app.unmount();
    input.stop();
  };
  stops.push(close);

  const cells = (y: number): Cell[] => {
    const { active } = emulator.buffer;
    const line = active.getLine(active.viewportY + y);
    return Array.from({ length: emulator.cols }, (_, x) => {
      const cell = line?.getCell(x);
      if (!cell) return { text: " ", isInverse: false, isBold: false };
      const isInverse = cell.isInverse() !== 0;
      const color = (isRgb: boolean, isPalette: boolean, value: number) =>
        isRgb ? `#${value.toString(16).padStart(6, "0")}` : !isPalette ? undefined : value < 16 ? `named ${value}` : hex(standard(value));
      const background = isInverse
        ? (color(cell.isFgRGB(), cell.isFgPalette(), cell.getFgColor()) ?? "the text's own")
        : color(cell.isBgRGB(), cell.isBgPalette(), cell.getBgColor());
      return { text: cell.getWidth() === 0 ? "" : cell.getChars() || " ", background, isInverse, isBold: cell.isBold() !== 0 };
    });
  };
  const line = (y: number) => cells(y).map(({ text }) => text).join("").trimEnd();
  const lines = () => Array.from({ length: emulator.rows }, (_, y) => line(y));
  const text = () => lines().join("\n");
  /** Where a text is, counted from 0. The first one from the top, or below another text. */
  const find = (wanted: string, { below }: { below?: string } = {}): Place => {
    const all = lines();
    const from = below === undefined ? 0 : all.findIndex((line) => line.includes(below)) + 1;
    const y = all.findIndex((line, index) => index >= from && line.includes(wanted));
    expect(y, `"${wanted}"${below ? ` below "${below}"` : ""} in\n${text()}`).not.toBe(-1);
    return { x: all[y]!.indexOf(wanted), y };
  };
  /** The columns that a text takes. */
  const under = (wanted: string, where?: { below?: string }) => {
    const { x, y } = find(wanted, where);
    return cells(y).slice(x, x + wanted.length);
  };
  /** Everything on the screen with a background. */
  const filledWith = (color: string): Piece[] =>
    lines().flatMap((_, y) => {
      const pieces: Piece[] = [];
      cells(y).forEach((cell, x, all) => {
        if (cell.background !== color) return;
        if (x > 0 && all[x - 1]!.background === color) pieces.at(-1)!.text += cell.text;
        else pieces.push({ x, y, text: cell.text });
      });
      return pieces;
    });

  const sees = async (wanted: string) => {
    await soon(() => expect(text()).toContain(wanted));
    // Ink listens for keys a moment after it draws, which only a test is fast enough to notice.
    await moment();
  };
  const type = async (...keys: string[]) => {
    for (const key of keys) {
      keyboard.emit("data", key);
      await moment();
    }
  };
  const report = (button: number, { x, y }: Place, end = "M") => void keyboard.emit("data", `\u001b[<${button};${x + 1};${y + 1}${end}`);
  let pointer: Place = { x: 0, y: 0 };
  /** Moves the mouse without a button held, as a terminal reports it: the last two bits say that there is no button. */
  const moveTo = async (place: Place) => {
    pointer = place;
    report(35, place);
    await moment();
  };
  const move = async (wanted: string, where?: { below?: string }) => moveTo(find(wanted, where));
  const click = async (wanted: string, where?: { below?: string }) => {
    await sees(wanted);
    const place = find(wanted, where);
    report(0, place);
    report(0, place, "m");
    await moment();
  };
  const resize = async (columns: number, rows: number) => {
    emulator.resize(columns, rows);
    Object.assign(output, { columns, rows });
    output.emit("resize");
    await moment();
  };

  return {
    cells, lines, text, find, under, filledWith, sees, type, report, moveTo, move, click, resize, close, emulator,
    pointer: () => pointer,
    writes: () => writes,
  };
}

/** The same edges as every screen of agentx has. */
export const openPart = (children: ReactNode, options?: Parameters<typeof openWindow>[1]) =>
  openWindow(() => (
    <Box flexDirection="column" paddingX={1} height={options?.rows ?? 40} overflow="hidden">
      {children}
    </Box>
  ), options);

/** All of agentx, in a sample project and with scripted agents. */
export async function openApp({ sample = sampleRepo(), shells, opening = {}, columns, rows, ...options }: Parameters<typeof workspaceFor>[1] & { sample?: Parameters<typeof workspaceFor>[0]; shells?: Shells; opening?: Opening; columns?: number; rows?: number } = {}) {
  const { workspace } = workspaceFor(sample, options);
  const projects = new Projects({
    home: sample.home,
    around: sample.root,
    store: options.store ?? new RunStore(sample.home),
    connect: () => ({ workspace, questions: questionsFor(sample, options.provider) }),
    connectQuestions: questionsForAll(sample.home, options.provider),
  });
  const start = await projects.open(sample.repo);
  await projects.sawSetup(sample.repo);
  const copy = vi.fn(async (_text: string) => true);
  const window = await openWindow(
    (display) => (
      <App
        projects={projects} start={start} opening={opening} display={display} copy={copy} shells={shells} startedIn={sample.root}
        openEditor={async () => {}} openShell={async () => {}} openInBrowser={async () => true}
      />
    ),
    { columns, rows, takes: (keys) => shells?.take(keys) ?? false },
  );
  await window.sees("What do you want to build?");
  return { ...window, workspace, sample, copy };
}

/** Moves the mouse where nothing is, so that nothing is lit. */
export async function leave(window: Window) {
  const hover = hoverColor();
  await window.moveTo({ x: 139, y: 0 });
  await soon(() => expect(window.filledWith(hover)).toEqual([]));
}

/** These texts are lit, and what lies between those on the same line. No other line is. */
export async function expectLit(window: Window, ...texts: string[]) {
  // Outside of the wait, so that a colour that is missing shows at once.
  const hover = hoverColor();
  await soon(() => {
    const lit = window.filledWith(hover);
    const around = `lit: ${JSON.stringify(lit)}, wanted: ${JSON.stringify(texts)}\n${window.text()}`;
    // One piece for each line, so that nothing in the middle of a row stays dark, and nothing beside it is lit.
    expect(new Set(lit.map(({ y }) => y)).size, around).toBe(lit.length);
    for (const wanted of texts) expect(lit.some(({ text }) => text.includes(wanted)), around).toBe(true);
    for (const { text } of lit) expect(texts.some((wanted) => text.includes(wanted)), around).toBe(true);
  });
}

/** Moves the mouse over something, sees that it is lit, and that all is as before once the mouse has left. */
export async function expectLightsUp(window: Window, over: string, { with: others = [], below }: { with?: string[]; below?: string } = {}) {
  await leave(window);
  const y = window.find(over, { below }).y;
  const [before, words] = [window.cells(y), window.text()];
  await window.move(over, { below });
  await expectLit(window, over, ...others);
  expect(window.find(over, { below }).y, "the lit line").toBe(y);
  expect(window.cells(y).filter(({ background }) => background === look.row), "what is left of the selected look").toEqual([]);
  expect(window.text(), "the texts on the screen, with what is selected and open").toBe(words);
  await leave(window);
  expect(window.cells(y), `the look of "${over}" after the mouse has left`).toEqual(before);
}

/** Lights up a button first, so that it is known that lighting up works. Then the mouse goes on to something that does nothing. */
export async function expectStaysDark(window: Window, button: string, over: Place) {
  await window.move(button);
  await expectLit(window, button);
  await window.moveTo(over);
  await soon(() => expect(window.filledWith(hoverColor()), `lit with the mouse at ${JSON.stringify(over)}, over "${window.lines()[over.y]}"`).toEqual([]));
  await moment();
  expect(window.filledWith(hoverColor())).toEqual([]);
}

/** The whole text lies on the fill of a button. Gives the fill with the text in it. */
export function expectButton(window: Window, wanted: string, where?: { below?: string }, color = buttonColor()): Piece {
  const { x, y } = window.find(wanted, where);
  const piece = window.filledWith(color).find((piece) => piece.y === y && piece.x <= x && piece.x + piece.text.length >= x + wanted.length);
  expect(piece, `the fill behind "${wanted}" in "${window.lines()[y]}", with fills ${JSON.stringify(window.filledWith(color))}`).toBeDefined();
  return piece!;
}
export function expectNoButton(window: Window, wanted: string, where?: { below?: string }) {
  expect(window.under(wanted, where).filter(({ background, isInverse }) => isInverse || background === buttonColor()), `the fill behind "${wanted}"`).toEqual([]);
}
