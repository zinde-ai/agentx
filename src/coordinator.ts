import { readFileSync } from "node:fs";
import { z } from "zod";
import { readAgentFile } from "./agent-file.js";
import { modelFor } from "./models/names.js";
import type { AgentTask, CliName } from "./models/provider.js";
import { ongoingEverywhere, ongoingIn } from "./ongoing.js";
import { mostListed, type Part } from "./groups.js";
import { mostProjects } from "./across.js";
import { labelsOf, type Projects, type ProjectView } from "./projects.js";
import { partsFrom } from "./split.js";
import type { RunStore } from "./store.js";
import { cleanTitle, keepName, titleRules } from "./titles.js";
import { isFinished, titleOf } from "./types.js";
import { statusOf } from "./ui/format.js";
import type { RunView, Workspace } from "./workspace.js";

/** Ways in which a message can become work. */
const ways = ["build", "later", "list", "split", "change", "task", "reply", "open"] as const;
/** The ones that make something new, so they need no run. */
const isNew = (as: Place["as"]) => as === "build" || as === "later" || as === "list" || as === "split";

const mostPlaces = 4;

export const coordinatorSchema = z.object({
  does: z.enum(["answer", "look", "rule", "pass"]),
  answer: z.string().describe("For answer: the answer, in markdown. For pass: what you understood, in one short sentence. Empty for look and rule."),
  project: z.string().nullable().describe("For look and rule: the name of the project. Otherwise null."),
  text: z.string().describe("For pass and rule: what the user wants, in their own words. Otherwise empty."),
  title: z.string().describe("For pass: a short title for it, in at most 7 words. Otherwise empty."),
  items: z
    .array(
      z.object({
        title: z.string().describe("What will be different, starting with a verb, in at most 7 words"),
        idea: z.string().describe("The item in the words of the user, complete, for an agent that sees nothing else"),
        after: z.array(z.number()).describe("The numbers, counted from 1, of the items before this one that the user says have to be merged first. Usually empty."),
      }),
    )
    .describe("For list: the items that the user wrote, one for each, in their order. Otherwise empty."),
  to: z
    .array(
      z.object({
        as: z.enum(ways),
        project: z.string().describe("The project's name, as it is in the list"),
        run: z.string().nullable().describe("The id of the run, or null for build and later"),
        why: z.string().describe("What speaks for this place, in at most 12 plain words"),
        also: z.array(z.string()).describe("For build and later: the names of the other projects that this work also has to change, as they are in the list. Empty when it changes only `project`."),
      }),
    )
    .describe("For pass: where it can go, the best place first. Otherwise empty."),
});
export type Understood = z.infer<typeof coordinatorSchema>;

/** Where a message can go. */
export interface Place {
  as: (typeof ways)[number];
  path: string;
  project: string;
  run?: { id: string; title: string };
  why: string;
  /** For list and split: the ideas that it becomes. For split, once an agent has read the project. */
  parts?: Part[];
  /** For list and split: what the whole intent is called. */
  groupTitle?: string;
  /** For build and later: the other projects that the same work changes. */
  also?: { path: string; project: string }[];
}

/** Work that the user has typed, and where it could go. */
export interface Pass {
  text: string;
  /** What to call it in a list. */
  title?: string;
  to: Place[];
  /** What became of it. Not there while the user has not decided yet. */
  sent?: string;
}

const file = readAgentFile(readFileSync(new URL("../agents/fixed/coordinator.md", import.meta.url), "utf8"));
const settings = z.strictObject({ model: z.string(), effort: z.enum(["low", "medium", "high"]) }).parse(file.settings);

interface Conversation {
  store: RunStore;
  /** Every project it can choose from. */
  projects: ProjectView[];
  /** Set when the user is in one project. The others are then left out. */
  repoRoot?: string;
  turns: { text: string; said: string }[];
  text: string;
}

/** What the coordinator is given. It knows the runs from agentx itself, so it hardly ever has to look for something. */
export async function coordinatorTask(cli: CliName, { store, projects, repoRoot, turns, text }: Conversation) {
  const here = repoRoot === undefined ? undefined : projects.find(({ path }) => path === repoRoot);
  const prompt = [
    here
      ? `The user is in the project ${here.name}. Everything they say is about this project, so always use its name.\n\n${await ongoingIn(store, here.path, here.runs)}`
      : await ongoingEverywhere(store, projects),
    turns.length > 0 && `The conversation so far:\n${turns.map((turn) => `The user: ${turn.text}\nYou: ${turn.said}`).join("\n\n")}`,
    `The user says:\n${text}`,
  ];
  return {
    instructions: `# Your role: coordinator\n\n${file.text}\n\n## The title\n\n${titleRules}`,
    prompt: prompt.filter(Boolean).join("\n\n"),
    output: coordinatorSchema,
    runWith: cli,
    model: modelFor(cli, settings.model),
    effort: settings.effort,
    tools: [],
    cwd: here ? store.historyFolder(here.path) : store.historyRoot,
  } satisfies Partial<AgentTask<Understood>>;
}

/** The project that a name in the coordinator's answer stands for. */
export function projectCalled(name: string | null, projects: ProjectView[]): ProjectView | undefined {
  const labels = labelsOf(projects);
  return projects.length === 1 ? projects[0] : projects.find(({ path }) => name !== null && labels.get(path)!.toLowerCase() === name.trim().toLowerCase());
}

/** Keeps the places that exist. What the coordinator says about them is only a proposal. */
export function placesIn({ text, title: proposed, items, to }: Understood, asked: string, projects: ProjectView[]): Pass {
  const labels = labelsOf(projects);
  const listed = partsFrom({ title: proposed, parts: items }, mostListed);
  const places = to.flatMap(({ as, project: name, run: id, why, also }): Place[] => {
    const project = projectCalled(name, projects);
    if (!project || project.isMissing) return [];
    const place = { path: project.path, project: labels.get(project.path)!, why };
    // What the user wrote is kept as it is. Without items, the whole message is one idea.
    if (as === "list") return [listed ? { ...place, as, parts: listed.parts, groupTitle: listed.title } : { ...place, as: "later" }];
    if (isNew(as)) {
      const others = [...new Set(also.flatMap((other) => projectCalled(other, projects) ?? []))].filter((one) => one.path !== project.path && !one.isMissing);
      return [{ ...place, as, ...(others.length > 0 && { also: others.slice(0, mostProjects - 1).map((one) => ({ path: one.path, project: labels.get(one.path)! })) }) }];
    }
    const item = project.runs.find(({ run }) => run.id === id);
    if (!item || isFinished(item.run)) return [];
    // There are no tasks to add to before the user has approved the plan, but the plan can still change.
    if (as === "task" && !item.run.tasks) as = "change";
    // An idea that has not started takes nothing in, so the user does it.
    if (item.run.isLater) as = "open";
    return [{ ...place, as, run: { id: item.run.id, title: titleOf(item.run) } }];
  });
  const isSame = (a: Place, b: Place) =>
    a.path === b.path && a.run?.id === b.run?.id && (a.as === "later") === (b.as === "later") && (a.also ?? []).map(({ path }) => path).join() === (b.also ?? []).map(({ path }) => path).join();
  const title = keepName(cleanTitle(proposed), text);
  return { text: text.trim() || asked, ...(title && { title }), to: places.filter((place, index) => places.findIndex((other) => isSame(place, other)) === index).slice(0, mostPlaces) };
}

/** What choosing a place does, in the words of the user. */
export function describePlace({ as, project, run, parts, also }: Place, item: RunView | undefined, isInside: boolean): string {
  const where = isInside ? "" : ` in ${project}`;
  if (also && (as === "later" || as === "build")) {
    const names = [project, ...also.map((other) => other.project)];
    const all = `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
    return as === "later" ? `Keep it for later in the backlog of the root, for ${all}` : `Start a run in each of ${all}, one for each part. You approve each of them`;
  }
  if (as === "later") return `Keep it for later in the backlog${where}`;
  if (as === "list") return `Keep ${parts?.length ?? "these"} ideas in the backlog${where}, as a group, and start nothing`;
  if (as === "split") return `Split it into ${parts?.length ?? "several"} ideas for the backlog${where}, as a group`;
  if (as === "build" || !run) return `Start a new run${where}`;
  const status = item ? ` (${statusOf(item)})` : "";
  if (as === "open") return `Open "${run.title}"${where}${status}. This is yours to decide`;
  if (as === "task") return `Add a task to "${run.title}"${where}${status}`;
  return `${as === "reply" ? "Answer" : "Change"} "${run.title}"${where}${status}`;
}

/** The ideas of a split, one on each line, with what each one waits for. For the user to read before they agree. */
export const partsText = (parts: Part[]): string => parts.map(({ title, after }, index) => `${index + 1}. ${title}${after.length > 0 ? ` (after ${after.map((at) => at + 1).join(", ")})` : ""}`).join("\n");

/** The same for work that changes several projects. Returns nothing when it is for one project only. */
export async function passAcross(projects: Pick<Projects, "keepAcross" | "startAcross">, { as, path, project, also }: Place, { text, title }: Pick<Pass, "text" | "title">): Promise<{ id: string; told: string } | undefined> {
  if (!also || (as !== "later" && as !== "build")) return undefined;
  const id = await projects.keepAcross(text, [path, ...also.map((other) => other.path)], title);
  const names = [project, ...also.map((other) => other.project)];
  if (as === "later") return { id, told: `Kept for later in the backlog of the root, for ${names.slice(0, -1).join(", ")} and ${names.at(-1)}.` };
  const runs = await projects.startAcross(id);
  return { id: Object.values(runs)[0]!, told: `Started in ${Object.keys(runs).length} projects: ${names.join(", ")}. Each asks you before it builds anything.` };
}

/** Does what the user has chosen. Returns the run that has it now, and what to tell them. */
export async function passOn(workspace: Workspace, { as, project, run, parts, groupTitle }: Place, { text, title }: Pick<Pass, "text" | "title">): Promise<{ id: string; told: string }> {
  if ((as === "split" || as === "list") && parts) {
    const ids = await workspace.keepGroup(groupTitle ?? title ?? text, parts);
    return { id: ids[0]!, told: `Kept ${ids.length} ideas for later in the backlog of ${project}, as a group. Each one asks you before it builds anything, and a later one starts only after the ones before it are merged.` };
  }
  if (as === "later") return { id: await workspace.keep(text, title), told: `Kept for later in the backlog of ${project}.` };
  if (as === "build" || !run) return { id: await workspace.start(text, title), told: `Started in ${project}. It asks you before it builds anything.` };
  if (as === "task") return { id: run.id, told: await workspace.changeTasks(run.id, { do: "add", text, ...(title && { title }) }) };
  return { id: run.id, told: await workspace.tell(run.id, text, as === "reply") };
}
