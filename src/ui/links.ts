import { stripVTControlCharacters } from "node:util";
import stringWidth from "string-width";
import { mentionsIn, type KnownFiles, type Mention } from "../files.js";
import type { Range } from "./display.js";
import { placeOf, type Mouse } from "./mouse.js";
import { areasOf } from "./selection.js";

/** The name of a file on the screen. */
export interface Link {
  /** The full path. */
  file: string;
  line?: number;
  /** More than one where the name goes on in the next row. */
  ranges: Range[];
}

interface Row {
  text: string;
  mentions: Mention[];
}

/** Finds the files that a screen names. Works on what is drawn, so that every screen has them without doing anything for it. */
export class Links {
  /** The rows of the last screen, because most of them stay the same. */
  private rows = new Map<string, Row>();

  constructor(
    private readonly files: KnownFiles,
    private readonly mouse: Mouse,
  ) {}

  on(frame: readonly string[]): Link[] {
    const before = this.rows;
    this.rows = new Map();
    const rows = frame.map((line) => {
      const row = this.rows.get(line) ?? before.get(line) ?? this.read(line);
      this.rows.set(line, row);
      return row;
    });
    const long = this.chains(rows).flatMap((chain) => this.linksIn(chain, rows));
    const isTaken = ({ y, from, to }: Range) => long.some(({ ranges }) => ranges.some((range) => range.y === y && range.from < to && range.to > from));
    const short = rows.flatMap(({ text, mentions }, y) =>
      mentions.flatMap(({ from, to, path, line }): Link[] => {
        const file = this.files.find(path);
        if (!file) return [];
        const range = { y, from: stringWidth(text.slice(0, from)), to: stringWidth(text.slice(0, to)) };
        return isTaken(range) ? [] : [{ file, line, ranges: [range] }];
      }),
    );
    const links = [...long.filter(({ file }) => file), ...short];
    if (links.length === 0) return links;
    // What does something else already goes on doing that.
    const taken = [...this.mouse.clickables].map(placeOf);
    return links
      .filter(({ ranges }) => !ranges.some(({ y, from, to }) => taken.some(({ left, top, width, height }) => y >= top && y < top + height && from < left + width && to > left)))
      .sort(({ ranges: [a] }, { ranges: [b] }) => a!.y - b!.y || a!.from - b!.from);
  }

  private read(line: string): Row {
    const text = stripVTControlCharacters(line);
    return { text, mentions: mentionsIn(text, this.files.folders) };
  }

  /** The rows that belong together because something was too long for one of them. */
  private chains(rows: Row[]): Range[][] {
    const chains: Range[][] = [];
    for (const { element, lines } of this.mouse.parts) {
      if (!lines?.some((line) => areasOf(line).some(({ joins }) => joins && !joins.space))) continue;
      const { left, top, width } = placeOf(element);
      const latest = new Map<object | undefined, Range[]>();
      for (const [index, line] of lines.entries()) {
        const y = top + index;
        if (y >= rows.length) break;
        for (const { from, width: wide, of, joins } of areasOf(line, width)) {
          const range = { y, from: left + from + (joins?.indent ?? 0), to: left + Math.min(width, from + wide) };
          const chain = latest.get(of);
          if (joins && !joins.space && chain?.at(-1)!.y === y - 1) chain.push(range);
          else latest.set(of, chains[chains.push([range]) - 1]!);
        }
      }
    }
    return chains.filter(({ length }) => length > 1);
  }

  /** The names that go on in another row. One without a file is kept too, with an empty path, so that no part of it is taken for a name. */
  private linksIn(chain: Range[], rows: Row[]): Link[] {
    const cells = chain.flatMap((range, piece) => {
      const all = cellsOf(rows[range.y]!.text).filter(({ at }) => at >= range.from && at < range.to);
      const last = all.findLastIndex(({ letter }) => letter !== " ");
      return all.slice(0, last + 1).map((cell) => ({ ...cell, y: range.y, piece }));
    });
    /** The cell of each place in the text. */
    const cellAt = cells.flatMap((cell) => Array.from({ length: cell.letter.length }, () => cell));
    return mentionsIn(cells.map(({ letter }) => letter).join(""), this.files.folders).flatMap(({ from, to, path, line }) => {
      const own = [...new Set(cellAt.slice(from, to))];
      if (own[0]!.piece === own.at(-1)!.piece) return [];
      const ranges = [...new Set(own.map(({ y }) => y))].map((y) => {
        const here = own.filter((cell) => cell.y === y);
        return { y, from: here[0]!.at, to: here.at(-1)!.at + here.at(-1)!.width };
      });
      return [{ file: this.files.find(path) ?? "", line, ranges }];
    });
  }
}

const letters = new Intl.Segmenter();

function cellsOf(text: string): { letter: string; at: number; width: number }[] {
  let at = 0;
  return Array.from(letters.segment(text), ({ segment: letter }) => {
    const width = stringWidth(letter);
    at += width;
    return { letter, at: at - width, width };
  });
}
