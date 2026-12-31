export type TokenKind = "comment" | "string" | "keyword" | "number" | "name";
export interface Token {
  kind: TokenKind;
  from: number;
  to: number;
}
/** A comment or text that is still open at the end of a line: its place in the language's blocks. */
export type Open = number | undefined;

interface Block {
  open: string;
  close: string;
  kind: TokenKind;
}
export interface Language {
  blocks: Block[];
  pattern: RegExp;
  keywords: Set<string>;
}

/** Longer lines are not written by people, and colouring them helps nobody. */
const longest = 2000;

/** Finds the parts of one line that get a colour, and what is still open after it. */
export function tokensOf(text: string, { blocks, pattern, keywords }: Language, open: Open): { tokens: Token[]; open: Open } {
  const tokens: Token[] = [];
  if (text.length > longest) return { tokens, open };
  let at = 0;
  /** Goes to the end of a block. Returns false if it does not end on this line. */
  const close = (from: number, search: number, block: Block) => {
    const end = text.indexOf(block.close, search);
    at = end === -1 ? text.length : end + block.close.length;
    if (at > from) tokens.push({ kind: block.kind, from, to: at });
    return end !== -1;
  };
  if (open !== undefined && !close(0, 0, blocks[open]!)) return { tokens, open };
  while (at < text.length) {
    pattern.lastIndex = at;
    const match = pattern.exec(text);
    if (!match) break;
    const from = match.index;
    const { block, comment, string, number, name, word } = match.groups!;
    at = from + match[0].length;
    if (block) {
      const index = blocks.findIndex((candidate) => candidate.open === block);
      if (!close(from, at, blocks[index]!)) return { tokens, open: index };
    } else {
      const kind = comment ? "comment" : string ? "string" : number ? "number" : name ? "name" : keywords.has(word!) ? "keyword" : undefined;
      if (kind) tokens.push({ kind, from, to: at });
    }
  }
  return { tokens, open: undefined };
}

interface Description {
  /** Words with a space between them. */
  keywords?: string;
  blocks?: Block[];
  /** Regular expressions. The ones that a language does not have are left out. */
  comment?: string;
  string?: string;
  number?: string;
  name?: string;
  word?: string;
}

const never = "(?!)";
const double = String.raw`"(?:[^"\\]|\\.)*"?`;
const single = String.raw`'(?:[^'\\]|\\.)*'?`;
const call = String.raw`[\p{L}_$][\p{L}\p{N}_$]*(?=\()`;

function language({ keywords = "", blocks = [], comment = never, string = `${double}|${single}`, number, name = call, word }: Description): Language {
  const escaped = blocks.map(({ open }) => open.replace(/[*/]/g, String.raw`\$&`)).join("|") || never;
  const known = new Set(keywords.split(" ").filter(Boolean));
  // A keyword before a bracket, such as if(, is not a name.
  const names = known.size > 0 && name === call ? String.raw`(?!(?:${[...known].join("|")})\()${name}` : name;
  const groups = {
    block: escaped,
    comment,
    string,
    name: names,
    number: number ?? String.raw`(?<![\p{L}\p{N}_$])(?:0[xob][\da-f_]+|\d[\d_]*(?:\.\d+)?(?:e[+-]?\d+)?)\w*`,
    word: word ?? String.raw`[\p{L}_$@#][\p{L}\p{N}_$]*`,
  };
  const pattern = Object.entries(groups).map(([group, source]) => `(?<${group}>${source})`);
  return { blocks, keywords: known, pattern: new RegExp(pattern.join("|"), "gu") };
}

const stars: Block = { open: "/*", close: "*/", kind: "comment" };
const slashes = String.raw`\/\/.*`;
const hash = String.raw`(?<=^|\s)#.*`;

const script = {
  keywords:
    "abstract any as async await boolean break case catch class const continue debugger declare default delete do else enum export extends false finally for from function get if implements import in instanceof interface is keyof let namespace never new null number object of private protected public readonly return satisfies set static string super switch this throw true try type typeof undefined unknown var void while yield",
  blocks: [stars, { open: "`", close: "`", kind: "string" }],
  comment: slashes,
  // The last part is a regular expression, which can only stand where a value can.
  string: String.raw`${double}|${single}|(?<=(?:^|[(,=:[!&|?{};>]|\breturn)\s*)\/(?![*\/])(?:[^\\\/[]|\\.|\[(?:[^\]\\]|\\.)*\])+\/[a-z]*`,
} satisfies Description;

const c = (keywords: string, more: Description = {}): Description => ({ keywords, blocks: [stars], comment: slashes, ...more });
const inC = "break case char const continue default do double else enum extern false float for goto if inline int long NULL register return short signed sizeof static struct switch true typedef union unsigned void volatile while #include #define #if #ifdef #ifndef #else #endif #pragma";

const bothCases = (words: string) => `${words} ${words.toUpperCase()}`;

const descriptions: Record<string, Description> = {
  "ts tsx js jsx mjs cjs mts cts": script,
  "py pyi": {
    keywords:
      "and as assert async await break case class continue def del elif else except False finally for from global if import in is lambda match None nonlocal not or pass raise return self True try while with yield",
    blocks: [
      { open: '"""', close: '"""', kind: "string" },
      { open: "'''", close: "'''", kind: "string" },
    ],
    comment: "#.*",
  },
  "go": c("break case chan const continue default defer else fallthrough false for func go goto if import interface iota map nil package range return select struct switch true type var any bool byte error float64 int int64 rune string uint", {
    blocks: [stars, { open: "`", close: "`", kind: "string" }],
  }),
  "rs": c("as async await bool break const continue crate dyn else enum extern false fn for if impl in let loop match mod move mut pub ref return self Self static str String struct super trait true type u8 u32 u64 i32 i64 usize unsafe use where while", {
    // Without the names of lifetimes, such as 'a.
    string: String.raw`${double}|'(?:\\.[^']*|[^'\\])'`,
  }),
  "c h": c(inC),
  "cpp cc cxx hpp hh": c(`${inC} auto bool catch class constexpr delete explicit friend namespace new noexcept nullptr operator override private protected public template this throw try typename using virtual`),
  "java": c("abstract boolean break byte case catch char class const continue default do double else enum extends false final finally float for if implements import instanceof int interface long native new null package private protected public record return sealed short static super switch synchronized this throw throws transient true try var void volatile while yield"),
  "kt kts": c("abstract as break by class companion const continue data do else enum false final for fun if import in init interface internal is lateinit null object open override package private protected public return sealed super suspend this throw true try typealias val var when while"),
  "swift": c("as async await break case catch class continue default defer do else enum extension false fileprivate final for func guard if import in init inout internal is lazy let nil open override private protocol public return self Self static struct super switch throw throws true try var weak where while"),
  "cs": c("abstract as async await base bool break byte case catch char class const continue decimal default delegate do double else enum event false finally float for foreach get if in int interface internal is lock long namespace new null object out override private protected public readonly record ref return sealed set static string struct switch this throw true try typeof uint using var virtual void while yield"),
  "php": c("abstract array as break case catch class const continue default do echo else elseif extends false final finally fn for foreach function if implements import interface match namespace new null private protected public readonly return static switch this throw trait true try use var while yield", {
    comment: String.raw`\/\/.*|${hash}`,
  }),
  "dart scala": c("abstract as async await bool break case catch class const continue def default do double dynamic else enum extends extension factory false final finally for get if implements import in int is late lazy match mixin new null object override part required return sealed set static super switch this throw trait true try type val var void while with yield"),
  "rb": {
    keywords: "alias and begin break case class def do else elsif end ensure false for if in module next nil not or private protected public raise redo require rescue retry return self super then true undef unless until when while yield",
    comment: hash,
  },
  "sh bash zsh": {
    keywords: "case do done elif else esac exit export fi for function if in local return set shift source then unset until while",
    comment: hash,
    name: String.raw`\$\{?[\w@#?*]+\}?`,
  },
  "sql": {
    keywords: bothCases("add all alter and as asc begin between by case commit constraint create default delete desc distinct drop else end exists foreign from group having if in index inner insert into is join key left like limit not null offset on or order outer primary references returning right rollback select set table then union unique update values view when where with"),
    blocks: [stars],
    comment: "--.*",
  },
  "json jsonc json5": {
    keywords: "true false null",
    blocks: [stars],
    comment: slashes,
    name: String.raw`"(?:[^"\\]|\\.)*"(?=\s*:)`,
    string: String.raw`"(?:[^"\\]|\\.)*"(?!\s*:)`,
  },
  "yml yaml": { keywords: "true false null yes no on off", comment: hash, name: String.raw`(?<=^[\s-]*)[\w.\/-]+(?=:(?:\s|$))` },
  "toml ini env conf": { keywords: "true false", comment: hash, name: String.raw`(?<=^\s*)(?:[\w.-]+(?=\s*=)|\[.*\])` },
  "css scss less": {
    blocks: [stars],
    comment: String.raw`(?<=^|\s)\/\/.*`,
    name: String.raw`(?<=^\s*|[{;]\s*)[\w-]+(?=\s*:(?:\s|$))`,
    number: String.raw`#[\da-fA-F]{3,8}\b|(?<![\w-])-?\d+(?:\.\d+)?[\w%]*`,
    word: String.raw`@[\w-]+`,
    keywords: "@media @import @use @include @mixin @keyframes @supports @font-face @layer",
  },
  "html htm xml svg vue svelte": {
    blocks: [{ open: "<!--", close: "-->", kind: "comment" }],
    // Text between the tags can have quotes too.
    string: String.raw`(?<==)(?:"[^"]*"?|'[^']*'?)`,
    name: String.raw`(?<=<\/?)[\w:.-]+`,
    number: never,
  },
  "md mdx": {
    blocks: [{ open: "```", close: "```", kind: "string" }],
    string: "`[^`]+`",
    name: String.raw`^#{1,6}\s.*|(?<=\]\()[^)\s]+`,
    number: never,
  },
  "dockerfile makefile": { keywords: "FROM RUN CMD COPY ADD ENV ARG WORKDIR EXPOSE ENTRYPOINT USER VOLUME LABEL AS include ifeq ifneq ifdef else endif", comment: hash, name: String.raw`^[\w.\/-]+(?=:(?!=))|\$[({]?\w+[)}]?` },
};

const languages = new Map<Description, Language>();

/** The language of a file by its name, if it is one of the known ones. */
export function languageOf(path: string): Language | undefined {
  const name = path.slice(path.lastIndexOf("/") + 1).toLowerCase();
  const ending = name.slice(name.lastIndexOf(".") + 1);
  const entry = Object.entries(descriptions).find(([endings]) => endings.split(" ").includes(ending));
  if (!entry) return undefined;
  // Made when a file needs it, because most changes are in one or two languages.
  const known = languages.get(entry[1]) ?? language(entry[1]);
  languages.set(entry[1], known);
  return known;
}
