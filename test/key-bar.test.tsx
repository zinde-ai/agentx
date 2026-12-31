import chalk from "chalk";
import { Text } from "ink";
import { expect, it, vi } from "vitest";
import { Keys, type KeyHint } from "../src/ui/parts.js";
import { setBackground } from "../src/ui/theme.js";
import { buttonColor, openPart } from "./window.js";

chalk.level = 3;
setBackground("dark", 3);

const act = () => undefined;
const bars: Record<string, KeyHint[]> = {
  "the home screen": [
    { key: "enter", does: "send" }, { key: "↓", does: "list", act }, { key: "ctrl+f", does: "find", act }, { key: "ctrl+t", does: "backlog", act }, { key: "tab", does: "setup", act },
    { key: "ctrl+p", does: "projects", act }, { key: "ctrl+s", does: "shell", act }, { key: "ctrl+c", does: "quit", act },
  ],
  "a run": [
    { key: "d", does: "details", act }, { key: "c", does: "see changes", act }, { key: "t", does: "tasks", act }, { key: "p", does: "pause", act },
    { key: "m", does: "move to folder", act }, { key: "esc", does: "back", act }, { key: "ctrl+s", does: "shell", act },
  ],
};

const isExit = ({ key, does }: KeyHint) => key === "esc" || does === "quit";
const sizeOf = ({ key, does }: KeyHint) => key.length + does.length + 3;

/** The keys that are whole on the screen: the way out, and as many of the others as fit, with two columns between them. */
function keysThatFit(keys: KeyHint[], columns: number): KeyHint[] {
  let end = -2 + sizeOf(keys.find(isExit)!);
  let isFull = false;
  return keys.filter((hint) => isExit(hint) || !(isFull ||= (end += sizeOf(hint)) > columns - 2));
}

for (const [name, keys] of Object.entries(bars)) {
  it(`shows the way out and all keys that fit at every width, as buttons with a space between them, on ${name}`, async () => {
    const window = await openPart(<><Keys keys={keys} /><Text>below</Text></>, { columns: 160, rows: 10 });
    await window.sees("below");
    for (let columns = 160; columns >= 42; columns--) {
      await window.resize(columns, 10);
      const wanted = keysThatFit(keys, columns);
      await vi.waitFor(() => {
        const [bar, next] = window.lines();
        const about = `with ${columns} columns: "${bar}"`;
        // On one line, so what is below has not moved.
        expect(next, about).toBe(" below");
        let after = 0;
        for (const { key, does, act } of wanted) {
          const text = `${key} ${does}`;
          const at = bar!.indexOf(text, after);
          expect(at, `"${text}" ${about}`).toBeGreaterThanOrEqual(after);
          const cells = window.cells(0);
          const filled = cells.slice(at, at + text.length).filter(({ background }) => background === buttonColor()).length;
          expect(filled, `the fill behind "${text}" ${about}`).toBe(act ? text.length : 0);
          // Between two buttons there is a column without a fill.
          if (after > 0) expect(cells.slice(after, at).some(({ background, text }) => background === undefined && text === " "), `a space before "${text}" ${about}`).toBe(true);
          after = at + text.length;
        }
      }, { timeout: 10_000, interval: 10 });
    }
  });
}
