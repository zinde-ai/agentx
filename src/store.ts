import { randomBytes } from "node:crypto";
import { appendFileSync, rmSync, writeFileSync } from "node:fs";
import { access, link, mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tempFolders } from "./config.js";
import { fileRun, historyFolder, historyRoot, pageFile, unfileRun } from "./history.js";
import type { Answer, Decision } from "./pipeline.js";
import type { PlanEdit } from "./plan-edit.js";
import { giveTitle, type Title } from "./titles.js";
import { UserError, type Activity, type Run, type RunSize } from "./types.js";

/** What the user wants different about a plan when they decide about it. */
export interface PlanChoice {
  size?: RunSize | undefined;
  edits?: PlanEdit[] | undefined;
}

/** What the user answered to another AI tool, which passes it on. */
export interface PassedAnswer {
  /** The question as the run asked it, so that a late answer does not end up with the next question. */
  question: string;
  text: string;
  /** What the user calls the tool. */
  by: string;
  /** Set when the user chose one of the options, and not for a question about the plan. The mark stands for what they were shown. */
  choice?: { id: string; mark: string } & PlanChoice;
  /** Set when the user answered in a window of agentx that does not work on the run itself. */
  given?: { answer: Answer; mark: string };
}

/** Keeps each run as a JSON file, saved after every step so that a run survives a restart. */
export class RunStore {
  /** Where the readable pages about the runs of all projects are. */
  readonly historyRoot: string;

  constructor(private readonly home: string) {
    this.historyRoot = historyRoot(home);
  }

  dir(id: string) {
    return join(this.home, "runs", id);
  }

  /** What a run leaves for later ones to save them time, of all projects. */
  get reuseFolder() {
    return join(this.home, "reuse");
  }

  /** Everything that a run changed. */
  diffFile = (id: string) => join(this.dir(id), "changes.diff");

  /** What that file has. Empty when no agent had to look at the changes yet. */
  lastDiff = (id: string): Promise<string> => readFile(this.diffFile(id), "utf8").catch(() => "");

  /** Where the readable page about each run of a project is. */
  historyFolder = (repoRoot: string) => historyFolder(this.home, repoRoot);

  pageFile = (run: Run) => pageFile(this.home, run);

  async save(run: Run): Promise<void> {
    run.updatedAt = new Date().toISOString();
    await this.write(run);
  }

  /** Puts a run out of sight, or back. Nothing happened in the run, so its age stays the same. */
  async archive(id: string, isArchived: boolean): Promise<Run> {
    // Whoever brings it back later does not expect it to start by itself.
    const { archivedAt: _, goesOn: __, ...run } = await this.load(id);
    const changed: Run = isArchived ? { ...run, archivedAt: new Date().toISOString() } : run;
    await this.write(changed);
    return changed;
  }

  /** Puts a title in the place of a long text. This does not change the run's age either. Returns nothing if the text is not there any more. */
  async giveTitle(id: string, text: string, title: Title): Promise<Run | undefined> {
    const run = await this.load(id);
    if (!giveTitle(run, text, title)) return undefined;
    await this.write(run);
    return run;
  }

  /** Leaves a run where it is that would go on by itself. */
  async callOff(id: string): Promise<Run> {
    const unlock = await this.lock(id);
    try {
      const run = await this.load(id);
      delete run.goesOn;
      await this.save(run);
      return run;
    } finally {
      await unlock();
    }
  }

  /** Moves a run to another category. Like archiving, this does not change its age. */
  async move(id: string, category: string): Promise<Run> {
    const run = await this.load(id);
    if (!run.spec) throw new UserError("This run has no plan yet. It gets a folder once the plan is written.");
    run.spec.category = category;
    await this.write(run);
    return run;
  }

  /** Makes the readable page of runs from before agentx kept one. */
  async fileAll(repoRoot: string): Promise<void> {
    for (const run of await this.list(repoRoot)) await fileRun(this.home, run);
  }

  /** Removes everything that is known about a run. */
  async delete(id: string): Promise<void> {
    await unfileRun(this.home, await this.load(id));
    for (const folder of [this.dir(id), ...Object.values(tempFolders(this.dir(id)))]) await rm(folder, { recursive: true, force: true });
  }

  private async write(run: Run): Promise<void> {
    const file = join(this.dir(run.id), "run.json");
    await mkdir(this.dir(run.id), { recursive: true });
    await writeWhole(file, JSON.stringify(run, null, 2));
    await fileRun(this.home, run);
  }

  async load(id: string): Promise<Run> {
    try {
      return JSON.parse(await readFile(join(this.dir(id), "run.json"), "utf8")) as Run;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new UserError(`There is no run called ${id}.`);
      throw error;
    }
  }

  /** The runs of one repository, newest first. */
  async list(repoRoot: string): Promise<Run[]> {
    return (await this.all()).filter((run) => run.repoRoot === repoRoot);
  }

  /** The runs of every repository, newest first. */
  async all(): Promise<Run[]> {
    const ids = await readdir(join(this.home, "runs")).catch(() => [] as string[]);
    const runs = await Promise.all(ids.map((id) => this.load(id).catch(() => undefined)));
    return runs
      .filter((run) => run !== undefined)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  private allowedFile = () => join(this.home, "allowed.json");

  private async allAllowed(): Promise<Record<string, string[]>> {
    const text = await readFile(this.allowedFile(), "utf8").catch(() => "{}");
    try {
      return JSON.parse(text) as Record<string, string[]>;
    } catch {
      return {}; // Without a readable list, the user is asked again.
    }
  }

  /**
   * The commands that the user always allows in a project.
   * Kept here and not in the repository, so that a project cannot bring its own.
   */
  allowed = async (repoRoot: string): Promise<string[]> => (await this.allAllowed())[repoRoot] ?? [];

  async setAllowed(repoRoot: string, command: string, isAllowed: boolean): Promise<void> {
    const all = await this.allAllowed();
    const others = (all[repoRoot] ?? []).filter((one) => one !== command);
    await mkdir(this.home, { recursive: true });
    await writeWhole(this.allowedFile(), JSON.stringify({ ...all, [repoRoot]: isAllowed ? [...others, command] : others }, null, 2));
  }

  /** Adds a line to what is known about a run. The run's folder must exist. */
  addActivity(id: string, activity: Activity): void {
    appendFileSync(join(this.dir(id), "activity.jsonl"), `${JSON.stringify(activity)}\n`);
  }

  /** The newest lines about a run, oldest first. */
  async activity(id: string, count: number): Promise<Activity[]> {
    const text = await readFile(join(this.dir(id), "activity.jsonl"), "utf8").catch(() => "");
    return text
      .split("\n")
      .filter(Boolean)
      .slice(-count)
      .flatMap((line) => {
        try {
          return [JSON.parse(line) as Activity];
        } catch {
          return []; // A crash can leave half a line.
        }
      });
  }

  private waitingFile = (id: string) => join(this.dir(id), "waiting");

  /** Notes what a run asks the user, for other processes to know. Without a question, it waits no longer. */
  setWaiting(id: string, decision?: Decision): void {
    if (decision) writeFileSync(this.waitingFile(id), JSON.stringify(decision));
    else rmSync(this.waitingFile(id), { force: true });
  }

  /** What a run that is open in some terminal asks the user there. */
  waitingFor = (id: string): Promise<Decision | undefined> => readJson<Decision>(this.waitingFile(id));

  private answerFile = (id: string) => join(this.dir(id), "answer.json");

  /** Leaves an answer for the process that works on a run. */
  async leaveAnswer(id: string, answer: PassedAnswer): Promise<void> {
    await writeWhole(this.answerFile(id), JSON.stringify(answer));
  }

  /** Whether nobody has taken the answer yet. */
  hasAnswer = (id: string): Promise<boolean> => access(this.answerFile(id)).then(() => true, () => false);

  /** Reads that answer and removes it. */
  async takeAnswer(id: string): Promise<PassedAnswer | undefined> {
    // Moved away first, so that an answer that arrives at this moment is not removed unread.
    const taken = `${this.answerFile(id)}.taken`;
    if (!(await rename(this.answerFile(id), taken).then(() => true, () => false))) return undefined;
    const answer = await readJson<PassedAnswer>(taken);
    await rm(taken, { force: true });
    return answer;
  }

  /** Whether a process, this one or another, is working on a run. */
  isOpen = (id: string): Promise<boolean> => isHeld(join(this.dir(id), "lock"));

  /** Stops two processes from working on the same run. Returns the function that lets go of it. */
  async lock(id: string): Promise<() => Promise<void>> {
    const file = join(this.dir(id), "lock");
    const mine = `${file}.${randomBytes(4).toString("hex")}`;
    await mkdir(this.dir(id), { recursive: true });
    await writeFile(mine, String(process.pid));
    // Every open terminal wants a run that was handed over, at almost the same moment. A link appears at once and with its text.
    const claim = (name: string) => link(mine, name).then(() => true, (error: NodeJS.ErrnoException) => {
      if (error.code === "EEXIST") return false;
      throw error;
    });
    try {
      let isMine = await claim(file);
      if (!isMine && !(await isHeld(file))) {
        // A crash has left it behind. Only one at a time may clean up, or it could remove what another one has just claimed.
        const cleaning = `${file}.cleaning`;
        // It is there for a moment only, unless a crash has left that behind too.
        const since = await stat(cleaning).then(({ mtimeMs }) => mtimeMs, () => Date.now());
        if (Date.now() - since > 60_000) await rm(cleaning, { force: true });
        if (await claim(cleaning)) {
          if (!(await isHeld(file))) await rm(file, { force: true });
          isMine = await claim(file);
          await rm(cleaning, { force: true });
        }
      }
      if (!isMine) throw new UserError(`Run ${id} is already open in another terminal.`);
    } finally {
      await rm(mine, { force: true });
    }
    return () => rm(file, { force: true });
  }
}

/** Writes then renames, so that nobody ever sees half a file. */
async function writeWhole(file: string, text: string): Promise<void> {
  await writeFile(`${file}.tmp`, text);
  await rename(`${file}.tmp`, file);
}

const readJson = <T>(file: string): Promise<T | undefined> =>
  readFile(file, "utf8").then((text) => JSON.parse(text) as T).catch(() => undefined);

/** Whether the process that a lock names still runs. */
async function isHeld(file: string): Promise<boolean> {
  const holder = Number(await readFile(file, "utf8").catch(() => ""));
  return holder > 0 && isAlive(holder);
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}
