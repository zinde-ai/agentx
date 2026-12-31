import { stripVTControlCharacters } from "node:util";
import stringWidth from "string-width";
import type { Line, Part } from "./parts.js";
import { areasOf } from "./selection.js";
import { look } from "./theme.js";

/** Longer lines are hard to read, so a wider terminal shows more side by side instead. */
export const readingWidth = 140;
/** From this width on, what is selected in a list fits beside it. */
export const wide = 110;

interface CardProps {
  title: string;
  /** A few words at the right of the title. */
  note?: string;
  /** Colours the title and the note. The frame stays quiet. */
  color?: string;
  width: number;
}

/** The space for text inside a card. */
export const insideCard = (width: number) => width - 4;

/** Puts lines in a frame with a title, so that it is clear what belongs together. */
export function card({ title, note = "", color, width }: CardProps, lines: Line[]): Line[] {
  const frame = { color: look.frame };
  const right = note ? ` ${note} ` : "";
  const left = ` ${fit(clean(title), Math.max(8, width - stringWidth(right) - 7))} `;
  const rule = "─".repeat(Math.max(1, width - stringWidth(left) - stringWidth(right) - 4));
  const inside = insideCard(width);
  const of = {};
  return [
    {
      ...toLine([
        { text: "╭─", ...frame },
        { text: left, bold: true, color },
        { text: rule, ...frame },
        { text: right, ...(color ? { color } : look.quiet) },
        { text: "─╮", ...frame },
      ]),
      areas: [{ from: 3, width: stringWidth(left) - 2, of: {} }],
    },
    ...lines.map(({ text, parts, onClick, isButton, joins, areas, ...style }) => ({
      ...toLine([
        { text: "│ ", ...frame },
        ...(parts ?? [{ text, ...style }]),
        { text: " ".repeat(Math.max(0, inside - stringWidth(text))) },
        { text: " │", ...frame },
      ]),
      areas: areasOf({ areas, joins }, inside).map((area) => ({ ...area, from: area.from + 2, of: area.of ?? of })),
      ...(onClick && { onClick, isButton }),
    })),
    { text: `╰${"─".repeat(width - 2)}╯`, ...frame, areas: [] },
  ];
}

/** How many cards fit side by side. */
const columnsFor = (width: number) => (width >= 300 ? 3 : width >= 146 ? 2 : 1);
const between = 2;

/** The width of each card when they are laid out over the whole screen. */
export function cardWidth(width: number): number {
  const count = columnsFor(width);
  return Math.floor((width - between * (count - 1)) / count);
}

/** Lays cards out over the whole width of the screen. Each one goes where there is space highest up, so that they are still read from the top. */
export function spread(cards: Line[][], width: number): Line[] {
  const columns: Line[][] = Array.from({ length: columnsFor(width) }, () => []);
  for (const lines of cards) {
    const shortest = columns.reduce((best, column) => (column.length < best.length ? column : best));
    shortest.push(...lines);
  }
  return sideBySide(columns, cardWidth(width));
}

/** Puts columns of the same width next to each other. */
export function sideBySide(columns: Line[][], width: number): Line[] {
  const [first = [], ...others] = columns.filter((lines) => lines.length > 0);
  if (others.length === 0) return first;
  return Array.from({ length: Math.max(first.length, ...others.map(({ length }) => length)) }, (_, row) => {
    const cells = [first, ...others].map((lines) => lines[row] ?? { text: "" });
    const areas = cells.flatMap((cell, index) => areasOf(cell, width).map((area) => ({ ...area, from: area.from + index * (width + between), of: area.of ?? columns[index] })));
    const line = toLine(
      cells.flatMap(({ text, parts, onClick, isButton, joins, areas, ...style }, index) => [
        ...(parts ?? [{ text, ...style }]),
        ...(index < cells.length - 1 ? [{ text: " ".repeat(Math.max(0, width - stringWidth(text)) + between) }] : []),
      ]),
    );
    return { ...line, areas, ...(cells.some(({ onClick }) => onClick) && { cells: cells.map((cell) => ({ line: cell, width: width + between })) }) };
  });
}

export const bullet = (): Part => ({ text: "• ", ...look.quiet });

/** What a program printed, without its colours. */
export const outputLines = (text: string, width: number) =>
  stripVTControlCharacters(text)
    .split(/\r?\n/)
    .flatMap((line) => exactLines(line.replaceAll("\t", "  "), width));

/** Breaks a paragraph into lines. Shows `code` and **bold** in a style of their own. */
export function richLines(text: string, width: number, { mark, style = {} }: { mark?: Part; style?: Omit<Part, "text"> } = {}): Line[] {
  const pieces = clean(text)
    .split(/(`[^`]+`|\*\*[^*]+\*\*)/)
    .map((piece): Part => {
      const [, code, bold] = /^(?:`([^`]+)`|\*\*([^*]+)\*\*)$/.exec(piece) ?? [];
      return { ...style, ...(code ? { color: look.focus } : bold ? { bold: true } : {}), text: code ?? bold ?? piece };
    });
  return wrapParts(pieces, width, mark);
}

/** Breaks a paragraph that has its styles already into lines. */
export function wrapParts(pieces: Part[], width: number, mark?: Part): Line[] {
  const indent = mark ? " ".repeat(stringWidth(mark.text)) : "";
  const room = Math.max(10, width - indent.length);
  // A word can have several pieces, such as `add()` followed by a comma.
  const words: Part[][] = [[]];
  /** Pieces of a word that is too long for one line. */
  const cut = new Set<Part[]>();
  /** The style of the space before a word, which matters where a line goes through or below it. */
  const spaces = new Map<Part[], Part>();
  for (const { text, ...style } of pieces) {
    for (const [index, word] of text.replace(/[\p{Cc}\s]+/gu, " ").split(" ").entries()) {
      if (index > 0) spaces.set(words[words.push([]) - 1]!, { ...style, text: " " });
      for (const [at, chunk] of chunks(word, room).entries()) {
        const before = words.at(-1)!.reduce((sum, { text }) => sum + stringWidth(text), 0);
        if (at > 0 || before + stringWidth(chunk) > room) cut.add(words[words.push([]) - 1]!);
        words.at(-1)!.push({ ...style, text: chunk });
      }
    }
  }
  const lines: Part[][] = [];
  const firsts: Part[][] = [];
  let used = 0;
  for (const word of words.filter((pieces) => pieces.length > 0)) {
    const length = word.reduce((sum, { text }) => sum + stringWidth(text), 0);
    if (lines.length === 0 || used + 1 + length > room) {
      lines.push([...word]);
      firsts.push(word);
      used = length;
    } else {
      lines.at(-1)!.push(spaces.get(word) ?? { text: " " }, ...word);
      used += 1 + length;
    }
  }
  return lines.map((parts, index) => ({
    ...toLine(mark ? [index === 0 ? mark : { text: indent }, ...parts] : parts),
    ...(index > 0 && { joins: { indent: indent.length, space: !cut.has(firsts[index]!) } }),
  }));
}

/** Breaks a text into lines without changing it. Only control characters become visible signs. */
export function exactLines(text: string, width: number, { mark, style = {} }: { mark?: Part; style?: Omit<Part, "text"> } = {}): Line[] {
  const indent = mark ? stringWidth(mark.text) : 0;
  const visible = text.replace(/\r?\n/g, "⏎").replace(/\p{Cc}/gu, "�");
  const pieces = chunks(visible, Math.max(10, width - indent));
  return (pieces.length > 0 ? pieces : [""]).map((piece, index) => ({
    ...toLine([...(mark ? [index === 0 ? mark : { text: " ".repeat(indent) }] : []), { ...style, text: piece }]),
    ...(index > 0 && { joins: { indent, space: false } }),
  }));
}

export const toLine = (parts: Part[]): Line => ({ text: parts.map(({ text }) => text).join(""), parts });

/** Control characters in what an agent or a program wrote must not reach the terminal. */
export const clean = (text: string) => text.replace(/[\p{Cc}\s]+/gu, " ").trim();

/** Shortens a text that is too long for one line. */
export function fit(text: string, width: number): string {
  return stringWidth(text) <= width ? text : `${chunks(text, width - 1)[0]}…`;
}

const letters = new Intl.Segmenter();

/** Cuts a text into pieces that each fit. Some letters take two columns. */
function chunks(text: string, width: number): string[] {
  if (stringWidth(text) <= width) return text ? [text] : [];
  const pieces = [""];
  let used = 0;
  for (const { segment } of letters.segment(text)) {
    const size = stringWidth(segment);
    if (used + size > width) {
      pieces.push("");
      used = 0;
    }
    pieces[pieces.length - 1] += segment;
    used += size;
  }
  return pieces;
}
