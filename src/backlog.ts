import { createHash } from "node:crypto";
import { access, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { parse, stringify } from "yaml";
import { z } from "zod";
import { splitSettings } from "./agent-file.js";
import { loadConfig } from "./config.js";
import { author, originUrl, SideBranch } from "./git.js";
import { newRun, type Decision } from "./pipeline.js";
import { groupIdPattern } from "./groups.js";
import { decisionLines, planLines } from "./plans.js";
import { isSplit } from "./tasks.js";
import { cleanTitle } from "./titles.js";
import { isFinished, titleOf, type Group, type Run, type RunTask } from "./types.js";
import type { RunView } from "./workspace.js";

/**
 * Where the open ideas of a project are kept, in its repository: one file for each idea, with its plan and its tasks.
 * It is a branch of its own, so that a task can change its state without a commit in the user's code.
 */
export const backlogBranch = "agentx/backlog";

/** Asked once for each project, before the first idea leaves this computer. The first option is the one that a key pressed by mistake can take. */
export const whereQuestion: Decision = {
  title: "Where should agentx keep your open ideas and plans?",
  body: `They are only on this computer so far. In the repository, agentx pushes each idea to the branch \`${backlogBranch}\` as soon as you have typed it, and its plan once you approve it. **Everybody who can read the repository can read them there**, and your team can pick up ideas.

You can change this later in the settings.`,
  options: [
    { id: "local", label: "Only on this computer. Plans are then left out of your changes too" },
    { id: "repository", label: "In the repository, for everybody who can read it" },
  ],
};

/** Files with other names are not about an idea. The name becomes the id of a run, and with it the name of a folder. */
const fileName = /^(?=.{1,80}\.md$)[\p{L}\p{N}]+([-_][\p{L}\p{N}]+)*\.md$/u;
const readme = "README.md";
const fileOf = (id: string) => `${id}.md`;

/** The longest file, and the most of them, that agentx takes in from other people. */
const longest = 20_000;
const mostFiles = 300;
/** How often somebody else may be faster before this gives up until the next time. */
const mostTries = 5;

const about = `# The backlog

The open ideas of this project, one file for each. [agentx](https://github.com/zinde-ai/agentx) keeps them up to date, and removes an idea once it is merged. Its plan is then in the merged change, in \`.agentx/plans\`.

- You can change or delete an idea that is kept for later, or add one: a new file with a name such as \`gift-cards.md\`, and the idea in it.
- An idea that has started belongs to the person who works on it. They change it in agentx.
`;

/**
 * Who an idea is from when its author has the user's own email. Git does not check the email, so anybody who can push can write it, and such
 * an idea counts as text from other people all the same.
 */
export const sameName = "the shared backlog, under your own name";

/** The most ideas that one idea waits for. Others write in the repository, so this stays small. */
const mostAfter = 10;

const headerSchema = z.object({
  status: z.enum(["later", "started"]).default("later"),
  with: z.string().optional(),
  title: z.string().optional(),
  /** The group of ideas that came from one big intent, and what to call it. */
  group: z.string().optional(),
  groupTitle: z.string().optional(),
  /** The ideas of the group that are merged first. */
  after: z.array(z.string()).optional(),
});

/** An idea as the repository has it. */
interface Entry {
  isLater: boolean;
  /** Who works on it. */
  by: string;
  /** What to do, or the title once it has started. */
  idea: string;
  /** The short title of a long idea that is kept for later. */
  title?: string;
  group?: Group;
  tasks: RunTask[];
}

/** An idea that is kept for later, from somebody who shares the repository. */
export interface SharedIdea {
  id: string;
  idea: string;
  title?: string;
  /** Not there when it is the user themselves. */
  by?: string;
  at: string;
  group?: Group;
}

/** What others have changed. Each function returns whether that could be done now. */
export interface Taking {
  /** Keeps an idea here too, or changes its words. */
  keep(idea: SharedIdea): Promise<boolean>;
  /** Lets go of an idea that somebody else has started or deleted. */
  drop(id: string): Promise<boolean>;
}

/** Writes an idea down for the repository. What only matters on this machine, such as who builds what right now, stays out. */
export function entryOf(run: Run, name: string): string {
  const group = run.group && { group: run.group.id, groupTitle: run.group.title, ...(run.group.after.length > 0 && { after: run.group.after }) };
  if (run.isLater) return `---\n${stringify({ status: "later", ...(run.title && { title: run.title }), ...group })}---\n${run.idea.trim()}\n`;
  // Only an approved plan is worth reading for others. Until then, it can change with every answer.
  const spec = run.tasks && run.spec;
  const tasks = run.tasks ?? [];
  const title = oneLine(titleOf(run));
  return [
    `---\n${stringify({ status: "started", with: name, ...group })}---`,
    `# ${title}`,
    "",
    ...run.idea.trim().split("\n").map((line) => `> ${line}`.trimEnd()),
    "",
    ...(spec ? planLines(run) : []),
    ...(isSplit(run) ? ["## Tasks", "", ...tasks.flatMap(taskLines), ""] : []),
    ...(spec ? decisionLines(run) : []),
  ].join("\n");
}

const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();

const taskLines = ({ id, title, goal, doneWhen, files, after, state }: RunTask) => [
  `- [${state === "done" ? "x" : " "}] **${id}** ${oneLine(title)}${after.length > 0 ? ` (after ${after.join(", ")})` : ""}`,
  ...[goal, doneWhen && `Done when: ${doneWhen}`, files.length > 0 && `Files: ${files.join(", ")}`].flatMap((text) => (text ? [`  - ${oneLine(text)}`] : [])),
];

/** Reads an idea from the repository. Other people write there too, so nothing is certain. Returns nothing when no idea is in it. */
export function readEntry(file: string): Entry | undefined {
  // Nothing in it may steer the terminal.
  const { settings, text } = splitSettings(file.slice(0, longest).replace(/[^\P{Cc}\n\t]/gu, ""));
  let header;
  try {
    header = headerSchema.parse(parse(settings) ?? {});
  } catch {
    return undefined;
  }
  const body = text.trim().replace(/^# +/, "");
  if (!body) return undefined;
  const isLater = header.status === "later";
  const title = isLater ? cleanTitle(header.title ?? "") : undefined;
  const tasks = [...text.matchAll(/^- \[([ x])\] \*\*(T\d+)\*\* (.+?)(?: \(after (T\d+(?:, T\d+)*)\))?$/gm)].map(
    ([, mark, id, title, after]): RunTask => ({ id: id!, title: title!, goal: "", doneWhen: "", criteria: [], files: [], after: after?.split(", ") ?? [], state: mark === "x" ? "done" : "waiting" }),
  );
  const groupTitle = cleanTitle(header.groupTitle ?? "");
  const group: Group | undefined =
    header.group && groupIdPattern.test(header.group) && groupTitle
      ? { id: header.group, title: groupTitle, after: [...new Set(header.after ?? [])].filter((id) => fileName.test(fileOf(id))).slice(0, mostAfter) }
      : undefined;
  return { isLater, by: oneLine(header.with ?? ""), idea: isLater ? body : body.split("\n")[0]!, tasks: isLater ? [] : tasks, ...(title && { title }), ...(group && { group }) };
}

/** Compares the ideas here with the ones in the repository, as both were the last time and are now. */
export function compare(runs: Run[], name: string, now: Map<string, string>, before: Map<string, string>) {
  /** What to save in the repository. Without a text, it is to be removed. */
  const write = new Map<string, string | undefined>();
  /** What only somebody else has changed. */
  const taken = new Map<string, string | undefined>();
  /** What both sides know after this, as long as nothing was taken. */
  const known = new Map([...before].filter(([id]) => now.has(id)));
  const settle = (id: string, text: string | undefined) => (text === undefined ? known.delete(id) : known.set(id, text));
  const ids = new Set(runs.map(({ id }) => id));
  for (const run of runs) {
    const { id } = run;
    const mine = isFinished(run) ? undefined : entryOf(run, name);
    const [there, was] = [now.get(id), before.get(id)];
    const isTheirs = was !== undefined && mine === was && there !== was;
    if (isTheirs && run.isLater) taken.set(id, there);
    // Two people who started the same idea would otherwise replace each other's text for ever.
    else if (!isTheirs || there === undefined) {
      if (mine !== there) write.set(id, mine);
      settle(id, mine);
    }
  }
  for (const [id, there] of now) {
    if (ids.has(id)) continue;
    if (before.get(id) !== there) taken.set(id, there);
    else {
      // It was deleted here, and nobody has touched it since.
      write.set(id, undefined);
      settle(id, undefined);
    }
  }
  return { write, taken, known };
}

interface BacklogOptions {
  repoRoot: string;
  home: string;
  /** Whether the user wants the backlog in the repository. */
  isOn(): Promise<boolean>;
}

/** The backlog of a project, kept where its settings say. */
export const backlogFor = (repoRoot: string, home: string) => new Backlog({ repoRoot, home, isOn: async () => (await loadConfig(repoRoot)).backlog === "repository" });

/** Keeps the backlog of one project the same here and in its repository. */
export class Backlog {
  private readonly branch: SideBranch;
  /** The texts of files that did not change since the last look. */
  private texts = new Map<string, string>();

  constructor(private readonly options: BacklogOptions) {
    this.branch = new SideBranch(options.repoRoot, backlogBranch);
  }

  isOn = () => this.options.isOn();

  /** Set once this is settled, so that it is not looked up again. */
  private isSettled = false;

  /**
   * Whether the user still has to say if their ideas may leave this computer. The settings do not show that, because agentx writes its defaults into them.
   * A project that has the branch already keeps its backlog there, and without origin nothing goes anywhere.
   */
  async isUndecided(): Promise<boolean> {
    if (this.isSettled) return false;
    if (!(await originUrl(this.options.repoRoot))) return false;
    this.isSettled = (await access(this.file("agreed")).then(() => true, () => false)) || (await this.branch.isThere());
    return !this.isSettled;
  }

  /** Remembers that the user wants their ideas in the repository. */
  async agree(): Promise<void> {
    await mkdir(dirname(this.file("agreed")), { recursive: true });
    await writeFile(this.file("agreed"), `${new Date().toISOString()}\n`);
  }

  /** Changes whenever there is something new to save. */
  signature = (runs: Run[]) => JSON.stringify(runs.map((run) => [run.id, isFinished(run) || entryOf(run, "")]));

  /** Saves what has changed here, and takes in what others have changed. Returns the ideas that others work on. */
  async exchange(runs: Run[], taking: Taking): Promise<RunView[]> {
    const { repoRoot } = this.options;
    if (!(await this.branch.isReady())) return [];
    const { name, email } = await author(repoRoot);
    const before = await this.known();
    for (let tries = 0; tries < mostTries; tries++) {
      const tip = await this.branch.tip();
      const now = await this.read(tip);
      // Without the branch, nothing says that somebody has deleted an idea, so all that is here goes there.
      const { write, taken, known } = compare(runs, name, now, tip ? before : new Map());
      if (write.size > 0) {
        const files = new Map([...write].map(([id, text]) => [fileOf(id), text]));
        if (!tip) files.set(readme, about);
        if (!(await this.branch.commit(tip, files, messageFor(write)))) continue;
      }
      const others: RunView[] = [];
      for (const [id, text] of taken) {
        const entry = text === undefined ? undefined : readEntry(text);
        const isHere = runs.some((run) => run.id === id);
        const { by, email: theirs, at } = entry ? await this.branch.lastChange(tip!, fileOf(id)) : { by: "", email: "", at: "" };
        const isDone = entry?.isLater
          ? await taking.keep({ id, idea: entry.idea, at, ...(entry.title && { title: entry.title }), ...(entry.group && { group: entry.group }), by: theirs === email ? sameName : by })
          : !isHere || (await taking.drop(id));
        // What could not be done now is new again the next time.
        if (isDone && entry?.isLater) known.set(id, text!);
        else if (isDone) known.delete(id);
        if (entry && !(entry.isLater ? isDone || isHere : !isDone)) others.push(this.viewOf(id, entry, entry.by || by, at));
      }
      await this.remember(known);
      return others;
    }
    throw new Error("Others are changing the backlog at this moment.");
  }

  /** An idea that is not on this machine, in the shape that the screens know. */
  private viewOf(id: string, { idea, title, tasks, isLater, group }: Entry, by: string, at: string): RunView {
    const { repoRoot, home } = this.options;
    const run: Run = { ...newRun({ id, idea, repoRoot, baseBranch: "", home }), stage: "build", createdAt: at, updatedAt: at, heldBy: by || "somebody else", ...(tasks.length > 0 && { tasks }), ...(isLater && { isLater }), ...(title && { title }), ...(group && { group }) };
    return { run, state: "elsewhere", activity: [] };
  }

  private async read(tip: string | undefined): Promise<Map<string, string>> {
    if (!tip) return new Map();
    const files = (await this.branch.files(tip)).filter(({ name }) => name !== readme && fileName.test(name)).slice(0, mostFiles);
    const texts = new Map(await Promise.all(files.map(async ({ blob }) => [blob, this.texts.get(blob) ?? (await this.branch.read(blob))] as const)));
    this.texts = texts;
    return new Map(files.map(({ name, blob }) => [name.slice(0, -".md".length), texts.get(blob)!]));
  }

  /** What this computer knows about the backlog of the project: what the repository had the last time, which shows who has changed something since, and whether the user has agreed to have it there. */
  private file(kind: "json" | "agreed") {
    const { home, repoRoot } = this.options;
    return join(home, "backlog", `${basename(repoRoot)}-${createHash("sha256").update(repoRoot).digest("hex").slice(0, 8)}.${kind}`);
  }

  private async known(): Promise<Map<string, string>> {
    return new Map(Object.entries(await readFile(this.file("json"), "utf8").then((text) => JSON.parse(text) as Record<string, string>).catch(() => ({}))));
  }

  private async remember(known: Map<string, string>): Promise<void> {
    const file = this.file("json");
    await mkdir(dirname(file), { recursive: true });
    const draft = `${file}.${process.pid}.tmp`;
    await writeFile(draft, JSON.stringify(Object.fromEntries(known), null, 2));
    await rename(draft, file);
  }
}

/** Says in the history of the branch what happened, such as "Update the backlog: gift-cards". */
function messageFor(write: Map<string, string | undefined>): string {
  const [removed, kept] = [[...write].filter(([, text]) => text === undefined), [...write].filter(([, text]) => text !== undefined)];
  const names = (entries: [string, unknown][]) => entries.slice(0, 3).map(([id]) => id).join(", ") + (entries.length > 3 ? ` and ${entries.length - 3} more` : "");
  return [...(kept.length > 0 ? [`Update ${names(kept)}`] : []), ...(removed.length > 0 ? [`Remove ${names(removed)}`] : [])].join("; ");
}
