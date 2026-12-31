import chalk from "chalk";
import { expect, it } from "vitest";
import { themeFor } from "../src/changes/index.js";
import { look, setBackground, type Background } from "../src/ui/theme.js";
import { openFind, openPlanEditor, openProjects } from "./lists.js";

const light = {
  brand: "#7a3fc4", focus: "#0b7285", you: "#8f5600", busy: "#0a5fc2", good: "#1a7533", bad: "#c0262d", frame: "#a3abb5",
  quiet: { color: "#57606a" }, row: "#e3ecf7", button: "#e6e9ee", hover: "#fcefd0", panel: "#f1f4f8", selection: "#d2ebff",
};
const named = { brand: "magenta", focus: "cyan", you: "yellow", busy: "cyan", good: "green", bad: "red", frame: "gray", quiet: { dimColor: true } };

it("keeps the colours for a light background", () => {
  setBackground("light", 3);
  expect(look).toEqual(light);
  setBackground("light", 2);
  expect(look).toEqual({ ...light, row: "ansi256(254)", button: "ansi256(255)", hover: "ansi256(230)", panel: "ansi256(255)" });
});

it("keeps the colours of code on a light background", () => {
  const code = { comment: "#59636e", string: "#7a4a00", keyword: "#8a2ca0", number: "#00636e", name: "#0a4fb0" };
  const added = { sign: "#116329", text: "#1f2328", line: "#dafbe1", word: "#a4eab5", code };
  const removed = { sign: "#a40e26", text: "#1f2328", line: "#ffebe9", word: "#ffc1ba", code };
  expect(themeFor(3, "light")).toMatchObject({ added, removed });
  expect(themeFor(2, "light")).toMatchObject({
    added: { ...added, gutter: "ansi256(157)", line: "ansi256(194)", word: "ansi256(157)" },
    removed: { ...removed, gutter: "ansi256(217)", line: "ansi256(224)", word: "ansi256(217)" },
  });
});

const plain: [Background | undefined, 1 | 2 | 3][] = [[undefined, 3], [undefined, 2], ["dark", 1], ["light", 1]];

it("uses the terminal's own colours when little is known or possible", () => {
  for (const [background, level] of plain) {
    setBackground(background, level);
    expect(look, `${background} with level ${level}`).toEqual(named);
  }
});

it("draws no background behind rows then", async () => {
  // One after the other, because the colours are the same for the whole program.
  for (const [background, level] of plain) {
    chalk.level = level;
    setBackground(background, level);
    for (const [open, text] of [[openProjects, "/code/kitchen"], [openFind, "Second note"], [openPlanEditor, "Better numbers"]] as const) {
      const list = open();
      await list.sees(text);
      expect(list.text()).toContain("›");
      expect(list.withBackground(), `${background} with level ${level}`).toEqual([]);
      list.close();
    }
  }
});
