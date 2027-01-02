import { readFile, realpath, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { builderAgent, combineAgent, conflictAgent, docsAgent, firstTestsAgent, firstTestsFailedAgent, instructionsFor, labelOf, maxQuestions, memoryAgent, mostFiles, ownAgent, planReviewerAgent, planText, plannerAgent, promptOf, reviewerAgent, securityAgent, specAgent, taskAgent, testerAgent, type AgentCall, type Change, type ContextPart, type EarlierReview, type Pack } from "./agents.js";
import { categoriesOf, categoryOf } from "./category.js";
import { changeSettings, configFile, isSetupFile, loadConfig, readSettings, rulesIn, type Config } from "./config.js";
import { coverageFile, newLineCoverage, readLcov } from "./coverage.js";
import { experimentalNote } from "./experimental.js";
import { addedDependencies, changedDependencies, isDocument, isGenerated, isLockFile, isManifest, isTestFile, looksOutside, onlyDocsChanged, tail, testEvidence } from "./gates.js";
import { hasUncommittedChanges, inCleanCopy, startingPoint, Worktree } from "./git.js";
import { readGuidelines, type Guideline } from "./guidelines.js";
import { correctionsOf, currentTests, failedBefore, filesOf, firstEvidence, isExpected, openTests, readBefore, readFirst, shownBy, shownCriteria, shownEvidence, takeTests, testsFor, whyNotRight } from "./first-tests.js";
import type { Forge, HostCheck, Remark } from "./forges/forge.js";
import { earlierRuns, earlierText } from "./earlier.js";
import { changeNotes, isAbout, isMemoryFile, isOutdated, likelyNotes, memoryFolder, noteFile, parseNote, readNotes, type Note } from "./memory.js";
import { clock, describeLimit, engineName, enginesFor, goesOnAt, mostTries, onFirstFree, type AiTools } from "./limits.js";
import { shortenForAgent } from "./models/context-mode.js";
import { toolNames } from "./models/names.js";
import { AgentStopped, cliNames, LimitReached, type AgentResult, type Ask, type AskAnswer, type Engine, type Limit, type Tool } from "./models/provider.js";
import { canAlwaysAllow, isDownload, offered, scriptsIn, steersDownloads } from "./outside.js";
import { decideTrial, noteTrial } from "./practice.js";
import { clearPictures, failedToShow, isShown, picturesFolder, readable, resultEvidence, resultSections, showLimit, takePictures, whatToShow } from "./result.js";
import { installedTools, isNewProject } from "./project.js";
import { needsSecurityReview, notNeeded } from "./risk.js";
import { secretsIn } from "./secrets.js";
import { judge, type Verdict } from "./safeguards.js";
import { timedStep } from "./outcomes.js";
import { Places, type Place } from "./places.js";
import { describeEdit } from "./plan-edit.js";
import { isPlanFile, plansFolder, writePlan } from "./plans.js";
import { compiles, Reuse } from "./reuse.js";
import type { CommandRunner } from "./shell.js";
import { describeShortened, readShortened, whyNotShortened, withoutNote } from "./shortener.js";
import { describeSizes, docsOnlyText, estimatesFor, hasCoverageTarget, hasTester, isDocsOnly, reviews, reviewsFor, roughly, sizeOf, stepsFor, tokensUsed, type ReviewId } from "./size.js";
import { hostGate, mostFailures, newRemarks, remarkLine, remarksText, taken, untilNews, waitForChecks } from "./requests.js";
import { currentStep, gatesOf, reviewReports, stepOf, type OwnStep, type Step } from "./steps.js";
import { Stopwatch } from "./stopwatch.js";
import type { RunStore } from "./store.js";
import { builtText, changeTasks, isPlanning, isSplit, keepTasks, nextTask, readyTasks, renewTasks, tasksFor, taskText, withTasks, type TaskChange } from "./tasks.js";
import { cleanTitle, giveTitle, keepName, type Title } from "./titles.js";
import {
  addUsage,
  subtractUsage,
  isFinished,
  noUsage,
  riskKinds,
  runSizes,
  requestOn,
  specSchema,
  UserError,
  type Action,
  type Advice,
  type CriterionResult,
  type Estimate,
  type BuildReport,
  type Conflict,
  type BuildWithTestsReport,
  type FinalStage,
  type FirstTest,
  type Fixer,
  type Fixes,
  type Gate,
  type Learning,
  type MemoryReport,
  type NeedsUser,
  type OwnStage,
  type OutsideCommand,
  type PlanReview,
  type Problem,
  type ReviewReport,
  type Run,
  type RunSize,
  type RunTask,
  type Shown,
  type SmallReviewReport,
  type Spec,
  type Stage,
  type ToShow,
  type StopReason,
  titleOf,
  type Turn,
  type Usage,
} from "./types.js";

/** How long a command may take that agentx tries in the sandbox before it asks the user, in milliseconds. */
const insideLimit = 5 * 60_000;

/** Something the user has to decide before the run can go on. */
export interface Decision {
  title: string;
  /** One line of good news, shown right under the title where it cannot be scrolled out of sight. */
  verdict?: string;
  /** Lines of context. A line that starts with "# " is a heading. */
  body?: string;
  /** What to read before choosing, in separate blocks. */
  sections?: Section[];
  /** What only some users want to read. Shown when they ask for it. */
  details?: Section[];
  /** Set when the user decides about the plan. It takes the place of the body. */
  plan?: Plan;
  /** A command that one of the options runs with the user's normal access. Always shown in full. */
  asUser?: string;
  options: DecisionOption[];
  /** What counts as the answer when the user has given none by then. Only for a choice that they can still change later. */
  otherwise?: { at: string; id: string };
  /** The option that is selected at first. Without it, that is the first one. */
  now?: string;
}
/** One block of text with a heading. */
export interface Section {
  title: string;
  text?: string;
  items?: string[];
  /** What a program printed, shown as it is. */
  output?: string;
  /** Set when the whole block is good or bad news. */
  tone?: "good" | "bad";
}
export interface Plan {
  spec: Spec;
  /** Approving also lets the setup command run with the user's normal access. */
  commands: { setup: string | null; test: string | null; /** What else the project's settings have agentx run, with a name in front. */ others?: string[] };
  /** What the user should know before approving. */
  notes: string[];
  /** What each size would mean for this run. The spec has the proposed one. */
  sizes: Record<RunSize, SizeChoice>;
}
export interface SizeChoice {
  /** What a run of this size does. */
  does: string;
  estimate: Estimate;
}
export interface DecisionOption {
  id: string;
  label: string;
  /** The user types a text along with this option. */
  asksForText?: boolean;
  /** Set on the option that the agent would choose. */
  recommended?: { why: string };
  /** The user edits the plan, and the answer carries the new spec. */
  editsPlan?: boolean;
  /** The folder to open the user's shell in. The question stays open meanwhile. */
  opensShell?: string;
}
export interface Answer {
  id: string;
  text: string;
  /** The plan as the user has edited it. */
  spec?: Spec;
  /** The AI tool that passed it on for the user. */
  by?: string;
  /** Set when the time for the user's answer was over. */
  isOtherwise?: true;
  /** The size that the user wants for the run, when they decide about the plan. */
  size?: RunSize;
}

/** Whatever shows the run to the user. */
export interface Host {
  update(run: Run): void;
  /** With the id of the task that the agent works on, when there are several. */
  activity(who: string, line: string, action?: Action, task?: string): void;
  /** Asks the user. When the signal comes first, the question is taken back, and the answer is `withdrawnAnswer`. */
  decide(decision: Decision, withdrawn?: AbortSignal): Promise<Answer>;
}

/** Stands for no answer, because the question did not fit any more. */
export const withdrawnAnswer: Answer = { id: "withdrawn", text: "" };

export interface Dependencies {
  config: Config;
  store: RunStore;
  provider: AiTools;
  commands: CommandRunner;
  /** Left out for a project that is only on this machine. Its changes are merged there. */
  forge?: Forge;
  host: Host;
  signal: AbortSignal;
  /** Whether the user has turned on auto mode for this project. Asked when it matters, because it can change while a run waits. */
  autoMode?(): Promise<boolean>;
  /** Whether auto mode also acts on work that a tool of the user handed over. Only asked in auto mode. */
  trustsHandover?(): Promise<boolean>;
}

type WorkStage = Exclude<Stage, OwnStage | FinalStage>;
const isOwn = (stage: Stage) => stage.startsWith("own:");

const isOwnBefore = (steps: Step[], id: string, other: string) => {
  const position = steps.findIndex((step) => step.id === id);
  return position !== -1 && position < steps.findIndex((step) => step.id === other);
};

/** How one of the user's own steps went. */
interface OwnResult {
  passed: boolean;
  summary: string;
  problems: string[];
  notes?: string;
  /** What to tell the builder when the user refused something that the step added. */
  refused?: string;
  /** Whether the cause could lie outside the project. */
  isOutside?: boolean;
  /** Set when it only passed because the user leaves it as it is. */
  isUnsure?: boolean;
}

/** How often the plan reviewer of auto mode reads a plan: once to judge it, and once more after the spec agent has answered its concerns. */
const maxPlanReviews = 2;

/** Where each of them does the fixing, in the order in which their steps come. */
const fixStages: [Fixer, WorkStage][] = [
  ["builder", "build"],
  ["tester", "test"],
  ["docs-writer", "docs-writer"],
  ["reviewer", "review"],
];

/** The option with which the user answers a question about the plan in their own words. */
export const ownAnswer = "own";

/** What test runners leave behind when an agent uses them. Many projects ignore these already. */
const testCaches = ["__pycache__/", ".pytest_cache/", ".mypy_cache/", ".ruff_cache/", ".coverage", ".nyc_output/", `/${picturesFolder}/`];

/** How often the tests are written or corrected before the build goes on with what there is. */
const mostFirstRounds = 2;

/** Which stage checks something again, by the name of its gate. The user's own steps have a stage of their own. */
const gateStages: Record<string, Stage> = { tests: "test", acceptance: "test", "coverage-target": "test", result: "review", "docs-writer": "docs-writer", [hostGate]: "merge", ...Object.fromEntries(Object.keys(reviews).map((id) => [id, "review"])) };

const stageOf = (gate: string): Stage => gateStages[gate] ?? `own:${gate}`;

const leaveOption = { id: "leave", label: "Go on, and leave it as it is" };

/** What a check says that the user has let through. */
const leftEvidence = (command: string) => `"${command}" fails, as it did before the change. You chose to leave it`;

/** The option to merge although the checks of the code host do not pass. */
const withoutHost = (forge: string) => ({ id: "without-host", label: `Go on without the checks on ${forge}` });

/** How often the builder tries to bring the change together with new commits before the user is asked. */
const mostMergeTries = 2;

/** How often the work goes back for the same step before the user has to decide. From the second time on, the planner puts it right. */
export const maxRetries = 5;

export function newRun(options: Pick<Run, "id" | "idea" | "repoRoot" | "baseBranch" | "handover" | "isQueued" | "title" | "across"> & { home: string }): Run {
  const { id, idea, title, repoRoot, baseBranch, home, handover, isQueued, across } = options;
  const now = new Date().toISOString();
  return {
    id,
    idea,
    ...(title && { title }),
    repoRoot,
    baseBranch,
    baseSha: "",
    branch: `agentx/${id}`,
    worktree: join(home, "worktrees", id),
    createdAt: now,
    updatedAt: now,
    stage: "prepare",
    ...(across && { across }),
    ...(handover && { handover }),
    ...(isQueued && { isQueued }),
    interview: [],
    requests: [],
    attempt: 1,
    builds: [],
    approvedAdditions: [],
    criteria: [],
    gates: {},
    sessions: {},
    usage: {},
  };
}

/** What has to be fixed after a review, if anything. */
type Reviewed = { evidence: string; fixes: Fixes } | undefined;

interface AgentExtra {
  /** A conversation to go on with. */
  session?: string | undefined;
  readable?: string[];
  /** Where it works, if not in the run's own folder. */
  place?: Place;
  task?: RunTask;
  /** What it does, when several agents that change nothing work in the same folder. */
  review?: ReviewId;
}

/** What came out of a builder's work. */
interface Built {
  output: BuildReport | BuildWithTestsReport;
  conversation: Conversation;
  /** Tests that it has corrected, with a reason. */
  corrected: string[];
  /** Tests that it changed without one. */
  putBack: string[];
  /** Set when all new tests for its work passed at the end. */
  isShown?: true;
}

/** What a builder can go on with later. Only in the folder where it started. */
type Conversation = Pick<RunTask, "session" | "folder">;

/**
 * Moves one run through its stages. The run is saved after each stage, so a stage that was
 * interrupted runs again from its start when the run is resumed.
 */
export class Pipeline {
  private worktree!: Worktree; // Set by the first stage, or on resume.
  private notes: string[] = [];
  /** Read once, unless the run catches up with a newer base. */
  private guidelines?: { commit: string; found: Guideline[] };
  private saving: Promise<unknown> = Promise.resolve();
  private readonly reuse: Reuse;
  /** Where builders work at the same time. */
  private readonly places: Places;
  /** The work of several builders is put together one after the other. */
  private landing: Promise<unknown> = Promise.resolve();
  private asking: Promise<unknown> = Promise.resolve();
  /** What strangers wrote on the pull request. Only shown to the user. */
  private leftAlone: Remark[] = [];
  /** Who has asked for changes on the pull request, and has not approved since. */
  private requested: string[] = [];
  /** Set when the user wants to wait until the usage limit is over. */
  private pausesAtLimit = false;
  /** How often the run has gone on by itself, until an agent gets its work done. */
  private tries = 0;
  /** Set when builders cannot work at the same time here. */
  private isInTurn = false;
  private onTasksChanged = () => {};
  private readonly watch: Stopwatch;

  constructor(
    readonly run: Run,
    private readonly deps: Dependencies,
  ) {
    const { store, commands, signal } = deps;
    this.watch = new Stopwatch(run);
    this.reuse = new Reuse({ run, folder: store.reuseFolder, signal, isShared: !commands.hasSandbox, say: this.say });
    this.places = new Places({ run, runDir: store.dir(run.id), commands, reuse: this.reuse, signal, say: this.say, save: () => this.save() });
  }

  async start(): Promise<void> {
    const { run, deps } = this;
    delete run.error;
    this.tries = run.goesOn?.tries ?? 0;
    delete run.goesOn;
    if (run.stage === "prepare") run.stops ??= [];
    this.watch.at(timedStep(run));
    // Plans from before agentx had categories do not name one.
    if (run.spec) run.spec.category ??= "";
    if (run.spec) run.spec.size ??= "medium";
    if (run.spec) run.spec.sizeReason ??= "it was planned before runs had sizes";
    if (run.spec) run.spec.risks ??= [];
    if (run.spec) run.spec.tasks ??= [];
    if (run.feedback) run.fixes ??= { builder: run.feedback };
    delete run.feedback;
    if (!isFinished(run)) {
      // The user may have changed the steps since the run was saved.
      this.setSteps();
      if (this.position(currentStep(run)) === -1) run.stage = run.builds.length > 0 ? "test" : "build";
    }
    this.setTasks();
    try {
      if (run.stage !== "prepare" && !isFinished(run)) await this.openWorktree();
      if (run.reopened) await this.takeUpAgain(run.reopened);
      const hasLeftovers = ["solve", "first-tests", "build", "test", "docs-writer", "review"].includes(run.stage) || isOwn(run.stage);
      if (hasLeftovers && this.stoppedIn(run.worktree)?.stage !== run.stage) await this.worktree.discard();
      while (!isFinished(run)) {
        deps.signal.throwIfAborted();
        deps.host.update(run);
        this.takeMessages();
        this.takeTasks();
        this.watch.at(timedStep(run));
        await this.dropOutdated();
        if (!(await this.mayGoOn())) run.stage = await this.cancel();
        else run.stage = isOwn(run.stage) ? await this.own(stepOf(run.stage)) : await this.stages[run.stage as WorkStage]();
        await this.save();
      }
      this.watch.at();
      if (run.messages?.length) this.say(`This came too late for the run: ${run.messages.join(" ")}`);
    } catch (error) {
      if (!deps.signal.aborted) {
        const message = error instanceof Error ? error.message : String(error);
        run.error = error instanceof UserError ? message : `Unexpected error: ${message}`;
        if (error instanceof LimitReached && this.tries < mostTries) run.goesOn = { at: goesOnAt(error.limit.until, this.tries), because: "limit", tries: this.tries + 1 };
        // A run that goes on by itself does not need the user.
        if (!run.goesOn) this.needsHelp(error instanceof LimitReached ? "limit" : "error");
      }
      this.watch.at();
      for (const gate of Object.values(run.gates)) if (gate.status === "running") gate.status = "waiting";
      for (const task of run.tasks ?? []) {
        if (task.state !== "working") continue;
        task.state = "waiting";
        if (run.error) task.problem = run.error;
      }
      await this.save();
    }
  }

  /** Something else comes first now, so what stopped agents have left does not fit any more. */
  private async dropOutdated() {
    const { run } = this;
    // A merge that was not finished. It starts over when the run gets there again.
    if (run.conflict && run.stage !== "merge") await this.dropConflict();
    for (const { path } of (run.stopped ?? []).filter(({ stage }) => stage !== run.stage)) {
      // The other folders are cleared before the next builder starts there.
      if (path === run.worktree) await this.drop(this.home);
      else this.forget(path);
    }
  }

  /** Takes in something that the user says while the run is at work. It is saved with the step that is going on. */
  tell(text: string) {
    (this.run.messages ??= []).push(text);
  }

  /** Changes the tasks of the run while it is at work. Returns what to tell the user. */
  async change(change: TaskChange): Promise<string> {
    const told = changeTasks(this.run, change);
    this.onTasksChanged();
    await this.save();
    return told;
  }

  /** Puts a title in the place of a long text that the user typed. */
  async giveTitle(text: string, title: Title): Promise<void> {
    if (giveTitle(this.run, text, title)) await this.save();
  }

  /** Gets the tasks ready for the builders, also those of a run that was interrupted or that is from before there were tasks. */
  private setTasks() {
    const { run } = this;
    if (isFinished(run) || isPlanning(run)) return;
    if (!run.tasks) {
      const [first] = run.builds;
      if (first) first.task = "T1";
      run.tasks = tasksFor(run).slice(0, 1).map((task) => ({ ...task, state: first ? "done" : "waiting" }));
    }
    for (const task of run.tasks) {
      if (task.state === "working") task.state = "waiting"; // A crash has left it like that.
      delete task.asks;
      if (run.problem?.task !== task.id) delete task.problem;
    }
  }

  /** Goes back to the build when the user has added a task after it. */
  private takeTasks() {
    const { run } = this;
    if (!nextTask(run.tasks) || this.position(stepOf(run.stage)) <= this.position("build")) return;
    // Something is missing in what the safeguards have judged.
    decideTrial(run, "change");
    this.reopen();
    run.stage = "build";
  }

  /** Changes the course of the run to what the user has said since the last step. */
  private takeMessages() {
    const { run } = this;
    const text = run.messages?.join("\n\n");
    // Between the approval of the plan and the build there is nobody who could take it in.
    if (text && this.isTestFirst && run.builds.length === 0 && ["first-tests", "build"].includes(run.stage)) {
      delete run.messages;
      delete run.problem;
      run.requests.push(text);
      this.learn("decision", `Before anything was built, the user asked: ${text}`);
      if (run.firstTests) this.tellFirstTests(`The user asks for this change:\n${text}`);
      run.stage = "first-tests";
      return;
    }
    if (!text || run.stage === "prepare" || run.stage === "baseline" || ((isOwn(run.stage) || run.stage === "solve") && run.builds.length === 0)) return;
    delete run.messages;
    if (run.stage === "spec" || run.stage === "approve") run.stage = this.changePlan(text, "While the plan was made");
    else run.stage = this.changeWork(text, "While the change was made");
  }

  private changePlan(text: string, when: string): Stage {
    this.run.interview.push({ question: "The user asked for this change to the draft spec:", answer: text });
    delete this.run.planProblem?.isCommands;
    this.learn("decision", `${when}, the user asked: ${text}`);
    return "spec";
  }

  private changeWork(text: string, when: string): Stage {
    const { run } = this;
    const before = run.fixes?.builder;
    decideTrial(run, "change");
    delete run.problem;
    run.fixes = { ...run.fixes, builder: `${before ? `${before}\n\n` : ""}The user asks for this change:\n${text}` };
    run.requests.push(text);
    this.learn("decision", `${when}, the user asked: ${text}`);
    this.reopen();
    return "build";
  }

  /** The user wants more than what was planned, so what was checked and estimated no longer counts. */
  private reopen() {
    const { run } = this;
    this.checkAllAgain();
    this.startCounting();
    if (run.tokenLimit !== undefined) run.tokenLimit = Math.max(run.tokenLimit, tokensUsed(run) + this.tokenStep);
  }

  private get isPastLimit() {
    const { run } = this;
    return run.tokenLimit !== undefined && tokensUsed(run) > run.tokenLimit;
  }

  /** How many tokens past its limit a run may go before the user is asked again. */
  private get tokenStep() {
    // Without any margin the next question would come after every single step.
    return ((this.run.estimate?.tokens ?? 0) * Math.max(10, this.deps.config.tokenMargin)) / 100;
  }

  /** Whether the next stage has an agent at work. The end of a run is near enough to not stop for it. */
  private get spendsTokens() {
    const { stage, problem } = this.run;
    if (stage === "solve") return problem !== undefined && !problem.advice && !problem.isLast && (!problem.needsUser || this.isDoubtful(problem));
    if (isOwn(stage)) return this.steps[this.position(stepOf(stage))]?.kind === "agent";
    return ["first-tests", "build", "docs-writer", "review"].includes(stage) || (stage === "test" && hasTester(this.run));
  }

  /** Asks the user once a run has used much more than they were told. Returns false when they end it. */
  private async mayGoOn(): Promise<boolean> {
    const { run } = this;
    const used = tokensUsed(run);
    if (!run.estimate || !this.isPastLimit || !this.spendsTokens) return true;
    const { tokens, runs } = run.estimate;
    const sentBack = run.builds.filter(({ task }) => !task).length + (run.stage === "build" && !nextTask(run.tasks) ? 1 : 0);
    const next = run.stage === "solve" ? "to find the cause of a problem" : (run.steps?.find(({ id }) => id === stepOf(run.stage))?.label ?? "");
    const answer = await this.decide({
      title: "This run needs more tokens than expected. Go on?",
      sections: [
        {
          title: "Where it stands",
          items: [
            `It has used ${roughly(used)}. You approved it at ${roughly(tokens)}${runs === 0 ? ", which was a first guess" : ""}.`,
            `The next step is ${next}.`,
            ...(sentBack > 0 ? [`The work has gone back to the builder ${count(sentBack, "time")}.`] : []),
          ],
        },
      ],
      options: [
        { id: "continue", label: `Go on, and ask again after ${roughly(this.tokenStep)} more` },
        { id: "always", label: "Go on without asking again" },
        { id: "cancel", label: "Cancel the run" },
      ],
    }, "tokens");
    if (answer.id === "cancel") return false;
    if (answer.id === "always") delete run.tokenLimit;
    else run.tokenLimit = used + this.tokenStep;
    await this.save();
    return true;
  }

  /** The changes made so far, for the user to look at. */
  async currentDiff(): Promise<string> {
    return this.worktree ? this.worktree.currentDiff(this.run.baseSha).catch(() => "") : "";
  }

  /** One at a time, because the user can change the tasks while a step is being saved. */
  private save(): Promise<void> {
    this.watch.look();
    const saved = this.saving.then(() => this.deps.store.save(this.run));
    this.saving = saved.catch(() => undefined);
    return saved.then(() => this.deps.host.update(this.run));
  }

  /**
   * Asks the user something, and waits for the answer.
   * @param why Set when this is not one of the decisions that are always up to the user: the plan, additions, and the merge.
   */
  private decide(decision: Decision, why?: StopReason, withdrawn?: AbortSignal): Promise<Answer> {
    if (why) this.needsHelp(why);
    return this.watch.asking(() => this.deps.host.decide(decision, withdrawn));
  }

  private needsHelp(why: StopReason) {
    this.run.stops?.push({ at: new Date().toISOString(), why });
  }

  private get hasRemote() {
    return this.deps.forge !== undefined;
  }

  private say = (line: string, action?: Action) => this.deps.host.activity("agentx", line, action);

  /** Tells the user what came out of a piece of work. */
  private outcome = (who: string, text: string, task?: string) => this.deps.host.activity(who, text, { kind: "finish", target: text }, task);

  private readonly stages: Record<WorkStage, () => Promise<Stage>> = {
    prepare: () => this.prepare(),
    spec: () => this.spec(),
    approve: () => this.approve(),
    baseline: () => this.baseline(),
    solve: () => this.solve(),
    "first-tests": () => this.firstTests(),
    build: () => this.build(),
    test: () => this.test(),
    "docs-writer": () => this.docs(),
    review: () => this.review(),
    merge: () => this.merge(),
  };

  /** The steps that this run takes. */
  private get steps() {
    const { run, deps } = this;
    return stepsFor(sizeOf(run), deps.config.steps, isDocsOnly(run)).filter(({ id }) => id !== "first-tests" || (run.isTestFirst ?? (isPlanning(run) && this.canTestFirst)));
  }

  /** In a new project there is nothing yet that a test could run in, so its tests come after the build. The planner can also choose that. */
  private get canTestFirst() {
    return this.deps.config.testFirst && !this.run.isNew && !this.run.noNewTest && !this.run.buildFirst && !isDocsOnly(this.run);
  }

  private get isTestFirst() {
    return this.position("first-tests") !== -1;
  }

  private setSteps() {
    this.run.steps = this.steps.map(({ id, label, kind }) => ({ id, label, kind }));
  }

  private position = (step: string) => this.steps.findIndex(({ id }) => id === step);

  /** The stage that follows a step, which can be one of the user's own. */
  private after(step: string): Stage {
    this.forgetTries(step);
    return this.next(step);
  }

  /** It works now, so what comes up here later is a new problem. */
  private forgetTries(step: string) {
    const { run } = this;
    if (run.tries) run.tries = run.tries.filter(({ stage }) => stepOf(stage) !== step);
    if (!run.tries?.length) delete run.sessions.planner;
  }

  private next(step: string): Stage {
    const next = this.steps[this.position(step) + 1]!;
    return next.kind === "built-in" ? (next.id as Stage) : `own:${next.id}`;
  }

  private async prepare(): Promise<Stage> {
    const { run } = this;
    this.say(`Making a separate copy of ${run.baseBranch} to work in`);
    if (!run.baseSha) {
      const { sha, unpushed } = await startingPoint(run.repoRoot, run.baseBranch, this.hasRemote);
      run.baseSha = sha;
      if (await isNewProject(run.repoRoot, sha)) run.isNew = true;
      if (unpushed > 0) {
        this.notes.push(`Your ${run.baseBranch} has ${count(unpushed, "commit")} not on ${this.deps.forge!.name} yet. They will be part of the ${requestOn(this.deps.forge!.name)}.`);
      }
      if (await hasUncommittedChanges(run.repoRoot)) {
        this.notes.push("Your uncommitted changes are not part of this run. Commit them first if the work depends on them.");
      }
      await this.save();
    }
    await this.openWorktree();
    return "spec";
  }

  private async openWorktree() {
    const { run, deps } = this;
    this.worktree = await Worktree.open({
      repoRoot: run.repoRoot,
      path: run.worktree,
      branch: run.branch,
      base: run.baseSha,
      runDir: deps.store.dir(run.id),
    });
  }

  /** Runs one agent and records what it used. Has another AI tool go on when the agent's own one is used up. */
  private async agent<T>(name: string, call: AgentCall<T>, extra: AgentExtra = {}): Promise<AgentResult<T>> {
    const { run, deps } = this;
    const { task, review, place = this.home } = extra;
    const stopped = this.stoppedIn(place.path, review);
    // Something else comes first now, so what the stopped agent has left does not fit any more.
    if (stopped && (stopped.agent !== name || stopped.task !== task?.id)) await this.drop(place);
    const { runWith, model } = deps.config.agents[name]!;
    const own = { runWith, model };
    for (;;) {
      const backups = run.backups ?? deps.config.backups;
      try {
        const result = await onFirstFree(deps.provider, enginesFor(own, backups ?? []), (engine, instead) => this.agentOn(engine, name, call, extra, instead));
        this.forget(place.path, review);
        this.tries = 0;
        return result;
      } catch (error) {
        // Nothing waits for the memory agent.
        if (!(error instanceof LimitReached) || name === "memory") throw error;
        // The user can take a long time to answer, or close agentx.
        await this.save();
        if (backups || !(await this.askAboutLimit(name, own, error.limit, task))) throw error;
      }
    }
  }

  /** Has an agent work on one AI tool. */
  private async agentOn<T>(engine: Engine, name: string, call: AgentCall<T>, { session: usual, readable, place = this.home, task, review }: AgentExtra, instead?: Limit) {
    const { run, deps } = this;
    const { effort, tools: added } = deps.config.agents[name]!;
    const tools: Tool[] = [...new Set([...call.tools, ...added])];
    const because = instead && describeLimit(instead);
    const part = task?.id ?? review;
    deps.host.activity(name, "Starting", undefined, part);
    if (because) deps.host.activity(name, `Works with ${engineName(engine)}. ${because}`, undefined, part);
    const { context: given, ...job } = call;
    const stopped = this.stoppedIn(place.path, review);
    const isSame = stopped?.session !== undefined && stopped.runWith === engine.runWith;
    const files = stopped && tools.includes("edit") ? await place.worktree.changedFiles() : [];
    const context = [...given, ...(stopped ? stoppedPart(isSame, files) : [])];
    // Another tool does not know the conversation.
    const isKnown = usual !== undefined && (run.usage[usual]?.runWith ?? engine.runWith) === engine.runWith;
    const instructions = instructionsFor(name, { ...deps.config, steps: this.steps });
    const turn: Turn = {
      agent: name,
      ...(task && { task: task.title }),
      at: new Date().toISOString(),
      given: [{ label: "Its job and rules", text: instructions }, ...context].map(({ text, ...part }) => ({ ...part, tokens: estimateTokens(text) })),
      read: [],
      usage: noUsage,
      on: engine,
      ...(because && { because }),
    };
    (run.turns ??= []).push(turn);
    deps.host.update(run);
    /** The conversation, as soon as there is one. */
    let talk: string | undefined;
    const work = async (prompt: string, session?: string): Promise<AgentResult<T>> => {
      const before = { ...run.usage };
      const earlier = turn.usage;
      const count = (id: string, total: Usage) => {
        run.usage[id] = { agent: name, runWith: engine.runWith, ...total };
        // The total is of the whole conversation, which can have started in an earlier turn.
        turn.usage = addUsage(earlier, subtractUsage(total, before[id] ?? noUsage));
      };
      try {
        const result = await this.watch.working(() => deps.provider.run({
          cwd: place.path,
          ...job,
          ...(readable && { readable }),
          ...engine,
          session,
          prompt,
          instructions,
          effort,
          tools,
          checks: this.ownCommands(),
          signal: deps.signal,
          onActivity: (line, action) => {
            if (action?.kind === "read" && !turn.read.includes(action.target)) turn.read.push(action.target);
            deps.host.activity(name, line, action, part);
          },
          onShortened: ({ from, to }) => {
            const { times, ...sum } = turn.shortened ?? { times: 0, from: 0, to: 0 };
            turn.shortened = { times: times + 1, from: sum.from + from, to: sum.to + to };
          },
          onUsage: (id, usage) => {
            talk = id;
            count(id, addUsage(before[id] ?? noUsage, usage));
            deps.host.update(run);
          },
          onAsk: (ask) => this.watch.held(() => this.askForTool(name, engine, ask, task)),
        }));
        count(result.session, result.usage);
        return result;
      } catch (error) {
        if (error instanceof AgentStopped && error.usage) count(error.session, error.usage);
        throw error;
      }
    };
    // Commands can write files, also for an agent that should only look.
    const tidy = async () => {
      if (tools.includes("commands") && !tools.includes("edit")) await place.worktree.discard();
    };
    try {
      const result = await work(promptOf(context), isSame ? stopped.session : isKnown ? usual : undefined).catch((error: unknown) => {
        if (!(error instanceof AgentStopped)) throw error;
        // Starting over would cost all of its work once more.
        this.say(`The ${labelOf(name).toLowerCase()} stopped without a report that can be used, so it goes on from where it was`);
        return work(`You stopped before you had handed over a report that can be used: ${error.message}\nGo on from where you were, and then hand it over.`, error.session);
      });
      await tidy();
      return result;
    } catch (error) {
      const isLimit = error instanceof LimitReached;
      if (isLimit || deps.signal.aborted) await tidy();
      if ((isLimit || deps.signal.aborted) && name !== "memory") {
        // Stopped again before it had said anything, it is still at what it was at the last time.
        const session = isLimit ? error.session : (talk ?? (isSame ? stopped.session : undefined));
        this.forget(place.path, review);
        (run.stopped ??= []).push({ agent: name, path: place.path, ...(task && { task: task.id }), ...(review && { review }), stage: run.stage, runWith: engine.runWith, ...(session && { session }) });
      }
      throw error;
    }
  }

  /** The run's own folder. */
  private get home(): Place {
    return { path: this.run.worktree, worktree: this.worktree };
  }

  private stoppedIn = (path: string, review?: ReviewId) => this.run.stopped?.find((one) => one.path === path && one.review === review);

  /** With a review, only the agent that did it. */
  private forget(path: string, review?: ReviewId) {
    const left = this.run.stopped?.filter((one) => one.path !== path || (review && one.review !== review)) ?? [];
    if (left.length > 0) this.run.stopped = left;
    else delete this.run.stopped;
  }

  /** Throws away what a stopped agent has left. */
  private async drop({ path, worktree }: Place) {
    await worktree.discard();
    this.forget(path);
  }

  /** Does something once nobody else asks the user, because they see one question at a time. */
  private inTurn<T>(work: () => Promise<T>): Promise<T> {
    const done = this.asking.then(() => {
      this.deps.signal.throwIfAborted();
      return work();
    });
    this.asking = done.catch(() => undefined);
    return done;
  }

  /** The agent's AI tool leaves it to the user whether the agent may do something. */
  private async askForTool(who: string, { runWith }: Engine, { what, why, canRemember }: Ask, task?: RunTask): Promise<AskAnswer> {
    if (task) task.asks = true;
    const [tool, agent] = [toolNames[runWith], labelOf(who).toLowerCase()];
    const answer = await this.inTurn(() =>
      this.decide({
        title: `${tool} asks you: may the ${agent} do this?`,
        asUser: what,
        sections: [{ title: `Why ${tool} asks`, text: why }],
        options: [
          { id: "allow", label: "Allow it this time" },
          ...(canRemember ? [{ id: "always", label: `Allow it, and have ${tool} remember that for this project` }] : []),
          { id: "refuse", label: `Do not allow it. The ${agent} goes on without it` },
          { id: "tell", label: `Do not allow it, and tell the ${agent} what to do instead`, asksForText: true },
        ],
      }, "permission"),
    ).finally(() => delete task?.asks);
    if (answer.id === "allow" || answer.id === "always") return { isAllowed: true, remember: answer.id === "always" };
    return { isAllowed: false, ...(answer.text && { text: answer.text }) };
  }

  /** The user has not said yet what happens when an AI tool is used up. Returns whether another one takes over. */
  private async askAboutLimit(who: string, own: Engine, limit: Limit, task?: RunTask): Promise<boolean> {
    if (task) task.asks = true;
    return this.inTurn(async () => {
      // The answer to another builder, which came to the same limit, counts for this one too.
      if (this.run.backups) return true;
      return !this.pausesAtLimit && this.chooseBackups(who, own, limit);
    }).finally(() => delete task?.asks);
  }

  private async chooseBackups(who: string, own: Engine, limit: Limit): Promise<boolean> {
    const { run, deps } = this;
    const ready = await deps.provider.ready();
    const others = cliNames.filter((name) => name !== own.runWith && ready.includes(name));
    if (others.length === 0) return false;
    const other = others.map((name) => toolNames[name]).join(" or ");
    const at = goesOnAt(limit.until, this.tries);
    const answer = await this.decide({
      title: `${describeLimit(limit)}. Go on with ${other}?`,
      body: `The ${labelOf(who).toLowerCase()} was at work. What it has done so far stays. ${other} then gets to see the code of this project.${experimentalNote(...others.map((name) => toolNames[name]))}`,
      details: [{ title: `What ${toolNames[limit.runWith]} said`, output: limit.says }],
      // The user may be away, and by then the first one works again.
      otherwise: { at, id: "pause" },
      options: [
        { id: "once", label: `Go on with ${other} in this run` },
        { id: "always", label: `Do that in every run of this project, also from ${other} to ${toolNames[own.runWith]}` },
        { id: "pause", label: `Wait. The run goes on by itself at ${clock(at)}` },
      ],
    });
    if (answer.id === "pause") {
      this.pausesAtLimit = true;
      return false;
    }
    this.needsHelp("limit");
    // Each agent skips the one that it runs on anyway.
    const all = [...others, own.runWith];
    run.backups = all.map((runWith) => ({ runWith }));
    if (answer.id === "always") {
      try {
        await changeSettings(run.repoRoot, () => ({ ifLimitReached: all }));
        this.say(`Saved in ${configFile}: when a usage limit is reached, the other AI tool goes on`);
      } catch (error) {
        this.say(`Could not save that for other runs: ${(error as Error).message}`);
      }
    }
    return true;
  }

  private async spec(): Promise<Stage> {
    const { run, deps } = this;
    // The run was paused before the user had answered everything.
    if (run.questions?.length) return this.interview();
    const pack = await this.pack();
    const { notes } = pack;
    const runs = await deps.store.list(run.repoRoot);
    const done = earlierRuns(runs, run, pack.touched);
    const background = {
      ...pack,
      categories: categoriesOf(runs).slice(0, 30),
      // Memory that is off means that nothing from earlier runs goes into a plan.
      ...(deps.config.memory && done.length > 0 && { earlier: { text: earlierText(done, runs.filter(({ stage, id }) => stage === "merged" && id !== run.id).length), items: done.map(titleOf) } }),
      notes: likelyNotes(notes, run.idea),
      installed: run.isNew ? await installedTools() : [],
    };
    let { output, session } = await this.agent("spec", specAgent(run, background), { session: run.sessions.spec });
    run.sessions.spec = session;
    // An agent that says nothing usable gets one more try in the same conversation, before the user is bothered.
    if (!output.spec && output.questions.length === 0 && !output.blocked && run.interview.length < maxQuestions) {
      ({ output, session } = await this.agent("spec", specAgent(run, background, true), { session }));
      run.sessions.spec = session;
    }
    if (output.spec) {
      run.spec = withTasks({ ...output.spec, title: keepName(cleanTitle(output.spec.title), run.idea) ?? output.spec.title });
      if (output.noNewTest) run.noNewTest = output.noNewTest;
      else delete run.noNewTest;
      if (output.buildFirst) run.buildFirst = output.buildFirst;
      else delete run.buildFirst;
      if (output.docsOnly) run.docsOnly = output.docsOnly;
      else delete run.docsOnly;
      this.setSteps();
      run.notes = notes.map(({ name }) => name).filter((name) => output.notes.some((given) => given === name || given.endsWith(noteFile(name))));
      const exists = new Set(await this.worktree.allFiles());
      run.files = [...new Set(output.files.map((file) => file.replace(/^\.\//, "").replace(/:\d.*$/, "")))].filter((file) => exists.has(file)).slice(0, mostFiles);
      this.outcome("spec", `Wrote the plan: ${output.spec.title}`);
      return "approve";
    }
    if (output.questions.length === 0 && output.blocked) return this.stoppedPlanning(output.blocked);
    run.questions = output.questions.slice(0, Math.max(1, maxQuestions - run.interview.length));
    if (run.questions.length === 0) throw new UserError("The spec agent returned neither a question nor a spec. Resume to try again.");
    this.outcome("spec", run.questions.length === 1 ? "Has a question for you" : `Has ${run.questions.length} questions for you`);
    await this.save();
    return this.interview();
  }

  /** The spec agent cannot plan because of something that the user may see differently, such as a ticket that says it is on hold. */
  private async stoppedPlanning(why: string): Promise<Stage> {
    const { run } = this;
    this.outcome("spec", "Cannot plan this yet");
    const answer = await this.decide({
      title: "The spec agent cannot plan this yet. Go on anyway?",
      body: why,
      options: [
        { id: "go", label: "Go on and plan it anyway" },
        { id: "wait", label: "Wait. Stop the run here, and resume it when you want it planned" },
        { id: ownAnswer, label: "Something else", asksForText: true },
        { id: "cancel", label: "Cancel the run" },
      ],
    }, "help");
    if (answer.id === "cancel") return this.cancel();
    if (answer.id === "wait") throw new UserError(`Waiting, as you said. ${why}`);
    run.interview.push({ question: `Something stops this work: ${why}`, answer: answer.id === ownAnswer ? answer.text : "Go on and plan it anyway" });
    await this.save();
    return "spec";
  }

  /** Asks the user what the spec agent wants to know, one question after the other. The agent then gets all answers at once. */
  private async interview(): Promise<Stage> {
    const { run, deps } = this;
    const waiting = run.questions ?? [];
    for (const [index, { text, options, why }] of [...waiting].entries()) {
      const left = waiting.length - 1;
      // The first option is the one that the spec agent recommends.
      const isAuto = options.length > 0 && (await deps.autoMode?.()) === true;
      if (isAuto) this.say(`Auto mode: answers "${text}" with the recommended "${options[0]}"`);
      const answer = isAuto ? { id: "0", text: "" } : await this.decide({
        title: text,
        ...(index > 0 || left > 0 ? { body: left > 0 ? `${count(left, "more question")} after this one.` : "This is the last question for now." } : {}),
        options: [
          // A run from an older version was saved without a reason.
          ...options.map((label, option) => ({ id: String(option), label, ...(option === 0 ? { recommended: { why: why ?? "" } } : {}) })),
          { id: ownAnswer, label: "Something else", asksForText: true },
        ],
      });
      const said = answer.id === ownAnswer ? answer.text : options[Number(answer.id)]!;
      run.interview.push({ question: text, answer: said });
      // What agentx chose is not a decision of the user, so later runs do not learn it as one.
      if (!isAuto) this.learn("decision", `Asked "${text}", the user answered: ${said}`);
      waiting.shift();
      await this.save();
    }
    return "spec";
  }

  /** Has the plan changed after the user had approved it. They approve the new one too. */
  private replan(why: string): Stage {
    const { run } = this;
    keepTasks(run);
    run.planProblem = { why };
    // A plan that changes after it was approved is looked at again.
    delete run.planReview;
    delete run.problem;
    delete run.fixes;
    this.startCounting();
    this.learn("failed check", `The plan had to change: ${why}`);
    return "spec";
  }

  private async approve(): Promise<Stage> {
    const { run, deps } = this;
    const spec = run.spec!;
    const { setup, test } = this.commands();
    const estimates = estimatesFor(run, await deps.store.list(run.repoRoot));
    const does = describeSizes({ hasDocs: deps.config.docs && !run.isNew, hasTests: test !== null, isTestFirst: this.canTestFirst, coverageTarget: deps.config.coverageTarget });
    if (spec.tasks.length > 1) does.small = `${does.small} One builder does all of the tasks.`;
    // The user can still choose another size, which takes the whole way.
    if (isDocsOnly(run)) does[spec.size] = docsOnlyText(deps.config.docs && !run.isNew);
    const sizes = Object.fromEntries(runSizes.map((size) => [size, { does: does[size], estimate: estimates[isDocsOnly(run) && size === spec.size ? "small" : size] }])) as Plan["sizes"];
    // The user has said something in the meantime, so the plan is not ready yet.
    if (run.messages?.length) return "approve";
    const notes = [
          ...(run.planProblem ? [`This changed since you approved it. The reason: ${run.planProblem.why}`] : []),
          ...(run.docsOnly ? [`${run.docsOnly} agentx skips the tests and the extra reviews. If more than documentation or comments change, the run goes the whole way. Choose another size to take it from the start.`] : []),
          ...(test || run.isNew || isDocsOnly(run) ? [] : [`This repository has no tests. ${this.canTestFirst ? "The run adds some for this change only, so older code stays untested." : "A medium or large run adds tests for this change only, so older code stays untested. A small run adds none."}`]),
          ...(run.noNewTest && deps.config.testFirst ? [`No test is written before the code. ${run.noNewTest}`] : []),
          ...(run.buildFirst && deps.config.testFirst && !run.noNewTest && !run.isNew && !isDocsOnly(run) ? [`The code is built first, and the tests come after it. ${run.buildFirst}`] : []),
          ...(run.handover ? [`${run.handover.by} handed this over, and it may have used text that other people wrote. Check that the plan is what you want.`] : []),
          ...this.notes,
          ...(run.planReview?.concerns.length ? [`The plan reviewer of auto mode has concerns, so it did not approve the plan: ${run.planReview.concerns.join(" ")}`] : []),
        ];
    const others = this.otherCommands();
    const { allowWrite, allowRead, allowedDomains } = deps.config.sandbox;
    const opened = [...(allowWrite.length > 0 ? [`write to ${allowWrite.join(", ")}`] : []), ...(allowRead.length > 0 ? [`read ${allowRead.join(", ")}`] : []), ...(allowedDomains.length > 0 ? [`reach ${allowedDomains.join(", ")}`] : [])];
    if (opened.length > 0) notes.push(`The settings of this project let the commands of agents ${opened.join("; and ")}, on top of what agentx gives them. Check that this is right, above all if you did not write ${configFile}.`);
    const reviewed = await this.reviewPlan([...(setup ? [`Setup: ${setup}`] : []), ...(test ? [`Tests: ${test}`] : []), ...others], notes);
    if (reviewed?.stage) return reviewed.stage;
    const answer = reviewed?.answer ?? await this.decide({
      title: "Build this?",
      plan: {
        spec,
        commands: { setup, test, others },
        notes,
        sizes,
      },
      options: [
        { id: "approve", label: "Approve and build" },
        { id: "edit", label: "Edit it yourself", editsPlan: true },
        { id: "change", label: "Ask for a change", asksForText: true },
        { id: "cancel", label: "Cancel the run" },
      ],
    }, run.planProblem && "plan");
    // Not something to learn from: that would make the memory agent work on every run with a changed size.
    if (answer.size && answer.size !== spec.size) {
      Object.assign(spec, { size: answer.size, sizeReason: "you chose it" });
      // Whoever picks a size wants what it does, so the short way is off.
      delete run.docsOnly;
      this.setSteps();
    }
    if (answer.spec) {
      const edited = withTasks(specSchema.parse({ ...answer.spec, size: spec.size, sizeReason: spec.sizeReason }));
      const changes = describeEdit(spec, edited);
      if (changes.length > 0) {
        this.learn("decision", `The user edited the plan:\n${changes.map((line) => `- ${line}`).join("\n")}`);
        delete run.planProblem?.isCommands;
      }
      run.spec = edited;
    }
    // Asked again with the new text, which is saved by then. Somebody who has confirmed the new text already can approve it with the same answer.
    if (answer.id === "edit") return "approve";
    if (answer.id === "cancel") return this.cancel();
    if (answer.id === "change") return this.changePlan(answer.text, "After reading the plan");
    const change = run.planProblem;
    delete run.planProblem;
    run.testCommand = test ?? undefined;
    run.estimate = estimates[isDocsOnly(run) ? "small" : spec.size];
    run.tokenLimit = run.estimate.tokens * (1 + deps.config.tokenMargin / 100);
    renewTasks(run);
    // Once something is built, a changed plan cannot move the tests in front of it.
    run.isTestFirst = run.builds.length > 0 && run.isTestFirst !== undefined ? run.isTestFirst && this.canTestFirst : this.canTestFirst;
    this.setSteps();
    if (run.builds.length === 0) {
      // They were written for the plan as it was before.
      if (!change?.isCommands) this.dropFirstTests();
      return "baseline";
    }
    if (run.ranSetup !== setup) {
      // It runs with the user's normal access, so it must only ever see their own code.
      await this.startOver();
      return "baseline";
    }
    if (change?.isCommands) return nextTask(run.tasks) ? "build" : this.next("build");
    run.gates = {};
    this.checkAllAgain();
    delete run.firstTests;
    run.fixes = {
      builder: `The user has approved a changed plan since your last version. Change what you built so that it does what the plan says now, and take out what no longer belongs to it.${change ? `\nWhy it changed: ${change.why}` : ""}`,
    };
    return this.after("plan");
  }

  /**
   * In auto mode, a plan reviewer reads the plan in place of the user. When it approves, the run goes on without waiting. When it has concerns, the spec
   * agent gets them once and writes the plan again. If the reviewer still has concerns after that, the user decides, with those concerns next to the plan.
   * Returns nothing when the user has to look at the plan.
   */
  private async reviewPlan(commands: string[], notes: string[]): Promise<{ answer: Answer; stage?: undefined } | { stage: Stage; answer?: undefined } | undefined> {
    const { run, deps } = this;
    if (!(await deps.autoMode?.())) return undefined;
    // What other people wrote may have shaped the plan, so the user reads it. That includes work from a tool, which can pass on a ticket.
    const handed = await this.handoverWaits();
    if (handed) {
      notes.push(`Auto mode leaves this plan to you. ${handed.plan}`);
      this.say(`Auto mode leaves the plan to you: ${handed.plan}`);
      return undefined;
    }
    // The setup command runs with the user's normal access, before any safety check. An AI that has read the same text is not enough for that.
    const { setup } = this.commands();
    if (setup && !canAlwaysAllow(setup)) {
      notes.push(`Auto mode leaves this plan to you, because the setup command "${setup}" is not a plain install of what the project names. It runs with your normal access.`);
      this.say("Auto mode leaves the plan to you, because the setup command is not a plain install");
      return undefined;
    }
    const review = (run.planReview ??= { rounds: 0, concerns: [] });
    if (review.rounds >= maxPlanReviews) return undefined;
    let report: PlanReview;
    try {
      report = (await this.agent("plan-reviewer", planReviewerAgent(run, await this.pack(), { commands, notes: notes.filter((note) => !note.startsWith("The plan reviewer")) }))).output;
    } catch (error) {
      // A limit is asked about, and a pause goes on: only a reviewer that does not work leaves the plan to the user.
      if (error instanceof LimitReached || deps.signal.aborted) throw error;
      this.say(`The plan reviewer failed, so you decide about the plan: ${(error as Error).message}`);
      review.rounds = maxPlanReviews;
      return undefined;
    }
    review.rounds += 1;
    if (report.verdict === "approve") {
      review.concerns = [];
      this.outcome("plan-reviewer", `Approved the plan in auto mode: ${report.summary}`);
      await this.save();
      return { answer: { id: "approve", text: "", by: "auto mode" } };
    }
    review.concerns = report.concerns.length > 0 ? report.concerns : [report.summary];
    this.outcome("plan-reviewer", `Has concerns about the plan: ${report.summary}`);
    await this.save();
    if (review.rounds >= maxPlanReviews) return undefined;
    run.interview.push({ question: "The plan reviewer read the draft spec, and asked for this change:", answer: review.concerns.join("\n") });
    delete run.planProblem?.isCommands;
    return { stage: "spec" };
  }

  /** Drops everything that was built. */
  private async startOver() {
    const { run } = this;
    await this.places.close();
    await this.worktree.reset(run.baseSha);
    delete run.installed;
    run.gates = {};
    run.builds = [];
    delete run.acceptance;
    delete run.fixes;
    // Those conversations are about files that are gone.
    this.dropFirstTests();
    for (const task of run.tasks ?? []) {
      task.state = "waiting";
      delete task.session;
      delete task.fix;
    }
    this.checkAllAgain();
  }

  /** Forgets the tests that were written before the build, and the conversations about them. */
  private dropFirstTests() {
    const { run } = this;
    delete run.firstTests;
    delete run.sessions.builder;
    delete run.sessions.tester;
    delete run.sessions.planner;
  }

  /** Gets the project ready. Its tests do not run yet: when a check fails after the build, agentx looks whether it had failed before. */
  private async baseline(): Promise<Stage> {
    const failed = await this.setUp();
    if (failed) return this.stuck({ stage: "baseline", ...failed, fixes: {} });
    this.startCounting();
    return this.after("plan");
  }

  /** Installs what the project needs in the run's folder. Returns what went wrong, if the setup command failed. */
  private async setUp(): Promise<{ evidence: string; output: string } | undefined> {
    const { run, deps, reuse } = this;
    const { setup } = this.commands();
    // It runs with the user's normal access, so nothing that an agent has left may be here, not even among the installed packages.
    if (setup && this.hasAgentWork) await this.worktree.empty();
    const compiled = run.isNew ? [] : await reuse.takeUsersBuild(this.worktree);
    delete run.setupLeft;
    const taken = setup ? await reuse.takePackages(this.worktree, setup) : undefined;
    if (taken) run.setupLeft = taken;
    if (setup && !taken) {
      this.say(`Running ${setup}`, { kind: "run", target: setup });
      const { exitCode, output } = await deps.commands.asUser(setup, deps.signal);
      await deps.commands.takeDownloads();
      if (exitCode !== 0) return { evidence: `The setup command "${setup}" failed`, output: await this.excerpt(output) };
      run.setupLeft = (await this.worktree.untracked()).filter((path) => compiles(setup) || !compiled.includes(path));
      await reuse.keepPackages(this.worktree, setup, run.setupLeft);
    }
    if (!run.isNew && compiled.length === 0) await reuse.takeKeptBuild(this.worktree);
    run.ranSetup = setup;
    // In a new project, nobody has written a .gitignore yet, and installed packages must not end up in a commit.
    await this.worktree.settle([...testCaches, ...(run.isNew ? ["node_modules/", ".venv/"] : [])]);
    return undefined;
  }

  /**
   * A run that ended with "Leave open" is taken up again, because of what happened on its pull request. Its folder was removed
   * then, so the project has to be set up once more. The merge step then looks at the pull request like in any other run.
   */
  private async takeUpAgain({ why }: NonNullable<Run["reopened"]>) {
    const { run } = this;
    delete run.reopened;
    this.say(why === "comments" ? "There are new comments on the pull request, so agentx takes this up again" : `New commits on ${run.baseBranch} are in the way of the pull request, so agentx takes this up again`);
    const failed = await this.setUp();
    if (failed) this.say(`${failed.evidence}, so the next steps may fail too`);
    await this.save();
  }

  /** The commands to run before the build. A new project has nothing to install, and no tests the agents could know of. */
  private commands() {
    const { run, deps } = this;
    const { setupCommand, testCommand } = run.spec!;
    // Without one in the plan, the tester has found out how to run the tests it wrote.
    const found = run.builds.length > 0 ? (run.testCommand ?? null) : null;
    // Nothing runs, so there is nothing to install and nothing to test.
    if (isDocsOnly(run)) return { setup: null, test: null };
    if (run.isNew) return { setup: null, test: deps.config.testCommand ?? found };
    return { setup: deps.config.setupCommand ?? setupCommand, test: deps.config.testCommand ?? testCommand ?? found };
  }

  /** The commands of the project's settings that run beside the tests, as the user reads them before they approve a plan. */
  private otherCommands(): string[] {
    const { coverageCommand } = this.deps.config;
    return [...(coverageCommand ? [`Coverage: ${coverageCommand}`] : []), ...this.deps.config.steps.flatMap((step) => ("command" in step && step.command ? [`${step.label}: ${step.command}`] : []))];
  }

  /** What the project uses to test and check itself, as far as agentx knows. */
  private ownCommands(): string[] {
    const { run, deps } = this;
    const { testCommand, coverageCommand } = deps.config;
    return [testCommand, coverageCommand, run.testCommand, run.coverage?.command, ...this.steps.map((step) => ("command" in step ? step.command : null))].filter((command) => typeof command === "string");
  }

  /** The part of a failed command's output that an agent gets. With the user's context-mode that is what went wrong, and otherwise the end. */
  private async excerpt(output: string, limit?: number): Promise<string> {
    const { run, deps } = this;
    const end = tail(output, limit);
    if (end === output.trim()) return end;
    const short = await shortenForAgent(output, run.worktree, deps.commands.policy);
    const size = short === undefined ? undefined : readShortened(short);
    const problem = whyNotShortened(short ?? "");
    if (problem) this.say(`Your context-mode could not shorten this output: ${problem}`);
    if (!short || !size) return end;
    this.say(describeShortened(size));
    return short;
  }

  /** Runs one of the project's commands. The variables let a script compare with the base, or find what the run is about. */
  private sandboxed(command: string, folder = this.run.worktree, { signal = this.deps.signal, isAlone = false } = {}) {
    const { run, deps } = this;
    return deps.commands.in(folder).sandboxed(command, signal, { AGENTX_BASE: run.baseSha, AGENTX_BRANCH: run.branch, AGENTX_TITLE: run.spec!.title }, { isAlone });
  }

  private async runTests() {
    const { run, deps } = this;
    const command = deps.config.testCommand ?? run.testCommand;
    // Only a small run gets here without tests. In the others the tester has written some.
    if (!command) return { command, passed: true, evidence: "This project has no tests to run", output: "", isUnsure: true, isOutside: false };
    // The same files give the same result, and a whole suite can take a long time.
    if (run.tested?.command === command && (await this.isTested())) return { command, passed: true, evidence: run.tested.evidence, output: "", isUnsure: run.tested.isUnsure, isOutside: false };
    this.say(`Running ${command}`, { kind: "run", target: command });
    const { exitCode, output } = await this.worktree.keeping(() => this.sandboxed(command));
    const isKnown = exitCode !== 0 && this.isLeft(command);
    const result = isKnown ? { passed: true, evidence: leftEvidence(command) } : testEvidence(command, exitCode, output);
    this.outcome("agentx", result.evidence);
    if (result.passed) run.tested = { commit: await this.worktree.head(), command, evidence: result.evidence, isUnsure: isKnown };
    return { ...result, command, output, isUnsure: isKnown, isOutside: !result.passed && looksOutside(exitCode, output) };
  }

  /** What has changed since all tests of the project passed. Nothing when they have not passed yet. What agentx writes down does not count. */
  private async changedSinceTested(): Promise<string[] | undefined> {
    const { tested } = this.run;
    return tested && (await this.worktree.filesIn(".", tested.commit)).filter((file) => !isRecord(file));
  }

  private isTested = async () => (await this.changedSinceTested())?.length === 0;

  /** What to add for whoever fixes failed tests, when the code cannot be the reason: it has not changed since they passed. */
  private async aboutUnstable(): Promise<string> {
    const changed = await this.changedSinceTested();
    if (!changed?.length || !changed.every((file) => isTestFile(file) || isDocument(file))) return "";
    return `\n\nThe same tests passed earlier in this run. Since then, only these files have changed: ${changed.join(", ")}. If they are not the cause, a test fails only sometimes, for example because of a port, a time limit, or the order of the tests. Find out why, and make that test reliable, also when it is older than this change.`;
  }

  /** What to add when the change was just brought together with new commits, because that can be the reason. */
  private aboutCombined(): string {
    const { run } = this;
    const last = run.combined?.at(-1);
    return last?.base === run.baseSha && run.builds.length === last.builds ? `The change was just brought together with new commits on ${run.baseBranch}, which changed the same lines in ${last.files.join(", ")}. Look there first.\n\n` : "";
  }

  /** Whether a command had failed before the change, and the user wants to leave that as it is. */
  private isLeft = (command: string) => this.run.before?.[command]?.answer === "leave";

  /**
   * One of the project's own commands has failed after the build. Runs it on the code from before the change, once. If it fails
   * there too, the change may have nothing to do with it, and the planner compares the two. Returns nothing when a builder has to fix it.
   */
  private async failedAlready(gate: string, command: string | undefined, evidence: string, fixes: Fixes): Promise<Stage | undefined> {
    const { run, worktree } = this;
    // In a new project there was nothing before.
    if (!command || run.isNew) return undefined;
    if (run.before?.[command]?.commit !== run.baseSha) {
      this.say(`Running ${command} without the change, to see whether it failed before`, { kind: "run", target: command });
      const changed = await worktree.filesIn(".", run.baseSha);
      const { exitCode, output } = await worktree.keeping(async () => {
        await worktree.restore(run.baseSha, changed);
        return this.sandboxed(command);
      });
      const hasFailed = failedBefore(exitCode, output);
      run.before = { ...run.before, [command]: { commit: run.baseSha, hasFailed, output: hasFailed ? await this.excerpt(output) : "" } };
      this.outcome("agentx", `Without the change, "${command}" ${hasFailed ? "fails too" : exitCode === 0 ? "passes" : "ran no tests"}`);
      await this.save();
    }
    const before = run.before![command]!;
    if (!before.hasFailed || before.answer) return undefined;
    this.setGate(gate, "failed", evidence);
    return this.stuck({ stage: stageOf(gate), evidence: `${evidence}, and it failed before the change too`, output: tail(Object.values(fixes).join("\n\n")), fixes, oldCommand: command });
  }

  /** Says what has to change about the tests before the build. */
  private tellFirstTests(text: string) {
    const { run } = this;
    const { fix, ...first } = run.firstTests ?? { tests: [], helpers: [] };
    run.firstTests = { ...first, rounds: 0, fix: fix ? `${fix}\n\n${text}` : text };
  }

  /** Has the tests written before the code, and checks that they fail. */
  private async firstTests(): Promise<Stage> {
    const { run, worktree } = this;
    const gate = "first-tests";
    if (run.builds.length > 0) {
      // Only after a change of the plan. A test cannot come before what is there already.
      this.setGate(gate, "passed", "The plan changed after the build had begun, so the tests are checked after it");
      return this.after(gate);
    }
    this.setGate(gate, "running");
    for (;;) {
      if (!run.firstTests || run.firstTests.fix) {
        const stopped = await this.writeFirstTests();
        if (stopped) return stopped;
      }
      const first = run.firstTests!;
      const isLast = first.rounds >= mostFirstRounds;
      const wrong: string[] = [];
      const unusable: FirstTest[] = [];
      for (const test of first.tests) {
        await this.place(worktree, [test]);
        const { exitCode, output } = await this.tryTest(test);
        await worktree.discard();
        const result = readFirst(test.file, exitCode, output);
        if (result === "passes" || result === "fails" || result === "mistake") test.before = result === "passes" ? "passed" : "failed";
        if (isExpected(result, test)) continue;
        if (result === "outside" && isLast) {
          return this.stuck({ stage: gate, evidence: `The new test ${test.file} cannot run`, output: `${test.command}\n${await this.excerpt(output)}`, fixes: {} });
        }
        if (result === "no tests") unusable.push(test);
        wrong.push(`${whyNotRight(result, test)}\n${await this.excerpt(output, 2000)}`);
      }
      if (first.missing) wrong.push(...first.missing);
      if (wrong.length > 0 && !isLast) {
        this.say("The new tests are not right yet, so they are corrected before the build");
        first.fix = wrong.join("\n\n");
        await this.save();
        continue;
      }
      first.tests = first.tests.filter((test) => !unusable.includes(test));
      break;
    }
    run.testCommand ??= run.firstTests!.testCommand;
    this.startCounting();
    const evidence = firstEvidence(run);
    this.setGate(gate, "passed", evidence);
    this.outcome("agentx", evidence);
    return this.after(gate);
  }

  /** Returns where to go when that did not work. */
  private async writeFirstTests(): Promise<Stage | undefined> {
    const { run, worktree } = this;
    const who = "tester";
    const before = run.firstTests;
    if (before && !this.stoppedIn(run.worktree)) await this.place(worktree, before.tests);
    const { output, session } = await this.agent(who, firstTestsAgent(run, await this.pack()), { session: run.sessions[who] });
    run.sessions[who] = session;
    const existing = new Set((await worktree.snapshot("HEAD")).files.map(({ path }) => path));
    const isNewTest = (file: string) => isTestFile(file) && !isRecord(file) && !existing.has(file);
    await this.undo(who, (await worktree.changedFiles()).filter((file) => !isNewTest(file)));
    const written = await worktree.changedFiles();
    const { tests, missing } = takeTests(run.spec!, output, written);
    const helpers = written.filter((file) => !tests.some((test) => test.file === file));
    run.firstTests = {
      tests,
      helpers,
      ...(written.length > 0 && { commit: await worktree.setAside(`Tests first: ${run.spec!.title}`) }),
      rounds: (before?.rounds ?? 0) + 1,
      ...(output.testCommand && { testCommand: output.testCommand }),
      ...(missing.length > 0 && { missing }),
    };
    this.outcome(who, tests.length > 0 ? `Wrote ${count(tests.length, "test file")} before the build` : "Wrote no test before the build");
    await this.save();
    if (!output.needsUser) return undefined;
    return this.stuck({ stage: "first-tests", evidence: "The new tests cannot run here", output: output.needsUser.problem, fixes: {}, needsUser: { ...output.needsUser, who } });
  }

  /** Whether the builder still has to write the tests that show the change, or can correct them. In a small run, nobody else writes any. */
  private get writesOwnTests(): boolean {
    const { run } = this;
    return !hasTester(run) && run.isTestFirst === true && !run.acceptance && openTests(run).length === 0;
  }

  /** Takes in the tests that the builder of a small run has written with the code. They are in the run's branch with the next commit. */
  private async takeOwnTests(said: BuildWithTestsReport): Promise<FirstTest[]> {
    const { run, worktree } = this;
    const changed = new Set([...(await worktree.filesSince(run.baseSha)), ...(await worktree.changedFiles())]);
    const written = [...changed].filter((file) => isTestFile(file) && !isRecord(file));
    const { tests, missing } = takeTests(run.spec!, said, written);
    for (const test of tests) test.isThere = true;
    run.firstTests = {
      tests,
      helpers: written.filter((file) => !tests.some((test) => test.file === file)),
      rounds: run.firstTests?.rounds ?? 0,
      ...(missing.length > 0 && { missing }),
    };
    if (tests.length > 0 && said.testCommand) run.testCommand ??= said.testCommand;
    return tests;
  }

  /**
   * Runs the tests of a small run on the code from before the change, where they have to fail. They pass on the new code already.
   * Returns where to go when they do not show the change. Once they do, no builder can change them.
   */
  private async proveOwnTests(): Promise<Stage | undefined> {
    const { run, worktree } = this;
    const { firstTests: first } = run;
    if (!first || !this.writesOwnTests) return undefined;
    const gate = "first-tests";
    this.setGate(gate, "running");
    first.commit = await worktree.head();
    first.rounds += 1;
    const wrong = [...(first.missing ?? [])];
    const unusable: FirstTest[] = [];
    for (const test of first.tests) {
      const { result, output } = await this.tryBefore(test);
      if (result !== "no tests") test.before = result === "passes" ? "passed" : "failed";
      if (isExpected(result, test)) continue;
      if (result === "no tests") unusable.push(test);
      wrong.push(`${whyNotRight(result, test)}\n${await this.excerpt(output, 2000)}`);
    }
    if (wrong.length > 0 && first.rounds < mostFirstRounds) {
      this.setGate(gate, "failed", "The new tests do not show the change yet");
      this.say("The new tests do not show the change yet, so the builder corrects them");
      run.fixes = { ...run.fixes, builder: `The project's tests pass with your change, so leave the code as it is. Your own tests do not show the change yet. Put this right, and report all of them again:\n${wrong.join("\n\n")}` };
      return "build";
    }
    first.tests = first.tests.filter((test) => !unusable.includes(test));
    await this.keepTests(first.tests);
    const evidence = firstEvidence(run);
    this.setGate(gate, "passed", evidence, { isUnsure: !shownCriteria(run).some(({ isShown }) => isShown) });
    this.outcome("agentx", evidence);
    return undefined;
  }

  /** Puts tests that were written before the code into a folder. */
  private async place(worktree: Worktree, tests: FirstTest[]) {
    const { firstTests: first, acceptance } = this.run;
    // The ones that are in the run's branch can have been corrected there.
    if (first?.commit) await worktree.restore(first.commit, filesOf(first, tests).filter((file) => !acceptance?.files.includes(file)));
  }

  /** Runs a new test on the code from before the change. */
  private async tryBefore(test: FirstTest) {
    const { run, worktree } = this;
    this.say(`Checking that ${test.file} fails without the change`);
    const head = await worktree.head();
    await worktree.restore(run.baseSha, await worktree.filesSince(run.baseSha));
    await worktree.restore(head, filesOf(run.firstTests, [test]));
    const { exitCode, output } = await this.tryTest(test);
    await worktree.discard();
    return { result: readBefore(exitCode, output), output };
  }

  /** Looks again at what corrected tests show. One that does not show the change any more leaves its criteria to the tester or the reviewer. */
  private async proveCorrected() {
    const { run } = this;
    if (run.firstTests?.isOutdated) return;
    for (const test of currentTests(run).filter(({ before, isThere }) => isThere && !before)) {
      test.before = (await this.tryBefore(test)).result === "fails" ? "failed" : "passed";
    }
  }

  private tryTest({ command }: FirstTest, worktree = this.worktree) {
    this.say(`Running ${command}`, { kind: "run", target: command });
    return worktree.keeping(() => this.sandboxed(command, worktree.path));
  }

  /** Runs tests that have to pass now. Returns what the first ones that do not have printed. */
  private async failing(tests: FirstTest[], worktree?: Worktree): Promise<{ text: string; isOutside: boolean } | undefined> {
    const failures: string[] = [];
    let isOutside = false;
    for (const test of tests) {
      const { exitCode, output } = await this.tryTest(test, worktree);
      const result = readFirst(test.file, exitCode, output);
      if (result === "passes") continue;
      if (result === "outside") isOutside = true;
      failures.push(`${test.file} does not pass (\`${test.command}\`):\n${await this.excerpt(output, 3000)}`);
    }
    return failures.length > 0 ? { text: failures.join("\n\n"), isOutside } : undefined;
  }

  /** Tests that were written first are in the run's branch now, where nobody may change them without a reason. */
  private async keepTests(tests: FirstTest[], corrected: string[] = []) {
    const { run } = this;
    // A corrected one has to be run on the old code again.
    for (const test of run.firstTests?.tests ?? []) if (filesOf(run.firstTests, [test]).some((file) => corrected.includes(file))) delete test.before;
    // Nobody has judged that yet.
    if (corrected.length > 0) delete run.gates.review;
    const isNew = run.firstTests?.commit !== undefined && tests.length > 0;
    if (isNew) for (const test of tests) test.isThere = true;
    if (!isNew && !run.acceptance) return;
    const files = new Set([...(run.acceptance?.files ?? []), ...(isNew ? filesOf(run.firstTests, tests) : [])]);
    run.acceptance = { commit: await this.worktree.head(), files: [...files] };
  }

  /** Notes whether the tests that were written first pass, also where the user sees it. */
  private markFirst(isPassed: boolean) {
    const { firstTests, gates } = this.run;
    if (!firstTests) return;
    if (isPassed) firstTests.isPassed = true;
    else delete firstTests.isPassed;
    const gate = gates["first-tests"];
    if (gate?.status === "passed") gate.evidence = firstEvidence(this.run);
  }

  /** What was changed apart from the tests that agentx has put there itself. */
  private ownFiles(files: string[]) {
    const { firstTests, acceptance } = this.run;
    const given = filesOf(firstTests, firstTests?.tests ?? []).filter((file) => acceptance?.files.includes(file));
    return files.filter((file) => !given.includes(file));
  }

  private async build(): Promise<Stage> {
    const { run } = this;
    // What passed before a fix stays passed. The tests do not, because they cost no tokens and catch what a fix breaks.
    delete run.gates.tests;
    this.markFirst(false);
    // A new project needs its first task before anybody else has something to work with.
    const isEmpty = run.isNew && run.builds.length === 0;
    if (isSplit(run) && !isEmpty && this.maxBuilders > 1 && !this.stoppedIn(run.worktree) && this.areForSeveral(readyTasks(run.tasks!))) return this.buildTogether();
    await this.installAdded();
    // Without a task that waits, there is something to fix in the whole change.
    const task = nextTask(run.tasks);
    // Its builder only gets this part of the plan.
    const part = task && isSplit(run) ? task : undefined;
    if (task) this.begin(task);
    const tests = task ? testsFor(run, part) : [];
    const { output, conversation, corrected, putBack, isShown } = await this.buildUntilPassed(part, this.home, tests);
    this.outcome("builder", output.summary, part?.id);
    const files = await this.worktree.commit(part?.title ?? run.spec!.title);
    await this.keepTests(tests, corrected);
    if (isShown && run.firstTests && tests.length === currentTests(run).length) run.firstTests.passedAt = await this.worktree.head();
    const changed = [...new Set([...this.ownFiles(files), ...corrected])];
    if (part) Object.assign(part, conversation);
    else run.sessions.builder = conversation.session;
    await this.addBuild(output, { changed, corrected, putBack }, task);
    if (part) {
      if (!(await this.settle(part, output, run.baseSha))) return this.stuckOn(part, output);
      if (nextTask(run.tasks) || run.fixes?.builder) return "build";
      return this.leaveBuild(output, changed);
    }
    if (!output.needsUser && !output.planProblem) this.answerRemarks(output, changed.length > 0);
    const refused = await this.askAboutAdditions("builder", await this.additions(output.newDependencies, output.newServices));
    if (task) task.state = "done";
    if (refused) {
      run.fixes = { ...run.fixes, builder: refused };
      return "build";
    }
    return this.leaveBuild(output, changed);
  }

  /**
   * A run that was planned as a change to documentation or comments skips the tests. That is only right while nothing else changes,
   * so it goes the whole way, from the start, as soon as the builder or a fix touches anything else.
   */
  private async leaveShortWay(): Promise<Stage | undefined> {
    const { run, deps } = this;
    if (!isDocsOnly(run) || onlyDocsChanged(await this.worktree.diff(run.baseSha), isRecord)) return undefined;
    this.say("More than documentation and comments changed, so the run goes the whole way, with tests and all reviews");
    this.learn("failed check", "The plan was only about documentation or comments, but the change touched code, so the run took the whole way.");
    delete run.docsOnly;
    this.setSteps();
    const estimate = estimatesFor(run, await deps.store.list(run.repoRoot))[run.spec!.size];
    run.estimate = estimate;
    if (run.tokenLimit !== undefined) run.tokenLimit = Math.max(run.tokenLimit, estimate.tokens * (1 + deps.config.tokenMargin / 100));
    await this.startOver();
    run.testCommand = this.commands().test ?? undefined;
    await this.save();
    return "baseline";
  }

  /** Keeps what the builder says about remarks on the pull request. Nobody has judged yet what it changed for them. */
  private answerRemarks({ summary }: BuildReport, hasChanged: boolean) {
    const { run } = this;
    const open = run.remarks?.filter(({ answer }) => answer === undefined) ?? [];
    for (const remark of open) remark.answer = summary;
    if (open.length > 0 && hasChanged) this.reviewAgain();
  }

  /** Has the change looked at once more. The reviewer starts from what has changed since. */
  private reviewAgain() {
    delete this.run.gates.review;
    delete this.run.gates["security-reviewer"];
  }

  /** Goes on once everything is built, unless the last builder came to a stop. */
  private async leaveBuild(output: BuildReport, changed: string[]): Promise<Stage> {
    const { run } = this;
    const fix = run.fixes?.builder;
    this.fixed("builder");
    const isEmpty = this.ownFiles(await this.worktree.filesSince(run.baseSha)).length === 0;
    // Without a change, only the check that failed has to run again.
    const check = isEmpty ? "build" : (run.tries?.at(-1)?.stage ?? this.next("build"));
    if (output.needsUser) {
      const stage = changed.length > 0 ? "build" : check;
      return this.stuck({ stage, evidence: "The builder cannot go on", output: output.summary, fixes: {}, needsUser: { ...output.needsUser, who: "builder" } });
    }
    if (output.planProblem) {
      return this.stuck({ stage: "build", evidence: "The builder says that the plan cannot work", output: output.planProblem, fixes: { builder: fix ?? "Make the change that the spec describes." } });
    }
    const isAboutResult = run.gates.result?.status === "failed";
    if (isAboutResult) this.setGate("result", "waiting");
    // Checking the same files again would only fail again.
    // When only a command of `show` was wrong, no file has to change.
    const isStuck = changed.length === 0 && run.tries?.length && !isAboutResult && !(run.acceptance && output.wrongTest && hasTester(run));
    if (isEmpty || isStuck) {
      const builder = fix ?? "You did not change any files. Make the change the spec describes.";
      return this.stuck({ stage: check, evidence: "The builder changed nothing", output: `It reported: ${output.summary}${fix ? `\n\nIt was asked to fix this:\n${fix}` : ""}`, fixes: { builder } });
    }
    const widened = await this.leaveShortWay();
    if (widened) return widened;
    await this.places.close();
    // Those that belong to no single task.
    const left = openTests(run);
    if (left.length > 0) {
      await this.place(this.worktree, left);
      await this.worktree.commit("Add the tests that were written first");
      await this.keepTests(left);
    }
    return this.after("build");
  }

  /** Whether tasks need folders of their own. A single one is built in that of the run, where everything is installed, unless its builder was stopped somewhere else. */
  private areForSeveral = (tasks: RunTask[]) => tasks.length > 1 || tasks.some((task) => this.stopOf(task));

  /** Where the builder of a task was stopped halfway, if that is a folder of its own. */
  private stopOf = ({ id }: RunTask) => this.run.stopped?.find(({ agent, task, path }) => agent === "builder" && task === id && path !== this.run.worktree);

  /** How many builders may work at the same time. */
  private get maxBuilders() {
    return this.isInTurn ? 1 : this.deps.config.builders;
  }

  /** Has several builders work at the same time, each on a task and in a folder of its own. Goes on until no task is ready, or something else has to happen first. */
  private async buildTogether(): Promise<Stage> {
    const { run, deps } = this;
    // Kept with the run, so that a pause does not lose it.
    run.installed ??= await this.worktree.head();
    const building = new Map<number, Promise<void>>();
    const errors: unknown[] = [];
    const stops: { task: RunTask; output: BuildReport }[] = [];
    let last: { output: BuildReport; changed: string[] } | undefined;
    const start = (task: RunTask) => {
      const free = Array.from({ length: this.maxBuilders }, (_, index) => index + 1).filter((number) => !building.has(number));
      // Only there can its conversation go on.
      const folder = this.stopOf(task)?.path ?? task.folder;
      const number = free.find((one) => this.places.pathOf(one) === folder) ?? free.find((one) => !this.stoppedIn(this.places.pathOf(one))) ?? free[0]!;
      this.begin(task);
      const work = this.buildIn(number, task)
        .then((result) => {
          if (result?.isStuck) stops.push({ task, output: result.output });
          else if (result) last = result;
        })
        .catch((error: unknown) => {
          errors.push(error);
          Object.assign(task, { state: "waiting", ...(!deps.signal.aborted && { problem: (error as Error).message }) });
        })
        .finally(() => building.delete(number));
      building.set(number, work);
    };
    // The others finish what they are at, because their work would be lost.
    const goesOn = () => errors.length + stops.length === 0 && !deps.signal.aborted && !run.messages?.length && !this.isPastLimit;
    for (;;) {
      const ready = goesOn() ? readyTasks(run.tasks!).slice(0, Math.max(0, this.maxBuilders - building.size)) : [];
      if (building.size > 0 || this.areForSeveral(ready)) ready.forEach(start);
      if (building.size === 0) break;
      await Promise.race([...building.values(), new Promise<void>((resolve) => (this.onTasksChanged = resolve))]);
    }
    if (errors.length > 0) throw errors[0];
    await this.installAdded();
    const [stop, ...others] = stops;
    if (stop) {
      for (const { task, output } of others) task.fix = `You stopped with this: ${output.needsUser?.problem ?? output.planProblem}\nGo on if you can by now. Otherwise report it again.`;
      return this.stuckOn(stop.task, stop.output);
    }
    if (nextTask(run.tasks) || run.fixes?.builder || !last) return "build";
    return this.leaveBuild(last.output, last.changed);
  }

  /** Installs in the run's own folder what several builders have added in theirs. */
  private async installAdded() {
    const { run } = this;
    if (!run.installed) return;
    await this.places.install(this.home, run.installed);
    delete run.installed;
  }

  /** One of several builders does a task in a folder of its own. Returns nothing when the task has to be built later. */
  private async buildIn(number: number, task: RunTask): Promise<{ output: BuildReport; changed: string[]; isStuck: boolean } | undefined> {
    const { deps } = this;
    let place: Place;
    try {
      place = await this.places.open(number, this.worktree);
    } catch (error) {
      deps.signal.throwIfAborted();
      this.buildInTurn(`The tasks are built one after the other, because there is no place for another builder. ${(error as Error).message}`);
      task.state = "waiting";
      return undefined;
    }
    const isHalfway = this.stopOf(task)?.path === place.path;
    const start = await (isHalfway ? place.worktree : this.worktree).head();
    if (!isHalfway) {
      this.forget(place.path);
      await this.places.moveTo(place, start);
    }
    const tests = testsFor(this.run, task);
    const { output, conversation, corrected, putBack } = await this.buildUntilPassed(task, place, tests);
    // One at a time, so that each one is put on top of the ones before, and the user is asked one question at a time.
    const landed = this.landing.then(async () => {
      deps.signal.throwIfAborted();
      const before = await this.worktree.head();
      this.outcome("builder", output.summary, task.id);
      const files = await place.worktree.commit(task.title);
      if (files.length > 0 && !(await this.combine(task, conversation, place, start, { tests, corrected }))) return undefined;
      await this.keepTests(tests, corrected);
      const changed = [...new Set([...this.ownFiles(files), ...corrected])];
      // Only now, because a conversation about work that is lost would lead the builder astray.
      Object.assign(task, conversation);
      await this.addBuild(output, { changed, corrected, putBack }, task);
      // What another task has added is not this one's to answer for, except when it was already sent back.
      const isStuck = !(await this.settle(task, output, task.fix ? this.run.baseSha : before));
      return { output, changed, isStuck };
    });
    this.landing = landed.catch(() => undefined);
    return landed;
  }

  /** Puts the work of one builder into the run's branch, on top of what others have finished since it started. Returns whether that worked. */
  private async combine(task: RunTask, conversation: Conversation, place: Place, start: string, { tests, corrected }: { tests: FirstTest[]; corrected: string[] }): Promise<boolean> {
    const { run } = this;
    const { worktree } = place;
    const newest = await this.worktree.head();
    if (newest !== start) {
      const files = await worktree.moveOnto(newest);
      if (files.length > 0) {
        this.say(`${task.id} and another task have changed the same lines in ${files.join(", ")}, so its builder brings them together`);
        const { session } = await this.agent("builder", combineAgent(run, task, files), { session: conversation.session, place, task }).catch((error: unknown) => {
          // What is there now is no longer the task alone, so it is built again.
          this.forget(place.path);
          throw error;
        });
        conversation.session = session;
        await this.keepRules("builder", worktree, { tests, mayCorrect: corrected.length > 0 });
        if ((await worktree.unresolved(files)).length > 0) {
          this.buildInTurn(`${task.id} could not be brought together with the other tasks, so it is built again on top of them`);
          Object.assign(task, { state: "waiting", fix: "What you built did not fit together with the other tasks, so it is not in the repository. Build it again on top of what is there now." });
          return false;
        }
      }
      await worktree.commit(task.title);
    }
    await this.worktree.follow(await worktree.head());
    return true;
  }

  /** Has the other tasks of this run built one after the other. */
  private buildInTurn(why: string) {
    if (!this.isInTurn) this.say(why);
    this.isInTurn = true;
  }

  private begin(task: RunTask) {
    const { run } = this;
    task.state = "working";
    delete task.problem;
    if (isSplit(run)) this.say(`Task ${task.id} of ${run.tasks!.length}: ${task.title}`);
    this.deps.host.update(run);
  }

  /**
   * Undoes what an agent may not change. It can correct a test that was there before, if it says why: the reviewer then judges that.
   * Returns the tests that it has corrected, and the ones of this run that are put back because it gave no reason.
   */
  private async keepRules(who: "builder" | "planner", worktree: Worktree, { tests = [], mayCorrect }: { tests?: FirstTest[]; mayCorrect: boolean }): Promise<{ corrected: string[]; putBack: string[] }> {
    const { run } = this;
    const { firstTests: first, acceptance } = run;
    await this.undo(who, (await worktree.changedFiles([".agentx/**"])).filter(isRecord), worktree);
    const changed = (await worktree.changedFiles()).filter(isTestFile);
    const here = new Set((await worktree.snapshot("HEAD")).files.map(({ path }) => path));
    // They are not in the last commit yet, so they are compared with the one that has them.
    const given = filesOf(first, tests).filter((file) => !acceptance?.files.includes(file));
    const givenChanged = first?.commit && given.length > 0 ? await worktree.differing(first.commit, given) : [];
    if (mayCorrect) return { corrected: [...changed.filter((file) => here.has(file)), ...givenChanged], putBack: [] };
    // Other builders can have finished in the meantime, and their tests do not belong here yet.
    const kept = (acceptance?.files ?? []).filter((file) => here.has(file));
    if (acceptance) await worktree.restore(acceptance.commit, kept);
    await this.place(worktree, tests);
    const putBack = [...changed.filter((file) => kept.includes(file)), ...givenChanged];
    if (putBack.length > 0) this.say(`Put back ${putBack.join(", ")}, because the ${who} changed a test without a reason`);
    return { corrected: [], putBack };
  }

  private async addBuild(output: BuildReport, { changed, corrected, putBack }: { changed: string[]; corrected: string[]; putBack: string[] }, task?: RunTask) {
    this.run.builds.push({
      ...output,
      ...(task && { task: task.id }),
      ...(changed.length === 0 && { isUnchanged: true as const }),
      ...(corrected.length > 0 && { correctedTests: corrected }),
      ...(putBack.length > 0 && { putBack }),
    });
    await this.save();
  }

  /** Finishes a task, or gives it back when the user does not want what it adds. Returns false when its builder could not go on. */
  private async settle(task: RunTask, output: BuildReport, since: string): Promise<boolean> {
    task.asks = true;
    const refused = await this.additions(output.newDependencies, output.newServices, since)
      .then((additions) => this.inTurn(() => this.askAboutAdditions("builder", additions)))
      .finally(() => delete task.asks);
    if (refused) {
      Object.assign(task, { state: "waiting", fix: refused });
      return true;
    }
    if (output.needsUser || output.planProblem) {
      Object.assign(task, { state: "waiting", problem: output.needsUser?.problem ?? output.planProblem });
      return false;
    }
    task.state = "done";
    delete task.fix;
    // What the next task runs into has nothing to do with this one.
    this.startCounting();
    return true;
  }

  /** Has a builder work with the tests for its part in place. When they do not pass afterwards, it gets one more turn right away. */
  private async buildUntilPassed(task: RunTask | undefined, place: Place, tests: FirstTest[]): Promise<Built> {
    await this.place(place.worktree, tests);
    const { output, conversation } = task ? await this.buildPart(task, place, tests) : await this.buildWhole(tests);
    const kept = await this.keepRules("builder", place.worktree, { tests, mayCorrect: Boolean(output.wrongTest) });
    const built = { output, conversation, ...kept };
    const own = "untested" in output ? output : undefined;
    // Something else has to happen first then. A builder that writes its own tests can only mean an older one, which says nothing about them.
    if (output.needsUser || output.planProblem || (output.wrongTest && kept.corrected.length === 0 && !own)) return built;
    const all = own ? await this.takeOwnTests(own) : tests;
    if (all.length === 0) return built;
    const failure = await this.failing(all, place.worktree);
    const which = all.length === 1 ? "The new test" : `The ${all.length} new tests`;
    if (!failure) {
      this.outcome("agentx", `${which} ${all.length === 1 ? "passes" : "pass"} now`, task?.id);
      return { ...built, isShown: true };
    }
    // Whoever checks the whole change finds the cause of that.
    if (failure.isOutside) return built;
    this.say(`${which} ${all.length === 1 ? "does" : "do"} not pass yet, so the builder goes on`);
    const { output: next, session } = await this.agent("builder", firstTestsFailedAgent(`${putBackText(kept.putBack)}${failure.text}`), { session: conversation.session, place, task });
    // What it corrected in its first turn stays corrected.
    const wrongTest = next.wrongTest || output.wrongTest;
    const keptNow = await this.keepRules("builder", place.worktree, { tests, mayCorrect: Boolean(wrongTest) });
    if (own) await this.takeOwnTests(own);
    return { output: { ...next, wrongTest }, conversation: { ...conversation, session }, ...keptNow };
  }

  private async buildWhole(tests: FirstTest[]): Promise<{ output: BuildReport | BuildWithTestsReport; conversation: Conversation }> {
    const { run } = this;
    const { output, session } = await this.agent("builder", builderAgent(run, await this.pack(), { tests, writesTests: this.writesOwnTests }), { session: run.sessions.builder });
    return { output, conversation: { session } };
  }

  private async buildPart(task: RunTask, place: Place, tests: FirstTest[]): Promise<{ output: BuildReport; conversation: Conversation }> {
    const { run, deps } = this;
    const folder = deps.store.dir(run.id);
    const planFile = join(folder, "plan.md");
    const plan = `${planText(run)}\n`;
    // Another builder can be reading it.
    if ((await readFile(planFile, "utf8").catch(() => "")) !== plan) await writeFile(planFile, plan);
    const session = (task.folder ?? run.worktree) === place.path ? task.session : undefined;
    const { output, session: next } = await this.agent("builder", taskAgent(run, task, await this.pack(), planFile, tests), { session, readable: [folder], place, task });
    return { output, conversation: { session: next, folder: place.path } };
  }

  /** The builder of a task cannot finish it. The other tasks wait until that is solved, because they may build on it. */
  private stuckOn(task: RunTask, { summary, needsUser, planProblem }: BuildReport): Stage {
    const about = { stage: "build" as const, task: task.id };
    if (needsUser) return this.stuck({ ...about, evidence: `The builder cannot go on with "${task.title}"`, output: summary, fixes: {}, needsUser: { ...needsUser, who: "builder" } });
    return this.stuck({ ...about, evidence: `The builder says that "${task.title}" cannot work as planned`, output: planProblem, fixes: { builder: task.fix ?? "Do your task." } });
  }

  /** An agent has worked on what it had to put right. Called at the end of its stage, so that a pause does not lose it. */
  private fixed(who: Fixer) {
    if (this.run.fixes) delete this.run.fixes[who];
  }

  /** Has everything after the build checked again, because the user wants something else than what was checked. */
  private checkAllAgain() {
    const { run } = this;
    run.gates = Object.fromEntries(Object.entries(run.gates).filter(([id]) => isOwnBefore(this.steps, id, "build")));
    run.criteria = [];
    delete run.review;
    delete run.reviews;
    delete run.result;
    if (run.firstTests) run.firstTests.isOutdated = true;
    if (!hasTester(run)) this.dropOwnTests();
  }

  /** Has the builder of a small run bring its tests in line with what counts now, and agentx prove them again. */
  private dropOwnTests() {
    const { run } = this;
    delete run.acceptance;
    delete run.firstTests;
    delete run.gates["first-tests"];
  }

  /** New packages and services. Read from the manifests, so an unreported one is found too. */
  private async additions(dependencies: string[], services: string[], since = this.run.baseSha): Promise<string[]> {
    const { run, worktree } = this;
    const found = new Set([...dependencies, ...services.map((name) => `${name} (service)`)]);
    for (const file of (await worktree.filesSince(since)).filter(isManifest)) {
      const added = addedDependencies(file, await worktree.show(since, file), await worktree.show("HEAD", file));
      for (const name of added) found.add(name);
    }
    return [...found].filter((name) => !run.approvedAdditions.includes(name));
  }

  /** Returns what to tell the builder when the user says no. */
  private async askAboutAdditions(who: string, additions: string[]): Promise<string | undefined> {
    if (additions.length === 0) return undefined;
    const answer = await this.decide({
      title: `The ${labelOf(who).toLowerCase()} wants to add something new. Allow it?`,
      body: additions.map((name) => `- ${name}`).join("\n"),
      options: [
        { id: "allow", label: "Allow" },
        { id: "refuse", label: "Refuse, and build it another way" },
      ],
    });
    if (answer.id === "refuse") {
      this.learn("decision", `The user refused to add ${additions.join(", ")}`);
      return `The user refused these additions: ${additions.join(", ")}. Remove them and meet the spec without them.`;
    }
    this.run.approvedAdditions.push(...additions);
    return undefined;
  }

  private async test(): Promise<Stage> {
    const { run, deps, worktree } = this;
    const acceptance = run.gates.acceptance?.status;
    // After a new request from the user, the acceptance tests can be wrong until the tester has seen it.
    const first = run.firstTests && !run.firstTests.isOutdated && currentTests(run).length > 0 ? run.firstTests : undefined;
    const areCurrent = !run.acceptance || first !== undefined || acceptance === "passed" || acceptance === "failed";
    // They passed before the tester that was stopped halfway, and what it left halfway is no reason to send the work back.
    const isHalfway = this.stoppedIn(run.worktree)?.agent === "tester";
    // The tests come first: there is no point in paying for a tester while they fail, or when they show that a fix is right.
    if (!hasTester(run) || (run.testCommand && areCurrent && !run.fixes?.tester && !isHalfway)) {
      this.setGate("tests", "running");
      const all = await this.runTests();
      // The project's own command could leave them out.
      const failure = all.passed && first && first.passedAt !== (await worktree.head()) ? await this.failing(currentTests(run)) : undefined;
      const { command, passed, evidence, output, isUnsure, isOutside } = failure
        ? { ...all, passed: false, evidence: "The tests that were written first do not pass", output: failure.text, isOutside: failure.isOutside }
        : all;
      const last = run.builds.at(-1);
      // It only said so. When it has corrected the test too, this failure is about something else.
      const wrongTest = run.acceptance && !last?.correctedTests && last?.wrongTest;
      if (!passed && wrongTest && !hasTester(run)) {
        // The builder wrote it. The reviewer sees the test and the change, and judges both.
        this.dropOwnTests();
        return this.failed("tests", evidence, { builder: `You said that a test that you wrote contradicts the spec: ${wrongTest}\nYou may correct that test now, by the spec and not by what the code does.\n\n${evidence}:\n${await this.excerpt(output)}` }, { isClear: true });
      }
      if (!passed && wrongTest) {
        return this.failed("tests", evidence, {
          tester: `The builder says that one of your tests contradicts the spec: ${wrongTest}\nDecide by the spec. Correct the test if that is true.\n\n${evidence}:\n${await this.excerpt(output)}`,
        }, { isClear: true });
      }
      if (!passed) {
        const fixes = { builder: `${putBackText(last?.putBack)}${this.aboutCombined()}${evidence}:\n${await this.excerpt(output)}${failure ? "" : await this.aboutUnstable()}` };
        // The new tests were not there before.
        return (failure ? undefined : await this.failedAlready("tests", command, evidence, fixes)) ?? this.failed("tests", evidence, fixes, { isOutside });
      }
      const unproven = await this.proveOwnTests();
      if (unproven) return unproven;
      await this.proveCorrected();
      if (first) this.markFirst(true);
      if (first && hasTester(run) && acceptance !== "passed" && this.takeShown()) {
        this.setGate("tests", "passed", evidence, { isUnsure });
        return (hasCoverageTarget(run) ? await this.measure() : undefined) ?? this.after("test");
      }
      if (!hasTester(run) || acceptance === "passed") {
        const isShown = first && !hasTester(run) && currentTests(run).some(({ before }) => before === "failed");
        this.setGate("tests", "passed", isShown ? `${evidence}, the new ones too` : evidence, { isUnsure });
        return (hasCoverageTarget(run) ? await this.measure() : undefined) ?? this.after("test");
      }
    }

    this.setGate("acceptance", "running");
    const { output: report, session } = await this.agent("tester", testerAgent(run, await this.pack(), deps.config), { session: run.sessions.tester });
    run.sessions.tester = session;
    this.outcome("tester", `Found ${count(report.criteria.filter(({ met }) => met).length, "criterion", "criteria")} met, and ${count(report.problems.length, "problem")}`);
    const undone = (await worktree.changedFiles()).filter((file) => !isTestFile(file) || isRecord(file));
    await this.undo("tester", undone);
    const written = await worktree.commit(`Add acceptance tests: ${run.spec!.title}`);
    const files = [...new Set([...(run.acceptance?.files ?? []), ...written])];
    // The tester has changed what was run before the build, so from here on its own report counts.
    if (run.firstTests && filesOf(run.firstTests, run.firstTests.tests).some((file) => written.includes(file))) {
      run.firstTests.isOutdated = true;
      this.markFirst(false);
    }
    if (files.length > 0) run.acceptance = { commit: await worktree.head(), files };
    await this.save();
    run.testCommand ??= report.testCommand;
    if ("coverageCommand" in report) run.coverage = { command: report.coverageCommand, problem: report.coverageProblem };

    this.setGate("tests", "running");
    const tests = await this.runNewTests(report.newTests);
    this.setGate("tests", tests.passed ? "passed" : "failed", tests.evidence, { isUnsure: tests.isUnsure });

    const { unmet, unchecked, evidence } = this.checkCriteria("tester", report.criteria);
    const passed = unmet.length + unchecked.length === 0 && files.length > 0;
    this.fixed("tester");
    this.setGate("acceptance", passed ? "passed" : "failed", files.length > 0 ? evidence : "The tester wrote no tests");
    if (tests.passed && passed) return (hasCoverageTarget(run) ? await this.measure(report.problems) : undefined) ?? this.after("test");

    if (report.needsUser) {
      const output = tests.passed ? evidence : `${tests.evidence}:\n${await this.excerpt(tests.output)}`;
      return this.stuck({ stage: "test", evidence: "The tester cannot check the change here", output, fixes: {}, needsUser: { ...report.needsUser, who: "tester" } });
    }

    const gate = tests.passed ? "acceptance" : "tests";
    const failure = tests.passed ? [] : [`${tests.evidence}:\n${await this.excerpt(tests.output)}${await this.aboutUnstable()}`];
    // The code is wrong as soon as the tester says so. It looks at its own part again after the fix.
    const inCode = [...unmet, ...report.problems];
    if (inCode.length > 0) return this.failed(gate, run.gates[gate]!.evidence, { builder: [...inCode, ...failure].join("\n") }, tests);
    // Otherwise its report does not fit what agentx sees, and nobody else can change its tests.
    const inTests = [
      ...unchecked.map((id) => `You did not say whether ${id} is met.`),
      ...(files.length > 0 ? [] : ["You wrote no tests. Add at least one that shows what the spec promises."]),
      ...(undone.length > 0 ? [`agentx undid your changes to ${undone.join(", ")}, because you may only change test files. If the code needs them to do what the spec says, the criterion is not met.`] : []),
      ...failure,
    ];
    return this.failed(gate, run.gates[gate]!.evidence, { tester: inTests.join("\n") }, tests);
  }

  /** Runs what the tester has written. All the others passed right before, so they wait until the end, when nothing changes any more. */
  private async runNewTests(command: string) {
    const { run, worktree } = this;
    const changed = await this.changedSinceTested();
    if (!command || !run.tested || !changed?.length || !changed.every(isTestFile)) return this.runTests();
    this.say(`Running ${command}`, { kind: "run", target: command });
    const { exitCode, output } = await worktree.keeping(() => this.sandboxed(command));
    const { passed, evidence } = testEvidence(command, exitCode, output);
    // Then the command is wrong, and says nothing about the tests.
    if (!passed && (exitCode === 0 || readFirst("", exitCode, output) === "no tests" || looksOutside(exitCode, output))) return this.runTests();
    this.outcome("agentx", passed ? `The tester's tests pass too: ${evidence}` : evidence);
    return { command, passed, evidence: passed ? run.tested.evidence : evidence, output, isUnsure: run.tested.isUnsure, isOutside: false };
  }

  /** Whether the tests that were written first show all of the plan, so that the tester has nothing to add. Fills in the criteria then. */
  private takeShown(): boolean {
    const { run, deps } = this;
    // Nobody has written a test for what the user added later.
    if (run.tasks?.some(({ byUser }) => byUser)) return false;
    const all = shownCriteria(run);
    const canMeasure = !hasCoverageTarget(run) || deps.config.coverageCommand !== undefined || run.coverage !== undefined;
    if (!canMeasure || !all.every(({ isShown }) => isShown)) return false;
    const { evidence } = this.checkCriteria("tester", all.map(({ id, tests }) => ({ id, met: true, evidence: shownBy(tests) })));
    this.setGate("acceptance", "passed", `${evidence}. ${shownEvidence(all)}`);
    return true;
  }

  /**
   * Checks how much of the change the tests run. Returns where to go when that is not enough: to the tester,
   * or to the builder if the tester found something wrong with the code.
   */
  private async measure(problems: string[] = []): Promise<Stage | undefined> {
    const { run, deps, worktree } = this;
    const gate = "coverage-target";
    const target = deps.config.coverageTarget;
    // Not a reason to stop: no builder can fix it. The user sees it before they merge.
    const unknown = (why: string) => this.setGate(gate, "passed", `Coverage was not measured: ${why}`, { isUnsure: true });
    const command = deps.config.coverageCommand ?? run.coverage?.command;
    if (!command) return void unknown(run.coverage?.problem || "the tester found no way to do it");

    this.setGate(gate, "running");
    this.say(`Running ${command}`, { kind: "run", target: command });
    const file = join(run.worktree, coverageFile);
    await rm(file, { force: true });
    await this.sandboxed(command);
    const coverage = readLcov(await readFile(file, "utf8").catch(() => ""), [run.worktree, await realpath(run.worktree)]);
    await rm(file, { force: true });
    await worktree.discard();
    if (coverage.size === 0) return void unknown(`"${command}" wrote no report to ${coverageFile}`);

    const { covered, total, missed, unmeasured } = newLineCoverage(await worktree.diff(run.baseSha), coverage);
    const without = unmeasured.length > 0 ? `, without ${unmeasured.length <= 3 ? unmeasured.join(", ") : `${unmeasured.length} files`}, which the report leaves out` : "";
    if (total === 0) return void unknown(`the report has none of the new lines${without}`);
    // Rounded down, so that it never shows the target while the target is missed.
    const percent = Math.floor((covered / total) * 100);
    const evidence = `Tests run ${percent}% of the new lines, and ${target}% are needed${without}`;
    if ((covered / total) * 100 >= target) return void this.setGate(gate, "passed", evidence);
    const lines = missed.map((line) => `- ${line}`).join("\n");
    if (problems.length > 0) return this.failed(gate, evidence, { builder: `${problems.join("\n")}\n\n${evidence}. No test runs these lines:\n${lines}` });
    return this.failed(gate, evidence, { tester: `${evidence}. Add tests that check what these lines do. If nothing needs some of them, say so in \`problems\`, and the builder removes them:\n${lines}` });
  }

  /** Takes over what an agent says about the criteria. Returns the ones that are not met, with the reason, and the ones it left out. */
  private checkCriteria(who: string, results: CriterionResult[]) {
    const { run } = this;
    const known = (id: string) => results.find((result) => result.id === id);
    // A criterion that was left out counts as not met.
    run.criteria = run.spec!.criteria.map(({ id }) => known(id) ?? { id, met: false, evidence: `The ${who} did not check it` });
    const unmet = run.criteria.filter(({ id, met }) => !met && known(id)).map(({ id, evidence }) => `${id} is not met: ${evidence}`);
    const unchecked = run.criteria.flatMap(({ id }) => (known(id) ? [] : [id]));
    return { unmet, unchecked, evidence: `${run.criteria.filter(({ met }) => met).length} of ${run.criteria.length} criteria met` };
  }

  /** Puts back files that an agent was not allowed to change. */
  private async undo(who: string, files: string[], worktree = this.worktree) {
    if (files.length === 0) return;
    this.say(`Undoing changes to ${files.join(", ")}, which the ${labelOf(who).toLowerCase()} may not change`);
    await worktree.restore(await worktree.head(), files);
  }

  /** Writes the changes to a file for one agent, without the files that it rarely needs. Also keeps all of them for the user. */
  private async writeChange(who: string, isLeftOut = isGenerated): Promise<{ change: Change; readable: string[] }> {
    const { run, deps, worktree } = this;
    const folder = deps.store.dir(run.id);
    const leftOut = (await worktree.filesIn(".", run.baseSha)).filter((file) => isLeftOut(file) || isPlanFile(file));
    const change: Change = { diffFile: join(folder, `changes-for-${who}.diff`), leftOut, planFile: join(folder, "plan.md") };
    await writeFile(change.diffFile, await worktree.diff(run.baseSha, leftOut));
    await writeFile(change.planFile, `${planText(run)}\n`);
    await this.keepDiff();
    return { change, readable: [folder] };
  }

  private async keepDiff() {
    await writeFile(this.deps.store.diffFile(this.run.id), await this.worktree.diff(this.run.baseSha));
  }

  /** A step that the user added: one of their commands or agents. */
  private async own(id: string): Promise<Stage> {
    const step = this.steps[this.position(id)] as OwnStep;
    // After a fix by another agent. A command runs again all the same, because it costs no tokens.
    if (!step.command && this.run.gates[id]?.status === "passed") return this.after(id);
    this.setGate(id, "running");
    const { passed, summary, problems, notes, refused, isOutside, isUnsure } = step.command ? await this.ownCommand(step.command) : await this.ownAgent(step);
    this.outcome(step.command ? "agentx" : id, summary);
    const isBuilt = this.position(id) > this.position("build");
    if (refused) {
      if (!isBuilt) {
        // There is nothing to fix yet, so the run goes on without what this step made.
        this.setGate(id, "passed", "Left out, because you refused what it wanted to add", { notes: `${notes}\n\n${refused}`.trim(), isUnsure: true });
        return this.after(id);
      }
      this.setGate(id, "failed", "You refused what it wanted to add");
      this.run.fixes = { ...this.run.fixes, builder: refused };
      return "build";
    }
    if (passed) {
      this.setGate(id, "passed", summary, { notes, isUnsure });
      return (step.changes.length > 0 ? await this.retest(step.label) : undefined) ?? this.after(id);
    }
    const feedback = [`${step.label} did not pass: ${summary}`, ...problems.map((problem) => `- ${problem}`)].join("\n");
    if (isBuilt) return (await this.failedAlready(id, step.command, summary, { builder: feedback })) ?? this.failed(id, summary, { builder: feedback }, { isOutside });
    this.setGate(id, "failed", summary);
    return this.askAboutPlan(step, problems.length > 0 ? problems : [summary]);
  }

  private async ownCommand(command: string): Promise<OwnResult> {
    this.say(`Running ${command}`, { kind: "run", target: command });
    const { exitCode, output } = await this.sandboxed(command);
    await this.worktree.discard();
    if (exitCode === 0) return { passed: true, summary: `"${command}" passed`, problems: [] };
    if (this.isLeft(command)) return { passed: true, summary: leftEvidence(command), problems: [], isUnsure: true };
    return { passed: false, summary: `"${command}" did not pass`, problems: [await this.excerpt(output) || "It printed nothing."], isOutside: looksOutside(exitCode, output) };
  }

  private async ownAgent(step: OwnStep): Promise<OwnResult> {
    const { run, deps, worktree } = this;
    const isBuilt = this.position(step.id) > this.position("build");
    const { change, readable } = isBuilt ? await this.writeChange(step.id) : {};
    const { output } = await this.agent(step.id, ownAgent(run, await this.pack(), step, change), { readable });
    if (step.changes.length === 0) return output;
    const allowed = new Set(await worktree.changedFiles(step.changes));
    // Only the tester decides what the acceptance tests say, and only the memory agent what is remembered.
    for (const file of [...(run.acceptance?.files ?? []), ...[...allowed].filter(isRecord)]) allowed.delete(file);
    await this.undo(
      step.id,
      (await worktree.changedFiles()).filter((file) => !allowed.has(file)),
    );
    const before = await worktree.head();
    const written = await worktree.commit(`${step.label}: ${run.spec!.title}`);
    // The step was added while the run was paused behind the review. Nothing reaches the merge without one.
    if (written.length > 0) for (const id of reviewsFor(run)) delete run.gates[id];
    const refused = await this.askAboutAdditions(step.id, await this.additions([], []));
    if (refused && !isBuilt) await worktree.reset(before);
    return { ...output, refused };
  }

  /** Tests again when one of the user's own agents changed files after the tests had passed. */
  private async retest(label: string): Promise<Stage | undefined> {
    const { run } = this;
    if (run.gates.tests?.status !== "passed") return undefined;
    this.setGate("tests", "running");
    const { passed, evidence, output, isUnsure, isOutside } = await this.runTests();
    if (!passed) return this.failed("tests", evidence, { builder: `The tests fail after the changes by ${label}. ${evidence}:\n${await this.excerpt(output)}` }, { isOutside });
    this.setGate("tests", "passed", evidence, { isUnsure });
    return undefined;
  }

  /** Nothing is built yet, so there is no builder to send a problem to. */
  private async askAboutPlan(step: OwnStep, problems: string[]): Promise<Stage> {
    const { run } = this;
    const answer = await this.decide({
      title: `${step.label} found a problem before the build. What now?`,
      sections: [step.command ? { title: "What it printed", output: problems.join("\n") } : { title: "What it found", items: problems }],
      options: [
        { id: "change", label: "Change the plan", asksForText: true },
        { id: "continue", label: "Build it anyway" },
        { id: "cancel", label: "Cancel the run" },
      ],
    }, "own-step");
    if (answer.id === "cancel") return this.cancel();
    if (answer.id === "continue") {
      this.setGate(step.id, "passed", "You chose to build it anyway", { isUnsure: true });
      return this.after(step.id);
    }
    run.interview.push({ question: `${step.label} found this:\n${problems.join("\n")}\nThe user asked for this change to the spec:`, answer: answer.text });
    this.learn("decision", `${step.label} found this before the build: ${problems.join("; ")}. The user asked: ${answer.text}`);
    // The setup command runs again after the approval, and it must only ever see the user's own code.
    keepTasks(run);
    await this.startOver();
    return "spec";
  }

  /** Brings the documentation up to date. Costs nothing when there is none, or when nothing changed that it could be about. */
  private async docs(): Promise<Stage> {
    const { run, worktree } = this;
    const step = "docs-writer";
    const fix = run.fixes?.[step];
    // After a fix by another agent.
    if (run.gates[step]?.status === "passed" && !fix) return this.after(step);
    const skip = (why: string) => {
      this.setGate(step, "passed", why);
      return this.after(step);
    };
    if (run.isNew) return skip("The builder wrote the first documents");
    const depth = (path: string) => path.split("/").length;
    const documents = (await worktree.allFiles()).filter(isDocument).toSorted((a, b) => depth(a) - depth(b));
    if (documents.length === 0) return skip("This project has no documentation");
    if (!fix && (await worktree.filesSince(run.baseSha)).every((file) => isDocument(file) || isTestFile(file))) return skip("Nothing changed that needs documentation");

    this.setGate(step, "running");
    const { change, readable } = await this.writeChange(step, (file) => isGenerated(file) || isTestFile(file));
    const { output } = await this.agent(step, docsAgent(run, await this.pack(), { documents, change }), { readable });
    this.fixed(step);
    this.outcome(step, output.summary);
    await this.undo(step, (await worktree.changedFiles()).filter((file) => !isDocument(file) || run.acceptance?.files.includes(file)));
    const updated = await worktree.commit(`Update the documentation: ${run.spec!.title}`);
    this.setGate(step, "passed", documentEvidence(updated));
    // The tests run once more before the merge, so a change of words does not have to wait for them here.
    return this.after(step);
  }

  /**
   * Runs what the builder named to show the change, so that the reviewer and the user see what it really does. Costs no tokens.
   * Returns where to go when that does not work. The builder gets one chance, and after that the user is told: it must not hold up the run.
   */
  private async showResult(): Promise<Stage | undefined> {
    const { run, deps, worktree } = this;
    const gate = "result";
    const skip = (why: string, isUnsure = false) => {
      run.result = { commit: "", items: [], ...(run.result?.isSentBack && { isSentBack: true }) };
      this.setGate(gate, "passed", why, { isUnsure });
    };
    if ((await worktree.filesSince(run.baseSha)).every((file) => isDocument(file) || isTestFile(file))) return void skip("Nothing changed that can be run");
    const { show, why } = whatToShow(run);
    if (show.length === 0) return void (why ? skip(`Nothing to show: ${why}`) : skip("The builder named nothing to show", true));
    if (run.gates[gate]?.status === "passed" && (await this.isResultCurrent(show))) return undefined;

    this.setGate(gate, "running");
    const folder = join(deps.store.dir(run.id), "result");
    await rm(folder, { recursive: true, force: true });
    const items: Shown[] = [];
    let isOutside = false;
    for (const [index, one] of show.entries()) {
      this.say(`Running ${one.command}`, { kind: "run", target: one.command });
      await clearPictures(run.worktree);
      const item = await worktree.keeping(async (): Promise<Shown> => {
        const { exitCode, output } = await this.briefly(one.command);
        return { ...one, exitCode, output: readable(output), pictures: await takePictures(run.worktree, folder, index + 1) };
      });
      items.push(item);
      if (!isShown(item) && looksOutside(item.exitCode, item.output)) isOutside = true;
    }
    const failed = items.filter((item) => !isShown(item));
    const { isSentBack } = run.result ?? {};
    run.result = { commit: await worktree.head(), items, ...(isSentBack && { isSentBack }) };
    const evidence = resultEvidence(run.result);
    this.outcome("agentx", evidence);
    if (failed.length === 0 || isOutside || isSentBack) return void this.setGate(gate, "passed", evidence, { isUnsure: failed.length > 0 });

    run.result.isSentBack = true;
    this.setGate(gate, "failed", evidence);
    this.say("The builder finds out whether the change or the command is wrong");
    run.fixes = {
      ...run.fixes,
      builder: `agentx has run what you named in \`show\` on the finished change, and this did not work. Find out whether the change or the command is wrong, and put it right. Then report all of \`show\` again, with what stays as it is:\n${failedToShow(items)}`,
    };
    return "build";
  }

  /** Whether the user would still see the same as when the commands ran. */
  private async isResultCurrent(show: ToShow[]): Promise<boolean> {
    const { result } = this.run;
    if (!result?.commit || !isDeepStrictEqual(result.items.map(({ title, command }) => ({ title, command })), show)) return false;
    return (await this.worktree.filesIn(".", result.commit)).every((file) => isRecord(file) || isDocument(file) || isTestFile(file));
  }

  /** Runs a command that has to end soon, and stops what it leaves running. */
  private async briefly(command: string): Promise<{ exitCode: number; output: string }> {
    const { deps } = this;
    const limit = AbortSignal.timeout(showLimit);
    try {
      return await this.sandboxed(command, this.run.worktree, { signal: AbortSignal.any([deps.signal, limit]), isAlone: true });
    } catch (error) {
      if (deps.signal.aborted || !limit.aborted) throw error;
      return { exitCode: 1, output: `agentx stopped this command after ${showLimit / 60_000} minutes. It has to end by itself.` };
    }
  }

  private async review(): Promise<Stage> {
    const { run, deps } = this;
    const notShown = await this.showResult();
    if (notShown) return notShown;
    await this.save();
    // A review that passed is not repeated, neither after a pause nor after a fix for another one.
    // One that was not needed can be after a fix, and finding that out costs nothing.
    const open = reviewsFor(run).filter((id) => run.gates[id]?.status !== "passed" || !run.reviews?.[id]);
    const ready: { id: ReviewId; look: () => Promise<Reviewed> }[] = [];
    // One after the other, because all of them write to the same files.
    for (const id of open) {
      const look = await this.prepareReview(id);
      if (look) ready.push({ id, look });
    }
    const finish = async ({ id, look }: (typeof ready)[number]) => {
      const problem = await look();
      await this.save();
      return problem ? [{ id, ...problem }] : [];
    };
    // They only read, and none of them hears about the others. With commands, they could get in each other's way.
    const areApart = ready.every(({ id }) => !deps.config.agents[reviews[id].agent]!.tools.includes("commands"));
    const failed: Awaited<ReturnType<typeof finish>> = [];
    if (areApart) {
      // When one of them stops, the others finish, because their work would be lost.
      const all = await Promise.allSettled(ready.map(finish));
      for (const one of all) {
        if (one.status === "rejected") throw one.reason;
        failed.push(...one.value);
      }
    } else for (const one of ready) failed.push(...(await finish(one)));
    this.fixed("reviewer");
    const [first] = failed;
    if (!first) return this.after("review");
    // All of them have looked at it by now, so everything can be fixed at once.
    const fixes: Fixes = {};
    for (const [who, text] of failed.flatMap((one) => Object.entries(one.fixes) as [Fixer, string][])) fixes[who] = fixes[who] ? `${fixes[who]}\n\n${text}` : text;
    return this.failed(first.id, first.evidence, fixes);
  }

  /** Who can put right what is wrong in a file. Only the tester can change its tests, and documents are the docs writer's. */
  private fixerOf(location: string): Fixer {
    const { run } = this;
    const file = location.trim().replace(/^\.\//, "").replace(/:\d.*$/, "");
    if (run.acceptance?.files.includes(file)) return hasTester(run) ? "tester" : "builder";
    return isDocument(file) && !run.isNew && this.position("docs-writer") !== -1 ? "docs-writer" : "builder";
  }

  /** What a review found before, when it only has to look at the fix. */
  private async earlierReview(id: ReviewId): Promise<EarlierReview | undefined> {
    const { run, deps, worktree } = this;
    const earlier = run.reviews?.[id];
    if (!earlier) return undefined;
    if (earlier.commit === (await worktree.head())) return earlier;
    const fixFile = join(deps.store.dir(run.id), `fix-for-${id}.diff`);
    await writeFile(fixFile, await worktree.diff(earlier.commit));
    return { ...earlier, fixFile };
  }

  /** Gets everything ready for one reviewer. Returns what has it look at the change, or nothing when that is not needed. */
  private async prepareReview(id: ReviewId): Promise<(() => Promise<Reviewed>) | undefined> {
    const { run, worktree } = this;
    const { agent } = reviews[id];
    const isSecurity = id === "security-reviewer";
    if (isSecurity && (await worktree.filesSince(run.baseSha)).every((file) => isDocument(file) || isTestFile(file))) {
      this.setGate(id, "passed", "Nothing changed that could affect security");
      return undefined;
    }
    const isAside = (file: string) => isGenerated(file) || (isSecurity && (isDocument(file) || isTestFile(file)));
    const { change, readable } = await this.writeChange(id, isAside);
    if (isSecurity && !needsSecurityReview(run, await readFile(change.diffFile, "utf8"))) {
      this.setGate(id, "passed", `${notNeeded}: nothing here touches ${riskKinds.slice(0, -1).join(", ")}, or the ${riskKinds.at(-1)}`);
      return undefined;
    }
    this.setGate(id, "running");
    const pack = await this.pack();
    const earlier = await this.earlierReview(id);
    const call: AgentCall<ReviewReport | SmallReviewReport> = isSecurity ? securityAgent(run, pack, change, earlier) : reviewerAgent(run, pack, change, { isSecond: id === "second-review", earlier });
    return () => this.reviewBy(id, call, readable);
  }

  /** Has one reviewer look at the change. */
  private async reviewBy(id: ReviewId, call: AgentCall<ReviewReport | SmallReviewReport>, readable: string[]): Promise<Reviewed> {
    const { run, worktree } = this;
    const { agent, who } = reviews[id];
    const { output } = await this.agent(agent, call, { readable, review: id });
    (run.reviews ??= {})[id] = { summary: output.summary, findings: output.findings, commit: await worktree.head() };
    this.outcome(agent, output.summary, id);

    const blocking = output.findings.filter(({ severity }) => severity === "blocking");
    const minor = output.findings.length - blocking.length;
    const criteria = "criteria" in output ? this.checkCriteria(who, output.criteria) : undefined;
    const withCriteria = (text: string) => (criteria ? `${text}, ${criteria.evidence}` : text);
    const problems: [Fixer, string][] = [
      ...(criteria?.unmet ?? []).map((text): [Fixer, string] => ["builder", text]),
      ...blocking.map(({ location, problem }): [Fixer, string] => [this.fixerOf(location), `${location}: ${problem}`]),
    ];
    // Nothing to fix for anyone else, so the reviewer completes its own report.
    if (problems.length === 0) problems.push(...(criteria?.unchecked ?? []).map((id): [Fixer, string] => ["reviewer", `It did not say whether ${id} is met`]));
    if (problems.length > 0) {
      const name = who.charAt(0).toUpperCase() + who.slice(1);
      const evidence = withCriteria(blocking.length > 0 ? `${name} found ${count(blocking.length, "blocking problem")}` : "The change does not do all of the plan");
      this.setGate(id, "failed", evidence);
      const fixes: Fixes = {};
      for (const [fixer, text] of problems) fixes[fixer] = `${fixes[fixer] ?? (fixer === "reviewer" ? "The report was not complete:" : `The ${who} found:`)}\n- ${text}`;
      return { evidence, fixes };
    }
    const kind = id === "security-reviewer" ? "security problems" : "problems";
    const found = minor > 0 ? `No blocking ${kind}, ${count(minor, "small remark")}` : `No ${kind} found`;
    this.setGate(id, "passed", withCriteria(id === "second-review" ? `Second reviewer: ${found.charAt(0).toLowerCase()}${found.slice(1)}` : found));
    return undefined;
  }

  private setGate(name: string, status: Gate["status"], evidence = "", { notes, isUnsure }: { notes?: string; isUnsure?: boolean } = {}) {
    this.run.gates[name] = { status, evidence, ...(notes && { notes }), ...(isUnsure && { isUnsure }) };
    this.deps.host.update(this.run);
  }

  /** Sends the work back to whoever can put it right. Has the cause looked into when that is not clear, or when a fix has not helped. */
  private async failed(gate: string, evidence: string, fixes: Fixes, { isOutside = false, isClear = false } = {}): Promise<Stage> {
    const { run } = this;
    this.setGate(gate, "failed", evidence);
    const stage = stageOf(gate);
    const problem: Problem = { stage, evidence, output: tail(Object.values(fixes).join("\n\n")), fixes };
    const isRepeated = run.tries?.some((one) => one.stage === stage && one.fixers.some((who) => who in fixes));
    const isUnclear = (isRepeated || isOutside) && !isClear && !isReport(problem);
    if (this.isUsedUp(stage) || isUnclear) return this.stuck(problem);
    this.record(problem);
    return this.sendBack(evidence);
  }

  /** How often the work went back for a step that has not passed since. */
  private triesAt = (stage: Stage) => (this.run.tries ?? []).filter((one) => one.stage === stage && !one.isFree).length;

  /** Only problems of the same step count together. A run that gets further can go on. */
  private isUsedUp = (stage: Stage) => this.triesAt(stage) >= maxRetries;

  /** Has the "solve" stage find out how to go on. */
  private stuck(problem: Problem): Stage {
    const { run } = this;
    if (!problem.needsUser && this.isUsedUp(problem.stage)) problem.isLast = true;
    this.record(problem);
    run.problem = problem;
    return "solve";
  }

  /** Keeps what did not work, and what has to be fixed for it. */
  private record(problem: Problem) {
    const { run } = this;
    const { stage, evidence, fixes } = problem;
    const output = tail(withoutNote(problem.output), 1500);
    // Something that no agent can solve is not a failed try.
    const isFree = problem.isLast || problem.needsUser;
    (run.tries ??= []).push({ stage, evidence, output, fixers: Object.keys(fixes) as Fixer[], ...(isFree && { isFree: true as const }) });
    this.learn("failed check", `${evidence}\n${output}`);
    // Another agent can still have something to fix from before.
    if (!problem.task) run.fixes = { ...run.fixes, ...fixes };
    run.attempt = this.triesAt(stage) + 1;
  }

  /** Forgets what did not work, because the user has changed something about it. */
  private startCounting() {
    this.run.attempt = 1;
    delete this.run.tries;
    delete this.run.sessions.planner;
  }

  /** Goes to the first agent that has something to fix. */
  private sendBack(evidence: string): Stage {
    const { fixes = {} } = this.run;
    const fixers = fixStages.filter(([who]) => fixes[who]);
    this.outcome("agentx", `Sent back to the ${fixers.map(([who]) => labelOf(who).toLowerCase()).join(" and the ")}: ${evidence}`);
    return fixers[0]![1];
  }

  /** Something does not work, and repeating it would not help. Finds the cause, and what has to happen before it is tried again. */
  private async solve(): Promise<Stage> {
    const { run, deps } = this;
    const problem = run.problem!;
    if (problem.needsUser && this.isDoubtful(problem)) this.doubt(problem, problem.needsUser, "Find out whether that is true. If there is another way, take it.");
    if (problem.needsUser) return this.askForHelp(problem, problem.needsUser);
    if (problem.isLast) return this.askAfterRetries(problem);
    const canSolve = this.canPlannerSolve(problem);
    if (!problem.advice) {
      // Only for the same problem, where it still knows what it has tried.
      const session = run.tries?.some(({ cause }) => cause) ? run.sessions.planner : undefined;
      const { output, session: next } = await this.agent("planner", plannerAgent(run, await this.pack(), deps.config, canSolve), { session });
      run.sessions.planner = next;
      problem.advice = output;
      const last = run.tries?.at(-1);
      if (last) last.cause = output.cause;
      this.learn("failed check", `The planner found the cause of that: ${output.cause}`);
      this.outcome("planner", output.cause);
      await this.save();
    }
    const { advice } = problem;
    if (advice.next === "done" && canSolve && !(problem.oldCommand && advice.isOld)) return this.takeSolution(problem, advice);
    if (canSolve) await this.worktree.discard();
    if (advice.next === "plan") return this.replan(`${advice.cause}\n${advice.steps}`.trim());
    const approval = advice.next === "commands" ? this.changeCommands(problem, advice) : undefined;
    if (approval) return approval;
    if (advice.next === "fix" || advice.next === "done") {
      if (problem.oldCommand && advice.isOld) return this.askAboutOld(problem, problem.oldCommand, advice);
      // Before the build there is no agent that could change something.
      if (problem.stage !== "baseline") return this.assign(problem, advice);
      // A run that was paused when agentx still ran the tests before the build.
      if (problem.fixes.builder) return this.solved(problem, "");
    }
    const steps = advice.steps || advice.fixes.map(({ what }) => what).join("\n");
    return this.askForHelp(problem, { problem: advice.cause, steps, command: advice.command, who: "planner" });
  }

  /** Whether the planner may put a problem right itself. What is not built yet is the work of others, and nobody has checked it. */
  private canPlannerSolve = ({ stage, task }: Problem) => !task && this.run.builds.length > 0 && !["baseline", "first-tests", "build"].includes(stage);

  /** Takes over what the planner has put right. All checks that a builder's fix would get come after it. */
  private async takeSolution(problem: Problem, { cause, wrongTest = "" }: Advice): Promise<Stage> {
    const { run, worktree } = this;
    const { corrected, putBack } = await this.keepRules("planner", worktree, { mayCorrect: Boolean(wrongTest) });
    const changed = await worktree.commit(`Fix: ${problem.evidence}`);
    await this.keepTests([], corrected);
    if (changed.length > 0) {
      delete run.gates.tests;
      this.markFirst(false);
      run.builds.push({ summary: cause, assumptions: [], newDependencies: [], newServices: [], wrongTest, needsUser: null, planProblem: "", show: [], nothingToShow: "", by: "planner", ...(corrected.length > 0 && { correctedTests: corrected }), ...(putBack.length > 0 && { putBack }) });
    }
    run.fixes = this.fixesWithout(problem);
    delete run.problem;
    await this.save();
    const refused = await this.askAboutAdditions("planner", await this.additions([], []));
    if (refused) run.fixes = { ...run.fixes, builder: refused };
    // Nothing in the files was wrong, so the reviewer has to look again. A command just runs again.
    if (changed.length === 0 && problem.stage === "review") run.fixes = { ...run.fixes, reviewer: `The planner has looked into this and changed nothing: ${cause}` };
    if (fixStages.some(([who]) => run.fixes?.[who])) return this.sendBack(problem.evidence);
    return changed.length > 0 ? this.next("build") : problem.stage;
  }

  /**
   * Whether the planner looks first when an agent leaves something to the user. The agent can give up too early, and the user can be
   * away for hours. Only once, because the agent would say the same again. With a command, one key press of the user is enough.
   */
  private isDoubtful = ({ stage, needsUser }: Problem) => !offered(needsUser!.command) && !this.run.tries?.some((one) => one.stage === stage && one.cause);

  /** Has the planner look into something that an agent leaves to the user. */
  private doubt(problem: Problem, { problem: what, steps, who }: NeedsUser & { who: string }, then: string) {
    problem.output = `The ${labelOf(who).toLowerCase()} says that only the user can solve this: ${what}\n${steps}\n${then}\n\n${problem.output}`;
    delete problem.needsUser;
  }

  /** Gives each agent what the planner wants it to do. */
  private assign(problem: Problem, { cause, fixes: assigned }: Advice): Stage {
    const { run } = this;
    const { stage, evidence, output } = problem;
    if (stage === "first-tests") {
      this.tellFirstTests(`The planner has looked into this. The cause: ${cause}\nWhat you have to do: ${assigned.map(({ what }) => what).join("\n")}\n\nWhat went wrong: ${evidence}\n${output}`);
      delete run.problem;
      return stage;
    }
    const canFix: Record<Fixer, boolean> = {
      builder: true,
      // The others have nothing to look at before all tasks are built.
      tester: !problem.task && hasTester(run),
      "docs-writer": !problem.task && !run.isNew && this.position("docs-writer") !== -1,
      reviewer: stage === "review",
    };
    const tasks: Fixes = {};
    for (const { who, what } of assigned) {
      const fixer = canFix[who] ? who : "builder";
      tasks[fixer] = tasks[fixer] ? `${tasks[fixer]}\n${what}` : what;
    }
    const told = Object.entries(tasks).map(([who, what]) => [
      who,
      `The planner has looked into this. The cause: ${cause}\nWhat you have to do: ${what}\n\nWhat went wrong: ${evidence}\n${output}`,
    ]);
    const last = run.tries?.at(-1);
    if (last && told.length > 0) last.fixers = Object.keys(tasks) as Fixer[];
    if (problem.task) {
      this.tellBuilder(problem, told[0]?.[1] ?? problem.fixes.builder ?? output);
      delete run.problem;
      return "build";
    }
    // The planner has decided about all of this problem, but not about what is left from another one.
    run.fixes = { ...this.fixesWithout(problem), ...(told.length > 0 ? Object.fromEntries(told) : problem.fixes) };
    delete run.problem;
    return this.sendBack(evidence);
  }

  /** Tells the builder that has the problem what to do: the one of a task, or the one that works on the whole change. */
  private tellBuilder({ task: id }: Problem, text: string) {
    const { run } = this;
    const task = run.tasks?.find((one) => one.id === id);
    if (task) task.fix = text;
    else run.fixes = { ...run.fixes, builder: text };
  }

  /** What has to be fixed apart from this problem. */
  private fixesWithout({ fixes, task }: Problem): Fixes {
    if (task) return this.run.fixes ?? {};
    return Object.fromEntries(Object.entries(this.run.fixes ?? {}).filter(([who]) => !(who in fixes)));
  }

  /** Takes over the commands that the planner corrected. The user approves them, because the setup runs with their normal access. */
  private changeCommands(problem: Problem, { cause, setupCommand, testCommand }: Advice): Stage | undefined {
    const { run, deps } = this;
    const { config } = deps;
    const now = this.commands();
    // Only the user can change what their own settings say.
    const setup = config.setupCommand === undefined && !run.isNew && setupCommand !== now.setup ? setupCommand : null;
    const test = config.testCommand === undefined && testCommand !== (run.testCommand ?? now.test) ? testCommand : null;
    if (!setup && !test) return undefined;
    if (setup) run.spec!.setupCommand = setup;
    if (test) run.spec!.testCommand = run.testCommand = test;
    const changes = [...(setup ? [`The setup command is now "${setup}".`] : []), ...(test ? [`The test command is now "${test}".`] : [])];
    keepTasks(run);
    run.planProblem = { why: [cause, ...changes].join(" "), isCommands: true };
    if (problem.task) this.tellBuilder(problem, `${run.planProblem.why}\nGo on, and finish your task.`);
    run.fixes = this.fixesWithout(problem);
    delete run.problem;
    return "approve";
  }

  /** Something is in the way that no agent can change, such as a missing program. */
  private async askForHelp(problem: Problem, need: NeedsUser & { who: string }): Promise<Stage> {
    const { run, deps } = this;
    const { problem: what, who } = need;
    const command = offered(need.command);
    if (command && (await this.worksInside(command))) return this.solved(problem, `This was in the way: ${what} agentx has run "${command}" in a sandbox of its own, and that worked.`);
    const free = command && (await this.runsUnasked(command));
    if (command && free) return this.runOutside(problem, what, command, free);
    let asked = await this.helpDecision(problem, need, command);
    let answer = await this.decide(asked, "help");
    while (command && (answer.id === "run" || answer.id === "always")) {
      const now = await this.helpDecision(problem, need, command);
      if (isDeepStrictEqual(now, asked)) {
        if (answer.id === "always") await deps.store.setAllowed(run.repoRoot, command, true);
        return this.runOutside(problem, what, command, "asked");
      }
      this.say("What the command runs has changed since you were asked, so you are asked again");
      asked = now;
      answer = await this.decide(asked);
    }
    if (answer.id === "cancel") return this.cancel();
    if (answer.id === "leave") return this.leave(problem);
    if (answer.id === "without-host") return this.goOnWithoutHost(problem);
    if (answer.id === "guide") return this.guide(problem, answer.text, `The ${labelOf(who).toLowerCase()} found: ${what} The user said`);
    if (answer.id === "plan") return this.changePlanTo(answer.text);
    if (answer.id === "planner") {
      this.doubt(problem, need, "The user asks for another way.");
      return "solve";
    }
    await deps.commands.takeDownloads();
    return this.solved(problem, `The user has put this right: ${what}`);
  }

  /**
   * Whether a command does its work in the sandbox that agentx has for the project's commands. It lets through more than those of the AI
   * tools: they refuse files such as .vscode/settings.json, which many packages have. Once in a run, because then it did not help.
   */
  private async worksInside(command: string): Promise<boolean> {
    const { run, deps } = this;
    if (!deps.commands.hasSandbox || run.triedInside?.includes(command) || run.outside?.some((one) => one.command === command)) return false;
    (run.triedInside ??= []).push(command);
    await this.save();
    this.say(`Trying ${command} in agentx's own sandbox`, { kind: "run", target: command });
    const limit = AbortSignal.timeout(insideLimit);
    try {
      const { exitCode } = await deps.commands.sandboxed(command, AbortSignal.any([deps.signal, limit]));
      if (exitCode === 0) await this.keepInstall(command);
      return exitCode === 0;
    } catch (error) {
      if (deps.signal.aborted || !limit.aborted) throw error;
      return false;
    }
  }

  /** Whether agents that change files have worked here. Also before the build, because the first tests are written and run then. */
  private get hasAgentWork() {
    return this.run.builds.length > 0 || Boolean(this.run.turns?.some(({ agent }) => agent === "builder" || agent === "tester"));
  }

  /** Why a command may run without a question, if it may. Never twice in a run, because then it did not help. */
  private async runsUnasked(command: string): Promise<"allowed" | "download" | undefined> {
    const { run, deps, worktree } = this;
    if (run.outside?.some((one) => one.command === command)) return undefined;
    const isAllowed = (await deps.store.allowed(run.repoRoot)).includes(command);
    if (!this.hasAgentWork) return isDownload(command) ? "download" : isAllowed ? "allowed" : undefined;
    // From here on, agents can have changed what a command runs. A download runs nothing of theirs, if they left alone what steers it.
    if (!isAllowed || !isDownload(command)) return undefined;
    const changed = await worktree.filesSince(run.baseSha);
    const links = (await worktree.snapshot("HEAD")).files.filter(({ isLink }) => isLink).map(({ path }) => path);
    return changed.some((file) => steersDownloads(file) || links.includes(file)) ? undefined : "download";
  }

  private async helpDecision(problem: Problem, { problem: what, steps, who }: NeedsUser & { who: string }, command: string | undefined): Promise<Decision> {
    const { run, deps, worktree } = this;
    const isAllowed = command !== undefined && (await deps.store.allowed(run.repoRoot)).includes(command);
    const scripts = command ? await scriptsIn(command, run.worktree, (file) => worktree.show(run.baseSha, file)) : [];
    const earlier = run.outside?.findLast((one) => one.command === command);
    const reach = [
      `It runs in ${run.worktree} as if you typed it there. It can read and change all your files, use your logins, and reach every address.`,
      ...(scripts.length > 0 ? [`It names ${scripts.map(({ name }) => `\`${name}\``).join(", ")}, which ${scripts.length > 1 ? "are" : "is"} new or changed since the run started. Read ${scripts.length > 1 ? "them" : "it"} in the details first.`] : []),
      ...(this.hasAgentWork ? ["Agents have changed this project, so a command that runs the project's code also runs theirs."] : []),
      ...(isAllowed && !earlier ? ["You always allow this command here. agentx asks this time because agents could have changed what it runs."] : []),
      ...(earlier ? [`agentx has already run this command once. It ${earlier.exitCode === 0 ? "worked, but did not solve the problem" : "failed"}.`] : []),
    ];
    return {
      title: command ? "Run this with your normal access?" : "This needs you, because no agent can fix it",
      ...(command && { asUser: command }),
      sections: [
        { title: `What the ${labelOf(who).toLowerCase()} found`, text: what },
        ...(command ? [{ title: "What the command can touch", items: reach }] : []),
        ...(steps ? [{ title: command ? "Or do it yourself" : "What to do", text: steps }] : []),
      ],
      details: [...scripts.map(({ name, text }) => ({ title: name, output: text })), { title: problem.evidence, output: problem.output }],
      options: [
        ...(command ? [{ id: "run", label: "Run it, and go on" }] : []),
        ...(command && !isAllowed && scripts.length === 0 && canAlwaysAllow(command) ? [{ id: "always", label: "Run it, and always allow it in this project" }] : []),
        { id: "shell", label: "Open a shell there", opensShell: run.worktree },
        { id: "done", label: "I have done it, go on" },
        ...(problem.oldCommand && problem.advice?.isOld ? [leaveOption] : []),
        ...this.withoutHostOption(problem),
        ...(problem.advice ? [] : [{ id: "planner", label: "Have the planner look for another way" }]),
        run.builds.length > 0
          ? { id: "guide", label: "Tell the builder what to do", asksForText: true }
          : { id: "plan", label: "Change the plan", asksForText: true },
        { id: "cancel", label: "Cancel the run" },
      ],
    };
  }

  /** What a command gets around when it runs with the user's agreement. */
  private get beyond(): string {
    return this.deps.commands.hasSandbox ? "outside the sandbox" : "without the safety check";
  }

  /** Runs what an agent proposed with the user's normal access. If it fails, the planner looks at why. */
  private async runOutside(problem: Problem, what: string, command: string, because: OutsideCommand["because"]): Promise<Stage> {
    const { run, deps, worktree } = this;
    this.say(`Running ${command} ${this.beyond}${because === "allowed" ? ", as you always allow here" : ""}`, { kind: "run", target: command });
    // A copy has only what is committed, so nothing that an agent has hidden from git.
    const copy = { repoRoot: run.repoRoot, commit: await worktree.head(), path: join(deps.store.dir(run.id), "clean") };
    const { exitCode, output } = await (because === "download"
      ? inCleanCopy(copy, () => deps.commands.in(copy.path).asUser(command, deps.signal))
      : deps.commands.asUser(command, deps.signal));
    (run.outside ??= []).push({ command, at: new Date().toISOString(), exitCode, because });
    if (exitCode !== 0) {
      this.outcome("agentx", `${command} failed`);
      problem.output = `${problem.output}\n\nThe cause was: ${what}\nagentx then ran "${command}" ${this.beyond} with the user's normal access, and it failed:\n${await this.excerpt(output)}`;
      delete problem.needsUser;
      delete problem.advice;
      return "solve";
    }
    if (because === "asked") this.learn("decision", `${what} The user let agentx run "${command}" ${this.beyond} for that.`);
    await this.keepInstall(command);
    // It could have been a package that only the user can download.
    await deps.commands.takeDownloads();
    return this.solved(problem, `This was in the way: ${what} agentx has run "${command}" ${this.beyond}, and that worked.`);
  }

  /** An install can bring the lock file up to date. Anything else that it leaves is not part of the change. */
  private async keepInstall(command: string): Promise<void> {
    const { run, worktree } = this;
    if (run.builds.length === 0) return;
    const changed = await worktree.changedFiles();
    await worktree.restore("HEAD", changed.filter((file) => !isManifest(file) && !isLockFile(file)));
    await worktree.commit(`Run ${command}`);
  }

  /** What was in the way is gone, so the step that did not work gets another try. */
  private async solved(problem: Problem, how: string): Promise<Stage> {
    const { run } = this;
    run.fixes = this.fixesWithout(problem);
    delete run.problem;
    this.startCounting();
    // What was in the way could have made them fail before the change too.
    run.before = Object.fromEntries(Object.entries(run.before ?? {}).filter(([, { answer }]) => answer));
    // Tests that could not run are there already, and only have to run again.
    if (problem.stage === "first-tests" && (problem.needsUser || !run.firstTests?.tests.length)) this.tellFirstTests(`${how}\nGo on, and finish the tests.`);
    if (problem.stage === "build") this.tellBuilder(problem, `${how}\nGo on, and finish ${problem.task ? "your task" : "what the spec describes"}.`);
    return problem.stage;
  }

  /** The user decides what to do with a check that had failed before the change, for the same cause. */
  private async askAboutOld(problem: Problem, command: string, { cause, fixes: advised }: Advice): Promise<Stage> {
    const { run } = this;
    const answer = await this.decide({
      title: `"${command}" failed before this change too. What now?`,
      sections: [{ title: "What the planner found", text: cause }],
      details: [
        { title: "What it prints now", output: tail(problem.output, 3000) },
        { title: "What it printed before the change", output: tail(run.before![command]!.output, 3000) },
      ],
      options: [
        { id: "fix", label: "Have the builder fix that too" },
        leaveOption,
        { id: "done", label: "I have fixed it, run it again" },
        { id: "cancel", label: "Cancel the run" },
      ],
    }, "old-failure");
    if (answer.id === "cancel") return this.cancel();
    if (answer.id === "leave") return this.leave(problem);
    if (answer.id === "done") return this.solved(problem, "The user has fixed it.");
    run.before![command]!.answer = "fix";
    const what = advised.map((one) => one.what).join("\n");
    // Without this, whoever checks the change takes it for something that nobody asked for, and has it removed again.
    run.requests.push(`Also put right that "${command}" fails, although it did before this change. The cause: ${cause}`);
    this.learn("decision", `"${command}" had failed before the change, and the user wants that fixed too`);
    run.fixes = { ...this.fixesWithout(problem), builder: `This already failed before your change. Put it right as well. The cause: ${cause}\n${what}\n\n${problem.fixes.builder}` };
    delete run.problem;
    this.startCounting();
    return "build";
  }

  /** Goes on although a check fails, because it had failed before the change. It stays marked, so that nothing merges by itself. */
  private leave(problem: Problem): Promise<Stage> {
    this.run.before![problem.oldCommand!]!.answer = "leave";
    return this.solved(problem, "The user leaves this as it is.");
  }

  private async askAfterRetries(problem: Problem): Promise<Stage> {
    const { run } = this;
    const { evidence, output } = problem;
    const cause = run.tries?.findLast((one) => one.cause)?.cause;
    const answer = await this.decide({
      title: `Still not right after ${maxRetries} retries. What now?`,
      sections: [
        { title: "What does not work", text: evidence },
        ...(cause ? [{ title: "What the planner took for the cause", text: cause }] : []),
      ],
      details: [{ title: "What still has to be fixed", output: tail(output, 3000) }],
      options: [
        ...(run.builds.length > 0 ? [{ id: "guide", label: "Tell the builder what to do", asksForText: true }] : []),
        { id: "retry", label: isReport(problem) ? `Allow ${maxRetries} more retries` : `Have the planner look again, with ${maxRetries} more retries` },
        ...this.withoutHostOption(problem),
        { id: "plan", label: "Change the plan", asksForText: true },
        { id: "cancel", label: "Cancel the run" },
      ],
    }, "retries");
    if (answer.id === "cancel") return this.cancel();
    if (answer.id === "without-host") return this.goOnWithoutHost(problem);
    if (answer.id === "guide") return this.guide(problem, answer.text, `After the checks had failed ${maxRetries + 1} times, the user said`);
    if (answer.id === "plan") return this.changePlanTo(answer.text);
    run.attempt = 1;
    for (const one of run.tries ?? []) one.isFree = true;
    // The one that comes now is the first of the new ones.
    delete run.tries?.at(-1)?.isFree;
    delete problem.isLast;
    if (!isReport(problem)) return "solve";
    delete run.problem;
    return this.sendBack(evidence);
  }

  private withoutHostOption({ stage }: Problem): DecisionOption[] {
    return this.deps.forge && stage === "merge" && this.run.gates[hostGate]?.status === "failed" ? [withoutHost(this.deps.forge.name)] : [];
  }

  /** The user has seen that the checks of the code host fail, and that is no reason for them to wait. */
  private goOnWithoutHost(problem: Problem): Promise<Stage> {
    this.run.goesOnWithoutHost = true;
    this.learn("decision", `The checks on ${this.deps.forge!.name} did not pass, and the user went on without them: ${problem.advice?.cause ?? problem.evidence}`);
    return this.solved(problem, "The user goes on without these checks.");
  }

  /** The user knows how to solve it, so the builder does what they say. */
  private guide(problem: Problem, text: string, when: string): Stage {
    const { run } = this;
    run.requests.push(text);
    this.learn("decision", `${when}: ${text}`);
    this.checkAllAgain();
    // What they said is among the requests, which every builder gets.
    this.tellBuilder(problem, (!problem.task && run.fixes?.builder) || problem.output);
    delete run.problem;
    this.startCounting();
    return "build";
  }

  private changePlanTo(text: string): Stage {
    this.learn("decision", `The user asked for a change to the approved plan: ${text}`);
    return this.replan(`The user asks for this change: ${text}`);
  }

  private async merge(): Promise<Stage> {
    const { run, deps, worktree } = this;
    // Somebody can have merged or closed the pull request on the host.
    const ended = deps.forge && run.pullRequest ? await this.endedOnHost(deps.forge, run.pullRequest.number) : undefined;
    if (ended) return ended;
    // Somebody has finished it by hand, or thrown it away.
    if (run.conflict && !(await worktree.isMerging(run.conflict.base))) delete run.conflict;
    const newerBase = run.conflict?.base ?? (await worktree.newerBase(run.baseBranch, run.baseSha, this.hasRemote));
    if (newerBase) {
      // The gates passed on older code, so the combination has to be tested too, and to pass the user's own commands.
      const commands = this.steps.slice(this.position("build")).filter(({ kind }) => kind === "command");
      for (const id of [...(isDocsOnly(run) ? [] : ["tests"]), ...commands.map(({ id }) => id)]) this.setGate(id, "waiting");
      const before = await worktree.head();
      const files = run.conflict?.files ?? (await worktree.catchUp(newerBase));
      const stage = files.length > 0 ? await this.bringTogether(newerBase, files) : undefined;
      if (stage && run.baseSha !== newerBase) return stage;
      run.baseSha = newerBase;
      // From here on, these files are as they are now, with what others have changed in them.
      if (run.acceptance) run.acceptance.commit = await worktree.head();
      await this.save();
      await this.places.install(this.home, before);
      if (stage) return stage;
    }
    const widened = await this.leaveShortWay();
    if (widened) return widened;
    // The user can add a step while the run is paused behind it. It still has to pass.
    const missed = this.steps
      .slice(this.position("build"))
      .find(({ id, kind }) => kind !== "built-in" && run.gates[id]?.status !== "passed");
    if (missed) return `own:${missed.id}`;
    // A run that was paused here before agentx had all of today's reviews.
    if (reviewsFor(run).some((id) => run.gates[id]?.status !== "passed")) return "review";
    // They also have to pass on exactly what is merged, with what came after them.
    if (!isDocsOnly(run) && (run.gates.tests?.status !== "passed" || !(await this.isTested()))) {
      this.setGate("tests", "running");
      const { command, passed, evidence, output, isUnsure, isOutside } = await this.runTests();
      if (!passed) {
        const why = newerBase ? `New commits on ${run.baseBranch} broke the change. ` : "";
        const fixes = { builder: `${why}${evidence}:\n${await this.excerpt(output)}${newerBase ? "" : await this.aboutUnstable()}` };
        // The new commits can have brought the failure along.
        return (newerBase ? await this.failedAlready("tests", command, evidence, fixes) : undefined) ?? this.failed("tests", evidence, fixes, { isOutside });
      }
      this.setGate("tests", "passed", evidence, { isUnsure });
    }
    // The user has to see what they merge, also when it changed after the review began.
    const notShown = await this.showResult();
    if (notShown) return notShown;
    await this.remember();
    await this.keepPlan();
    await this.keepDiff();
    const sha = await worktree.head();
    const secret = await this.askAboutSecrets();
    if (secret) return secret;
    if (deps.forge) {
      const { name } = deps.forge;
      this.say(`Opening the ${requestOn(name)}`);
      await worktree.push({ branch: run.baseBranch, sha: run.baseSha });
      const request = await deps.forge.openPullRequest({
        branch: run.branch,
        base: run.baseBranch,
        title: run.spec!.title,
        body: pullRequestBody(run),
      });
      run.pullRequest = { ...request, forge: name };
      await this.save();
      const stage = await this.askHost(deps.forge, sha);
      if (stage) return stage;
    }
    return this.askToMerge(sha);
  }

  /**
   * Nothing is pushed that looks like a key or a login, unless the user has seen it. It goes by the shape of the text, not by an agent,
   * and also for runs that skip the reviews. What is pushed, stays public once the repository is.
   */
  private async askAboutSecrets(): Promise<Stage | undefined> {
    const { run, worktree } = this;
    const known = new Set(run.secretsAllowed);
    const found = secretsIn(await worktree.diff(run.baseSha)).filter(({ id }) => !known.has(id));
    if (found.length === 0) return undefined;
    const places = [...new Set(found.map(({ kind, file, line }) => `${file}${line ? `:${line}` : ""}: looks like ${kind}`))];
    const answer = await this.decide({
      title: "This change may hold a secret. Push it anyway?",
      sections: [
        { title: "What agentx found", items: places, tone: "bad" },
        { title: "Why you are asked", text: "agentx is about to push the branch and open the request. A key that is pushed has to be treated as lost, also if the branch is deleted later." },
      ],
      options: [
        { id: "fix", label: "Have the builder take it out" },
        { id: "push", label: "It is not a secret, go on" },
        { id: "cancel", label: "Cancel the run" },
      ],
    });
    if (answer.id === "cancel") return this.cancel();
    if (answer.id === "push") {
      run.secretsAllowed = [...known, ...found.map(({ id }) => id)];
      await this.save();
      return undefined;
    }
    run.fixes = { ...run.fixes, builder: `agentx found text in the change that looks like a secret:\n${places.join("\n")}\nTake it out of the files, and read it from the environment or a setting instead. Do not print the value anywhere.` };
    return this.sendBack("The change holds something that looks like a secret");
  }

  /** Looks whether somebody has merged or closed the pull request without agentx. Returns where the run goes then. */
  private async endedOnHost(forge: Forge, number: number): Promise<Stage | undefined> {
    const { run } = this;
    // Not being able to look is no reason to stop.
    const state = await forge.stateOf(number).catch(() => "open" as const);
    if (state === "open") return undefined;
    const name = requestOn(forge.name);
    if (state === "merged") {
      this.outcome("agentx", `The ${name} was merged on ${forge.name}, so there is nothing left to merge here`);
      decideTrial(run, "merge");
      await this.reuse.keepBuild(this.worktree).catch(() => undefined);
      await worktreeCleanup(this.worktree, true, this.say);
      return "merged";
    }
    const answer = await this.decide({
      title: `The ${name} was closed on ${forge.name}. What now?`,
      sections: [{ title: "What happened", text: `Somebody closed the ${name} without merging it. The work is still on the branch ${run.branch}.` }],
      options: [
        { id: "open", label: `Open a new ${name}` },
        { id: "leave", label: `Finish here, without a merge` },
      ],
    });
    if (answer.id === "open") return undefined;
    decideTrial(run, "leave");
    run.pullRequest = { ...run.pullRequest!, isClosed: true };
    await this.reuse.keepBuild(this.worktree).catch(() => undefined);
    await worktreeCleanup(this.worktree, false, this.say);
    return "left-open";
  }

  /**
   * Has the builder bring the change together with new commits that changed the same lines. Returns where to go from there:
   * to the tests, or somewhere else when that did not work.
   */
  private async bringTogether(base: string, files: string[]): Promise<Stage> {
    const { run, worktree } = this;
    if (!run.conflict) {
      this.say(`${run.baseBranch} and this change have changed the same lines in ${files.join(", ")}, so the builder brings them together`);
      run.conflict = { base, files, marked: await worktree.keepMarked(base), tries: 0 };
      await this.save();
    }
    const { conflict } = run;
    let output: BuildReport | undefined;
    let wrongTest = "";
    let corrected: string[] = [];
    for (;;) {
      if (conflict.tries >= mostMergeTries) {
        const answer = await this.askAboutConflict(conflict);
        if (answer === "done") {
          output = undefined;
          break;
        }
        if (answer !== "again") return answer;
      }
      const turn = await this.agent("builder", conflictAgent(run, await this.pack(), conflict), { session: run.sessions.builder });
      output = turn.output;
      run.sessions.builder = turn.session;
      conflict.tries += 1;
      delete conflict.advice;
      wrongTest = output.wrongTest || wrongTest;
      corrected = await this.keepOthers(conflict, Boolean(wrongTest));
      const marked = await worktree.unresolved(files);
      const stop = output.planProblem || (output.needsUser && `${output.needsUser.problem} ${output.needsUser.steps}`);
      if (!stop && marked.length === 0) break;
      conflict.problem = stop || `There are still marks of git in ${marked.join(", ")}. The builder reported: ${output.summary}`;
      // Trying again would not help.
      if (stop) conflict.tries = mostMergeTries;
      await this.save();
    }
    const before = await worktree.head();
    await worktree.finishMerge(base, `Bring in the new commits on ${run.baseBranch}`);
    // The reviewers have not seen how both were brought together. They get only that, if they had seen all the rest.
    for (const review of Object.values(run.reviews ?? {})) {
      if ((await worktree.filesBetween(review.commit, before)).every(isRecord)) review.commit = conflict.marked;
    }
    this.reviewAgain();
    await this.keepTests([], [...files.filter(isTestFile), ...corrected]);
    const summary = output?.summary ?? "You have done it yourself.";
    (run.combined ??= []).push({ base, files, summary, builds: run.builds.length, ...(corrected.length > 0 && { correctedTests: corrected, wrongTest }) });
    this.outcome(output ? "builder" : "agentx", summary);
    delete run.conflict;
    run.baseSha = base;
    const refused = output && (await this.askAboutAdditions("builder", await this.additions(output.newDependencies, output.newServices)));
    if (refused) {
      run.fixes = { ...run.fixes, builder: refused };
      return "build";
    }
    return this.next("build");
  }

  /**
   * Undoes what the builder may not change while it brings two changes together: notes, plans, and tests that both sides agree about.
   * Both together can make such a test wrong, so it can correct one if it says why. Returns the ones that it has corrected.
   */
  private async keepOthers({ marked, files }: Conflict, mayCorrect: boolean): Promise<string[]> {
    const changed = (await this.worktree.differing(marked, [])).filter((file) => !files.includes(file));
    const corrected = mayCorrect ? changed.filter((file) => isTestFile(file) && !isRecord(file)) : [];
    const undone = changed.filter((file) => (isTestFile(file) || isRecord(file)) && !corrected.includes(file));
    if (undone.length > 0) {
      this.say(`Undoing changes to ${undone.join(", ")}, which have nothing to do with this`);
      await this.worktree.restore(marked, undone);
    }
    return corrected;
  }

  private async dropConflict() {
    await this.drop(this.home);
    delete this.run.conflict;
  }

  /** The builder could not bring both together. Returns where to go, or whether it tries again or the user has done it. */
  private async askAboutConflict(conflict: Conflict): Promise<Stage | "again" | "done"> {
    const { run, worktree } = this;
    for (;;) {
      const answer = await this.decide({
        title: `This change and new commits on ${run.baseBranch} do not fit together. What now?`,
        sections: [
          { title: "What the builder could not solve", text: conflict.problem ?? "It is not finished." },
          { title: "Both have changed the same lines here", items: conflict.files },
        ],
        options: [
          { id: "guide", label: "Tell the builder what to do", asksForText: true },
          { id: "retry", label: "Have the builder try again" },
          { id: "shell", label: "Open a shell there", opensShell: run.worktree },
          { id: "done", label: "I have solved it in the files, go on" },
          { id: "plan", label: "Change the plan", asksForText: true },
          { id: "cancel", label: "Cancel the run" },
        ],
      }, "conflict");
      if (answer.id === "cancel") return this.cancel();
      if (answer.id === "plan") {
        await this.dropConflict();
        return this.changePlanTo(answer.text);
      }
      if (answer.id === "done") {
        const marked = await worktree.unresolved(conflict.files);
        if (marked.length === 0) return "done";
        conflict.problem = `There are still marks of git in ${marked.join(", ")}.`;
        continue;
      }
      if (answer.id === "guide") {
        conflict.advice = answer.text;
        run.requests.push(answer.text);
        this.learn("decision", `When the change met new commits on ${run.baseBranch}, the user said: ${answer.text}`);
      }
      conflict.tries = mostMergeTries - 1;
      return "again";
    }
  }

  /** Looks at what the code host says about the pull request. Returns where to go when there is something to put right. */
  private async askHost(forge: Forge, sha: string): Promise<Stage | undefined> {
    const { run } = this;
    const { number } = run.pullRequest!;
    const isOver = () => Boolean(run.messages?.length || nextTask(run.tasks));
    let failed: HostCheck[] = [];
    try {
      failed = await this.hostChecks(forge, { sha, number }, isOver);
    } catch (error) {
      if (!(error instanceof UserError)) throw error;
      this.setGate(hostGate, "passed", `agentx could not read the checks. ${error.message}`, { isUnsure: true });
    }
    // The user has said something in the meantime, so there is more to do first.
    if (isOver()) return "merge";
    const all = await forge.remarks(number).catch((error: Error): Remark[] => {
      this.say(`Could not read what was written on ${forge.name}: ${error.message}`);
      return [];
    });
    this.leftAlone = all.filter(({ isTrusted }) => !isTrusted);
    this.requested = (await forge.requestedChanges?.(number).catch(() => undefined)) ?? this.requested;
    const remarks = newRemarks(run, all);
    if (failed.length === 0) this.forgetTries("merge");
    if (failed.length + remarks.length === 0) return undefined;
    if (remarks.length > 0) run.remarks = [...(run.remarks ?? []).filter(({ answer }) => answer !== undefined), ...remarks.map(taken)];
    const asked = remarks.length > 0 ? [remarksText(forge.name, remarks)] : [];
    if (failed.length > 0) return this.failed(hostGate, run.gates[hostGate]!.evidence, { builder: [await this.hostFailure(forge, failed), ...asked].join("\n\n") });
    run.fixes = { ...run.fixes, builder: asked.join("") };
    this.learn("decision", `On ${forge.name}, people asked for this:\n${remarks.map(remarkLine).join("\n")}`);
    this.outcome("agentx", `Sent back to the builder: ${count(remarks.length, "new comment")} on ${forge.name}`);
    return "build";
  }

  /** Waits for the checks of the code host, and sets their gate. Returns the ones that fail because of this change. */
  private async hostChecks(forge: Forge, request: { sha: string; number: number }, isOver: () => boolean): Promise<HostCheck[]> {
    const { run, deps } = this;
    const before = run.gates[hostGate];
    const pass = (evidence: string, isUnsure = false) => this.setGate(hostGate, "passed", evidence, { isUnsure });
    if (run.goesOnWithoutHost) {
      pass("Its checks did not pass, and you chose to go on without them", true);
      return [];
    }
    const checks = await waitForChecks(forge, request, {
      signal: deps.signal,
      isOver,
      onProgress: (done, all) => {
        this.setGate(hostGate, "running", `${done} of ${count(all, "check")} done`);
        this.say(`Waiting for the checks on ${forge.name}: ${done} of ${all} done`);
      },
    });
    if (checks.length === 0) {
      // Some projects only check a pull request when it is opened.
      if (before?.status === "failed") pass(`${before.evidence}. They did not run again for the newest commits`, true);
      else delete run.gates[hostGate];
      return [];
    }
    const names = (some: HostCheck[]) => some.map(({ name }) => name).join(", ");
    const having = (status: HostCheck["status"]) => checks.filter((check) => check.status === status);
    const failing = having("failed");
    const old = failing.length > 0 ? (await forge.checks(run.baseSha).catch(() => [])).filter(({ status }) => status === "failed") : [];
    const isOld = ({ name }: HostCheck) => old.some((check) => check.name === name);
    const failed = failing.filter((check) => !isOld(check));
    if (failed.length > 0) {
      this.setGate(hostGate, "failed", `${count(failed.length, "check")} failed: ${names(failed)}`);
      return failed;
    }
    const [running, unclear] = [having("running"), having("unclear")];
    const doubts = [
      ...(failing.length > 0 ? [`failed, and on ${run.baseBranch} too: ${names(failing)}`] : []),
      ...(running.length > 0 ? [`not done yet: ${names(running)}`] : []),
      ...(unclear.length > 0 ? [`ended without a result: ${names(unclear)}`] : []),
    ];
    pass([`${count(having("passed").length, "check")} passed`, ...doubts].join(", "), doubts.length > 0);
    if (running.length > 0) run.gates[hostGate]!.isWaiting = true;
    return [];
  }

  /** What failed on the code host, as the builder gets it. */
  private async hostFailure(forge: Forge, failed: HostCheck[]): Promise<string> {
    const { run } = this;
    const shown = await Promise.all(failed.slice(0, mostFailures).map(async (check) => ({ check, output: await forge.outputOf(check).catch(() => "") })));
    const parts: string[] = [];
    for (const { check, output } of shown) parts.push(`${check.name} (${check.url || "no address"}):\n${(await this.excerpt(output, 4000)) || check.says || "It printed nothing that agentx can read."}`);
    return [
      `All checks passed on this computer, but these fail on ${forge.name}: ${failed.map(({ name }) => name).join(", ")}. They ran the same change on another machine. So look for what differs there, such as the system, the versions of the tools, or what is installed, and for checks that agentx does not run, such as a linter. The files in the repository that define these checks show what they run. If the cause is not in this repository, such as a missing secret or a limit of the account, do not work around it: say so in \`needsUser\`. ${run.gates.tests?.evidence ? `On this computer: ${run.gates.tests.evidence}.` : ""}`,
      ...parts,
    ].join("\n\n");
  }

  /** What earlier runs left in this copy of the repository, without what is out of date. */
  private async memory(): Promise<Note[]> {
    if (!this.deps.config.memory) return [];
    const files = await this.worktree.allFiles();
    return (await readNotes(this.run.worktree)).filter((note) => !isOutdated(note, files));
  }

  /** What every agent of the run can start from. */
  private async pack(): Promise<Pack> {
    const { run, worktree } = this;
    if (this.guidelines?.commit !== run.baseSha) {
      // From the commit that the run starts from, so that a change is not judged by guidelines that it brings along.
      this.guidelines = { commit: run.baseSha, found: await readGuidelines(await worktree.snapshot(run.baseSha)) };
    }
    return {
      notes: await this.memory(),
      guidelines: this.guidelines.found,
      touched: [...new Set([...(run.files ?? []), ...(await worktree.filesSince(run.baseSha))])],
    };
  }

  private learn(kind: Learning["kind"], text: string) {
    (this.run.learnings ??= []).push({ kind, text });
  }

  /** Leaves notes for later runs, as part of the change. Costs nothing when there is nothing to learn from. */
  private async remember(): Promise<void> {
    const { run, deps, worktree } = this;
    const learned = run.learnings?.length ?? 0;
    if (!deps.config.memory || run.learnedFrom === learned) return;
    const notes = await readNotes(run.worktree);
    const files = await worktree.allFiles();
    const changed = (await worktree.filesIn(".", run.baseSha)).filter((file) => !isRecord(file));
    const outdated = notes.filter((note) => isOutdated(note, files));
    const affected = notes.filter((note) => outdated.includes(note) || isAbout(note, changed));
    let report: MemoryReport = { save: [], drop: [] };
    try {
      if (learned > 0 || notes.some((note) => isAbout(note, changed))) {
        const agents = Object.keys(deps.config.agents).filter((name) => !["spec", "memory", "question"].includes(name));
        const call = memoryAgent(run, { notes: likelyNotes(notes, run.idea), affected, files, changed, agents });
        report = (await this.agent("memory", call)).output;
      }
      const drop = [...new Set([...report.drop, ...outdated.map(({ name }) => name)])];
      const exists = (path: string) => files.some((file) => file === path || file.startsWith(`${path}/`));
      const today = new Date().toISOString().slice(0, 10);
      if (await changeNotes(run.worktree, categoryOf(run), { save: report.save, drop }, today, exists)) {
        await worktree.commitFolder(memoryFolder, "Update what agentx remembers");
      }
      if (learned > 0) this.outcome("memory", report.save.length > 0 ? `Saved for later runs: ${report.save.map(({ title }) => title).join("; ")}` : "Nothing that later runs need to know");
    } catch (error) {
      // The change itself is finished and checked, so this must not hold it up.
      if (deps.signal.aborted || !(error instanceof UserError)) throw error;
      this.say(`Could not save anything for later runs: ${error.message}`);
    }
    run.learnedFrom = learned;
    await this.save();
  }

  /** Puts the plan into the change, so that the repository says why it was made. */
  private async keepPlan(): Promise<void> {
    const { config } = this.deps;
    // The user may have said only after the run had started where they want to have their plans.
    const { backlog } = config.backlog === "local" ? config : await loadConfig(this.run.repoRoot).catch(() => config);
    if (backlog === "local") return;
    try {
      await writePlan(this.run);
      await this.worktree.commitFolder(plansFolder, "Keep the plan");
    } catch (error) {
      // The change itself is finished and checked, so this must not hold it up.
      if (!(error instanceof UserError)) throw error;
      this.say(`Could not keep the plan in the repository: ${error.message}`);
    }
  }

  /** What merging this run changes about what later runs know. */
  private async memoryChanges(): Promise<Section[]> {
    const { run, worktree } = this;
    const titles = async (commit: string, files: string[]) =>
      (await Promise.all(files.map(async (file) => parseNote(file, await worktree.show(commit, file))))).flatMap((note) => (note?.text ? [note.title] : []));
    const files = (await worktree.filesIn(memoryFolder, run.baseSha)).filter((file) => file.endsWith(".md"));
    const saved = await titles("HEAD", files);
    const dropped = (await titles(run.baseSha, files)).filter((title) => !saved.includes(title));
    return [
      ...(saved.length > 0 ? [{ title: "Remembered for later runs", items: saved }] : []),
      ...(dropped.length > 0 ? [{ title: "No longer remembered", items: dropped }] : []),
    ];
  }

  /**
   * Says whether the safeguards would let this change through. Only in practice mode.
   * The rules come from the base branch and from the user's own folder, never from the change, and both have to agree.
   */
  private async practise(): Promise<Verdict | undefined> {
    const { run, deps, worktree } = this;
    // Read again, because the user can have changed them since the run started.
    const mine = await readSettings(run.repoRoot).then(rulesIn).catch((error: Error) => error);
    const mode = mine instanceof Error ? deps.config.autoMerge.mode : (mine.safeguards?.mode ?? "off");
    if (mode === "off") return undefined;
    try {
      if (mine instanceof Error) throw mine;
      const rules = [mine, rulesIn((await worktree.read(run.baseSha, configFile)) ?? "{}")];
      const changes = (await worktree.changesSince(run.baseSha)).filter(({ file }) => !isRecord(file));
      const files = changes.map(({ file }) => file);
      const packages = new Set(run.approvedAdditions);
      for (const file of files.filter(isManifest)) {
        for (const name of changedDependencies(file, (await worktree.read(run.baseSha, file)) ?? "", (await worktree.read("HEAD", file)) ?? "")) packages.add(name);
      }
      const patterns = new Set(rules.flatMap(({ safeguards }) => safeguards?.alwaysAsk ?? []));
      const matching = Object.fromEntries(await Promise.all([...patterns].map(async (pattern) => [pattern, await worktree.matchingSince(run.baseSha, pattern)])));
      const facts = {
        size: sizeOf(run),
        gates: gatesOf(run),
        commands: deps.config.steps.flatMap((step) => ("command" in step && step.command ? [{ id: step.id, command: step.command }] : [])),
        lines: changes.reduce((sum, { lines = 0 }) => sum + lines, 0),
        uncounted: changes.flatMap(({ file, lines }) => (lines === undefined ? [file] : [])),
        packages: packages.size > 0 ? [...packages] : files.filter(isLockFile),
        // On some machines, small and capital letters name the same file.
        setupFiles: files.filter((file) => isSetupFile(file.toLowerCase())),
        matching,
      };
      return judge(facts, rules);
    } catch (error) {
      return { wouldMerge: false, reasons: [`agentx could not check your safeguards: ${(error as Error).message}`] };
    }
  }

  private async askToMerge(sha: string, problem?: string): Promise<Stage> {
    const { run, deps } = this;
    const setupFiles = (await this.worktree.filesSince(run.baseSha)).filter((file) => isSetupFile(file) && !isRecord(file));
    const where = run.pullRequest?.url ?? `This project is only on this machine, so the change goes straight into your ${run.baseBranch} branch.`;
    const verdict = await this.practise();
    if (verdict) {
      noteTrial(run, { at: new Date().toISOString(), ...verdict });
      await this.save();
    }
    const remarks = reviewReports(run).flatMap(({ findings }) => findings.filter(({ severity }) => severity === "minor").map(({ location, problem }) => `${location}: ${problem}`));
    const checks = gatesOf(run).filter(({ id, isUnsure }) => id !== hostGate || !isUnsure);
    const passed = checks.filter(({ status }) => status === "passed").length;
    const sections: Section[] = [
      ...(problem ? [{ title: "What went wrong", output: problem, tone: "bad" as const }] : []),
      { title: "What was built", text: `${builtText(run)}\n\n${where}` },
      ...resultSections(run.result ?? { items: [] }, { isShort: true }),
      ...(correctionsOf(run).length > 0 ? [{ title: "Tests that were corrected", items: correctionsOf(run) }] : []),
      ...(await this.memoryChanges()),
      ...(setupFiles.length > 0 ? [{ title: "Also changes how agentx works in this project", items: setupFiles }] : []),
      ...(run.combined ?? []).map(({ files, summary }) => ({ title: `Brought together with new commits on ${run.baseBranch}`, text: `${files.join(", ")}: ${summary}` })),
      ...this.hostSections(),
      ...(remarks.length > 0 ? [{ title: "Small remarks, not fixed", items: remarks }] : []),
      { title: passed === checks.length ? "All checks passed" : `${passed} of ${checks.length} checks passed`, items: checks.map(({ label, evidence }) => `${label}: ${evidence}`), tone: "good" },
      ...(verdict ? [practiceSection(verdict)] : []),
    ];
    // The user has said something in the meantime, so there is more to do first.
    if (run.messages?.length || nextTask(run.tasks)) return "merge";
    // In auto mode, agentx merges by itself when nothing here is for the user to see. Otherwise it says what is.
    const whyWaits = (await deps.autoMode?.()) === true ? await this.whyAutoModeWaits(problem, setupFiles) : undefined;
    if (whyWaits && whyWaits.length > 0) sections.unshift({ title: "Auto mode leaves the merge to you, because", items: whyWaits, tone: "bad" });
    const isAutoMerge = whyWaits?.length === 0;
    if (isAutoMerge) this.say("Auto mode: merges, because nothing in it needs you");
    const answer = isAutoMerge ? { id: "merge", text: "", by: "auto mode" } : await this.askUnlessNews(sha, {
      title: problem ? "The merge did not go through. Try again?" : `Merge into ${run.baseBranch}?`,
      // Under the title, because on a small window the list of checks is below what can be seen.
      ...(!problem && checks.length > 0 && passed === checks.length ? { verdict: `✓ ${checks.length === 1 ? "The check" : `All ${checks.length} checks`} passed` } : {}),
      sections,
      options: [
        { id: "merge", label: problem ? "Try again" : "Merge" },
        { id: "change", label: "Ask for a change", asksForText: true },
        { id: "leave", label: deps.forge ? `Leave the ${requestOn(deps.forge.name)} open and finish here` : `Leave it on the branch ${run.branch} and finish here` },
      ],
    }, problem === undefined ? undefined : "merge");
    if (answer.id === withdrawnAnswer.id) {
      this.say(`There is something new on ${deps.forge!.name}, so agentx looks at that first`);
      return "merge";
    }
    if (answer.id !== "change" && nextTask(run.tasks)) {
      this.say("There is a new task, so that is built first");
      return "merge";
    }
    if (answer.id === "leave") {
      decideTrial(run, "leave");
      await this.reuse.keepBuild(this.worktree).catch(() => undefined);
      await worktreeCleanup(this.worktree, false, this.say);
      return "left-open";
    }
    if (answer.id === "change") {
      this.needsHelp("change");
      return this.changeWork(answer.text, "After seeing the result");
    }
    const options = { sha, method: deps.config.mergeMethod, title: run.spec!.title };
    try {
      if (!deps.forge && (await this.worktree.newerBase(run.baseBranch, run.baseSha, false))) {
        // Another run or the user got there first, so the combination has to be tested.
        this.say(`${run.baseBranch} has changed since the tests ran`);
        return "merge";
      }
      this.say("Merging");
      if (deps.forge) await deps.forge.merge(run.pullRequest!.number, options);
      else await this.worktree.mergeInto(run.baseBranch, options);
    } catch (error) {
      if (!(error instanceof UserError)) throw error;
      const isBehind = deps.forge && (await this.worktree.newerBase(run.baseBranch, run.baseSha, true).catch(() => undefined));
      if (!isBehind) return this.askToMerge(sha, error.message);
      // That is most likely why. The user is asked again, because it is not quite the change that they agreed to.
      this.say(`The merge did not go through, and ${run.baseBranch} has new commits. So they come in first. ${error.message}`);
      return "merge";
    }
    decideTrial(run, "merge");
    await deps.forge?.deleteBranch(run.branch).catch(() => undefined); // It may have been deleted with the merge.
    await this.reuse.keepBuild(this.worktree).catch(() => undefined);
    await worktreeCleanup(this.worktree, true, this.say);
    return "merged";
  }

  /**
   * In auto mode, whether work that came from outside is left to the user, and why. Nothing is returned when the run is the user's own idea, or
   * when the user has said that auto mode may act on what their tools hand over. `plan` says why the plan waits, and `merge` only when the merge waits too.
   * Ideas from the shared backlog always wait, and so does work of a tool when the user has not said that it may be trusted. Work of a tool that
   * came from a ticket, or from a source that the tool did not say, has its plan approved by the user once, and is then merged like any other change.
   */
  private async handoverWaits(): Promise<{ plan: string; merge?: string } | undefined> {
    const { handover } = this.run;
    if (!handover) return undefined;
    if (!handover.isTool) {
      const why = "The idea came through the shared backlog, so text from other people may have shaped it.";
      return { plan: why, merge: why };
    }
    if ((await this.deps.trustsHandover?.()) !== true) {
      const why = `${handover.by} handed this over, and the ticket may hold text from other people. You can let auto mode trust work from your own tools in the backlog (key c).`;
      return { plan: why, merge: why };
    }
    // Only the text that Claude adds can carry a ticket. A bare idea of one sentence, with nothing else, counts as the user's own when Claude did not say.
    if ((handover.source ?? (handover.spec ? "ticket" : "own")) === "own") return undefined;
    return { plan: `${handover.by} ${handover.source === "ticket" ? "says that this came from a ticket, issue or pull request" : "did not say where this came from, and it added text, so agentx counts it as a ticket"}, and it may hold text from other people. After you approve the plan, agentx merges by itself when nothing in the change needs you.` };
  }

  /**
   * In auto mode, what keeps agentx from merging without the user. Nothing in the list means that it may. It is a list of what is critical,
   * so that the user is only asked about the merge when there is something to look at.
   */
  private async whyAutoModeWaits(problem: string | undefined, setupFiles: string[]): Promise<string[]> {
    const { run, deps, worktree } = this;
    const reasons: string[] = [];
    if (problem) reasons.push("The last try to merge did not go through.");
    // What other people wrote may have shaped the change, and the user approved a plan of theirs, not the text around it.
    const handed = await this.handoverWaits();
    if (handed?.merge) reasons.push(handed.merge);
    if (setupFiles.length > 0) reasons.push(`It changes how agentx works in this project: ${setupFiles.join(", ")}.`);
    if (correctionsOf(run).length > 0) reasons.push("A test was corrected, and a correction is a decision for the user.");
    if ((run.combined ?? []).length > 0) reasons.push(`It was brought together with new commits on ${run.baseBranch}, so it is not quite the change that was tested first.`);
    if (this.requested.length > 0) reasons.push(`Somebody asked for changes on ${deps.forge?.name ?? "the pull request"} and has not approved since.`);
    const host = run.gates[hostGate];
    if (host?.isUnsure) reasons.push(`agentx could not tell if the checks on ${run.pullRequest?.forge ?? "the host"} are done.`);
    try {
      // Files that the user always wants to see, from the user's own settings and from the base branch, never from the change.
      const rules = [await readSettings(run.repoRoot).then(rulesIn), rulesIn((await worktree.read(run.baseSha, configFile)) ?? "{}")];
      for (const pattern of new Set(rules.flatMap(({ safeguards }) => safeguards?.alwaysAsk ?? []))) {
        const files = await worktree.matchingSince(run.baseSha, pattern);
        if (files.length > 0) reasons.push(`Changes to ${pattern} always wait for you: ${files.join(", ")}.`);
      }
    } catch (error) {
      reasons.push(`agentx could not read your safeguards: ${(error as Error).message}`);
    }
    return reasons;
  }

  /** Asks the user about the merge. Takes the question back when somebody writes on the pull request, when a check there ends that was not done, or when new commits are in the way. */
  private async askUnlessNews(sha: string, decision: Decision, why?: StopReason): Promise<Answer> {
    const { run, deps } = this;
    if (!deps.forge) return this.decide(decision, why);
    const [news, isAnswered] = [new AbortController(), new AbortController()];
    const signal = AbortSignal.any([deps.signal, isAnswered.signal]);
    const hasNewBase = async () => (await this.worktree.newerBase(run.baseBranch, run.baseSha, true)) !== undefined;
    void untilNews(deps.forge, run, sha, hasNewBase, signal, this.requested).then(() => news.abort(), () => undefined);
    return this.decide(decision, why, news.signal).finally(() => isAnswered.abort());
  }

  /** What the user should know about the pull request before they merge. */
  private hostSections(): Section[] {
    const { run, leftAlone } = this;
    const name = run.pullRequest?.forge ?? "GitHub";
    const gate = run.gates[hostGate];
    const answered = run.remarks?.filter(({ answer }) => answer !== undefined) ?? [];
    const answers = [...new Set(answered.map(({ answer }) => answer!))];
    return [
      ...(gate?.isUnsure ? [{ title: `What ${name} says`, text: gate.evidence }] : []),
      ...answers.map((answer) => ({ title: `Comments on ${name} that the builder worked on`, text: answer, items: answered.filter((one) => one.answer === answer).map(remarkLine) })),
      ...(this.requested.length > 0 ? [{ title: `Asked for changes on ${name}, and has not approved since`, items: this.requested }] : []),
      ...(leftAlone.length > 0 ? [{ title: `Comments on ${name} that agentx left alone, because their authors cannot change this project`, items: leftAlone.map(remarkLine) }] : []),
    ];
  }

  private async cancel(): Promise<Stage> {
    const started = (await this.worktree.head()) !== this.run.baseSha;
    await this.places.close();
    await worktreeCleanup(this.worktree, !started, this.say);
    return "cancelled";
  }
}

/** Tells an agent why its change to a test is gone. */
const putBackText = (files: string[] = []) => (files.length > 0 ? `agentx has put back your changes to ${files.join(", ")}, because you gave no reason in \`wrongTest\`. If the test is wrong, correct it again and say why there. Otherwise change the code.\n\n` : "");

/** What agentx itself writes down in the repository. No agent may change it, and it does not count as a change of the project. */
const isRecord = (file: string) => isMemoryFile(file) || isPlanFile(file);

/** What agentx would have done without the user, who still decides. */
const practiceSection = ({ wouldMerge, reasons }: Verdict): Section => ({
  title: wouldMerge ? "Practice: agentx would have merged this" : "Practice: agentx would have waited for you",
  items: reasons,
  ...(wouldMerge && { tone: "good" }),
});

/** Whether only a report was not complete. Then it is clear who has to do what. */
const isReport = ({ fixes }: Problem) => Object.keys(fixes).length > 0 && Object.keys(fixes).every((who) => who === "reviewer");

/** The run's outcome stands even if its folder cannot be removed. */
async function worktreeCleanup(worktree: Worktree, deleteBranch: boolean, say: (line: string) => void) {
  await worktree.remove({ deleteBranch }).catch((error: Error) => say(`Could not remove the worktree: ${error.message}`));
}

/** Tells an agent that it does not begin at the start. */
function stoppedPart(isSame: boolean, files: string[]): ContextPart[] {
  const left = files.length > 0 ? `These files have changes that are not committed yet: ${files.join(", ")}.` : "";
  const text = isSame
    ? `You were stopped halfway, by a usage limit or because agentx was closed. Everything is as you left it. ${left} Go on from there.`
    : left && `Another agent has begun this work and was stopped halfway. ${left} Look at them first, keep what is right, and finish the work.`;
  return text ? [{ label: "What was done before the run stopped", text, items: files }] : [];
}

/** Close enough to compare the parts of what an agent is given. Only the model's own count is exact. */
const estimateTokens = (text: string) => Math.ceil(text.length / 4);

function documentEvidence(updated: string[]): string {
  if (updated.length === 0) return "The documentation needed no change";
  return updated.length <= 3 ? `Updated ${updated.join(", ")}` : `Updated ${updated.length} documents`;
}

const count = (number: number, one: string, more = `${one}s`) => `${number} ${number === 1 ? one : more}`;

function reportLines(run: Run): string[] {
  const assumptions = [...new Set(run.builds.flatMap((build) => build.assumptions))];
  const minor = reviewReports(run).flatMap(({ findings }) => findings);
  return [
    "",
    "# Gates",
    // The host shows its own checks there itself.
    ...gatesOf(run).filter(({ id }) => id !== hostGate).map(({ label, evidence }) => `- ${label}: ${evidence}`),
    ...(correctionsOf(run).length > 0 ? ["", "# Tests that were corrected", ...correctionsOf(run).map((item) => `- ${item}`)] : []),
    ...(assumptions.length > 0 ? ["", "# Assumed while building", ...assumptions.map((item) => `- ${item}`)] : []),
    ...(minor.length > 0 ? ["", "# Minor findings", ...minor.map((f) => `- ${f.location}: ${f.problem}`)] : []),
  ];
}

export function pullRequestBody(run: Run): string {
  const spec = run.spec!;
  const criteria = spec.criteria.map(({ id, text }) => {
    const result = run.criteria.find((criterion) => criterion.id === id);
    return `- [${result?.met ? "x" : " "}] ${text}${result ? ` (${result.evidence})` : ""}`;
  });
  return [spec.summary, "", "# Acceptance criteria", ...criteria, ...reportLines(run), "", "_Built by agentx_"]
    .join("\n")
    .replace(/^# /gm, "## ");
}
