import { languageOf, tokensOf, type Language, type Open, type Token } from "./highlight.js";
import { parseDiff, type ChangedLine, type FileChange } from "./parse.js";
import { cuts, fitPath, safe, widthOf } from "./text.js";
import type { Theme } from "./theme.js";
import { changedWords, type Range } from "./words.js";

/** A piece of text in one style. */
export interface Span {
  text: string;
  color?: string;
  backgroundColor?: string;
  bold?: boolean;
  dimColor?: boolean;
}
/** One row of the screen. */
export interface Row {
  text: string;
  parts: Span[];
  /** Where the code is, without the line numbers. A row that has none is not part of the code. */
  areas?: { from: number; width: number; of: object; joins?: { indent: number; space: boolean } }[];
}
export interface FileSummary extends Pick<FileChange, "path" | "kind" | "from"> {
  added: number;
  removed: number;
}

interface Options {
  /** How many columns a row can take. */
  width: number;
  theme: Theme;
}

/** What a row shows, as numbers, so that a change with many thousands of lines stays cheap. */
interface Place {
  file: number;
  /** A line of the file, or one of these. */
  line: number;
  /** Which piece of a line that is too long for one row. */
  piece: number;
}
const title = -1;
const space = -2;
const nothing = -3;

interface PreparedLine {
  file: number;
  line: number;
  text: string;
  starts: number[];
  tokens: Token[];
  changed: Range[];
}

/** All changes as rows. Counts them once, and builds only the ones that are asked for. */
export class ChangesView {
  readonly files: FileSummary[];
  private readonly parsed: FileChange[];
  private readonly starts: number[] = [];
  /** The columns that the line numbers of each file take. */
  private readonly digits: number[];
  private readonly rows: Place[] = [];
  private latest?: PreparedLine;
  private readonly colorings = new Map<number, Coloring>();

  constructor(
    diff: string | FileChange[],
    private readonly options: Options,
  ) {
    this.parsed = typeof diff === "string" ? parseDiff(diff) : diff;
    this.files = this.parsed.map(({ path, kind, from, lines }) => {
      const count = (wanted: ChangedLine["kind"]) => lines.reduce((sum, line) => sum + (line.kind === wanted ? 1 : 0), 0);
      return { path: safe(path), kind, ...(from && { from: safe(from) }), added: count("added"), removed: count("removed") };
    });
    this.digits = this.parsed.map(({ lines }) => String(lines.reduce((most, { number = 0 }) => Math.max(most, number), 0)).length);
    for (const [file, { lines }] of this.parsed.entries()) {
      const add = (line: number, piece = 0) => this.rows.push({ file, line, piece });
      if (file > 0) add(space);
      this.starts.push(this.rows.length);
      add(title);
      if (lines.length === 0) add(nothing);
      const room = this.room(file);
      for (const [line, { kind, text }] of lines.entries()) {
        const pieces = kind === "skipped" ? 1 : cuts(safe(text), room).length;
        for (let piece = 0; piece < pieces; piece++) add(line, piece);
      }
    }
  }

  get length() {
    return this.rows.length;
  }

  slice(from: number, to: number): Row[] {
    return this.rows.slice(from, to).map((place) => {
      const parts = this.spans(place);
      return { text: parts.map(({ text }) => text).join(""), parts, areas: this.areas(place) };
    });
  }

  /** The row where a file begins. */
  startOf = (file: number) => this.starts[file] ?? 0;

  /** The first row of one of a file's lines, counted from 0. */
  rowOf = (file: number, line: number) => this.rows.findIndex((row) => row.file === file && row.line === line);

  /** The file that a row belongs to. */
  fileAt = (row: number) => this.rows[Math.max(0, Math.min(row, this.length - 1))]?.file ?? 0;

  private room = (file: number) => Math.max(10, this.options.width - this.digits[file]! - 4);

  private spans({ file, line, piece }: Place): Span[] {
    if (line === space) return [{ text: " " }];
    if (line === title) return this.title(this.files[file]!);
    const change = this.parsed[file]!;
    if (line === nothing) return [{ text: change.kind === "new" ? "  The file is empty or not text." : "  There is no text to show.", dimColor: true }];
    return this.code(file, line, piece);
  }

  private areas({ file, line, piece }: Place): Row["areas"] {
    if (line < 0) return undefined;
    if (this.parsed[file]!.lines[line]!.kind === "skipped") return [];
    return [{ from: this.digits[file]! + 4, width: this.room(file), of: this.files[file]!, ...(piece > 0 && { joins: { indent: 0, space: false } }) }];
  }

  private title(file: FileSummary): Span[] {
    const { width, theme } = this.options;
    const { added, removed } = theme;
    const notes: Span[] = [
      ...(file.kind !== "changed" ? [{ text: ` ${file.kind}`, dimColor: true }] : []),
      ...(file.from ? [{ text: ` was ${fitPath(file.from, Math.floor(width / 3))}`, dimColor: true }] : []),
      ...(file.added ? [{ text: ` +${file.added}`, color: added.sign }] : []),
      ...(file.removed ? [{ text: ` -${file.removed}`, color: removed.sign }] : []),
    ];
    const used = notes.reduce((sum, { text }) => sum + widthOf(text), 0);
    const path = fitPath(file.path, Math.max(8, width - used - 8));
    const rule = { color: "gray" };
    return [
      { text: "── ", ...rule },
      { text: path, bold: true },
      { text: ` ${"─".repeat(Math.max(1, width - used - widthOf(path) - 7))}`, ...rule },
      ...notes,
      { text: " ──", ...rule },
    ];
  }

  private code(file: number, at: number, piece: number): Span[] {
    const { width, theme } = this.options;
    const line = this.parsed[file]!.lines[at]!;
    const digits = this.digits[file]!;
    if (line.kind === "skipped") {
      const count = `${line.count} unchanged ${line.count === 1 ? "line" : "lines"}`;
      // Git also names a place in files that are not code, where it is only some earlier text.
      const where = line.text && languageOf(this.parsed[file]!.path)?.keywords.size ? `, then ${line.text}` : "";
      const text = safe(`${" ".repeat(digits)} ⋮ ${count}${where}`);
      return [{ text: text.slice(0, cuts(text, width)[1]), dimColor: true }];
    }
    const { text, starts, tokens, changed } = this.prepared(file, at);
    const range: Range = [starts[piece]!, starts[piece + 1] ?? text.length];
    const number = piece === 0 ? String(line.number).padStart(digits) : " ".repeat(digits);
    if (line.kind === "same") {
      const spans = styled(text, range, tokens, [], (kind) => ({ color: kind && theme.code[kind] }));
      return [{ text: ` ${number}   `, dimColor: true }, ...spans];
    }
    const tint = theme[line.kind];
    const background = tint.line && { backgroundColor: tint.line };
    const spans = styled(text, range, tokens, changed, (kind, isChanged) => ({
      color: (kind && tint.code[kind]) ?? tint.text,
      ...(isChanged ? (tint.word ? { backgroundColor: tint.word } : { bold: true }) : background),
    }));
    const sign = piece === 0 ? (line.kind === "added" ? "+" : "-") : " ";
    const rest = width - digits - 4 - widthOf(text.slice(...range));
    return [
      { text: ` ${number} ${sign} `, color: tint.sign, ...background, ...(tint.gutter && { backgroundColor: tint.gutter }) },
      ...spans,
      // The colour goes on to the edge, so that changed lines form a block.
      ...(background && rest > 0 ? [{ text: " ".repeat(rest), ...background }] : []),
    ];
  }

  /** What the rows of one line share. The last one is kept, because a very long line can fill the whole screen. */
  private prepared(file: number, line: number): PreparedLine {
    if (this.latest?.file !== file || this.latest.line !== line) {
      const text = safe(this.parsed[file]!.lines[line]!.text);
      this.latest = { file, line, text, starts: cuts(text, this.room(file)), ...this.coloring(file).of(line) };
    }
    return this.latest;
  }

  private coloring(file: number): Coloring {
    const known = this.colorings.get(file) ?? new Coloring(this.parsed[file]!);
    this.colorings.set(file, known);
    return known;
  }
}

/** Finds the colours of one file's lines when they are needed. */
class Coloring {
  private readonly language: Language | undefined;
  /** What is open before each line, in the old and in the new file. As far as someone has looked. */
  private readonly open: { old: Open; now: Open }[] = [{ old: undefined, now: undefined }];

  constructor(private readonly file: FileChange) {
    this.language = languageOf(file.path);
  }

  of(at: number): { tokens: Token[]; changed: Range[] } {
    const { kind, text } = this.file.lines[at]!;
    const tokens = this.language ? tokensOf(safe(text), this.language, this.before(at)[kind === "removed" ? "old" : "now"]).tokens : [];
    return { tokens, changed: kind === "same" ? [] : this.changed(at) };
  }

  private before(at: number) {
    const { language } = this;
    for (let line = this.open.length - 1; line < at; line++) {
      const { kind, text } = this.file.lines[line]!;
      const { old, now } = this.open[line]!;
      const after = (open: Open) => tokensOf(safe(text), language!, open).open;
      if (kind === "skipped") this.open.push({ old: undefined, now: undefined });
      else if (kind === "added") this.open.push({ old, now: after(now) });
      else if (kind === "removed") this.open.push({ old: after(old), now });
      else {
        const next = after(now);
        this.open.push({ old: old === now ? next : after(old), now: next });
      }
    }
    return this.open[at]!;
  }

  /** The words that differ from the line that this one replaces, or is replaced by. */
  private changed(at: number): Range[] {
    const { lines } = this.file;
    const { kind } = lines[at]!;
    const is = (wanted: ChangedLine["kind"], line: number) => lines[line]?.kind === wanted;
    // Git lists the removed lines first, and what replaced them right after.
    let split = at;
    if (kind === "added") while (is("added", split - 1) && at - split < farthest) split--;
    else while (is("removed", split) && split - at < farthest) split++;
    let first = split;
    while (is("removed", first - 1) && split - first < farthest) first--;
    const nth = at - (kind === "added" ? split : first);
    const [before, after] = [first + nth, split + nth];
    if (before >= split || !is("added", after)) return [];
    const words = changedWords(safe(lines[before]!.text), safe(lines[after]!.text));
    return (kind === "added" ? words?.after : words?.before) ?? [];
  }
}

/** Longer blocks are rewritten rather than edited, so comparing their lines says little. */
const farthest = 200;

type Look = (kind: Token["kind"] | undefined, isChanged: boolean) => Omit<Span, "text">;

/** Cuts a piece of a line into spans, wherever the colour or the mark changes. */
export function styled(text: string, [from, to]: Range, tokens: Token[], changed: Range[], look: Look): Span[] {
  const edges = new Set([from, to]);
  const add = (at: number) => at > from && at < to && edges.add(at);
  for (const token of tokens) add(token.from), add(token.to);
  for (const range of changed) range.forEach(add);
  const sorted = [...edges].sort((a, b) => a - b);
  let token = 0;
  let range = 0;
  return sorted.slice(0, -1).map((start, index) => {
    while (tokens[token] && tokens[token]!.to <= start) token++;
    while (changed[range] && changed[range]![1] <= start) range++;
    const kind = tokens[token] && tokens[token]!.from <= start ? tokens[token]!.kind : undefined;
    const isChanged = changed[range] !== undefined && changed[range]![0] <= start;
    return { text: text.slice(start, sorted[index + 1]), ...look(kind, isChanged) };
  });
}
