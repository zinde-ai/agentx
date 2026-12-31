import { stripVTControlCharacters } from "node:util";
import chalk from "chalk";
import { lexer, type Token, type Tokens } from "marked";
import stringWidth from "string-width";
import { cuts, languageOf, safe, styled, themeFor, tokensOf, widthOf, type Open } from "../changes/index.js";
import type { Section } from "../pipeline.js";
import { bullet, card, insideCard, outputLines, richLines, toLine, wrapParts } from "./page.js";
import type { Line, Part } from "./parts.js";
import { areasOf } from "./selection.js";
import { background, look } from "./theme.js";

type Style = Omit<Part, "text">;

/**
 * Lays out a text that an agent wrote in markdown. The library only reads it, and everything that is drawn is made here:
 * as lines that fit the width, that scroll like all others, and that are copied without what is only there for the looks.
 */
export function markdownLines(text: string, width: number): Line[] {
  const source = stripVTControlCharacters(text)
    .replace(/\r\n?/g, "\n")
    // Control characters could steer the terminal.
    .replace(/[^\P{Cc}\n\t]/gu, "�")
    // Settings at the top of a file would be read as a heading.
    .replace(/^---\n(\w[\w-]*:.*?)\n---(?=\n|$)/s, "```yaml\n$1\n```");
  return blockLines(lexer(source, { gfm: true, breaks: true }), width, 0);
}

/** A card for each section. */
export function sectionCards(sections: Section[], width: number): Line[][] {
  const inside = insideCard(width);
  return sections.map(({ title, text, items = [], output, tone }) =>
    card({ title, color: tone && look[tone], width }, [
      ...(text ? markdownLines(text, inside) : []),
      ...items.flatMap((item) => richLines(item, inside, { mark: tone === "good" ? { text: "✓ ", color: look.good } : bullet() })),
      ...(output ? outputLines(output, inside) : []),
    ]),
  );
}

const gap: Line = { text: "" };
/** These need space around them, also when the text has none. */
const standsApart = new Set(["heading", "code", "table", "hr"]);

/** @param depth In how many lists this is. */
function blockLines(tokens: Token[], width: number, depth: number): Line[] {
  const lines: Line[] = [];
  let before: string | undefined;
  let hasSpace = false;
  for (const token of tokens) {
    const own = token.type === "space" ? [] : linesOf(token, width, depth);
    if (own.length > 0) {
      // A heading belongs to what comes below it.
      if (before && before !== "heading" && (hasSpace || standsApart.has(before) || standsApart.has(token.type))) lines.push(gap);
      lines.push(...own);
      before = token.type;
      hasSpace = false;
    }
    if (/\n\s*\n$/.test(token.raw)) hasSpace = true;
  }
  return lines;
}

function linesOf(token: Token, width: number, depth: number): Line[] {
  switch (token.type) {
    case "heading": {
      const { depth: level, tokens } = token as Tokens.Heading;
      return paragraph(tokens, width, { bold: true, ...(level < 3 && { color: look.brand }) });
    }
    case "paragraph":
    case "text":
      return paragraph((token as Tokens.Text).tokens ?? [token], width);
    case "list":
      return listLines(token as Tokens.List, width, depth);
    case "blockquote": {
      const bar = { text: "▎ ", color: look.frame };
      const inside = room(width, 2);
      const lines = blockLines((token as Tokens.Blockquote).tokens, inside, depth);
      // With areas of their own, the bar is not copied along.
      return indented(lines.map((line) => ({ ...line, areas: areasOf(line, inside) })), bar, bar);
    }
    case "code":
      return codeLines(token as Tokens.Code, width);
    case "table":
      return tableLines(token as Tokens.Table, width);
    case "checkbox":
      // It is the mark of its item already.
      return [];
    case "hr":
      return [{ text: "─".repeat(width), color: look.frame }];
    default:
      // Nothing that was written may get lost, such as tags.
      return token.raw.trim().split("\n").flatMap((line) => wrapParts([{ text: line }], width));
  }
}

/** Texts that are in many lists and quotes at once stay wide enough to read. */
const room = (width: number, indent: number) => Math.max(12, width - indent);

/** Puts something in front of lines: once, and below it what keeps the others in place. */
function indented(lines: Line[], first: Part, rest: Part = { text: " ".repeat(stringWidth(first.text)) }): Line[] {
  const by = stringWidth(first.text);
  return lines.map((line, index) => {
    const { text, parts, joins, areas, ...style } = line;
    return {
      ...toLine([index === 0 ? first : rest, ...(parts ?? [{ text, ...style }])]),
      ...(areas && { areas: areas.map((area) => ({ ...area, from: area.from + by })) }),
      ...(joins && { joins: { ...joins, indent: joins.indent + by } }),
    };
  });
}

const paragraph = (tokens: Token[], width: number, style?: Style): Line[] => inlineRows(tokens, style).flatMap((parts) => wrapParts(parts, width));

const bullets = ["•", "◦", "▪"];

function listLines({ ordered, start, items, loose }: Tokens.List, width: number, depth: number): Line[] {
  const lead = depth === 0 ? "  " : "";
  const first = Number(start) || 0;
  const digits = String(first + items.length - 1).length;
  return items.flatMap((item, index) => {
    const mark: Part = item.task
      ? { text: `${lead}${item.checked ? "✓" : "☐"} `, color: item.checked ? look.good : look.focus }
      : { text: `${lead}${ordered ? `${String(first + index).padStart(digits)}.` : bullets[depth % bullets.length]} `, ...look.quiet };
    const lines = blockLines(item.tokens, room(width, stringWidth(mark.text)), depth + 1);
    return [...(loose && index > 0 ? [gap] : []), ...indented(lines.length > 0 ? lines : [gap], mark)];
  });
}

/** Names that people write after the three backticks, where they are not the ending of a file. */
const endings: Record<string, string> = {
  javascript: "js", typescript: "ts", python: "py", rust: "rs", golang: "go", ruby: "rb", kotlin: "kt", csharp: "cs", "c++": "cpp", shell: "sh", console: "sh", shellsession: "sh", markdown: "md",
};

/** Code as it is, in its colours, on a background that shows where it begins and ends. */
function codeLines({ text, lang = "" }: Tokens.Code, width: number): Line[] {
  const name = lang.trim().split(/[\s{,]/)[0]!.toLowerCase();
  const language = name ? languageOf(`code.${endings[name] ?? name}`) : undefined;
  const theme = themeFor(chalk.level, background);
  const { panel } = look;
  const colors = panel ? theme.added.code : theme.code;
  const margin = { text: panel ? " " : "  ", backgroundColor: panel };
  const inside = Math.max(10, width - 2);
  const base: Style = { backgroundColor: panel, ...(!panel && !language && { color: look.focus }) };
  let open: Open;
  return text.trimEnd().split("\n").flatMap((raw) => {
    const line = safe(raw);
    const found = language ? tokensOf(line, language, open) : { tokens: [], open: undefined };
    open = found.open;
    const change = name === "diff" ? { "+": look.good, "-": look.bad }[line[0] ?? ""] : undefined;
    const starts = cuts(line, inside);
    return starts.map((from, piece): Line => {
      const to = starts[piece + 1] ?? line.length;
      const parts = to > from ? styled(line, [from, to], found.tokens, [], (kind) => ({ ...base, ...(change && { color: change }), ...(kind && colors[kind] && { color: colors[kind] }) })) : [];
      const rest = panel ? " ".repeat(Math.max(0, width - 1 - widthOf(line.slice(from, to)))) : "";
      return {
        ...toLine([margin, ...parts, ...(rest ? [{ text: rest, backgroundColor: panel }] : [])]),
        areas: [{ from: margin.text.length, width: widthOf(line.slice(from, to)), ...(piece > 0 && { joins: { indent: 0, space: false } }) }],
      };
    });
  });
}

const between = " │ ";
/** A column that is cut is at least this wide. With less, there is a word or two on each line. */
const leastColumn = 12;

function tableLines({ header, rows, align }: Tokens.Table, width: number): Line[] {
  const heads = header.map(({ tokens }) => inlineRows(tokens, { bold: true }));
  const body = rows.map((row) => row.map(({ tokens }) => inlineRows(tokens)));
  const natural = heads.map((_, column) => Math.max(1, ...[heads, ...body].flatMap((row) => row[column]!.map((parts) => stringWidth(textOf(parts))))));
  const widths = columnWidths(natural, width - between.length * (natural.length - 1));
  if (!widths) return recordLines(heads, body, width);
  const draw = (row: Part[][][]): Line[] => {
    const cells = row.map((cell, column) => cell.flatMap((parts) => wrapParts(parts, widths[column]!)));
    return Array.from({ length: Math.max(1, ...cells.map(({ length }) => length)) }, (_, at) =>
      toLine(
        cells.flatMap((lines, column) => {
          const { text = "", parts = [] } = lines[at] ?? {};
          const free = Math.max(0, widths[column]! - stringWidth(text));
          const left = align[column] === "right" ? free : align[column] === "center" ? Math.floor(free / 2) : 0;
          return [...(column > 0 ? [{ text: between, color: look.frame }] : []), { text: " ".repeat(left) }, ...parts, { text: " ".repeat(free - left) }];
        }),
      ),
    );
  };
  const rule: Line = { text: widths.map((size) => "─".repeat(size)).join("─┼─"), color: look.frame };
  const drawn = body.map(draw);
  // Without a line between them, rows of several lines run into each other.
  const isTall = drawn.some(({ length }) => length > 1);
  return [...draw(heads), rule, ...drawn.flatMap((lines, index) => (isTall && index > 0 ? [rule, ...lines] : lines))];
}

/** Gives narrow columns what they need, and shares the rest among the wide ones. Nothing if that leaves too little to read. */
function columnWidths(natural: number[], space: number): number[] | undefined {
  let left = space;
  let open = natural.map((size, column) => ({ size, column })).sort((a, b) => a.size - b.size);
  const widths = [...natural];
  while (open.length > 0) {
    const share = Math.floor(left / open.length);
    const [{ size, column }] = open as [(typeof open)[number]];
    if (size > share && share < leastColumn) return undefined;
    widths[column] = Math.min(size, share);
    left -= widths[column];
    open = open.slice(1);
  }
  return widths;
}

/** A table that is too wide for the screen, as one block for each of its rows. */
const recordLines = (heads: Part[][][], body: Part[][][][], width: number): Line[] =>
  body.flatMap((row, index) => [
    ...(index > 0 ? [gap] : []),
    ...row.flatMap((cell, column) => {
      const name = textOf(heads[column]!.flat());
      const parts = cell.flatMap((line, at) => (at > 0 ? [{ text: " " }, ...line] : line));
      if (!textOf(parts).trim()) return [];
      if (column === 0) return wrapParts(parts.map((part) => ({ ...part, bold: true })), width);
      return indented(wrapParts([...(name ? [{ text: `${name}: `, ...look.quiet }] : []), ...parts], room(width, 2)), { text: "  " });
    }),
  ]);

const textOf = (parts: Part[]) => parts.map(({ text }) => text).join("");

const characters: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", "#39": "'", nbsp: " " };
const decoded = (text: string) => text.replace(/&(amp|lt|gt|quot|apos|#39|nbsp);/g, (_, name: string) => characters[name]!);

/** The text of a paragraph in its styles, with a row for each line break that the author made. */
function inlineRows(tokens: Token[], style: Style = {}): Part[][] {
  const rows: Part[][] = [[]];
  const add = (text: string, style: Style) => rows.at(-1)!.push({ ...style, text });
  const walk = (tokens: Token[], style: Style) => {
    for (const token of tokens) {
      switch (token.type) {
        case "text":
          if ("tokens" in token && token.tokens) walk(token.tokens, style);
          else add(decoded(token.text), style);
          break;
        case "escape":
          add(token.text, style);
          break;
        case "codespan":
          add(token.text, { ...style, color: look.focus });
          break;
        case "strong":
        case "em":
        case "del": {
          const sign = isPath(token) ? /^([*_~])\1?/.exec(token.raw)![0] : "";
          if (sign) add(sign, style);
          walk(token.tokens!, sign ? style : { ...style, ...{ strong: { bold: true }, em: { italic: true }, del: { strikethrough: true } }[token.type] });
          if (sign) add(sign, style);
          break;
        }
        case "link": {
          walk(token.tokens!, { ...style, underline: true });
          const target = (token.href as string).replace(/^mailto:/, "");
          // The user cannot see where a link goes, so it says so.
          if (!target.startsWith("#") && !(token.text as string).includes(target)) add(` (${target})`, { ...style, ...look.quiet });
          break;
        }
        case "image":
          add(`Image: ${token.text || token.href}`, { ...style, ...look.quiet });
          break;
        case "br":
          rows.push([]);
          break;
        case "checkbox":
          break;
        default:
          if (/^<br\s*\/?>$/i.test(token.raw)) rows.push([]);
          else add(token.raw, style);
      }
    }
  };
  walk(tokens, style);
  return rows;
}

/** Agents write src/*.ts, __init__.py, and ~5 without backticks. Their signs are part of the text. */
const isPath = ({ type, raw, text }: { type: string; raw: string; text?: string }) =>
  /^[./\\]|[/\\]$/.test(text ?? "") || (raw.startsWith("__") && /^\w+$/.test(text ?? "")) || (type === "del" && !raw.startsWith("~~"));
