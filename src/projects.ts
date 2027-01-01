import { access, mkdir, readFile, realpath, rename, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { acrossOf, projectName, projectPath, RootBacklog, type AcrossIdea } from "./across.js";
import { configFile } from "./config.js";
import { hintFor } from "./hints.js";
import { Orders, type Order } from "./orders.js";
import { isUnstarted, findProject, findRepositories, projectAt } from "./project.js";
import type { Questions } from "./question.js";
import type { RunStore } from "./store.js";
import { UserError, type Run } from "./types.js";
import { isGoingOn, nextIdea, savedView, type Leaving, type RunView, type Workspace } from "./workspace.js";

/** A project that is open in this process. Its runs go on while the user looks at another one. */
export interface OpenProject {
  path: string;
  name: string;
  /** Set when the folder is still empty. */
  isNew: boolean;
  /** Set until the user has seen the guided setup, in a project that agentx has not worked in yet. */
  isFirstTime: boolean;
  /** The hints that the user does not want to see again. */
  hiddenHints: string[];
  /** Whether ideas from the backlog start by themselves. Always so in auto mode. */
  startsIdeas: boolean;
  /** Whether agentx also answers the plan's questions, reviews the plan, and approves it in place of the user. */
  autoMode: boolean;
  /** Whether auto mode also acts on work that the user's own tools, such as Claude, handed over. */
  trustsHandover: boolean;
  workspace: Workspace;
  questions: Questions;
}

export interface ProjectView {
  path: string;
  name: string;
  /** Whether its folder was moved or deleted. */
  isMissing: boolean;
  /** Newest first. Those of a project that is not open have no activity. */
  runs: RunView[];
}

export interface ProjectsView {
  /** The one that was opened last comes first. */
  projects: ProjectView[];
  /** Repositories on this machine that agentx was not used in yet. Not there while it still looks. */
  found?: { folder: string; paths: string[] };
  /** The ideas of the root that affect several projects. Not there when agentx was started in a project, because then there is no root. */
  across?: AcrossIdea[];
  /** The folder that holds the projects, set together with `across`. */
  root?: string;
}

/** What a screen about one project says about all of them. */
export interface ProjectsSummary {
  /** Runs at work. */
  busy: number;
  /** Projects with runs that wait for the user. */
  waiting: { path: string; name: string; runs: number }[];
}

/** What is saved about a project. */
interface Known {
  path: string;
  openedAt: string;
  /** Set once the user has gone through the guided setup, or skipped it. */
  sawSetup?: true;
  hiddenHints?: string[];
  /** Set when the user wants ideas from the backlog to start by themselves. Kept here and not in the repository, because it uses their plan. */
  startsIdeas?: true;
  /** Set when the user wants agentx to review and approve plans, and to start ideas, without them. Kept here for the same reason. */
  autoMode?: true;
  /** Set when auto mode may also act on work that Claude or Codex handed over. Only counts together with `autoMode`. */
  trustsHandover?: true;
}

/** Sets the switches of one project. A switch that is off is left out of the file, not written as false. */
function withFlags(one: Known, flags: Partial<Pick<Known, "startsIdeas" | "autoMode" | "trustsHandover">>): Known {
  const next: Known = { ...one };
  for (const [name, value] of Object.entries(flags) as [keyof typeof flags, true | undefined][]) {
    if (value) next[name] = value;
    else delete next[name];
  }
  return next;
}

/** Whether the user has turned on auto mode for a project. Read from the disk, so that a run sees a change that was made in another window. */
export async function isAutoMode(home: string, path: string): Promise<boolean> {
  try {
    const known = JSON.parse(await readFile(join(home, "projects.json"), "utf8")) as Known[];
    return known.some((one) => one.path === path && one.autoMode === true);
  } catch {
    return false;
  }
}

/** Whether auto mode is on for a project, and the user has said that it may also act on work that their tools handed over. */
export async function isTrustingHandover(home: string, path: string): Promise<boolean> {
  try {
    const known = JSON.parse(await readFile(join(home, "projects.json"), "utf8")) as Known[];
    return known.some((one) => one.path === path && one.autoMode === true && one.trustsHandover === true);
  } catch {
    return false;
  }
}

export interface ProjectsOptions {
  home: string;
  store: RunStore;
  /** Where to look for repositories to offer. */
  around: string;
  /** The folder that holds the projects, when agentx was started in one that is no project. Its backlog holds the ideas that affect several of them. */
  root?: string;
  /** Puts together what a project needs to work. */
  connect(path: string): Pick<OpenProject, "workspace" | "questions">;
  /** Puts together what the coordinator needs, outside of a project. */
  connectQuestions(projects: () => Promise<ProjectView[]>): Questions;
}

/** All projects on this machine. Several can be open at once, and the screens are told what changes. */
export class Projects {
  /** What the user says to the coordinator, outside of a project. */
  readonly questions: Questions;
  private readonly opening = new Map<string, Promise<OpenProject>>();
  private readonly opened = new Map<string, OpenProject>();
  /** The projects that are only listed. */
  private readonly closed = new Map<string, { runs: RunView[]; isMissing: boolean }>();
  private readonly listeners = new Set<() => void>();
  private known: Known[] = [];
  /** How often this process has changed that list. */
  private changes = 0;
  private changing: Promise<void> = Promise.resolve();
  private isClosed = false;
  private closing?: Promise<void>;
  private found: ProjectsView["found"];
  private across: AcrossIdea[] | undefined;
  private readonly rootBacklog: RootBacklog | undefined;
  private view: ProjectsView = { projects: [] };
  private short: ProjectsSummary = { busy: 0, waiting: [] };

  private readonly orders: Orders;
  private ordersAtWork = 0;

  constructor(private readonly options: ProjectsOptions) {
    this.orders = new Orders(options.home);
    this.rootBacklog = options.root === undefined ? undefined : new RootBacklog(options.root);
    this.questions = options.connectQuestions(async () => {
      await this.refresh();
      const { projects } = this.view;
      if (projects.length === 0) throw new UserError("agentx knows no projects yet. Open one first.");
      return projects;
    });
  }

  // Shaped for React's useSyncExternalStore.
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  current = () => this.view;
  /** Stays the same object until something in it changes, so that work in one project does not redraw another one. */
  summary = () => this.short;

  private emit() {
    // Another terminal can take a project off the list while it is open here.
    const paths = new Set([...this.known.map(({ path }) => path), ...this.opened.keys()]);
    const projects = [...paths].map((path): ProjectView => {
      const open = this.opened.get(path);
      const { runs, isMissing } = open ? { runs: open.workspace.current().runs, isMissing: false } : (this.closed.get(path) ?? { runs: [], isMissing: false });
      return { path, name: nameOf(path), isMissing, runs };
    });
    this.view = { projects, found: this.found && { ...this.found, paths: this.found.paths.filter((path) => !paths.has(path)) }, ...(this.across && { across: this.across, root: this.options.root! }) };

    const open = [...this.opened.values()].map(({ path, name, workspace }) => ({ path, name, runs: workspace.current().runs }));
    const summary: ProjectsSummary = {
      busy: open.flatMap(({ runs }) => runs).filter(({ state }) => state === "starting" || state === "working" || state === "pausing").length,
      waiting: open.map(({ path, name, runs }) => ({ path, name, runs: runs.filter(({ decision }) => decision).length })).filter(({ runs }) => runs > 0),
    };
    if (JSON.stringify(summary) !== JSON.stringify(this.short)) this.short = summary;
    for (const listener of this.listeners) listener();
  }

  /** Opens the project in or around a folder, or gives back the one that is open. */
  async open(folder: string): Promise<OpenProject> {
    const path = await findProject(await realpath(folder).catch(() => folder));
    const project = await this.connected(path);
    await this.change((known) => [{ ...known.find((other) => other.path === path), path, openedAt: new Date().toISOString() }, ...known.filter((other) => other.path !== path)]);
    this.emit();
    return project;
  }

  /** Lets agentx work in a project that the user has not opened in a window yet. */
  async add(path: string): Promise<void> {
    await this.change((known) => (known.some((one) => one.path === path) ? known : [{ path, openedAt: new Date().toISOString() }, ...known]));
  }

  /** Remembers that the user has seen the guided setup of a project, so that it does not come up by itself again. */
  async sawSetup(path: string): Promise<void> {
    const project = this.opened.get(path);
    if (!project || project.hiddenHints.includes(hintFor.setup)) return;
    project.isFirstTime = false;
    // Whoever has seen it, or skipped it, does not need a hint about it either.
    project.hiddenHints = [...project.hiddenHints, hintFor.setup];
    await this.change((known) => known.map((one) => (one.path === path ? { ...one, sawSetup: true } : one)));
  }

  /** Remembers that the user does not want to see some hints of a project again. */
  async hideHints(path: string, hints: string[]): Promise<void> {
    const project = this.opened.get(path);
    if (!project || hints.length === 0) return;
    project.hiddenHints = [...new Set([...project.hiddenHints, ...hints])];
    const { hiddenHints } = project;
    await this.change((known) => known.map((one) => (one.path === path ? { ...one, hiddenHints } : one)));
  }

  /** Remembers whether ideas from the backlog of a project start by themselves. */
  async startIdeas(path: string, startsIdeas: boolean): Promise<void> {
    const project = this.opened.get(path);
    if (project) project.startsIdeas = startsIdeas || this.autoMode(path);
    await this.change((known) => known.map((one) => (one.path === path ? withFlags(one, { startsIdeas: startsIdeas || undefined }) : one)));
    // The list may have been read just before.
    if (project) project.startsIdeas = this.startsIdeas(path);
  }

  /** Remembers whether plans of a project are reviewed and approved by agentx. */
  async setAutoMode(path: string, autoMode: boolean): Promise<void> {
    const project = this.opened.get(path);
    if (project) {
      project.autoMode = autoMode;
      project.startsIdeas = autoMode || this.startsIdeas(path);
    }
    // Turning auto mode off also takes back the trust in handed-over work, so that turning it on again starts from the careful way.
    await this.change((known) => known.map((one) => (one.path === path ? withFlags(one, { autoMode: autoMode || undefined, ...(!autoMode && { trustsHandover: undefined }) }) : one)));
    // The list may have been read just before.
    if (project) {
      project.autoMode = autoMode;
      project.trustsHandover = this.trustsHandover(path);
      project.startsIdeas = this.startsIdeas(path);
    }
  }

  /** Remembers whether auto mode also acts on work that the user's tools handed over. */
  async setTrustsHandover(path: string, trustsHandover: boolean): Promise<void> {
    const project = this.opened.get(path);
    if (project) project.trustsHandover = trustsHandover;
    await this.change((known) => known.map((one) => (one.path === path ? withFlags(one, { trustsHandover: trustsHandover || undefined }) : one)));
    if (project) project.trustsHandover = this.trustsHandover(path);
  }

  autoMode = (path: string) => this.known.some((one) => one.path === path && one.autoMode);

  trustsHandover = (path: string) => this.known.some((one) => one.path === path && one.autoMode && one.trustsHandover);

  /** Ideas also start by themselves in auto mode, because there is nobody to start them. */
  startsIdeas = (path: string) => this.known.some((one) => one.path === path && (one.startsIdeas || one.autoMode));

  /** Whether a project has something that agentx can do now or later without the user. */
  private hasWork = ({ path, isMissing, runs }: ProjectView): boolean =>
    !isMissing &&
    (runs.some((item) => item.state === "idle" && (isGoingOn(item) || (item.run.isQueued && !item.run.archivedAt))) ||
      (this.startsIdeas(path) && !this.opened.get(path)?.workspace.current().startProblem && nextIdea(runs, this.opened.get(path)?.workspace.current().shared?.others) !== undefined));

  /** Whether something is left that goes on without the user, now or later. */
  goesOn = (): boolean => this.view.projects.some(this.hasWork);

  /** Whether this process works on a run, or on something that the user wants to have done with one. */
  isAtWork = (): boolean => this.short.busy > 0 || this.ordersAtWork > 0;

  /** Leaves every run where it is that would go on by itself. */
  async callOff(): Promise<void> {
    const runs = this.view.projects.flatMap((project) => project.runs.filter(isGoingOn));
    // Another window may have one of them open by now.
    await Promise.all(runs.map(({ run }) => this.options.store.callOff(run.id).catch(() => undefined)));
  }

  private connected(path: string): Promise<OpenProject> {
    let opening = this.opening.get(path);
    if (!opening) {
      opening = this.connect(path);
      this.opening.set(path, opening);
      opening.catch(() => this.opening.delete(path));
    }
    return opening;
  }

  /**
   * Does what does not need the user in a window, such as what other AI tools handed over for them, in the projects that the user has opened before. Work for any
   * other project waits until they open it, because its settings decide what agents may do there.
   */
  async takeHandovers(): Promise<void> {
    if (this.isClosed) return;
    const concerned = this.view.projects.filter((project) => this.opened.has(project.path) || this.hasWork(project));
    await Promise.all(concerned.map(async ({ path }) => (await this.connected(path)).workspace.takeHandovers(this.startsIdeas(path))));
    for (const order of await this.orders.waiting()) {
      const project = this.view.projects.find(({ isMissing, runs }) => !isMissing && runs.some(({ run }) => run.id === order.run));
      const state = project?.runs.find(({ run }) => run.id === order.run)?.state;
      // The terminal that works on a run looks here too.
      if (!project || state === "elsewhere" || !(await this.orders.take(order.id))) continue;
      void this.carryOut(project.path, order);
    }
  }

  private async carryOut(path: string, order: Order): Promise<void> {
    this.ordersAtWork += 1;
    const outcome = await this.connected(path)
      .then(({ workspace }) => workspace.carryOut(order))
      .then((text) => ({ text }), (error: Error) => ({ text: error.message, isError: true as const }));
    // Whoever gave the order notices when there is no answer.
    await this.orders.report(order.id, outcome).catch(() => undefined);
    await this.refresh().catch(() => undefined);
    this.ordersAtWork -= 1;
  }

  private async connect(path: string): Promise<OpenProject> {
    const { connect, store } = this.options;
    const project: OpenProject = { path, name: nameOf(path), isNew: await isUnstarted(path), isFirstTime: false, hiddenHints: [], startsIdeas: false, autoMode: false, trustsHandover: false, ...connect(path) };
    await Promise.all([project.workspace.refresh(), project.questions.load()]);
    const isSetUp = await access(join(path, configFile)).then(() => true, () => false);
    const saved = (await this.read()).find((one) => one.path === path);
    project.startsIdeas = (saved?.startsIdeas ?? false) || (saved?.autoMode ?? false);
    project.autoMode = saved?.autoMode ?? false;
    project.trustsHandover = (saved?.autoMode && saved.trustsHandover) ?? false;
    project.hiddenHints = [...(saved?.hiddenHints ?? []), ...(saved?.sawSetup ? [hintFor.setup] : [])];
    // In an empty folder there is nothing to ask about yet.
    project.isFirstTime = !isSetUp && !project.isNew && project.workspace.current().runs.length === 0 && !saved?.sawSetup;
    await store.fileAll(path);
    project.workspace.subscribe(() => this.emit());
    this.opened.set(path, project);
    return project;
  }

  /** Reads what other terminals changed, in every project. */
  async refresh(): Promise<void> {
    // All of them share one look at the disk, which begins only after each has noted what it knows already.
    let reading: Promise<Run[]> | undefined;
    const runsOf = async (path: string) => (await (reading ??= this.options.store.all())).filter(({ repoRoot }) => repoRoot === path);
    await Promise.all([...this.opened.values()].map(({ path, workspace }) => workspace.refresh(() => runsOf(path))));
    const { changes } = this;
    const known = await this.read();
    // What was read is out of date if this process has changed the list in the meantime.
    if (this.changes === changes) {
      this.known = known;
      // The user can turn this on and off in another window, or through Claude.
      for (const project of this.opened.values()) {
        project.startsIdeas = this.startsIdeas(project.path);
        project.autoMode = this.autoMode(project.path);
        project.trustsHandover = this.trustsHandover(project.path);
      }
    }
    // Others may have added to it by hand.
    if (this.rootBacklog) this.across = await this.rootBacklog.list().catch(() => this.across ?? []);
    await Promise.all(
      this.known
        .filter(({ path }) => !this.opened.has(path))
        .map(async ({ path }) => {
          const isMissing = await access(path).then(() => false, () => true);
          this.closed.set(path, { isMissing, runs: await Promise.all((await runsOf(path)).map((run) => savedView(this.options.store, run))) });
        }),
    );
    this.emit();
  }

  /** The name of a project of the root, as an idea across projects has it. */
  acrossName = (path: string) => projectName(this.options.root ?? this.options.around, path);

  /** Keeps an idea that affects several projects in the backlog of the root. Returns its id. */
  async keepAcross(idea: string, paths: string[], title?: string): Promise<string> {
    const { root } = this.options;
    if (!this.rootBacklog || root === undefined) throw new UserError("Ideas across projects belong to the folder that holds them. Start agentx there, and not in a project.");
    const { id } = await this.rootBacklog.add(idea, paths.map((path) => projectName(root, path)), title);
    await this.refresh();
    return id;
  }

  /** Forgets an idea of the root that nobody has started. */
  async dropAcross(id: string): Promise<void> {
    if (!this.rootBacklog) return;
    const one = (await this.rootBacklog.list()).find((other) => other.id === id);
    if (one?.runs) throw new UserError("This idea has started. Its runs are in the projects, and only they can be changed.");
    await this.rootBacklog.remove(id);
    await this.refresh();
  }

  /**
   * Starts an idea of the root: one run in each project that it affects. Each run is asked and approved on its own, and knows the other projects.
   * Returns the runs by project.
   */
  async startAcross(id: string): Promise<Record<string, string>> {
    const { root } = this.options;
    const one = (await this.rootBacklog?.list())?.find((other) => other.id === id);
    if (!this.rootBacklog || root === undefined || !one) throw new UserError("This idea is not in the backlog of the root any more.");
    if (one.runs) throw new UserError("This idea has started already. Its runs are in the projects.");
    // Before the first run starts, so that nothing is left half done.
    const targets = await Promise.all(
      one.projects.map(async (name) => {
        const path = projectPath(root, name);
        if (!(await projectAt(path).catch(() => undefined))) throw new UserError(`${name} is not a git repository, or it is gone. Nothing was started.`);
        return { name, path };
      }),
    );
    const runs: Record<string, string> = {};
    try {
      for (const { name, path } of targets) {
        const { workspace } = await this.open(path);
        runs[name] = await workspace.start(one.idea, one.title, acrossOf(root, one, path));
      }
    } catch (error) {
      // What did start is not lost, and the idea knows about it.
      if (Object.keys(runs).length > 0) await this.rootBacklog.started(id, runs);
      const left = targets.map(({ name }) => name).filter((name) => !(name in runs));
      throw new UserError(`${(error as Error).message}\nStarted in ${Object.keys(runs).join(", ") || "none of them"}. Not started in ${left.join(", ")}.`);
    }
    await this.rootBacklog.started(id, runs);
    await this.refresh();
    return runs;
  }

  /** Looks for repositories to offer. */
  async search(): Promise<void> {
    const { folder: searched, found } = await findRepositories(this.options.around);
    this.found = { folder: searched, paths: found };
    this.emit();
  }

  /** Takes a project off the list. Its folder and its runs stay. */
  async forget(path: string): Promise<void> {
    const project = this.opened.get(path);
    if (project) {
      const { workspace, questions } = project;
      const isAtWork = workspace.current().runs.some(({ state }) => state !== "idle" && state !== "elsewhere") || questions.current().some(({ work }) => work);
      if (isAtWork) throw new UserError(`agentx is still working in ${project.name}. Pause its runs first.`);
      this.opened.delete(path);
      this.opening.delete(path);
      await Promise.all([workspace.close(), questions.close()]);
    }
    await this.change((known) => known.filter((other) => other.path !== path));
    this.emit();
  }

  /** Stops everything in every project. Resolves once all of it is saved. The first call decides how the runs are left. */
  close(leaving: Leaving = "pause"): Promise<void> {
    this.isClosed = true;
    return (this.closing ??= Promise.all([this.questions.close(), ...[...this.opened.values()].flatMap(({ workspace, questions }) => [workspace.close(leaving), questions.close()])]).then(() => undefined));
  }

  private file = () => join(this.options.home, "projects.json");

  private async read(): Promise<Known[]> {
    try {
      return JSON.parse(await readFile(this.file(), "utf8")) as Known[];
    } catch {
      return this.fromRuns();
    }
  }

  /** The projects from before agentx kept a list. */
  private async fromRuns(): Promise<Known[]> {
    const newest = new Map<string, string>();
    for (const { repoRoot, updatedAt, isQueued, isLater, handover } of await this.options.store.all()) {
      // Another AI tool named this project, not the user.
      if (isQueued || (isLater && handover?.isTool)) continue;
      if (updatedAt > (newest.get(repoRoot) ?? "")) newest.set(repoRoot, updatedAt);
    }
    const known = await Promise.all([...newest].map(async ([path, openedAt]) => ((await access(path).then(() => true, () => false)) ? [{ path, openedAt }] : [])));
    return known.flat().sort((a, b) => b.openedAt.localeCompare(a.openedAt));
  }

  /** One change after the other, so that none of them gets lost. */
  private change(how: (known: Known[]) => Known[]): Promise<void> {
    const changing = this.changing.then(() => this.write(how));
    this.changing = changing.catch(() => undefined);
    return changing;
  }

  /** Reads the list again first, because another terminal may have added to it. */
  private async write(how: (known: Known[]) => Known[]) {
    const known = how(await this.read());
    await mkdir(dirname(this.file()), { recursive: true });
    // Write then rename, so a crash never leaves half a file.
    const draft = `${this.file()}.${process.pid}.tmp`;
    await writeFile(draft, JSON.stringify(known, null, 2));
    await rename(draft, this.file());
    this.known = known;
    this.changes += 1;
  }
}

/** What each project is called where all of them are listed, by its path. Two folders can have the same name. */
export const labelsOf = (projects: Pick<ProjectView, "path" | "name">[]): Map<string, string> =>
  new Map(projects.map(({ path, name }) => [path, projects.filter((other) => other.name === name).length > 1 ? path : name]));

const nameOf = (path: string) => basename(path) || path;
