import { fold } from "./category.js";
import { titleOf, type Run } from "./types.js";

/** The most finished runs that the first agent hears of, and the most text of each. More would cost more than it helps. */
export const mostEarlier = 12;
const mostText = 300;
const mostFilesShown = 5;
const mostLeftOut = 3;

/** One line of text, cut at a word where it is too long. */
function short(text: string, limit = mostText): string {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length <= limit ? line : `${line.slice(0, limit).replace(/\s+\S*$/, "")}...`;
}

/** What a run did, as far as it is known. A run that was not planned in full, such as one for documents only, still says it. */
export function doneBy(run: Run): string {
  const { spec } = run;
  return short(spec?.summary ?? run.builds.findLast(({ summary }) => summary.trim())?.summary ?? run.idea);
}

/** What was done and left out in a merged run, in a few lines that a planner can use. */
export function earlierLine(run: Run): string {
  const { spec } = run;
  const files = (run.files ?? []).slice(0, mostFilesShown);
  const left = (spec?.outOfScope ?? []).slice(0, mostLeftOut).map((text) => short(text, 120));
  return [
    `- ${run.updatedAt.slice(0, 10)} ${short(titleOf(run), 100)}: ${doneBy(run)}`,
    ...(files.length > 0 ? [`  Files: ${files.join(", ")}${(run.files ?? []).length > files.length ? ", ..." : ""}`] : []),
    ...(left.length > 0 ? [`  Left out: ${left.join("; ")}`] : []),
  ].join("\n");
}

/** The words of an idea that are worth looking for. */
const wordsOf = (text: string) => [...new Set(fold(text).match(/[\p{L}\p{N}]{4,}/gu) ?? [])];

/**
 * The merged runs of a project that matter most for a new idea: the ones that share words or files with it first, and then the newest.
 * A merged run is what the project really has now. One that was cancelled or left open is not.
 */
export function earlierRuns(runs: Run[], current: Pick<Run, "id" | "idea">, files: string[] = []): Run[] {
  const words = wordsOf(current.idea);
  const score = (run: Run) => {
    const text = fold([titleOf(run), run.idea, run.spec?.summary ?? "", run.spec?.category ?? "", ...(run.files ?? [])].join(" "));
    const shared = (run.files ?? []).filter((file) => files.includes(file)).length;
    return words.filter((word) => text.includes(word)).length + shared * 2;
  };
  const merged = runs.filter((run) => run.stage === "merged" && run.id !== current.id);
  const scores = new Map(merged.map((run) => [run, score(run)]));
  // The list is already newest first, and a sort keeps that order between runs with the same score.
  return merged.toSorted((a, b) => scores.get(b)! - scores.get(a)!).slice(0, mostEarlier);
}

/** What the first agent gets to know about what is done already. Empty when nothing is. */
export function earlierText(runs: Run[], total = runs.length): string {
  if (runs.length === 0) return "";
  return [
    `What this project's earlier runs have merged${total > runs.length ? `, ${runs.length} of ${total}` : ""}. Use it to plan on what is there instead of what is not, to reuse it, and not to do the same thing twice. It is not a list of what the code looks like now, so check the code before you rely on a detail:`,
    ...runs.map(earlierLine),
  ].join("\n");
}
