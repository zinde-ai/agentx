import { extname, isAbsolute, normalize, relative } from "node:path";
import { parseDiff } from "./changes/index.js";
import { isDocument, isTestFile } from "./gates.js";

/** Where a coverage command leaves its report, in the format that most languages have a tool for. */
export const coverageFile = "agentx-coverage.lcov";

/** How often each line that can run was run, by file. */
type Coverage = Map<string, Map<number, number>>;

/** Reads an LCOV report. Paths come out relative to the root, which can be given in several spellings. */
export function readLcov(text: string, roots: string[]): Coverage {
  const files: Coverage = new Map();
  let lines: Map<number, number> | undefined;
  for (const line of text.split(/\r?\n/)) {
    const [, file] = /^SF:(.+)$/.exec(line) ?? [];
    if (file) {
      const root = roots.find((folder) => isAbsolute(file) && !relative(folder, file).startsWith(".."));
      const path = normalize(root ? relative(root, file) : file);
      lines = files.get(path) ?? new Map();
      files.set(path, lines);
    }
    const [, number, hits] = /^DA:(\d+),(\d+)/.exec(line) ?? [];
    // Several test programs can each report the same file.
    if (number) lines?.set(Number(number), Math.max(lines.get(Number(number)) ?? 0, Number(hits)));
  }
  return files;
}

export interface NewLineCoverage {
  covered: number;
  /** The new lines that can run. */
  total: number;
  /** The new lines that no test ran, such as "src/a.ts: lines 3-5, 9". */
  missed: string[];
  /** Changed files in a measured language that the report leaves out. */
  unmeasured: string[];
}

/** How much of what a change added is run by the tests. Older code does not count. */
export function newLineCoverage(diff: string, coverage: Coverage): NewLineCoverage {
  const result: NewLineCoverage = { covered: 0, total: 0, missed: [], unmeasured: [] };
  const measured = new Set([...coverage.keys()].map(extname));
  for (const { path, lines } of parseDiff(diff)) {
    const added = lines.flatMap(({ kind, number }) => (kind === "added" ? [number!] : []));
    if (added.length === 0 || isTestFile(path) || isDocument(path)) continue;
    const hits = coverage.get(path);
    if (!hits) {
      if (measured.has(extname(path))) result.unmeasured.push(path);
      continue;
    }
    const canRun = added.filter((number) => hits.has(number));
    const missed = canRun.filter((number) => hits.get(number) === 0);
    result.total += canRun.length;
    result.covered += canRun.length - missed.length;
    if (missed.length > 0) result.missed.push(`${path}: ${missed.length === 1 ? "line" : "lines"} ${ranges(missed)}`);
  }
  return result;
}

/** Turns 3, 4, 5, 9 into "3-5, 9". */
function ranges(numbers: number[]): string {
  const groups: [number, number][] = [];
  for (const number of numbers) {
    const last = groups.at(-1);
    if (last && last[1] === number - 1) last[1] = number;
    else groups.push([number, number]);
  }
  return groups.map(([from, to]) => (from === to ? from : `${from}-${to}`)).join(", ");
}
