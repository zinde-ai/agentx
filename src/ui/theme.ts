import chalk from "chalk";

export type Background = "dark" | "light";

type Quiet = { color: string } | { dimColor: true };

/** Every colour of the app. Each one has a single meaning, so that a glance is enough. */
export interface Look {
  /** agentx and its agents. */
  brand: string;
  /** Where the keys go, and what can be clicked. */
  focus: string;
  /** It is the user's turn. */
  you: string;
  busy: string;
  good: string;
  bad: string;
  /** Frames and lines. */
  frame: string;
  /** For text that is good to have, but not needed to understand the screen. */
  quiet: Quiet;
  /** Behind the selected row. */
  row?: string;
  /** Behind text that does something when it is clicked. */
  button?: string;
  /** Behind the button or row that the mouse is over. */
  hover?: string;
  /** Behind a box that opens beside a list. */
  panel?: string;
  /** Behind text that the user selects with the mouse. */
  selection?: string;
}

/** Only names, which every terminal shows in colours that fit its background. */
const named: Look = {
  brand: "magenta",
  focus: "cyan",
  you: "yellow",
  busy: "cyan",
  good: "green",
  bad: "red",
  frame: "gray",
  quiet: { dimColor: true },
};
const dark: Look = {
  brand: "#dab8ff",
  focus: "#6fe0e8",
  you: "#f5cb66",
  busy: "#9dcbff",
  good: "#86ec95",
  bad: "#ffb3ad",
  frame: "#8e9aac",
  quiet: { color: "#c3ccd8" },
  row: "#414b61",
  button: "#4b4e55",
  hover: "#2a5866",
  panel: "#3a4254",
  selection: "#243f63",
};
const light: Look = {
  brand: "#7a3fc4",
  focus: "#0b7285",
  you: "#8f5600",
  busy: "#0a5fc2",
  good: "#1a7533",
  bad: "#c0262d",
  frame: "#a3abb5",
  quiet: { color: "#57606a" },
  row: "#e3ecf7",
  button: "#e6e9ee",
  hover: "#fcefd0",
  panel: "#f1f4f8",
  selection: "#d2ebff",
};
/** With 256 colours, the ones above would turn these into greys that are too strong. */
const in256: Record<Background, Pick<Look, "row" | "button" | "hover" | "panel" | "selection">> = {
  // The mouse selection is drawn with the nearest of the 256 colours, which for the one above is too bright to read on.
  dark: { row: "ansi256(239)", button: "ansi256(22)", hover: "ansi256(90)", panel: "ansi256(238)", selection: "#000087" },
  light: { row: "ansi256(254)", button: "ansi256(255)", hover: "ansi256(230)", panel: "ansi256(255)" },
};

/** The colours in use. Read it while drawing, because it is only settled when the app starts. */
export let look: Look = named;
export let background: Background | undefined;

/**
 * Picks the colours for a background. Without one, or in a terminal with few colours, the terminal decides.
 * @param level How many colours will reach the screen, in chalk's levels: 0 is none, 1 is 16, 2 is 256, and 3 is all of them.
 */
export function setBackground(next: Background | undefined, level: number = chalk.level) {
  background = next;
  const full = next === "light" ? light : dark;
  look = !next || level < 2 ? named : level === 2 ? { ...full, ...in256[next] } : full;
}

/** How a button is filled. Where there is no fitting shade, its text and background colours are swapped. */
export const buttonFill = () => (look.button ? { backgroundColor: look.button } : { inverse: true });

/** The style of a text on a button. Swapped colours of its own would become patches behind it, so those go. */
export const onButton = <Style extends { color?: string; dimColor?: boolean }>(style: Style): Partial<Style> => {
  if (look.button) return style;
  const { color, dimColor, ...rest } = style;
  return rest as Partial<Style>;
};

/** What the terminal itself draws with, for everything that has no colour of its own. */
export interface Surface {
  background: string;
  text: string;
}
/** Softer than the nearly black that most dark terminals have, with text that is brighter than theirs. */
export const softSurface: Surface = { background: "#282d37", text: "#e4e8ee" };

/** The surface to use instead of the terminal's own. None where that one is light, or already as soft. */
export function surfaceFor(background: string, level: number = chalk.level): Surface | undefined {
  const own = brightness(background);
  return level >= 2 && own !== undefined && own < brightness("rgb:28/2d/37")! ? softSurface : undefined;
}

/** Reads COLORFGBG, with which some terminals tell their colours. */
export const backgroundFrom = (colors = ""): Background | undefined => {
  const last = /;(\d+)$/.exec(colors)?.[1];
  return last === undefined ? undefined : last === "7" || last === "15" ? "light" : "dark";
};

/** Reads a terminal's answer to the question for its background colour, such as "rgb:1e1e/1e1e/2e2e". */
export function backgroundOf(answer: string): Background | undefined {
  const own = brightness(answer);
  return own === undefined ? undefined : own > 0.5 ? "light" : "dark";
}

/** From 0 for black to 1 for white. */
function brightness(answer: string): number | undefined {
  const parts = /rgba?:([\da-f]+)\/([\da-f]+)\/([\da-f]+)/i.exec(answer)?.slice(1);
  if (!parts) return undefined;
  const [red, green, blue] = parts.map((part) => Number.parseInt(part, 16) / (16 ** part.length - 1)) as [number, number, number];
  return 0.299 * red + 0.587 * green + 0.114 * blue;
}
