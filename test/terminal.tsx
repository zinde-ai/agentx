import { Box, render } from "ink";
import { PassThrough } from "node:stream";
import { stripVTControlCharacters } from "node:util";
import type { ReactNode } from "react";
import { afterAll, expect, vi } from "vitest";
import { Display } from "../src/ui/display.js";
import { Mouse, MouseContext, TerminalInput } from "../src/ui/mouse.js";
import { useSelection } from "../src/ui/selection.js";

// The tests of a file run side by side, so nothing can be stopped after only one of them.
const stops: (() => void)[] = [];
afterAll(() => stops.forEach((stop) => stop()));

/** Draws something on a terminal of our own, that has a mouse. */
export async function show(children: ReactNode | ((display: Display) => ReactNode), [columns, rows] = [60, 12]) {
  const screen: string[] = [];
  const written: string[] = [];
  const terminal = Object.assign(new PassThrough(), {
    isTTY: true,
    columns,
    rows,
    write(output: string) {
      written.push(output);
      if (output.includes("\u001b[2J")) screen.length = 0;
      for (const [, y, line] of output.matchAll(/\u001b\[(\d+);1H(.*?)(?=\u001b\[\d+;1H|\u001b\[\?7h)/gs)) screen[Number(y) - 1] = line!;
      return true;
    },
  });
  const keyboard = Object.assign(new PassThrough(), { isTTY: true, setRawMode: vi.fn(), ref: vi.fn(), unref: vi.fn() });
  const mouse = new Mouse();
  const input = new TerminalInput(keyboard as unknown as NodeJS.ReadStream, terminal as unknown as NodeJS.WriteStream, mouse);
  input.start();
  const display = new Display(terminal as unknown as NodeJS.WriteStream);
  const selected: string[] = [];
  function Whole() {
    useSelection(display, (text) => selected.push(text));
    return (
      <Box flexDirection="column" paddingX={1} height={terminal.rows}>
        {typeof children === "function" ? children(display) : children}
      </Box>
    );
  }
  const app = render(
    <MouseContext value={mouse}>
      <Whole />
    </MouseContext>,
    { stdin: input, stdout: display as unknown as NodeJS.WriteStream, alternateScreen: true, interactive: true, patchConsole: false },
  );
  stops.push(() => {
    app.unmount();
    input.stop();
  });
  const lines = () => Array.from(screen, (line) => stripVTControlCharacters(line ?? "").trimEnd());
  await vi.waitFor(() => expect(lines().join("")).not.toBe(""));
  const place = (text: string) => {
    const y = lines().findIndex((line) => line.includes(text));
    expect(y, `${text} in\n${lines().join("\n")}`).not.toBe(-1);
    return { x: lines()[y]!.indexOf(text) + 1, y: y + 1 };
  };
  const report = (button: number, { x, y }: { x: number; y: number }, end = "M") => keyboard.emit("data", `\u001b[<${button};${x};${y}${end}`);
  /** From the first letter of one text to the last letter of another. */
  const drag = (from: string, to: string) => {
    const [start, end] = [place(from), place(to)];
    const last = { x: end.x + to.length - 1, y: end.y };
    report(0, start);
    report(32, last);
    return { drop: () => report(0, last, "m") };
  };
  const click = (text: string) => {
    report(0, place(text));
    report(0, place(text), "m");
  };
  return { lines, raw: () => screen, written, terminal, keyboard, report, place, click, drag, selected };
}
