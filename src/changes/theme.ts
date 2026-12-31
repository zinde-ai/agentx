import type { TokenKind } from "./highlight.js";

export interface Theme {
  /** For lines on the terminal's own background, so only names that every terminal adapts. */
  code: Partial<Record<TokenKind, string>>;
  added: Tint;
  removed: Tint;
}
/** The look of a changed line. */
export interface Tint {
  sign: string;
  text: string;
  /** Left out where the terminal has too few colours for a readable background. */
  line?: string;
  /** Behind the line number, if it is not the same as the rest. */
  gutter?: string;
  word?: string;
  code: Partial<Record<TokenKind, string>>;
}

const code: Theme["code"] = { comment: "gray", string: "yellow", keyword: "magenta", number: "cyan", name: "blue" };

// Changed lines bring their own text colours too, so they stay readable if the background was guessed wrong.
const darkCode: Tint["code"] = { comment: "#b0bbb4", string: "#e6c384", keyword: "#deb4f4", number: "#7fd4dc", name: "#9fc4fa" };
const lightCode: Tint["code"] = { comment: "#59636e", string: "#7a4a00", keyword: "#8a2ca0", number: "#00636e", name: "#0a4fb0" };

const dark: Theme = {
  code,
  added: { sign: "#6fd08c", text: "#dbe5de", line: "#1d3a2a", word: "#2a6a42", code: darkCode },
  removed: { sign: "#f08a86", text: "#eadcdc", line: "#43272c", word: "#7d3238", code: darkCode },
};
const light: Theme = {
  code,
  added: { sign: "#116329", text: "#1f2328", line: "#dafbe1", word: "#a4eab5", code: lightCode },
  removed: { sign: "#a40e26", text: "#1f2328", line: "#ffebe9", word: "#ffc1ba", code: lightCode },
};

type Backgrounds = [gutter: number, line: number, word: number];

const in256 = ({ added, removed, ...rest }: Theme, ofAdded: Backgrounds, ofRemoved: Backgrounds): Theme => {
  const paint = (tint: Tint, [gutter, line, word]: Backgrounds): Tint => ({
    ...tint,
    gutter: `ansi256(${gutter})`,
    line: `ansi256(${line})`,
    word: `ansi256(${word})`,
  });
  return { ...rest, added: paint(added, ofAdded), removed: paint(removed, ofRemoved) };
};
/** The darkest green and red of these terminals are too bright for whole lines, so only the numbers and the changed words get them. */
const dark256 = in256(dark, [22, 235, 22], [52, 235, 52]);
const light256 = in256(light, [157, 194, 157], [217, 224, 217]);

const simple: Theme = {
  code: {},
  added: { sign: "green", text: "green", code: {} },
  removed: { sign: "red", text: "red", code: {} },
};

/**
 * Picks the colours for a terminal.
 * @param level How many colours will reach the screen, in chalk's levels: 0 is none, 1 is 16, 2 is 256, and 3 is all of them.
 */
export function themeFor(level: number, background: "dark" | "light" = "dark"): Theme {
  if (level < 2) return simple;
  const isLight = background === "light";
  if (level >= 3) return isLight ? light : dark;
  return isLight ? light256 : dark256;
}
