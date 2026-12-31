import { Text } from "ink";
import chalk from "chalk";
import { expect, it } from "vitest";
import { look, setBackground, softSurface } from "../src/ui/theme.js";
import { cellsOf, drawn, readable, tooClose } from "./colors.js";
import { show } from "./terminal.js";

/** The common dark screens of theme.test.ts. */
const screens = [softSurface.background, "#000000", "#1e1e1e", "#282c34", "#002b36"];

const texts = () => {
  const { brand, focus, you, busy, good, bad, quiet } = look;
  return Object.entries({ brand, focus, you, busy, good, bad, quiet: (quiet as { color: string }).color });
};
function expectReadable(backgrounds: Record<string, string>) {
  const pairs = texts().flatMap(([name, color]) => Object.entries(backgrounds).map(([place, behind]) => ({ what: `${name} on ${place}`, color, behind, least: readable })));
  expect(tooClose(pairs)).toEqual([]);
}

it("keeps every text readable on dark backgrounds, with all colours", () => {
  setBackground("dark", 3);
  expectReadable({ row: drawn(look.row, 3), panel: drawn(look.panel, 3), selection: drawn(look.selection, 3), ...Object.fromEntries(screens.map((screen) => [`screen ${screen}`, screen])) });
});

it("keeps every text readable in rows and side boxes, with 256 colours", () => {
  setBackground("dark", 2);
  expectReadable({ row: drawn(look.row, 2), panel: drawn(look.panel, 2) });
});

// The terminal gets the nearest of its 256 colours, which can be a lot brighter than the one in the theme. So this looks at what is drawn.
it("keeps every text readable that the user selects with the mouse, with 256 colours", async () => {
  chalk.level = 2;
  setBackground("dark", 2);
  const { raw, drag } = await show(<Text>some words here</Text>);
  const { drop } = drag("words", "words");
  const marked = cellsOf(raw()[0]!).filter(({ background }) => background);
  drop();
  expect(marked.map(({ text }) => text).join("")).toBe("words");
  setBackground("dark", 2);
  expectReadable({ selection: marked[0]!.background! });
});
