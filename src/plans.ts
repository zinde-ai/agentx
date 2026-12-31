import { mkdir, lstat, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { requestsOf } from "./tasks.js";
import { UserError, type Run } from "./types.js";

/** The plans of finished ideas, in the repository. Each one is merged together with the change that it is about. */
export const plansFolder = ".agentx/plans";
export const isPlanFile = (path: string) => path.startsWith(`${plansFolder}/`);
export const planFile = ({ id }: Pick<Run, "id">) => `${plansFolder}/${id}.md`;

const section = (title: string, lines: string[]) => (lines.length > 0 ? [`## ${title}`, "", ...lines, ""] : []);
const oneLine = (text: string) => text.replace(/\s*\n\s*/g, " ").trim();

/** What an approved plan says, for people. */
export function planLines({ spec, criteria }: Pick<Run, "spec" | "criteria">): string[] {
  if (!spec) return [];
  return [
    spec.summary.trim(),
    "",
    ...section("Done when", spec.criteria.map(({ id, text }) => `- [${criteria.some((result) => result.id === id && result.met) ? "x" : " "}] ${oneLine(text)}`)),
    ...section("Not included", spec.outOfScope.map((text) => `- ${oneLine(text)}`)),
    ...section("Assumed", spec.assumptions.map((text) => `- ${oneLine(text)}`)),
  ];
}

/** What the user has decided on the way. */
export const decisionLines = (run: Run): string[] =>
  section("Decisions", [...run.interview.map(({ question, answer }) => `- ${oneLine(question)} **${oneLine(answer)}**`), ...requestsOf(run).map((text) => `- ${oneLine(text)}`)]);

const planPage = (run: Run) =>
  [`# ${oneLine(run.spec!.title)}`, "", ...run.idea.trim().split("\n").map((line) => `> ${line}`.trimEnd()), "", ...planLines(run), ...decisionLines(run)].join("\n");

/** Makes a folder in a copy of the repository. An agent could have put a link there, and this would then write outside of it. */
export async function plainFolder(root: string, path: string): Promise<string> {
  let folder = root;
  for (const part of path.split("/")) {
    folder = join(folder, part);
    await mkdir(folder).catch(() => undefined);
    if (!(await lstat(folder)).isDirectory()) throw new UserError(`${path} is not a normal folder.`);
  }
  return folder;
}

/** Writes the plan of a run into its copy of the repository. */
export async function writePlan(run: Run): Promise<void> {
  await plainFolder(run.worktree, plansFolder);
  const file = join(run.worktree, planFile(run));
  await rm(file, { force: true });
  await writeFile(file, `${planPage(run).trimEnd()}\n`, { flag: "wx" });
}
