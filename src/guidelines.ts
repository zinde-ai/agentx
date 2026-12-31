import { posix } from "node:path";
import { parse } from "yaml";
import { splitSettings, withoutComments } from "./agent-file.js";

// A repository says how to work in it in files for AI tools and for people. Claude reads some of them and Codex others,
// so agentx leaves the loading to neither, and gives every agent the same ones.

/** What a repository says about how to work in it, in one file. */
export interface Guideline {
  file: string;
  text: string;
  /** Patterns of the files that it is about. Not there when it is about all of them. */
  covers?: string[];
}

/** The files of one commit. Links are followed only to other files in it. */
export interface Snapshot {
  files: { path: string; isLink: boolean }[];
  read(path: string): Promise<string>;
}

/** The same as in Claude: a file that is brought in can bring in others, up to here. */
const mostHops = 4;

/** Reads the guidelines, the ones for the whole repository first, and then from the outer folders to the inner ones. */
export async function readGuidelines({ files, read }: Snapshot): Promise<Guideline[]> {
  const isLink = new Map(files.map((file) => [file.path, file.isLink]));
  const found = new Map<string, Guideline>();

  /** Where a file really is, when it is a link. */
  const follow = async (path: string): Promise<string | undefined> => {
    let real = path;
    for (let hop = 0; hop <= mostHops; hop++) {
      if (!isLink.has(real)) return undefined;
      if (!isLink.get(real)) return real;
      real = posix.join(posix.dirname(real), (await read(real)).trim());
    }
    return undefined;
  };

  const add = async (path: string, text: string, covers: string[] | undefined, hop = 0): Promise<void> => {
    const known = found.get(path) ?? [...found.values()].find((one) => one.text === text);
    if (known) {
      // Two places point to the same text, so it counts for both.
      if (known.covers) known.covers = covers && [...new Set([...known.covers, ...covers])];
      return;
    }
    const guideline: Guideline = { file: path, text, ...(covers && { covers }) };
    found.set(path, guideline);
    if (hop === mostHops) return;
    for (const name of importsIn(text)) {
      const real = await follow(posix.join(posix.dirname(path), name));
      if (real) await add(real, withoutComments(await read(real)), covers, hop + 1);
    }
  };

  const sources = sourcesIn(files.map(({ path }) => path));
  const loaded: { path: string; text: string; covers?: string[] }[] = [];
  for (const { path, folder, isRule } of sources) {
    const real = await follow(path);
    if (!real) continue;
    const file = await read(real);
    const { text, paths } = isRule ? readRule(file) : { text: withoutComments(file), paths: [] };
    const within = (pattern: string) => (folder ? `${folder}/${pattern}` : pattern);
    const covers = paths.length > 0 ? paths.map((pattern) => within(fromBase(pattern))) : folder ? [within("**")] : undefined;
    loaded.push({ path: real, text, covers });
  }
  const depth = ({ covers }: { covers?: string[] }) => (covers ? 1 : 0);
  for (const { path, text, covers } of loaded.toSorted((a, b) => depth(a) - depth(b))) await add(path, text, covers);
  // A file that only points to others says nothing itself.
  return [...found.values()].filter(({ text }) => text.replace(/(^|\s)@\S+/g, "").trim() !== "");
}

interface Source {
  path: string;
  /** The folder that it is about, empty for the whole repository. */
  folder: string;
  isRule: boolean;
}

/** The files that Claude and Codex would read, and the one for people. */
function sourcesIn(paths: string[]): Source[] {
  const known = new Set(paths);
  const sources = paths.flatMap((path): (Source & { rank: number })[] => {
    const [, folder = "", name = ""] = /^(?:(.*?)\/)??(CLAUDE\.md|\.claude\/CLAUDE\.md|AGENTS(?:\.override)?\.md|\.claude\/rules\/.+\.md)$/.exec(path) ?? [];
    if (!name) return [];
    // Codex reads only the first of these two.
    if (name === "AGENTS.md" && known.has(posix.join(folder, "AGENTS.override.md"))) return [];
    const isRule = name.startsWith(".claude/rules/");
    return [{ path, folder, isRule, rank: isRule ? 2 : name.startsWith("AGENTS") ? 1 : 0 }];
  });
  const depth = ({ folder }: Source) => (folder ? folder.split("/").length : 0);
  const forPeople = [".github/CONTRIBUTING.md", "CONTRIBUTING.md", "docs/CONTRIBUTING.md"].find((path) => known.has(path));
  return [
    ...sources.toSorted((a, b) => depth(a) - depth(b) || a.rank - b.rank || (a.path < b.path ? -1 : 1)),
    ...(forPeople ? [{ path: forPeople, folder: "", isRule: false }] : []),
  ];
}

/** A rule of Claude can say at its top which files it is about. */
function readRule(file: string): { text: string; paths: string[] } {
  const { settings, text } = splitSettings(file);
  let paths: unknown;
  try {
    paths = (parse(settings) as { paths?: unknown } | null)?.paths;
  } catch {
    // Claude takes it for a rule about everything then.
  }
  // A comma between braces does not end a pattern.
  const list = typeof paths === "string" ? paths.split(/,(?![^{]*\})/) : Array.isArray(paths) ? paths : [];
  return { text: withoutComments(text), paths: list.filter((path) => typeof path === "string").map((path) => path.trim()).filter(Boolean) };
}

/** Claude looks for a pattern without a slash in every folder, and for one that starts with a slash only at the top. */
const fromBase = (pattern: string) => (pattern.startsWith("/") ? pattern.slice(1) : pattern.includes("/") ? pattern : `**/${pattern}`);

/** The files that a text brings in with "@path", as Claude does. In code, it is only text. */
function importsIn(text: string): string[] {
  const prose = text.replace(/^ {0,3}(```|~~~)[\s\S]*?(^ {0,3}\1|$(?![\s\S]))/gm, "").replace(/(`+)[^`][\s\S]*?\1/g, "");
  return [...prose.matchAll(/(?<=^|\s)@((?:\\ |\S)+)/g)].flatMap(([, path]) => {
    const name = path!.replaceAll("\\ ", " ");
    const bare = name.replace(/[.,;:!?)]+$/, "");
    return bare === name ? [name] : [name, bare];
  });
}

export const isCovered = ({ covers }: Guideline, files: string[]) => !covers || covers.map(toRegExp).some((pattern) => files.some((file) => pattern.test(file)));

/** Knows what the patterns of Claude's rules use: *, **, ?, [abc], and {a,b}. */
function toRegExp(glob: string): RegExp {
  let depth = 0;
  const source = glob.replace(/(?:\*\*\/)+|\*+|\?|\[[^\]/]+\]|\\.|[\s\S]/g, (part) => {
    if (part.startsWith("**/")) return "(?:.*/)?";
    if (part.startsWith("**")) return ".*";
    if (part === "*") return "[^/]*";
    if (part === "?") return "[^/]";
    if (part.length > 1 && part.startsWith("[")) return `[${part.slice(1, -1).replace(/^!/, "^").replace(/[\\[]/g, "\\$&")}]`;
    if (part === "{") return (depth++, "(?:");
    if (part === "}" && depth > 0) return (depth--, ")");
    if (part === "," && depth > 0) return "|";
    return part.at(-1)!.replace(/[\\^$.*+?()[\]{}|/]/, "\\$&");
  });
  try {
    return new RegExp(`^${source}$`);
  } catch {
    // Not a pattern, so it matches nothing.
    return /(?!)/;
  }
}
