import { relative } from "node:path";
import { maxRetries } from "./pipeline.js";
import { labelsOf, type ProjectView } from "./projects.js";
import { compact } from "./size.js";
import { gatesOf } from "./steps.js";
import type { RunStore } from "./store.js";
import { tasksIn } from "./tasks.js";
import { isFinished, titleOf, type Run } from "./types.js";
import { age, consumption, rankOf, statusOf, stepsOf, usageOf, whoLabel } from "./ui/format.js";
import type { RunView } from "./workspace.js";

/** The most runs that are described, and the most finished ones that are named for each project. */
const mostRuns = 20;
const mostFinished = 5;

/** What agentx knows about the unfinished runs of a project at this moment, for the question agent. It costs no agent a search. */
export function ongoingIn(store: RunStore, repoRoot: string, runs: RunView[]): Promise<string> {
  return describe(store, store.historyFolder(repoRoot), runs.map((item) => ({ item })), "The unfinished runs of this project at this moment");
}

/** The same for all projects, with what was done lately in each. That shows what a project is about. */
export async function ongoingEverywhere(store: RunStore, projects: ProjectView[]): Promise<string> {
  const labels = labelsOf(projects);
  const all = projects.flatMap(({ path, runs }) => runs.map((item) => ({ item, project: labels.get(path)! })));
  const lately = ({ runs }: ProjectView) =>
    runs
      .filter(({ run }) => isFinished(run) && !run.archivedAt)
      .toSorted((a, b) => b.run.updatedAt.localeCompare(a.run.updatedAt))
      .slice(0, mostFinished)
      .map((item) => `${nameOf(item.run)} (${statusOf(item)}, ${ago(item.run.updatedAt)})`)
      .join("; ");
  return [
    `The user's projects, the one that they opened last comes first:\n${projects
      .map((project) => `- ${labels.get(project.path)}${project.isMissing ? " (its folder is gone)" : ""}: ${lately(project) || "nothing finished yet"}`)
      .join("\n")}`,
    await describe(store, store.historyRoot, all, "The unfinished runs of all projects at this moment"),
  ].join("\n\n");
}

/** Runs that need the user come first. */
async function describe(store: RunStore, folder: string, all: { item: RunView; project?: string }[], title: string): Promise<string> {
  const open = all.filter(({ item: { run } }) => !isFinished(run) && !run.archivedAt).toSorted((a, b) => rankOf(a.item) - rankOf(b.item));
  if (open.length === 0) return `${title}: none.`;
  const shown = await Promise.all(open.slice(0, mostRuns).map(({ item, project }) => entryOf(store, folder, item, project)));
  const left = open.length - shown.length;
  return `${title}, as agentx keeps track of them. Their pages are in ${folder}.\n${shown.join("\n")}${left > 0 ? `\n- ${left} more, which are not listed here` : ""}`;
}

async function entryOf(store: RunStore, folder: string, item: RunView, project?: string): Promise<string> {
  const { run, state, decision } = item;
  const steps = stepsOf(run);
  const at = steps.findIndex((step) => step.state === "active");
  // Only the terminal that works on a run has its question, so the other ones read what it left on the disk.
  const waitsFor = decision ?? (state === "elsewhere" ? await store.waitingFor(run.id) : undefined);
  const last = item.activity.at(-1) ?? (await store.activity(run.id, 1))[0];
  const tasks = tasksIn(item);
  const failed = gatesOf(run).filter(({ status }) => status === "failed");
  const facts = [
    `Id: ${run.id}`,
    `Status: ${statusOf(item)}${at === -1 || run.isLater ? "" : `, at step ${at + 1} of ${steps.length} (${steps[at]!.label})`}`,
    waitsFor && `Waits for the user to answer: ${line(waitsFor.title)} Choices: ${waitsFor.options.map(({ label }) => line(label)).join(" / ")}`,
    run.handover && `Handed over by: ${run.handover.by}`,
    run.error && `Problem: ${line(run.error, 600)}`,
    failed.length > 0 && `Failed checks: ${failed.map(({ label, evidence }) => `${label}: ${line(evidence)}`).join("; ")}`,
    run.attempt > 1 && `Try ${run.attempt} of ${maxRetries + 1}`,
    tasks.length > 1 && `Tasks: ${tasks.map(({ task, state: at, note }) => `${task.id} ${line(task.title)} (${[at, line(note)].filter(Boolean).join(", ")})`).join("; ")}`,
    `Used: ${consumption(usageOf([run]))}${run.estimate ? `, expected ${compact(run.estimate.tokens)} tokens` : ""}`,
    `Started: ${ago(run.createdAt)}`,
    last && `Last sign of work: ${ago(last.at)}, ${whoLabel(last.who)}: ${line(last.line)}`,
    `Page: ${relative(folder, store.pageFile(run))}`,
  ];
  return [`- ${project ? `${project}: ` : ""}${nameOf(run)}`, ...facts.filter(Boolean).map((fact) => `  ${fact}`)].join("\n");
}

const nameOf = (run: Run) => line(titleOf(run));

/** Agents write some of this, so each text stays on one line of its own and cannot look like another fact. */
function line(text: string, most = 200): string {
  const one = text.replace(/[\p{Cc}\s]+/gu, " ").trim();
  return one.length > most ? `${one.slice(0, most)}...` : one;
}

function ago(date: string): string {
  const time = age(date);
  return time === "now" ? "just now" : `${time} ago`;
}
