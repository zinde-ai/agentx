import { categoryOf } from "./category.js";
import { memoryFolder, noteFile, readNotes } from "./memory.js";
import { searchNotes, searchRuns } from "./search.js";
import type { RunStore } from "./store.js";
import { titleOf, type Run } from "./types.js";

export interface Recall {
  /** Folders to let an agent read. The notes are in the repository, and the runs' pages are not. */
  folders: string[];
  /** What is in them, for the agent's prompt. Empty when there is nothing yet. */
  index: string;
}

/** The most runs, and the most notes, that an index names. */
const most = 40;

/** Everything that is known about a project's past, for an agent that has to answer something about it. */
export async function recall(store: RunStore, repoRoot: string, question = ""): Promise<Recall> {
  const [runs, notes] = await Promise.all([store.list(repoRoot), readNotes(repoRoot)]);
  const folder = store.historyFolder(repoRoot);
  // A question rarely has the exact words of its answer, so each word may match by itself.
  const words = question.match(/[\p{L}\p{N}]{4,}/gu) ?? [];
  const best = <T>(items: T[], find: (word: string) => T[]) => {
    const hits = new Map<T, number>();
    for (const item of words.flatMap(find)) hits.set(item, (hits.get(item) ?? 0) + 1);
    return items.toSorted((a, b) => (hits.get(b) ?? 0) - (hits.get(a) ?? 0)).slice(0, most);
  };
  const bestNotes = best(notes, (word) => searchNotes(notes, word).map(({ item }) => item));
  const bestRuns = best(runs, (word) => searchRuns(runs, word).map(({ item }) => item));
  const list = (title: string, lines: string[], total: number) =>
    lines.length > 0 ? [`${title}${total > lines.length ? ` (${lines.length} of ${total}, search the folder for the others)` : ""}:\n${lines.join("\n")}`] : [];
  return {
    folders: runs.length > 0 ? [folder] : [],
    index: [
      ...list(`Decisions and lessons, in ${memoryFolder}`, bestNotes.map(({ name, title, kind }) => `- ${noteFile(name)}: ${title} (${kind})`), notes.length),
      ...list(`Earlier runs, in ${folder}`, bestRuns.map(lineOf), runs.length),
    ].join("\n\n"),
  };
}

const lineOf = (run: Run) => `- ${categoryOf(run)}/${run.id}.md: ${titleOf(run)} (${run.stage}, ${run.createdAt.slice(0, 10)})`;
