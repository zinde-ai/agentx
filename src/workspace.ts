import { randomBytes } from "node:crypto";
import type { Backlog, SharedIdea } from "./backlog.js";
import { isInTheWay, type Check } from "./checks.js";
import { slug } from "./category.js";
import { markOf, passedOn } from "./decisions.js";
import type { Following } from "./requests.js";
import { groupOf, isBlocked, type Part } from "./groups.js";
import { branchDiff, removeWork, unsavedWork, type UnsavedWork, type WorktreePlace } from "./git.js";
import { newRun, ownAnswer, type Answer, type Decision, type Host, type Pipeline, withdrawnAnswer } from "./pipeline.js";
import type { CliName } from "./models/provider.js";
import { mostTries } from "./limits.js";
import { actions, Orders, type Action, type Order } from "./orders.js";
import type { RunStore } from "./store.js";
import { placesOf, removePlace } from "./places.js";
import { changeTasks, type TaskChange } from "./tasks.js";
import { untitledIn, type Title, type TitleWriter } from "./titles.js";
import { isFinished, titleOf, UserError, type Across, type Activity, type Run } from "./types.js";

export interface RunView {
  run: Run;
  /** "idle" is paused or finished. "elsewhere" is a run that another window or the background process works on. */
  state: "starting" | "working" | "pausing" | "idle" | "elsewhere";
  /** Oldest first. */
  activity: Activity[];
  /** Set while the run waits for the user. */
  decision?: Decision;
}

/** A run as it is on the disk, seen from a process that does not work on it. */
export async function savedView(store: RunStore, run: Run): Promise<RunView> {
  const isElsewhere = !isFinished(run) && (await store.isOpen(run.id));
  const decision = isElsewhere ? await store.waitingFor(run.id) : undefined;
  return { run, state: isElsewhere ? "elsewhere" : "idle", activity: [], ...(decision && { decision }) };
}

/** How the runs are left when agentx closes: they stay where they are, or they go on in the next agentx that looks at them. */
export type Leaving = "pause" | "go on";

/** Whether a run goes on without the user, now or later. */
export const isGoingOn = ({ run }: Pick<RunView, "run">) => run.goesOn !== undefined && !run.archivedAt && !isFinished(run);

/** How many of the ideas that agentx starts by itself can be open. The user has to see to those before there are more. */
export const mostAutoStarted = 3;

/**
 * The idea that agentx would start by itself now, the oldest one first. There is none while a run is at work or goes on
 * later, so that it never takes more of the user's plan than one run at a time.
 */
export function nextIdea(runs: RunView[], others: RunView[] = []): Run | undefined {
  const open = runs.filter(({ run, state }) => !run.archivedAt && !isFinished(run) && !run.heldBy && !(run.isLater && state === "idle"));
  if (open.some((item) => (item.state !== "idle" && !item.decision) || isGoingOn(item) || item.run.isQueued)) return undefined;
  if (open.filter(({ run }) => run.isAutoStarted).length >= mostAutoStarted) return undefined;
  return runs
    .filter(({ run, state }) => run.isLater && !run.archivedAt && !run.heldBy && state === "idle")
    // An idea that somebody else has put into the repository is not for this user's plan to pay.
    .filter(({ run }) => !run.handover || run.handover.isTool)
    // The part of a bigger intent that others build on has to be merged first. What somebody else works on counts too.
    .filter(({ run }) => !isBlocked(run, [...runs, ...others].map((item) => item.run)))
    .map(({ run }) => run)
    .toSorted((a, b) => a.createdAt.localeCompare(b.createdAt))[0];
}

export interface WorkspaceView {
  /** Newest first. */
  runs: RunView[];
  /** Not there until the first checks are done. */
  checks?: Check[];
  /** The backlog in the repository. Not there when it is only on this machine. */
  shared?: SharedView;
  /** Why agentx could not start an idea by itself. */
  startProblem?: string;
}

export interface SharedView {
  /** The ideas that somebody works on elsewhere. */
  others: RunView[];
  /** Why the newest changes are not in the repository yet. */
  problem?: string;
  /** Set while the ideas are only on this machine, because the user has not said yet whether they may go to the repository. */
  isUndecided?: true;
}

export interface WorkspaceOptions {
  repoRoot: string;
  home: string;
  store: RunStore;
  /** Keeps the open ideas in the repository. Without it, they are only on this machine. */
  backlog?: Backlog;
  baseBranch(): Promise<string>;
  /** Makes sure that there is a commit to start from. */
  prepare(): Promise<void>;
  check(): Promise<Check[]>;
  /** Finds out which AI tools can be used. */
  tools(): Promise<CliName[]>;
  /** Puts together what a run needs to work. */
  connect(run: Run, host: Host, signal: AbortSignal): Promise<Pipeline>;
  /** Has an AI write short titles for what the user typed. Without it, lists show the text itself. */
  titles?: TitleWriter;
  /** Looks at the pull request of a run that ended with "Leave open", and says what is new there. Without it, such a run is not followed. */
  follow?(run: Run): Promise<Following | undefined>;
  /** How long to wait before a pull request that was left open is looked at again, in milliseconds. */
  followEvery?: number;
}

interface ActiveRun {
  abort: AbortController;
  pipeline?: Pipeline;
  /** Set when agentx closes and the run is to go on without this window. */
  goesOn?: true;
  answer?(answer: Answer): void;
  done: Promise<void>;
}

/** How many lines of activity stay on screen. The file keeps all of them. */
const keep = 500;

/** How long the user waits for another agentx to do something with its run. */
const orderPatience = 8000;
/** How long a decision stays away after it was answered here. The agentx that works on the run needs a moment to take the answer. */
const answerPatience = 10_000;
/** How long to wait after a run could not go on, or an idea could not be started. */
const againIn = 5 * 60_000;

/** How often agentx looks at a pull request that was left open. */
const followEvery = 5 * 60_000;
/** How long after the last change of a run its pull request is looked at. Then it is somebody else's matter. */
const followFor = 30 * 24 * 60 * 60_000;

/** How often to look for what others have changed in the backlog. */
const lookEvery = 60_000;
/** The longest that the user waits for the repository when they start an idea or leave. */
const patience = 5_000;
/** How many texts get a title in one go. */
const mostTitles = 20;

/** All runs of one repository. Works on several at once and tells the screens what changes. */
export class Workspace {
  private readonly runs = new Map<string, RunView>();
  private readonly active = new Map<string, ActiveRun>();
  private readonly listeners = new Set<() => void>();
  private view: WorkspaceView = { runs: [] };
  private closed = false;
  private sharing: Promise<void> = Promise.resolve();
  private isSharing = false;
  /** What was in the backlog when it was last compared with the repository, and when that was. */
  private lastShared = { signature: "", at: 0 };
  /** The titles written since agentx was opened, by their text. One that could not be written is not tried again. */
  private readonly titles = new Map<string, Title | undefined>();
  private naming: Promise<void> | undefined;
  private readonly namingStop = new AbortController();
  /** What the user has answered here in runs that others work on, by run. */
  private readonly answered = new Map<string, { mark: string; at: number }>();
  /** Before this, no idea is started by itself. */
  private nextStart = 0;
  private isStarting = false;
  /** When each pull request that was left open was looked at last. */
  private readonly lookedAt = new Map<string, number>();
  private isFollowing = false;
  private readonly orders: Orders;

  constructor(private readonly options: WorkspaceOptions) {
    this.orders = new Orders(options.home);
  }

  // Shaped for React's useSyncExternalStore.
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  current = () => this.view;

  private emit(change: Partial<WorkspaceView> = {}) {
    const runs = [...this.runs.values()].sort((a, b) => b.run.createdAt.localeCompare(a.run.createdAt));
    this.view = { ...this.view, ...change, runs };
    for (const listener of this.listeners) listener();
  }

  private patch(id: string, change: Partial<RunView>) {
    this.runs.set(id, { ...this.runs.get(id)!, ...change });
    this.emit();
  }

  /** The commands that the user always allows here. */
  allowed = () => this.options.store.allowed(this.options.repoRoot);
  disallow = (command: string) => this.options.store.setAllowed(this.options.repoRoot, command, false);

  /**
   * Reads the runs that this process is not working on. Another terminal may have changed them.
   * @param read Finds this repository's runs. Several workspaces can share one look at the disk this way.
   */
  async refresh(read = () => this.options.store.list(this.options.repoRoot)): Promise<void> {
    const { store } = this.options;
    const before = new Map(this.runs);
    const ours = new Set(this.active.keys());
    const found = await read();
    for (const [id, known] of before) {
      // Another terminal deleted it.
      if (!found.some((run) => run.id === id) && !ours.has(id) && !this.active.has(id) && this.runs.get(id) === known) this.runs.delete(id);
    }
    for (const run of found) {
      if (ours.has(run.id)) continue;
      const state = (await store.isOpen(run.id)) ? "elsewhere" : "idle";
      const known = before.get(run.id);
      const isSame = known?.run.updatedAt === run.updatedAt && known.run.archivedAt === run.archivedAt && known.run.spec?.category === run.spec?.category && untitledIn(known.run).length === untitledIn(run).length;
      if (isSame && known.state === state && state === "idle") continue;
      const activity = await store.activity(run.id, keep);
      const decision = state === "elsewhere" ? await this.askedElsewhere(run.id, known?.decision) : undefined;
      // Reading takes a while. A run that was resumed or ended here in the meantime is newer than what was read.
      if (!this.active.has(run.id) && this.runs.get(run.id) === before.get(run.id)) this.runs.set(run.id, { run, state, activity, ...(decision && { decision }) });
    }
    this.emit();
    this.nameSoon();
    if (!this.isSharing && !this.closed) void this.share();
  }

  /** What a run asks that others work on. */
  private async askedElsewhere(id: string, known: Decision | undefined): Promise<Decision | undefined> {
    const decision = await this.options.store.waitingFor(id);
    if (!decision) return void this.answered.delete(id);
    const mark = markOf(decision);
    const answer = this.answered.get(id);
    if (answer?.mark === mark && Date.now() - answer.at < answerPatience) return undefined;
    // The screens tell by the object whether they are still about the same question.
    return known && markOf(known) === mark ? known : decision;
  }

  /** Gives long texts of the user a short title in the background. Nothing waits for it, and without one the text stays. */
  private nameSoon() {
    if (!this.options.titles || this.closed) return;
    this.naming ??= this.name(this.options.titles).catch(() => undefined).finally(() => (this.naming = undefined));
  }

  private async name(write: TitleWriter): Promise<void> {
    const { signal } = this.namingStop;
    const untitled = () => {
      // Work that starts or goes on by itself must not find its run locked.
      const ours = [...this.runs.values()].filter(({ run, state }) => state !== "elsewhere" && !run.archivedAt && !run.isQueued && !run.goesOn);
      return ours.flatMap(({ run }) => untitledIn(run).map((text) => ({ id: run.id, text })));
    };
    for (;;) {
      const texts = [...new Set(untitled().map(({ text }) => text))].filter((text) => !this.titles.has(text)).slice(0, mostTitles);
      if (texts.length > 0) {
        const titles = await write(texts, signal).catch(() => []);
        for (const [index, text] of texts.entries()) this.titles.set(text, titles[index]);
      }
      for (const { id, text } of untitled()) {
        const title = this.titles.get(text);
        // One that cannot take it at this moment gets it the next time.
        if (title && !signal.aborted) await this.giveTitle(id, text, title).catch(() => undefined);
      }
      if (texts.length === 0 || signal.aborted) return;
    }
  }

  private async giveTitle(id: string, text: string, title: Title): Promise<void> {
    const active = this.active.get(id);
    if (active) return active.pipeline?.giveTitle(text, title);
    const { store } = this.options;
    const unlock = await store.lock(id);
    try {
      const run = await store.giveTitle(id, text, title);
      if (run && this.runs.has(id)) this.patch(id, { run });
    } finally {
      await unlock();
    }
  }

  /**
   * Brings the backlog here and the one in the repository together, if there is something new here or it is time to look.
   * Never fails: what could not be saved is saved later, and the screens say so.
   */
  share(isDue = false): Promise<void> {
    this.sharing = this.sharing.then(async () => {
      const { backlog } = this.options;
      if (!backlog) return;
      const runs = [...this.runs.values()].map(({ run }) => run);
      const signature = backlog.signature(runs);
      if (!isDue && signature === this.lastShared.signature && Date.now() - this.lastShared.at < lookEvery) return;
      this.isSharing = true;
      let shared: SharedView | undefined;
      try {
        if (!(await backlog.isOn())) shared = undefined;
        else if (await backlog.isUndecided()) shared = { others: [], isUndecided: true };
        else shared = { others: await backlog.exchange(runs, { keep: (idea) => this.takeIdea(idea, runs), drop: (id) => this.dropIdea(id) }) };
      } catch (error) {
        shared = { others: this.view.shared?.others ?? [], problem: (error as Error).message };
      }
      this.isSharing = false;
      this.lastShared = { signature, at: Date.now() };
      this.emit({ shared });
    });
    return this.sharing;
  }

  /** Does not wait for a slow network. */
  private shareSoon = () => Promise.race([this.share(true), new Promise<void>((resolve) => setTimeout(resolve, patience).unref())]);

  /** Whether the user still has to say where their ideas are kept. */
  async isUndecided(): Promise<boolean> {
    if (!this.view.shared) await this.shareSoon();
    return this.view.shared?.isUndecided === true;
  }

  /** Lets the ideas go to the repository from now on. */
  async agreeToShare(): Promise<void> {
    await this.options.backlog?.agree();
    void this.share(true);
  }

  /** Takes in an idea for later that somebody else has added or changed in the repository. Returns whether it is here now. */
  private async takeIdea({ id, idea, title, by, at, group }: SharedIdea, before: Run[]): Promise<boolean> {
    const { repoRoot, home, store } = this.options;
    const old = before.find((run) => run.id === id);
    const known = await store.load(id).catch(() => undefined);
    // The user has changed, started, or deleted it in the meantime. Or it belongs to another copy of the project on this machine.
    if (known?.idea !== old?.idea || known?.isLater !== old?.isLater || this.active.has(id)) return false;
    return this.quietly(id, async () => {
      const run: Run = { ...(known ?? { ...newRun({ id, idea, repoRoot, baseBranch: "", home }), createdAt: at, isLater: true }), idea, ...(by && { handover: { by } }) };
      if (group) run.group = group;
      else delete run.group;
      // Whoever changes the words by hand may leave the title of the old ones.
      const isOld = known !== undefined && known.idea !== idea && known.title === title;
      if (title && !isOld) run.title = title;
      else delete run.title;
      await store.save(run);
      this.patch(id, { run, state: "idle", activity: [] });
    });
  }

  /** Lets go of an idea for later that somebody else has started or deleted. */
  private async dropIdea(id: string): Promise<boolean> {
    if (this.active.has(id)) return false;
    return this.quietly(id, async () => {
      const { store } = this.options;
      if (!(await store.load(id)).isLater) throw new UserError("It has started.");
      await store.delete(id);
      this.runs.delete(id);
      this.emit();
    });
  }

  /** Does something to an idea that nobody has open. Returns whether that worked. */
  private quietly = (id: string, act: () => Promise<void>): Promise<boolean> => this.alone(id, act).then(() => true, () => false);

  async check(): Promise<Check[]> {
    const checks = await this.options.check();
    this.emit({ checks });
    return checks;
  }

  tools = () => this.options.tools();

  /** Starts working on an idea. Returns the id of its run. */
  async start(idea: string, title?: string, across?: Across): Promise<string> {
    const { repoRoot, home, store } = this.options;
    await this.confirmReady();
    await this.options.prepare();
    const run = newRun({ id: newId(idea), idea, title, repoRoot, baseBranch: await this.options.baseBranch(), home, across });
    await store.save(run);
    await this.launch(run);
    this.nameSoon();
    return run.id;
  }

  /** Puts an idea into the backlog. Nothing happens with it until the user starts it. Returns the id of its run. */
  async keep(idea: string, title?: string): Promise<string> {
    const { repoRoot, home, store } = this.options;
    const run: Run = { ...newRun({ id: newId(idea), idea, title, repoRoot, baseBranch: "", home }), isLater: true };
    await store.save(run);
    this.runs.set(run.id, { run, state: "idle", activity: [] });
    this.emit();
    this.nameSoon();
    return run.id;
  }

  /**
   * Puts the parts of a big intent into the backlog as a group, and nothing starts. Returns the ids of their runs, in the order of the parts.
   * @param after For each part, the places of the parts before it that have to be merged first.
   */
  async keepGroup(title: string, parts: Part[]): Promise<string[]> {
    const { repoRoot, home, store } = this.options;
    const ids = parts.map(({ idea }) => newId(idea));
    const groups = groupOf(title, parts, ids);
    const runs = parts.map(({ idea, title: name }, at): Run => ({ ...newRun({ id: ids[at]!, idea, title: name, repoRoot, baseBranch: "", home }), isLater: true, group: groups[at]! }));
    for (const run of runs) await store.save(run);
    for (const run of runs) this.runs.set(run.id, { run, state: "idle", activity: [] });
    this.emit();
    this.nameSoon();
    return ids;
  }

  /** Puts an idea that is kept for later into other words. */
  async reword(id: string, idea: string): Promise<void> {
    await this.alone(id, async () => {
      const run = await this.options.store.load(id);
      if (!run.isLater) throw new UserError("This idea has started already. Open it to change it.");
      run.idea = idea;
      delete run.title;
      await this.options.store.save(run);
      this.patch(id, { run, state: "idle" });
    });
    this.nameSoon();
  }

  /** The ideas for later that a tool of the user kept without saying where they came from. */
  unmarked(): string[] {
    return [...this.runs.values()].filter(({ run }) => run.isLater && !run.heldBy && run.handover?.isTool && !run.handover.source).map(({ run }) => run.id);
  }

  /**
   * The user says that the ideas for later that Claude or Codex kept for them are their own. Only the user can do this, in this window: no tool can.
   * Ideas that came through the shared backlog stay as they are. Returns how many it marked.
   */
  async markOwn(): Promise<number> {
    let marked = 0;
    for (const id of this.unmarked()) {
      await this.alone(id, async () => {
        const run = await this.options.store.load(id);
        if (!run.isLater || !run.handover?.isTool || run.handover.source) return;
        run.handover = { ...run.handover, source: "own" };
        await this.options.store.save(run);
        this.patch(id, { run, state: "idle" });
        marked += 1;
      });
    }
    return marked;
  }

  /** Changes the tasks of a run, at work or not. Returns what to tell the user. */
  async changeTasks(id: string, change: TaskChange): Promise<string> {
    const item = this.runs.get(id);
    if (!item) throw new UserError("This run is not there any more.");
    const title = titleOf(item.run);
    if (item.run.isLater) throw new UserError(`"${title}" has no tasks yet. It gets them once you start it.`);
    if (item.state === "elsewhere") {
      if (change.do === "add") return this.order(id, "add task", { text: change.text });
      if (change.do === "remove") return this.order(id, "remove task", { task: change.id });
      if (change.do === "edit") return this.order(id, "edit task", { task: change.id, words: change.to });
      return this.order(id, change.by < 0 ? "move task up" : "move task down", { task: change.id });
    }
    const active = this.active.get(id);
    if (!active) {
      let told = "";
      await this.alone(id, async () => {
        const run = await this.options.store.load(id);
        // The agent that writes the plan has to know about it.
        if (!run.tasks) throw new UserError(`The plan of "${title}" is not approved yet. Open it to change its tasks.`);
        told = changeTasks(run, change);
        await this.options.store.save(run);
        this.patch(id, { run });
      });
      this.nameSoon();
      return told;
    }
    if (!active.pipeline) throw new UserError(`"${title}" is still starting. Try again in a moment.`);
    const told = await active.pipeline.change(change);
    if (change.do === "add") this.log(id, "you", `New task: ${change.text}`);
    this.nameSoon();
    return told;
  }

  /** Has the agentx that works on a run do something with it. Returns what it says. */
  order(id: string, action: Action, more: Pick<Order, "text" | "task" | "words"> = {}): Promise<string> {
    return this.orders.give({ run: id, action, by: "another window", ...more }, { patience: orderPatience });
  }

  /**
   * Continues a run from its last finished stage.
   * @param isAuto Whether agentx does that by itself with an idea from the backlog.
   */
  async resume(id: string, isAuto = false): Promise<void> {
    if (this.active.has(id)) return;
    // Read again, because another terminal may have finished it.
    const { store } = this.options;
    let run = await store.load(id);
    if (isFinished(run)) throw new UserError(`Run ${id} has already ended.`);
    if (run.isLater && this.options.backlog) {
      this.patch(id, { state: "starting" });
      await this.shareSoon();
      if (this.runs.has(id)) this.patch(id, { state: "idle" });
      if (!(await store.load(id).then(({ isLater }) => isLater, () => false))) throw new UserError(`Somebody else has started "${titleOf(run)}", or taken it out of the backlog.`);
      run = await store.load(id);
    }
    delete run.archivedAt;
    if (isAuto) run.isAutoStarted = true;
    await this.launch(run, async () => {
      await this.confirmReady();
      if (!run.isQueued && !run.isLater) return;
      await this.options.prepare();
      run.baseBranch ||= await this.options.baseBranch();
    });
  }

  /**
   * Does what does not need the user in this window: starts work that another AI tool handed over, goes on with runs whose
   * time has come, and takes in the answers that were given somewhere else.
   * @param startsIdeas Whether the user wants ideas from the backlog to start by themselves.
   */
  async takeHandovers(startsIdeas = false): Promise<void> {
    if (this.closed) return;
    const now = Date.now();
    for (const { run, state, decision } of this.view.runs) {
      const isDue = isGoingOn({ run }) && Date.parse(run.goesOn!.at) <= now;
      if ((run.isQueued || isDue) && state === "idle" && !run.archivedAt) void this.begin(run.id);
      if (!decision || state === "elsewhere") continue;
      if (decision.otherwise && Date.parse(decision.otherwise.at) <= now) {
        this.answer(run.id, { id: decision.otherwise.id, text: "", isOtherwise: true });
        continue;
      }
      const answer = await this.options.store.takeAnswer(run.id);
      const passed = answer && passedOn(decision, answer);
      if (passed && this.runs.get(run.id)?.decision === decision) this.answer(run.id, passed);
    }
    if (startsIdeas) void this.startNext();
    void this.followLeftOpen();
  }

  /**
   * Looks at the pull requests of runs that ended with "Leave open". Somebody can merge or close them on the host, write on them,
   * or merge other changes first. Only while agentx is open, and not for pull requests that have been left alone for a month.
   */
  private async followLeftOpen(): Promise<void> {
    const { follow, followEvery: every = followEvery } = this.options;
    if (!follow || this.isFollowing || this.closed) return;
    const now = Date.now();
    const due = this.view.runs.filter(
      ({ run, state }) =>
        run.stage === "left-open" && run.pullRequest && !run.pullRequest.isClosed && !run.archivedAt && state === "idle" && now - Date.parse(run.updatedAt) < followFor && (this.lookedAt.get(run.id) ?? 0) + every <= now,
    );
    if (due.length === 0) return;
    this.isFollowing = true;
    try {
      for (const { run } of due) {
        if (this.closed) return;
        this.lookedAt.set(run.id, Date.now());
        const news = await follow(run).catch(() => undefined);
        if (news && !this.closed) await this.takeNews(run.id, news).catch(() => undefined);
      }
    } finally {
      this.isFollowing = false;
    }
  }

  /** Does what the news about a pull request that was left open calls for. */
  private async takeNews(id: string, news: Following): Promise<void> {
    const { store } = this.options;
    if (this.active.has(id) || (await store.isOpen(id))) return;
    const run = await store.load(id);
    if (run.stage !== "left-open" || !run.pullRequest) return;
    const name = run.pullRequest.forge ?? "GitHub";
    if (news === "merged" || news === "closed") {
      if (news === "merged") run.stage = "merged";
      else run.pullRequest.isClosed = true;
      await store.save(run);
      this.patch(id, { run });
      this.log(id, "agentx", news === "merged" ? `The pull request was merged on ${name}` : `The pull request was closed on ${name}`);
      return;
    }
    // Its folder is gone, so the run sets the project up again. Then it looks at the pull request like in any other run, and asks before it merges.
    run.stage = "merge";
    run.reopened = { at: new Date().toISOString(), why: news };
    delete run.error;
    await store.save(run);
    await this.launch(run);
  }

  /** Starts an idea from the backlog by itself. */
  private async startNext(): Promise<void> {
    const next = this.isStarting || Date.now() < this.nextStart ? undefined : nextIdea(this.view.runs, this.view.shared?.others);
    if (!next) return;
    this.isStarting = true;
    try {
      await this.resume(next.id, true);
      this.emit({ startProblem: undefined });
    } catch (error) {
      this.nextStart = Date.now() + againIn;
      this.emit({ startProblem: (error as Error).message });
    } finally {
      this.isStarting = false;
    }
  }

  /** Leaves a run where it is that would go on by itself. */
  async callOff(id: string): Promise<void> {
    const run = await this.options.store.callOff(id);
    this.patch(id, { run, state: "idle" });
  }

  /** Does what the user wants to have done with a run, and has told another AI tool. Returns what to tell them. */
  async carryOut({ run: id, action, task = "", text = "", words = {}, by }: Order): Promise<string> {
    const item = this.runs.get(id);
    if (!item) throw new UserError("This run is not there any more.");
    const isActive = this.active.has(id);
    const note = () => this.log(id, "you", `${actions[action]} this run (passed on by ${by})`);
    switch (action) {
      case "pause":
        if (!isActive && isGoingOn(item)) {
          await this.callOff(id);
          note();
          return "It is paused.";
        }
        if (!isActive) throw new UserError("Nothing works on this run, so there is nothing to pause.");
        note();
        this.pause(id);
        await this.active.get(id)?.done;
        return "It is paused.";
      case "resume":
        // An agentx that has just started for this order may have begun with the run by itself.
        if (isActive) return "agentx is at work on it.";
        note();
        await this.resume(id);
        return "It goes on.";
      case "archive":
      case "unarchive":
        note();
        await this.archive(id, action === "archive");
        return action === "archive" ? "It is in the archive." : "It is back from the archive.";
      case "delete":
        // What the user agreed to lose was counted while nothing worked on it.
        if (isActive) throw new UserError("agentx works on this run. Pause it first.");
        await this.delete(id);
        return "It is deleted.";
      case "tell":
        return this.tell(id, text, false);
      case "reword":
        await this.reword(id, text);
        return "The idea has its new words.";
      case "file":
        await this.move(id, text);
        return `It is in the folder ${this.runs.get(id)!.run.spec?.category}.`;
      case "add task":
        return this.changeTasks(id, { do: "add", text });
      case "edit task":
        return this.changeTasks(id, { do: "edit", id: task, to: words });
      case "remove task":
        return this.changeTasks(id, { do: "remove", id: task });
      case "move task up":
      case "move task down":
        return this.changeTasks(id, { do: "move", id: task, by: action === "move task up" ? -1 : 1 });
    }
  }

  /** Starts a run that waits for it. A problem is kept with the run, because nobody here has asked for it. */
  private async begin(id: string): Promise<void> {
    const { store } = this.options;
    const before = this.runs.get(id)?.run.updatedAt;
    try {
      await this.resume(id);
    } catch (error) {
      if (this.closed || (await store.isOpen(id))) return;
      const run = await store.load(id).catch(() => undefined);
      if (!run || run.updatedAt !== before || (!run.isQueued && !run.goesOn)) return;
      delete run.isQueued;
      // What is in the way can pass without the user too, such as a network that is not there yet.
      if (run.goesOn && run.goesOn.tries < mostTries) run.goesOn = { ...run.goesOn, at: new Date(Date.now() + againIn).toISOString(), tries: run.goesOn.tries + 1 };
      else delete run.goesOn;
      run.error = (error as Error).message;
      await store.save(run);
      this.patch(id, { run, state: "idle" });
    }
  }

  private async confirmReady() {
    const failed = (await this.check()).filter(isInTheWay);
    if (failed.length > 0) throw new UserError(failed.map(({ name, detail }) => `${name}: ${detail}`).join("\n"));
  }

  private async launch(run: Run, prepare?: () => Promise<void>) {
    const { store, connect } = this.options;
    const { id } = run;
    // It can have been started twice while it was read.
    if (this.active.has(id)) return;
    let end!: (last?: Promise<void>) => void;
    const active: ActiveRun = { abort: new AbortController(), done: new Promise((resolve) => (end = resolve)) };
    this.active.set(id, active);
    let unlock: (() => Promise<void>) | undefined;
    try {
      this.runs.set(id, { run: structuredClone(run), state: "starting", activity: await store.activity(id, keep) });
      this.emit();
      await prepare?.();
      unlock = await store.lock(id);
      // Several windows look for runs that go on by themselves, and another one can have been faster.
      if ((await store.load(id)).updatedAt !== run.updatedAt) throw new UserError(`Run ${id} has gone on in another window.`);
      // A crash can leave it behind.
      store.setWaiting(id);
      active.pipeline = await connect(run, this.hostFor(id, active), active.abort.signal);
      if (this.closed) throw new UserError("agentx is closing.");
      if (run.isQueued || run.isLater) {
        // Another terminal can have done some of the work before this one got the lock.
        const saved = await store.load(id);
        if (!saved.isQueued && !saved.isLater) throw new UserError(`Run ${id} has already started in another terminal.`);
        if (run.isQueued) this.log(id, "agentx", `Starting on what ${run.handover?.by} handed over`);
        delete run.isQueued;
        delete run.isLater;
        await store.save(run);
      }
    } catch (error) {
      // The user has started it, and closed agentx right after that.
      if (active.goesOn && unlock) {
        run.goesOn = { at: new Date().toISOString(), because: "closed", tries: 0 };
        await store.save(run).catch(() => undefined);
      }
      await unlock?.();
      this.active.delete(id);
      this.patch(id, { ...(active.goesOn && { run: structuredClone(run) }), state: "idle" });
      end();
      throw error;
    }
    this.patch(id, { run: structuredClone(run), state: "working" });
    active.done = this.work(run, active, unlock);
    end(active.done);
  }

  private async work(run: Run, active: ActiveRun, unlock: () => Promise<void>) {
    try {
      await active.pipeline!.start();
    } catch (error) {
      run.error = `Could not save the run: ${(error as Error).message}`;
    }
    if (run.error) this.log(run.id, "agentx", `Stopped: ${run.error}`);
    else if (active.goesOn && !isFinished(run)) {
      run.goesOn = { at: new Date().toISOString(), because: "closed", tries: 0 };
      await this.options.store.save(run).catch(() => undefined);
    }
    await unlock();
    this.active.delete(run.id);
    this.patch(run.id, { run: structuredClone(run), state: "idle", decision: undefined });
  }

  /** Stops a run where it is. Its last finished stage is saved. */
  pause(id: string) {
    const active = this.active.get(id);
    if (!active?.pipeline || active.abort.signal.aborted) return;
    this.patch(id, { state: "pausing" });
    active.abort.abort(new Error("Paused by the user"));
  }

  /** Has whoever works on a run outside this window pause it, so that something else can be done with it here. */
  private async takeBack(id: string): Promise<void> {
    const item = this.runs.get(id);
    if (item?.state === "elsewhere" && !item.run.isLater) await this.order(id, "pause");
  }

  /** Puts a run out of sight, or back. A run that is at work is paused first. */
  async archive(id: string, isArchived: boolean): Promise<void> {
    await this.takeBack(id);
    await this.alone(id, async () => {
      const run = await this.options.store.archive(id, isArchived);
      this.patch(id, { run, state: "idle" });
    });
  }

  /** Puts a run into the folder of another category. */
  async move(id: string, name: string): Promise<void> {
    if (this.active.has(id)) throw new UserError("This run is being worked on. Pause it first.");
    const category = slug(name, 30);
    if (!category) throw new UserError("A folder's name needs letters or numbers.");
    await this.alone(id, async () => {
      const run = await this.options.store.move(id, category);
      this.patch(id, { run, state: "idle" });
    });
  }

  /** What deleting a run would lose for good. */
  unsavedWork(id: string): Promise<UnsavedWork> {
    return unsavedWork(this.placeOf(this.runs.get(id)!.run));
  }

  /** Removes a run, its folder, and its local branch. Its pull request and its branch on GitHub stay. */
  async delete(id: string): Promise<void> {
    await this.takeBack(id);
    await this.alone(id, async () => {
      const { run } = this.runs.get(id)!;
      for (const place of placesOf(run, this.options.store.dir(id))) await removePlace(place);
      await removeWork(this.placeOf(run));
      await this.options.store.delete(id);
      this.runs.delete(id);
      this.emit();
    });
  }

  private placeOf = ({ id, repoRoot, worktree, branch }: Run): WorktreePlace => ({
    repoRoot,
    path: worktree,
    branch,
    runDir: this.options.store.dir(id),
  });

  /** Does something to a run while nothing works on it, here or in another terminal. */
  private async alone(id: string, act: () => Promise<void>): Promise<void> {
    const active = this.active.get(id);
    if (active && !active.pipeline) throw new UserError("This run is still starting. Try again in a moment.");
    this.pause(id);
    await active?.done;
    const unlock = await this.options.store.lock(id);
    try {
      await act();
    } finally {
      await unlock();
    }
  }

  answer(id: string, answer: Answer) {
    const item = this.runs.get(id);
    if (item?.state !== "elsewhere" || !item.decision) return this.active.get(id)?.answer?.(answer);
    const mark = markOf(item.decision);
    this.answered.set(id, { mark, at: Date.now() });
    // When it cannot be left there, the question comes back.
    void this.options.store.leaveAnswer(id, { question: item.decision.title, text: "", by: "", given: { answer, mark } }).catch(() => this.answered.delete(id));
    this.patch(id, { decision: undefined });
  }

  /**
   * Gives a run something that the user has said. Returns what happens with it. The user's words can answer a question or
   * ask for a change, but never approve, merge, or cancel: those options take no text.
   * @param isAnswer Whether it answers what the run asks about the plan. Otherwise that question stays.
   */
  async tell(id: string, text: string, isAnswer: boolean): Promise<string> {
    const item = this.runs.get(id);
    if (!item) throw new UserError("This run is not there any more.");
    const { run, state, decision } = item;
    const title = titleOf(run);
    if (isFinished(run)) throw new UserError(`"${title}" has ended. Start a new run instead.`);
    if (run.isLater) throw new UserError(`"${title}" is only kept for later. Open the backlog to change it or to start it.`);
    if (state === "elsewhere") {
      const option = decision?.options.find(({ asksForText }) => asksForText);
      // What is meant for a question about the plan must not become a change to the whole run.
      if (!option || (!isAnswer && option.id === ownAnswer)) return this.order(id, "tell", { text });
      this.answer(id, { id: option.id, text });
      return `"${title}" goes on with this.`;
    }
    const active = this.active.get(id);
    if (active) {
      if (state !== "working" || !active.pipeline) throw new UserError(`"${title}" is still starting or pausing. Try again in a moment.`);
      const option = decision?.options.find(({ asksForText }) => asksForText);
      if (option && (isAnswer || option.id !== ownAnswer)) {
        active.answer!({ id: option.id, text });
        return `"${title}" goes on with this.`;
      }
      active.pipeline.tell(text);
      this.log(id, "you", text);
      return decision ? `"${title}" takes this in once you have answered what it asks.` : `"${title}" takes this in when its current step is done.`;
    }
    await this.alone(id, async () => {
      const saved = await this.options.store.load(id);
      saved.messages = [...(saved.messages ?? []), text];
      await this.options.store.save(saved);
      this.patch(id, { run: saved });
      this.log(id, "you", text);
    });
    await this.resume(id);
    return `"${title}" goes on with this.`;
  }

  /** Reads a run's changes so far, for the optional view of the code. */
  async diff(id: string): Promise<string> {
    const pipeline = this.active.get(id)?.pipeline;
    if (pipeline) return pipeline.currentDiff();
    const run = this.runs.get(id)?.run;
    if (!run?.baseSha) return "";
    // The branch of a merged run is gone, but not what its last agent was given to look at.
    return branchDiff(run.repoRoot, run.baseSha, run.branch).catch(() => this.options.store.lastDiff(id));
  }

  /** Stops everything. Resolves once all of it is saved. */
  async close(leaving: Leaving = "pause"): Promise<void> {
    this.closed = true;
    this.namingStop.abort();
    for (const [id, active] of this.active) {
      // The user has already paused the other ones.
      if (leaving === "go on" && !active.abort.signal.aborted) active.goesOn = true;
      this.pause(id);
    }
    await this.naming;
    await Promise.all([...this.active.values()].map(({ done }) => done));
    const { backlog } = this.options;
    const isSaved = () => backlog!.signature([...this.runs.values()].map(({ run }) => run)) === this.lastShared.signature;
    // Before the first look, there is nothing to compare with.
    if (backlog && this.lastShared.at > 0 && !isSaved()) await this.shareSoon();
  }

  private hostFor(id: string, active: ActiveRun): Host {
    const { signal } = active.abort;
    return {
      // The pipeline keeps changing its copy.
      update: (run) => this.patch(id, { run: structuredClone(run) }),
      activity: (who, line, action, task) => this.log(id, who, line, { action, task }),
      decide: (decision, withdrawn) =>
        new Promise((resolve, reject) => {
          const settle = () => {
            signal.removeEventListener("abort", stop);
            withdrawn?.removeEventListener("abort", withdraw);
            active.answer = undefined;
            this.options.store.setWaiting(id);
            this.patch(id, { decision: undefined });
          };
          const stop = () => {
            settle();
            reject(signal.reason);
          };
          const withdraw = () => {
            settle();
            resolve(withdrawnAnswer);
          };
          if (signal.aborted) return reject(signal.reason);
          signal.addEventListener("abort", stop, { once: true });
          withdrawn?.addEventListener("abort", withdraw, { once: true });
          active.answer = (answer) => {
            settle();
            const said = answer.text || (decision.options.find((option) => option.id === answer.id)?.label ?? "");
            if (answer.isOtherwise) this.log(id, "agentx", `Nobody has answered, so it is: ${said}`, { question: decision.title });
            else this.log(id, "you", answer.by ? `${said} (passed on by ${answer.by})` : said, {
              question: decision.title,
            });
            resolve(answer);
          };
          this.options.store.setWaiting(id, decision);
          this.patch(id, { decision });
        }),
    };
  }

  private log(id: string, who: Activity["who"], text: string, { action, question, task }: Pick<Activity, "action" | "question"> & { task?: string | undefined } = {}) {
    // Agents write some of this, so it must not be able to steer the terminal.
    const clean = (value: string) => value.replace(/[\p{Cc}\s]+/gu, " ").trim();
    // What came out of the work can be a whole report, which needs its paragraphs and lists.
    const cleanReport = (value: string) => value.replace(/\r\n?/g, "\n").replace(/\t/g, "  ").replace(/[^\P{Cc}\n]/gu, " ").replace(/\n{3,}/g, "\n\n").trim();
    const line = clean(text);
    if (!line) return;
    const entry: Activity = {
      at: new Date().toISOString(),
      who,
      ...(task && { task }),
      line,
      ...(action && { action: { ...action, target: (action.kind === "finish" ? cleanReport : clean)(action.target) } }),
      ...(question && { question: clean(question) }),
    };
    this.options.store.addActivity(id, entry);
    this.patch(id, { activity: [...this.runs.get(id)!.activity, entry].slice(-keep) });
  }
}

/** Readable in a branch name, such as add-csv-export-3f9a. */
export function newId(idea: string): string {
  const words = idea.toLowerCase().match(/[a-z0-9]+/g) ?? [];
  return [...words.slice(0, 4).map((word) => word.slice(0, 20)), randomBytes(2).toString("hex")].join("-");
}
