import { categoryOf, fold } from "./category.js";
import type { Note } from "./memory.js";
import { reviewReports } from "./steps.js";
import { taskText } from "./tasks.js";
import { titleOf, type Run } from "./types.js";

export interface Found<T> {
  item: T;
  /** The line in which the words were found, when that is not the title. */
  line?: string;
}

/** Everything in a run that the user could remember it by. The title comes first. */
function linesOf(run: Run): string[] {
  const { spec } = run;
  return [
    titleOf(run),
    run.idea,
    run.handover?.spec ?? "",
    categoryOf(run),
    ...(spec ? [spec.summary, ...spec.criteria.map(({ text }) => text), ...spec.outOfScope, ...spec.assumptions] : []),
    ...run.interview.flatMap(({ question, answer }) => [question, answer]),
    ...run.requests,
    ...(run.tasks ?? spec?.tasks ?? []).map(taskText),
    ...run.builds.flatMap(({ summary, assumptions }) => [summary, ...assumptions]),
    ...reviewReports(run).flatMap(({ summary, findings }) => [summary, ...findings.map(({ problem }) => problem)]),
    ...(run.learnings ?? []).map(({ text }) => text),
    run.id,
    run.pullRequest?.url ?? "",
  ].flatMap((text) => text.split("\n"));
}

/** Finds the items that have all the words somewhere, the ones with the words in their title first. */
function search<T>(items: T[], query: string, lines: (item: T) => string[]): Found<T>[] {
  const words = fold(query).split(/\s+/).filter(Boolean);
  if (words.length === 0) return items.map((item) => ({ item }));
  const found = items.flatMap((item) => {
    const texts = lines(item);
    const folded = texts.map(fold);
    if (!words.every((word) => folded.some((text) => text.includes(word)))) return [];
    const hits = folded.map((text) => words.filter((word) => text.includes(word)).length);
    const isInTitle = hits[0] === words.length;
    return [{ item, line: isInTitle ? undefined : texts[hits.indexOf(Math.max(...hits))]!.trim() }];
  });
  return found.toSorted((a, b) => Number(a.line !== undefined) - Number(b.line !== undefined));
}

export const searchRuns = (runs: Run[], query: string) => search(runs, query, linesOf);

export const searchNotes = (notes: Note[], query: string) =>
  search(notes, query, ({ title, category, kind, text, files }) => [title, category, kind, ...text.split("\n"), ...files]);
