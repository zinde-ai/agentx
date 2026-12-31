import { createHash } from "node:crypto";
import { mkdir, readdir, rmdir, unlink, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { categoryOf } from "./category.js";
import { labelOf } from "./agents.js";
import { gatesOf } from "./steps.js";
import { isSplit, requestsOf } from "./tasks.js";
import { isFinished, titleOf, requestOn, type Run } from "./types.js";

/** Where the pages about the runs of all projects are. */
export const historyRoot = (home: string) => join(home, "history");

/** The folder with one readable page for each run of a project, sorted into a folder for each category. */
export function historyFolder(home: string, repoRoot: string): string {
  // Two projects can have the same name.
  const mark = createHash("sha256").update(repoRoot).digest("hex").slice(0, 4);
  return join(historyRoot(home), `${basename(repoRoot)}-${mark}`);
}

export const pageFile = (home: string, run: Run) => join(historyFolder(home, run.repoRoot), categoryOf(run), `${run.id}.md`);

/** Puts a run's page into the folder of its category, and takes it out of any other. */
export async function fileRun(home: string, run: Run): Promise<void> {
  const file = pageFile(home, run);
  const save = async () => {
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, pageOf(run));
  };
  // Another run can leave the folder, and remove it, just before this one gets there.
  await save().catch(save);
  await unfileRun(home, run, file);
}

/** Removes a run's page, except the one to keep. */
export async function unfileRun(home: string, { id, repoRoot }: Pick<Run, "id" | "repoRoot">, keep?: string): Promise<void> {
  const root = historyFolder(home, repoRoot);
  for (const category of await readdir(root).catch(() => [])) {
    const file = join(root, category, `${id}.md`);
    if (file === keep) continue;
    // Only an empty folder goes away with it.
    await unlink(file).then(() => rmdir(join(root, category))).catch(() => undefined);
  }
}

const endings: Partial<Record<Run["stage"], string>> = { merged: "Merged", "left-open": "Finished without a merge", cancelled: "Cancelled" };

/** What was asked for, what was done, and what the user decided. */
export function pageOf(run: Run): string {
  const { spec, idea, interview, builds, pullRequest, createdAt } = run;
  const section = (title: string, lines: string[]) => (lines.length > 0 ? [`## ${title}`, "", ...lines, ""] : []);
  const passed = gatesOf(run).filter(({ status }) => status !== "waiting");
  return [
    `# ${titleOf(run)}`,
    "",
    `- Status: ${endings[run.stage] ?? (run.isLater ? "Kept for later, not started" : "Not finished")}`,
    `- Started: ${createdAt.slice(0, 10)}`,
    ...(spec?.size ? [`- Size: ${spec.size}`] : []),
    ...(pullRequest ? [`- ${labelOf(requestOn(pullRequest.forge))}: ${pullRequest.url}`] : []),
    ...(run.handover ? [`- Handed over by: ${run.handover.by}`] : []),
    `- Run: ${run.id}`,
    "",
    ...section("Intent", [idea, ...(spec ? ["", spec.summary] : [])]),
    ...section("Done when", (spec?.criteria ?? []).map(({ id, text }) => `- [${run.criteria.some((result) => result.id === id && result.met) ? "x" : " "}] ${text}`)),
    ...section("Tasks", isSplit(run) ? run.tasks!.map(({ id, title, state, after }) => `- [${state === "done" ? "x" : " "}] ${id}: ${title}${after.length > 0 && state !== "done" ? ` (after ${after.join(", ")})` : ""}`) : []),
    ...section("Jobs", builds.map(({ summary }, index) => `${index + 1}. ${summary.replace(/\s*\n\s*/g, " ")}`)),
    ...section(isFinished(run) ? "Checks" : "Checks so far", passed.map(({ label, status, evidence }) => `- ${label}: ${evidence || status}`)),
    ...section("Your decisions", [...interview.map(({ question, answer }) => `- ${question.replace(/\s*\n\s*/g, " ")} **${answer}**`), ...requestsOf(run).map((text) => `- ${text}`)]),
  ].join("\n");
}
