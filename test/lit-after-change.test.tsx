import chalk from "chalk";
import { Text } from "ink";
import { expect, it, vi } from "vitest";
import { setBackground } from "../src/ui/theme.js";
import { Scroll } from "../src/ui/parts.js";
import { moment } from "./helpers.js";
import { enter, expectLit, hoverColor, openApp, openPart, type Window } from "./window.js";

chalk.level = 3;
setBackground("dark", 3);

/** Whatever is lit is under the mouse, which has not moved. */
async function expectOnlyUnderMouse(window: Window) {
  await vi.waitFor(() => {
    const { x, y } = window.pointer();
    const elsewhere = window.filledWith(hoverColor()).filter((piece) => piece.y !== y || x < piece.x || x >= piece.x + piece.text.length);
    expect(elsewhere, `lit without the mouse, which is at ${x}, ${y}, in\n${window.text()}`).toEqual([]);
  }, { timeout: 5_000, interval: 20 });
}

it("does not leave a line lit that was scrolled away from the mouse", async () => {
  // Every fourth line can be clicked.
  const lines = Array.from({ length: 60 }, (_, at) => ({ text: `line ${at}.`, ...(at % 4 === 0 && { onClick: () => undefined }) }));
  const window = await openPart(<Scroll lines={lines} height={20} />);
  await window.sees("line 8.");
  await window.move("line 8.");
  await expectLit(window, "line 8.");
  const { y } = window.pointer();
  // Three lines further, where a click does nothing.
  window.report(65, window.pointer());
  await window.sees("line 21.");
  expect(window.lines()[y]).toContain("line 11.");
  await moment();
  await expectOnlyUnderMouse(window);
  expect(window.filledWith(hoverColor())).toEqual([]);
});

it("does not leave the old row lit when the keys scroll the list", async () => {
  const lines = Array.from({ length: 60 }, (_, at) => ({ text: `line ${at}.`, onClick: () => undefined }));
  const window = await openPart(<Scroll lines={lines} height={20} />);
  await window.sees("line 8.");
  await window.move("line 8.");
  await expectLit(window, "line 8.");
  await window.type("\u001b[B", "\u001b[B");
  await window.sees("line 20.");
  await expectOnlyUnderMouse(window);
});

it("does not leave anything lit that is not under the mouse on the next screen", async () => {
  const window = await openApp();
  await window.type("Add multiply to math", enter);
  await window.sees("Build this?");
  await window.move("2. Edit it yourself");
  await expectLit(window, "2. Edit it yourself");
  await window.type("\u001b");
  await window.sees("Plan ready for you");
  await moment();
  await expectOnlyUnderMouse(window);
  await window.move("Add a multiply function");
  await expectLit(window, "Add a multiply function");
  await window.type(enter);
  await window.sees("Build this?");
  await moment();
  await expectOnlyUnderMouse(window);
  await window.type("\u001b", "n");
  await window.sees("tab setup");
  await window.move("tab setup");
  await expectLit(window, "tab setup");
  await window.type("\t");
  await window.sees("Every run goes through these steps");
  await moment();
  await expectOnlyUnderMouse(window);
});

it("does not leave the wrong thing lit when the window gets another size", async () => {
  const window = await openPart(<><Text>above</Text><Scroll lines={[{ text: "a line.", onClick: () => undefined }]} height={2} /></>);
  await window.sees("a line.");
  await window.move("a line.");
  await expectLit(window, "a line.");
  await window.resize(100, 30);
  await window.sees("a line.");
  await expectOnlyUnderMouse(window);
});
