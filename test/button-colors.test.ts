import { describe, expect, it } from "vitest";
import { look, setBackground } from "../src/ui/theme.js";
import { drawn, readable, tooClose } from "./colors.js";

const soft = "#282d37";
/** What the terminal draws a text with that has no colour of its own. */
const plain = { dark: "#e4e8ee", light: "#1f2328" };

const existing = {
  dark: {
    brand: "#dab8ff", focus: "#6fe0e8", you: "#f5cb66", busy: "#9dcbff", good: "#86ec95", bad: "#ffb3ad", frame: "#8e9aac",
    quiet: { color: "#c3ccd8" }, row: "#414b61", panel: "#3a4254", selection: "#243f63",
  },
  light: {
    brand: "#7a3fc4", focus: "#0b7285", you: "#8f5600", busy: "#0a5fc2", good: "#1a7533", bad: "#c0262d", frame: "#a3abb5",
    quiet: { color: "#57606a" }, row: "#e3ecf7", panel: "#f1f4f8", selection: "#d2ebff",
  },
};
const in256 = { dark: { row: "ansi256(239)", panel: "ansi256(238)", selection: "#000087" }, light: { row: "ansi256(254)", panel: "ansi256(255)" } };

const kinds = [["dark", 3], ["dark", 2], ["light", 3], ["light", 2]] as const;
// One after the other, because the colours are the same for the whole program.
describe("the colours of buttons", { concurrent: false }, () => {
  for (const [background, level] of kinds) {
    const name = `${background} colours, ${level === 3 ? "all" : "256"} of them`;

    it(`keeps texts readable on buttons and on what is lit, with ${name}`, () => {
      setBackground(background, level);
      const { button, hover, brand, focus, you, busy, good, bad, quiet } = look;
      // What stands on a button: keys, tabs, sizes, headings, and the two lines on the home screen.
      const onButton = { focus, quiet: (quiet as { color: string }).color, you, brand, plain: plain[background] };
      // Rows have all the others as well.
      const onHover = { ...onButton, busy, good, bad };
      const pairs = (place: string, behind: string, texts: Record<string, string>) => Object.entries(texts).map(([name, color]) => ({ what: `${name} on ${place}`, color, behind, least: readable }));
      expect(tooClose([...pairs("button", drawn(button, level), onButton), ...pairs("hover", drawn(hover, level), onHover)])).toEqual([]);
    });

    it(`tells buttons, lit things and selected rows apart, with ${name}`, () => {
      setBackground(background, level);
      const { button, hover, row } = look;
      expect(new Set([button, hover, row].map((color) => drawn(color, level).toLowerCase())).size).toBe(3);
    });

    it(`changes none of the colours that were there, with ${name}`, () => {
      setBackground(background, level);
      expect(look).toMatchObject({ ...existing[background], ...(level === 2 && in256[background]) });
    });
  }

  for (const level of [3, 2] as const) {
    it(`lets buttons and lit things stand out from the soft dark background, with ${level === 3 ? "all" : "256"} colours`, () => {
      setBackground("dark", level);
      expect(tooClose([
        { what: "button", color: drawn(look.button, level), behind: soft, least: 1.5 },
        { what: "hover", color: drawn(look.hover, level), behind: soft, least: 1.5 },
      ])).toEqual([]);
    });
  }
});
