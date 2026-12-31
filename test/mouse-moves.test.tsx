import chalk from "chalk";
import { createRequire } from "node:module";
import { PassThrough } from "node:stream";
import type { Terminal } from "@xterm/headless";
import { expect, it, vi } from "vitest";
import { Shells } from "../src/shells.js";
import { Mouse, TerminalInput, type MouseEvent } from "../src/ui/mouse.js";
import { setBackground } from "../src/ui/theme.js";
import { moment } from "./helpers.js";
import { ctrl, enter, expectLit, openApp } from "./window.js";

chalk.level = 3;
setBackground("dark", 3);

function connect() {
  const { Terminal: Emulator } = createRequire(import.meta.url)("@xterm/headless") as { Terminal: typeof Terminal };
  const emulator = new Emulator({ allowProposedApi: true });
  const keyboard = new PassThrough();
  const output = new PassThrough();
  const mouse = new Mouse();
  const events: MouseEvent[] = [];
  mouse.listen((event) => void events.push(event));
  const input = new TerminalInput(keyboard as unknown as NodeJS.ReadStream, output as unknown as NodeJS.WriteStream, mouse);
  /** Everything written so far, and what a terminal then reports of the mouse. */
  let written = "";
  const mode = async () => {
    const text = output.read()?.toString() ?? "";
    written += text;
    await new Promise<void>((resolve) => emulator.write(text, resolve));
    return emulator.modes.mouseTrackingMode;
  };
  return { keyboard, input, events, mode, written: () => written };
}

it("has the terminal report moves without a button, until it stops or lends the terminal", async () => {
  const { input, mode, written } = connect();
  input.start();
  expect(await mode()).toBe("any");
  expect(written()).toContain("\u001b[?1002h");
  // This is what happens around an editor, or a shell that gets the whole terminal.
  input.stop();
  expect(await mode()).toBe("none");
  expect(written()).toContain("\u001b[?1003l");
  expect(written()).toMatch(/\[\?1006l\u001b\[\?1002l$/);
  input.start();
  expect(await mode()).toBe("any");
  input.stop();
  expect(await mode()).toBe("none");
});

it("keeps moves out of what is typed, also with a key held and when they arrive in pieces", () => {
  const { input, keyboard, events } = connect();
  input.start();
  for (const chunk of ["a\u001b[<35;5;3M", "\u001b[<39;6;3M\u001b[<43;7;3Mb\u001b[<51;8;3M", "\u001b[<3", "5;9;", "3Mc", "\u001b[<35;10;3Md"]) keyboard.emit("data", chunk);
  keyboard.emit("data", "\u001b[<0;5;3M\u001b[<0;5;3m\u001b[<64;1;1M");
  input.stop();
  expect(input.read().toString()).toBe("abcd");
  // Moves do not become clicks, and the click and the wheel still come through.
  expect(events.filter(({ kind }) => ["click", "wheelUp", "wheelDown", "drag", "drop"].includes(kind))).toEqual([
    { kind: "click", x: 4, y: 2 },
    { kind: "wheelUp", x: 0, y: 0 },
  ]);
});

it("does not type moves into the box for an idea, and does not send them to the shell", async () => {
  const shells = new Shells({ shell: "/bin/sh", onBell: () => {} });
  const window = await openApp({ shells });
  await window.type("Add it");
  await window.move("tab setup");
  await expectLit(window, "tab setup");
  await window.type("!");
  await window.sees("Add it!");

  await window.type(ctrl("s"));
  await window.sees("Your shell in the project repo");
  // A program that asks for every move, and shows what it gets.
  shells.take("stty -echo -icanon; printf '\\033[?1003h\\033[?1006hready'; cat -v\r");
  await window.sees("ready");
  const { y } = window.find("ready", { below: "Your shell" });
  for (let x = 20; x < 30; x++) await window.moveTo({ x, y: y + 2 });
  window.report(0, { x: 7, y: y + 2 });
  window.report(0, { x: 7, y: y + 2 }, "m");
  // Its click still gets there, and nothing came before it.
  await vi.waitFor(() => expect(window.text()).toContain("^[[<0;8;"), { timeout: 10_000 });
  await moment();
  expect(window.text()).not.toMatch(/\^\[\[<3\d;/);
  expect(window.text()).toMatch(/ready\^\[\[<0;8;/);
  shells.close();
});

it("still selects and copies text with a drag, and clicks, after moves", async () => {
  const window = await openApp();
  await window.type("Add multiply to math", enter);
  await window.sees("Build this?");
  await window.move("1. Approve and build");
  await expectLit(window, "1. Approve and build");
  const start = window.find("Approve and build");
  const last = { x: start.x + "Approve and build".length - 1, y: start.y };
  window.report(0, start);
  window.report(32, { x: start.x + 4, y: start.y });
  window.report(32, last);
  window.report(0, last, "m");
  await vi.waitFor(() => expect(window.copy).toHaveBeenCalledTimes(1));
  expect(window.copy).toHaveBeenCalledWith("Approve and build");
  await window.sees("Copied: Approve and build");
  expect(window.text()).toContain("Build this?");
  await window.move("2. Edit it yourself");
  await window.click("2. Edit it yourself");
  await window.sees("edit line");
});
