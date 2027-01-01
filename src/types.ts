import { z } from "zod";
import type { Backup } from "./limits.js";
import type { CliName, Engine } from "./models/provider.js";
import type { ReviewId } from "./size.js";
import type { Step } from "./steps.js";

/** The places that agentx can open and merge pull requests in. */
export type ForgeName = "GitHub" | "GitLab";

/** What such a place calls a pull request. */
export const requestOn = (forge: ForgeName = "GitHub") => (forge === "GitLab" ? "merge request" : "pull request");

// Handoffs: each agent reads the ones before it and writes the next one.

/** What makes a change risky enough for a security review of its own. */
export const riskKinds = ["logins", "permissions", "payments", "user data", "new packages", "network"] as const;
export type RiskKind = (typeof riskKinds)[number];

/** How much work a run is. It decides which steps the run takes. */
export const runSizes = ["small", "medium", "large"] as const;
export type RunSize = (typeof runSizes)[number];

/** One piece of the work, small enough for one builder who sees nothing else of the plan. */
export const taskSchema = z.object({
  id: z.string().describe("T1, T2, ..."),
  title: z.string().describe("Short imperative title of at most 8 words, usable as a commit message"),
  goal: z.string().describe("What to build, in a few plain sentences, for a builder who does not see the rest of the plan"),
  doneWhen: z.string().describe("How the builder can tell that it is done, in one sentence"),
  criteria: z.array(z.string()).describe("Ids of the acceptance criteria that this task delivers, such as C1. Empty if it only prepares another task."),
  files: z.array(z.string()).describe("The files that it most likely touches, most important first, at most 8"),
  after: z.array(z.string()).describe("Ids of the tasks whose result it needs. Empty if it can start right away."),
});
export type Task = z.infer<typeof taskSchema>;

export const specSchema = z.object({
  title: z.string().describe("Short imperative title of at most 8 words that says what changes, usable as a pull request title. Not the user's sentence. Keep the name or number of the ticket or task that the idea starts with, such as T298."),
  category: z.string().describe("The folder that this work belongs in, in one or two words, such as reports"),
  summary: z.string().describe("What will change and why, in plain words for someone who will not read the code"),
  criteria: z
    .array(z.object({ id: z.string().describe("C1, C2, ..."), text: z.string() }))
    .min(1)
    .describe("Observable acceptance criteria. Each one can be checked by a test."),
  size: z.enum(runSizes).describe("How much work this is"),
  sizeReason: z.string().describe("Why it has this size, in a few plain words"),
  risks: z.array(z.enum(riskKinds)).describe("Which of these the change touches. Empty if none."),
  tasks: z.array(taskSchema).max(8).describe("The work in pieces, in the order to build them. Empty if one builder can do all of it in one go."),
  outOfScope: z.array(z.string()),
  assumptions: z.array(z.string()).describe("Small choices made without asking the user"),
  setupCommand: z
    .string()
    .nullable()
    .describe("Shell command that installs dependencies in a fresh checkout, or null if none is needed"),
  testCommand: z
    .string()
    .nullable()
    .describe("Shell command that runs the whole existing test suite once, or null if the repository has no tests"),
});
export type Spec = z.infer<typeof specSchema>;

const questionSchema = z.object({
  text: z.string(),
  options: z
    .array(z.string())
    .max(4)
    .describe("Likely answers, each in one short sentence. The first is the one you recommend, and agentx marks it, so do not write that in the text. The user can also type their own."),
  why: z.string().describe("Why you recommend the first option, in at most 20 plain words. Empty if there are no options."),
});
export type SpecQuestion = z.infer<typeof questionSchema>;

export const specTurnSchema = z.object({
  questions: z.array(questionSchema).max(3).describe("What you have to know from the user, most important first. Empty when the spec is ready."),
  spec: specSchema.nullable().describe("The finished spec, or null while asking questions or when something stops you"),
  blocked: z
    .string()
    .describe("Set only when you can neither write the spec nor ask a useful question, because something stops the work, such as an idea or a ticket that says it is on hold. Say in plain words, for the user, what stops it. Never write that anywhere else. Empty in every other case."),
  notes: z.array(z.string()).describe("Names of the notes from earlier work that the agents after you need. Empty if none."),
  files: z
    .array(z.string())
    .describe("With the spec: the files where the work starts, most important first, at most 12. The ones to change, the ones that show how it is done here, and their tests."),
  noNewTest: z
    .string()
    .describe("With the spec: why no new automatic test can show this change, in one short sentence for the user. Only for a change such as documentation, a text in a settings file, or a clean-up that keeps the behaviour. Empty in every other case."),
  buildFirst: z
    .string()
    .describe("With the spec: set it when the change is better built first and tested afterwards, then one short sentence for the user on why. Leave it empty when tests written first suit the change, which is the usual case."),
  docsOnly: z
    .string()
    .describe("With the spec: set it when the change only touches documentation, wiki pages, or comments in code, and no line that runs. Then one short sentence for the user on what changes. Empty in every other case."),
});
export type SpecTurn = z.infer<typeof specTurnSchema>;

const commandSchema = z
  .string()
  .describe(
    "One command that solves it, but that you could not run yourself because it was refused or needs the user's normal access, such as a download that needs their login. agentx shows it to the user and runs it in the repository if they agree. One line that asks for no input or password and sets no cache folder. Empty if no command does that.",
  );

/** An agent sets this when no change to the project can help, so that the same work does not come back to it. */
const needsUserSchema = z
  .object({
    problem: z.string().describe("What is wrong, in one or two plain sentences for someone who does not read the code"),
    steps: z.string().describe("What the user has to do about it, step by step, with the exact commands if there are any"),
    command: commandSchema,
  })
  .nullable()
  .describe("Set only when the work cannot be finished or checked because of something outside the project that you cannot change, such as a missing program, a blocked address, a full disk, or a login. Null in every other case.");
export type NeedsUser = NonNullable<z.infer<typeof needsUserSchema>>;

const wrongTestSchema = z
  .string()
  .describe("Each existing test that was wrong or fails only sometimes: its file, what is wrong with it, and what you corrected. The reviewer checks this. Empty if there is none.");

export const toShowSchema = z.object({
  title: z.string().describe("What the user sees there, in a few plain words, such as: The export page with two reports"),
  command: z.string().describe("One shell command that shows it, from the top of the repository"),
});
/** Something that the finished change does, and how to see it. */
export type ToShow = z.infer<typeof toShowSchema>;

export const buildReportSchema = z.object({
  summary: z.string().describe("What was built, in plain words"),
  assumptions: z.array(z.string()).describe("Small choices made without asking"),
  newDependencies: z.array(z.string()).describe("Names of packages this change adds"),
  newServices: z.array(z.string()).describe("Names of external or paid services this change starts using"),
  wrongTest: wrongTestSchema,
  needsUser: needsUserSchema,
  planProblem: z.string().describe("Why the spec cannot be met the way it is written, with what you found. Empty in every other case."),
  show: z.array(toShowSchema).max(3).describe("What the user should see before they decide about the merge, most important first. agentx runs the commands on the finished change. Empty if there is nothing to see."),
  nothingToShow: z.string().describe("Why there is nothing to see, in one short sentence for the user. Empty if you gave something in `show`."),
});
export type BuildReport = z.infer<typeof buildReportSchema>;

const criterionResultSchema = z.object({
  id: z.string(),
  met: z.boolean(),
  evidence: z.string().describe("One line: which test shows it, or what is missing"),
});
export type CriterionResult = z.infer<typeof criterionResultSchema>;

export const testReportSchema = z.object({
  criteria: z.array(criterionResultSchema),
  testCommand: z.string().describe("Shell command that runs the whole suite once, including the new tests"),
  newTests: z.string().describe("Shell command that runs only the test files that you added or changed, once. Empty if you changed none."),
  problems: z.array(z.string()).describe("Defects in the product code that the builder must fix"),
  needsUser: needsUserSchema,
});
export type TestReport = z.infer<typeof testReportSchema>;

/** Handed over by the agent that writes the tests before anything is built. */
export const firstTestsReportSchema = z.object({
  tests: z.array(
    z.object({
      criteria: z.array(z.string()).describe("Ids of the acceptance criteria that this file tests"),
      file: z.string().describe("The new test file, from the top of the repository"),
      command: z.string().describe("Shell command that runs only this file, once"),
      holdsNow: z.string().describe("Why the test already passes before the change. Empty if it fails now, as most have to."),
    }),
  ),
  untested: z.array(z.object({ id: z.string(), why: z.string() })).describe("Criteria that no automatic test can show. Empty if none."),
  testCommand: z.string().describe("Shell command that runs the whole suite once, including the new tests"),
  needsUser: needsUserSchema,
});
export type FirstTestsReport = z.infer<typeof firstTestsReportSchema>;

/** Handed over by the builder of a small run, which writes the tests in the same turn as the code. */
export const buildWithTestsReportSchema = buildReportSchema.extend(firstTestsReportSchema.omit({ needsUser: true }).shape);
export type BuildWithTestsReport = z.infer<typeof buildWithTestsReportSchema>;

/** A test file that shows the change: agentx has run it on the code from before too. */
export type FirstTest = FirstTestsReport["tests"][number] & {
  /** What it did when agentx ran it without the change. Not there after it was corrected, until agentx has run it again. */
  before?: "failed" | "passed";
  /** Set once it is in the run's branch. */
  isThere?: true;
};

export interface FirstTests {
  tests: FirstTest[];
  /** New files that several of the tests need. */
  helpers: string[];
  /** The commit that has all of these files. It is not in the run's branch: each test comes there together with what it is about. */
  commit?: string;
  /** Runs all tests of the project, the new ones included. */
  testCommand?: string;
  /** How often they were written or corrected. */
  rounds: number;
  /** What the agent has left out. */
  missing?: string[];
  /** What has to be put right about them before the build. */
  fix?: string;
  /** Set when the user or the plan has asked for something else since, so that they do not show any more that a criterion is met. */
  isOutdated?: true;
  /** Set when all of them passed after the last build. */
  isPassed?: true;
  /** The commit on which a builder ended with all of them passing, so that they do not run twice there. */
  passedAt?: string;
}

export const reviewReportSchema = z.object({
  summary: z.string().describe("One line verdict in plain words"),
  findings: z.array(
    z.object({
      severity: z.enum(["blocking", "minor"]),
      location: z.string().describe("file:line, or the file"),
      problem: z.string(),
    }),
  ),
});
export type ReviewReport = z.infer<typeof reviewReportSchema>;

/** What the plan reviewer says about a plan, in auto mode, in place of the user. */
export const planReviewSchema = z.object({
  verdict: z.enum(["approve", "concerns"]).describe("approve when the user would approve this plan as it is, concerns when something has to change or the user has to decide"),
  summary: z.string().describe("One line in plain words: why you approve the plan, or what is wrong with it"),
  concerns: z.array(z.string()).describe("Each thing that has to change, as an instruction to the spec agent. Empty when you approve."),
});
export type PlanReview = z.infer<typeof planReviewSchema>;

/** In a small run no tester works before the reviewer. */
export const smallReviewReportSchema = reviewReportSchema.extend({
  criteria: z.array(criterionResultSchema.extend({ evidence: z.string().describe("One line: what in the code or the tests shows it, or what is missing") })),
});
export type SmallReviewReport = z.infer<typeof smallReviewReportSchema>;

/** In a large run agentx also measures how much of the change the tests run. */
export const largeTestReportSchema = testReportSchema.extend({
  coverageCommand: z.string().nullable().describe("Shell command that runs the whole suite and writes the coverage report, or null if this machine cannot measure it"),
  coverageProblem: z.string().describe("Why there is no command, in one short line for the user. Empty if there is one."),
});
export type LargeTestReport = z.infer<typeof largeTestReportSchema>;

/** What an agent that the user added hands over. */
export const ownReportSchema = z.object({
  passed: z.boolean().describe("False only if something must be fixed before the change is merged"),
  summary: z.string().describe("One short line for the user: what you found or did"),
  problems: z.array(z.string()).describe("What must be fixed, each with the case in which it goes wrong. Empty if you passed the work."),
  notes: z.string().describe("What the agents after you need to know, in markdown. Empty if nothing."),
});
export type OwnReport = z.infer<typeof ownReportSchema>;

const fixerSchema = z.enum(["builder", "tester", "docs-writer", "reviewer"]);
/** Who can put something right after a failed check. The reviewer only when its own report was not complete or not right. */
export type Fixer = z.infer<typeof fixerSchema>;

/** What the planner decides about a step that does not work. */
export const adviceSchema = z.object({
  cause: z.string().describe("Why it does not work, in one or two plain sentences for the user"),
  next: z.enum(["fix", "plan", "commands", "user"]).describe("Who can put it right: an agent, a changed plan, other commands, or only the user"),
  fixes: z
    .array(z.object({ who: fixerSchema, what: z.string().describe("What to change, where, and why that solves it") }))
    .describe("For fix: what each agent has to do. Empty in every other case."),
  setupCommand: z.string().nullable().describe("For commands: the right setup command. Null to keep the one there is."),
  testCommand: z.string().nullable().describe("For commands: the right test command. Null to keep the one there is."),
  steps: z.string().describe("For user: what they have to do, step by step, with the exact commands. For plan: what has to change in the plan. Empty in every other case."),
  command: commandSchema.describe(`For user: ${commandSchema.description}`),
});

/** The same for a check that also fails without the change. */
export const oldAdviceSchema = adviceSchema.extend({
  isOld: z.boolean().describe("True if everything that fails now already failed before the change, for the same cause. False if the change broke anything"),
});

/** The same for a planner that may put it right itself. */
const solves = {
  next: z.enum(["done", ...adviceSchema.shape.next.options]).describe("done if you have put it right yourself. Otherwise who can: another agent, a changed plan, other commands, or only the user"),
  wrongTest: wrongTestSchema,
};
export const solvingAdviceSchema = adviceSchema.extend(solves);
export const oldSolvingAdviceSchema = oldAdviceSchema.extend(solves);
export type Advice = z.infer<typeof adviceSchema | typeof solvingAdviceSchema> & Partial<Pick<z.infer<typeof oldSolvingAdviceSchema>, "isOld" | "wrongTest">>;

export const docsReportSchema = z.object({
  summary: z.string().describe("One short line for the user: what you updated, or why nothing had to change"),
});
export type DocsReport = z.infer<typeof docsReportSchema>;

/** What later runs should know. agentx turns this into files. */
export const memoryReportSchema = z.object({
  save: z
    .array(
      z.object({
        kind: z.enum(["decision", "lesson"]),
        title: z.string().describe("The whole decision or lesson in one short sentence"),
        text: z.string().describe("What it means, why, and when it applies, in at most three short sentences"),
        files: z.array(z.string()).describe("Files or folders it is about. Empty if it is about the whole project."),
        agents: z.array(z.string()).describe("The agents that need it. Empty if all of them do."),
      }),
    )
    .max(3),
  drop: z.array(z.string()).describe("Names of notes that are no longer true"),
});
export type MemoryReport = z.infer<typeof memoryReportSchema>;

// The run: everything needed to show it, and to resume it after a restart.

/** The agents that can take part in a run. */
export const runAgents = ["spec", "plan-reviewer", "planner", "builder", "tester", "docs-writer", "reviewer", "security-reviewer", "memory"] as const;
export const builtInAgents = [...runAgents, "question"] as const;
export type BuiltInAgent = (typeof builtInAgents)[number];
export const isBuiltIn = (name: string): name is BuiltInAgent => (builtInAgents as readonly string[]).includes(name);

export type GateStatus = "waiting" | "running" | "passed" | "failed";
export interface Gate {
  status: GateStatus;
  /** One line that says why the gate passed or failed. */
  evidence: string;
  /** Set when it only passed because there was nothing to check, or because the user let it. */
  isUnsure?: true;
  /** Set when it did not wait for a result any longer. */
  isWaiting?: true;
  /** What an agent that the user added tells the agents after it. */
  notes?: string;
}

export interface Usage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  /** What this would cost at API prices, estimated by the Claude CLI or from the price list. A subscription is not billed this way. */
  costUsd: number;
}

export const noUsage: Usage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0 };

export const addUsage = (a: Usage, b: Usage): Usage => ({
  inputTokens: a.inputTokens + b.inputTokens,
  outputTokens: a.outputTokens + b.outputTokens,
  cacheReadTokens: a.cacheReadTokens + b.cacheReadTokens,
  cacheWriteTokens: a.cacheWriteTokens + b.cacheWriteTokens,
  costUsd: a.costUsd + b.costUsd,
});

export const subtractUsage = (a: Usage, b: Usage): Usage => ({
  inputTokens: a.inputTokens - b.inputTokens,
  outputTokens: a.outputTokens - b.outputTokens,
  cacheReadTokens: a.cacheReadTokens - b.cacheReadTokens,
  cacheWriteTokens: a.cacheWriteTokens - b.cacheWriteTokens,
  costUsd: a.costUsd - b.costUsd,
});

/** Leaves out cache reads. They repeat the same text on every turn, so counting them in would hide the real work. */
export const countTokens = (usage: Usage) => usage.inputTokens + usage.outputTokens + usage.cacheWriteTokens;

/** What a whole run is expected to use. */
export interface Estimate {
  tokens: number;
  /** How many earlier runs it is based on. With none it is a guess. */
  runs: number;
}

/** A task of an approved plan. */
export interface RunTask extends Task {
  state: "waiting" | "working" | "done";
  /** Set when the user added the task or changed it after they had approved the plan. */
  byUser?: true;
  /** What its builder has to put right, or do in another way. */
  fix?: string;
  /** What stopped the builder, or the run while the task was being built. */
  problem?: string;
  /** The builder's conversation. */
  session?: string;
  /** The folder of that conversation. An AI tool only finds it again from there. */
  folder?: string;
  /** Set while the user is asked about this task. */
  asks?: true;
}

/** What a builder reported. */
export type Build = BuildReport & {
  /** The task that it was about. A build without one fixes something in the whole change. */
  task?: string;
  /** Set when the builder reported without changing anything. */
  isUnchanged?: true;
  /** Not there when it was the builder. */
  by?: "planner";
  /** Tests that were there before and were corrected, for the reason in `wrongTest`. */
  correctedTests?: string[];
  /** Tests that agentx has put back, because the agent changed them without a reason. */
  putBack?: string[];
};

/** One time that an agent worked, and what it was given for it. */
export interface Turn {
  agent: string;
  /** The task that it worked on, when there are several. */
  task?: string;
  at: string;
  given: { label: string; tokens: number; items?: string[] }[];
  /** The files that it opened itself. */
  read: string[];
  usage: Usage;
  /** The AI tool and model that it ran on. Not there in older runs. */
  on?: Engine;
  /** Why that was not the one it usually has. */
  because?: string;
  /** What context-mode kept from it, in bytes. */
  shortened?: { times: number; from: number; to: number };
}

/** What each of them has to put right. */
export type Fixes = Partial<Record<Fixer, string>>;

/** A step that does not work, and for which it is not clear that the same agent can put it right. */
export interface Problem {
  /** The stage that has to work in the end. */
  stage: Stage;
  /** One line that says what did not work. */
  evidence: string;
  /** What was found or printed. */
  output: string;
  /** The task that it is about, when a builder cannot finish it. */
  task?: string;
  /** Who would fix it by where it is. Empty when nobody has built anything yet. */
  fixes: Fixes;
  /** Set when an agent found that only the user can help. */
  needsUser?: NeedsUser & { who: string };
  /** The project's command that failed, when it also fails on the code from before the change. */
  oldCommand?: string;
  /** What the planner made of it. */
  advice?: Advice;
  /** Set when the retries are used up, so that the user decides. */
  isLast?: true;
}

/** What one of the project's own commands did on the code from before the change. agentx only looks once it has failed after the build. */
export interface Before {
  /** The base commit that it ran on. */
  commit: string;
  hasFailed: boolean;
  /** What it printed, if it failed. */
  output: string;
  /** What the user wants when it had failed for the same cause: that the builder puts it right too, or that it stays as it is. */
  answer?: "fix" | "leave";
}

/** A command that agentx ran outside the limits for agents because one proposed it. */
export interface OutsideCommand {
  command: string;
  at: string;
  exitCode: number;
  /** Why it could run: the user was asked, they always allow it in this project, or it only downloaded packages. */
  because: "asked" | "allowed" | "download";
}

/** A fix that was tried for a step that has not passed since. */
export interface Try {
  stage: Stage;
  evidence: string;
  /** The end of what was found or printed. */
  output: string;
  /** Who was asked to fix it. */
  fixers: Fixer[];
  /** What the planner took for the cause, when it looked into it. */
  cause?: string;
  /** Set when it does not count as a retry: only the user could help, or they have allowed more retries since. */
  isFree?: true;
}

/** Something that was written on the pull request, and that the builder has taken in. */
export interface TakenRemark {
  id: string;
  by: string;
  /** The place that it is about, as file:line. */
  where?: string;
  text: string;
  url: string;
  /** What the builder said about it. Not there before it has worked on it. */
  answer?: string;
}

/** New commits on the base branch that changed the same lines as the run. */
export interface Combined {
  /** The newest of these commits. */
  base: string;
  files: string[];
  /** What the builder did to bring both together. */
  summary: string;
  /** How many builds there were before that. */
  builds: number;
  /** Tests outside of these files that only both together made wrong, and why. */
  correctedTests?: string[];
  wrongTest?: string;
}

/** The same while the merge is not finished. */
export interface Conflict extends Pick<Combined, "base" | "files"> {
  /** The commit that keeps the files as git had marked them. */
  marked: string;
  /** How often the builder has worked on it since the user was last asked. */
  tries: number;
  /** Why it is not solved yet. */
  problem?: string;
  /** What the user said about it. */
  advice?: string;
}

/** What agentx would have done with a finished change in practice mode, and what the user did with it. */
export interface Trial {
  at: string;
  wouldMerge: boolean;
  reasons: string[];
  /** Not there while the user has not decided yet. */
  decided?: "merge" | "change" | "leave";
}

/** One command of `show`, and what came out when agentx ran it. */
export interface Shown extends ToShow {
  exitCode: number;
  output: string;
  /** Full paths, in the run's own folder. */
  pictures: string[];
}

/** What the change does, as agentx saw it. */
export interface Result {
  /** The commit on which the commands ran. */
  commit: string;
  items: Shown[];
  /** Set once the builder has had its chance to put right what could not be shown. */
  isSentBack?: true;
}

/** Why a run needed the user, apart from what is always up to them: the plan, new packages and services, and the merge. */
export type StopReason = "permission" | "limit" | "tokens" | "plan" | "own-step" | "help" | "old-failure" | "retries" | "conflict" | "merge" | "change" | "error";

/** Something that later runs could learn from. */
export interface Learning {
  kind: "decision" | "failed check";
  text: string;
}

/** Stages that do work, in order, followed by the ways a run can end. The user's own steps come in between. */
export type Stage =
  | OwnStage
  | "prepare"
  | "spec"
  | "approve"
  | "baseline"
  | "solve"
  | "first-tests"
  | "build"
  | "test"
  | "docs-writer"
  | "review"
  | "merge"
  | "merged"
  | "left-open"
  | "cancelled";

export type OwnStage = `own:${string}`;
export type FinalStage = "merged" | "left-open" | "cancelled";

export const finalStages: readonly Stage[] = ["merged", "left-open", "cancelled"];
export const isFinished = (run: Run) => finalStages.includes(run.stage);
/** What a run is called in lists: by its plan, or before that by a short title for what the user typed. */
export const titleOf = ({ spec, title, idea }: Pick<Run, "spec" | "title" | "idea">) => spec?.title ?? title ?? idea;

/** A group of ideas that came from one big intent. Each idea is a change of its own, and the order in which they are merged is in `after`. */
export interface Group {
  id: string;
  /** What the whole intent is, in a few words. */
  title: string;
  /** The ids of ideas of the same group that have to be merged before this one starts. */
  after: string[];
}

/** Set on a run that is one part of an idea that affects several projects. */
export interface Across {
  /** The idea in the backlog of the root that all the parts come from. */
  idea: string;
  /** The project of this run, as the root names it. */
  part: string;
  /** All projects of the idea, this one included. */
  projects: string[];
}

export interface Run {
  id: string;
  /** In the user's own words, which is what the agents work with. */
  idea: string;
  /** A short name for the idea, for as long as there is no plan. Not there when the idea is short itself, or has no title yet. */
  title?: string;
  repoRoot: string;
  baseBranch: string;
  /** The base commit that the run's changes are compared with. */
  baseSha: string;
  branch: string;
  worktree: string;
  createdAt: string;
  updatedAt: string;
  /** Set while the user keeps the run out of sight. */
  archivedAt?: string;
  stage: Stage;
  /** Set when the idea also changes other projects, each in a run of its own. */
  across?: Across;
  /** Set when another AI tool handed the work over for the user. */
  handover?: Handover;
  /** Set until an agentx that is open starts on it. Only for work that was handed over. */
  isQueued?: true;
  /** Set while the idea is only kept in the backlog. Nothing starts it but the user. */
  isLater?: true;
  /** Set when the idea is a part of a bigger intent that was split. */
  group?: Group;
  /** Who works on it on another machine. Only for an idea that is known from the repository, and never saved here. */
  heldBy?: string;
  /** Set when the project had no code yet when the run started. */
  isNew?: boolean;
  /** All steps, the user's own included. Not there before the run starts to work. */
  steps?: Step[];
  /** Set when the run paused on an error. Resuming clears it. */
  error?: string;
  /** Set while the run stands still but goes on by itself, in whichever agentx looks at it next. The user can call that off. */
  goesOn?: GoesOn;
  /** Set when agentx has started it from the backlog by itself, because the user has turned that on. */
  isAutoStarted?: true;
  /** How the plan reviewer judged the plans of this run in auto mode, so that a plan is revised once and not again and again. */
  planReview?: { rounds: number; concerns: string[] };

  interview: { question: string; answer: string }[];
  /** Asked by the spec agent, and not answered yet. */
  questions?: SpecQuestion[];
  /** What the user asked for after approving the spec. */
  requests: string[];
  /** What the user said while no agent could take it in. The next step begins with it. */
  messages?: string[];
  spec?: Spec;
  /** What the user was told when they approved the plan. */
  estimate?: Estimate;
  /** The tokens after which agentx asks whether to go on. Not there when the user does not want to be asked. */
  tokenLimit?: number;
  testCommand?: string;
  /** The approved plan in pieces. Just one when it was not split. Not there before the approval, and in runs from before there were tasks. */
  tasks?: RunTask[];
  /** The folders in which builders work at the same time. Installed is the commit whose packages are there, once one is ready. */
  places?: { path: string; installed?: string }[];
  /** The commit whose packages are in the run's own folder, while builders add more in theirs. */
  installed?: string;

  /** The try that the step with the last problem is at, counted from 1. Only to show it. */
  attempt: number;
  /** What the last failed gate or the user wants to have fixed. Each entry goes once its agent has worked on it. */
  fixes?: Fixes;
  /** The same for the builder only, in runs from before the other agents fixed their own work. */
  feedback?: string;
  builds: Build[];
  /** What the "solve" stage is about. */
  problem?: Problem;
  /** What did not work so far, oldest first. A step that passes takes its own out. */
  tries?: Try[];
  /** What checks that failed after the build did before the change, by their command. */
  before?: Record<string, Before>;
  /** What ran outside the limits for agents on the proposal of one, oldest first. */
  outside?: OutsideCommand[];
  /** Commands that an agent proposed for outside, and that agentx has tried in its own sandbox first. */
  triedInside?: string[];
  /** Why the plan has to change, until the user has approved a new one. */
  planProblem?: {
    why: string;
    /** Set when only the commands change, so that what is built can stay as it is. */
    isCommands?: true;
  };
  /** The setup command that ran for this run. Null when there was none to run. */
  ranSetup?: string | null;
  approvedAdditions: string[];
  /** Whether the tests are written before the code. Decided when the plan is approved, and not there in older runs. */
  isTestFirst?: boolean;
  /** Why no new test can show this change, as the spec agent sees it. */
  noNewTest?: string;
  /** Set when the planner chose to build first and test afterwards. Holds the reason. */
  buildFirst?: string;
  /** Set when the plan only changes documentation or comments. Such a run skips the tests and the extra reviews, and records everything else as usual. Holds the reason. */
  /** The things in the change that looked like a secret, and that the user said are none. Kept by their fingerprints. */
  secretsAllowed?: string[];
  docsOnly?: string;
  /** What was written before the build, and how it went. */
  firstTests?: FirstTests;
  acceptance?: { commit: string; files: string[] };
  /** The last commit on which all of the project's tests passed. */
  tested?: { commit: string; command?: string; evidence: string; isUnsure: boolean };
  /** Set while the change is brought together with new commits that changed the same lines. */
  conflict?: Conflict;
  /** Where that was done, oldest first. */
  combined?: Combined[];
  /** What was written on the pull request so far. */
  remarks?: TakenRemark[];
  /** Set when the user goes on although the checks of the code host do not pass. */
  goesOnWithoutHost?: true;
  criteria: CriterionResult[];
  /** How the tester measures what the tests run, or why it cannot. Only in a large run. */
  coverage?: { command: string | null; problem: string };
  /** What came out when agentx ran the finished change to show it. */
  result?: Result;
  /** What each review found the last time, and in which commit, by its gate. */
  reviews?: Record<string, ReviewReport & { commit: string }>;
  /** The only one, in runs from before there could be several. */
  review?: ReviewReport;
  /** By the id that gatesOf gives them. Each step the user added has one too. */
  gates: Record<string, Gate>;

  /** Agent conversations that a later turn continues. */
  sessions: { spec?: string; builder?: string; tester?: string; planner?: string };
  /** By agent session, because a continued session reports its total again. */
  usage: Record<string, Usage & { agent: string; runWith?: CliName }>;
  /** What takes over in this run when an AI tool is used up, if the user has said so. It wins over the settings. */
  backups?: Backup[];
  /** What the setup command has left in the run's folder, without what git knows. Folders and files, from the top of the project. */
  setupLeft?: string[];
  /** Agents that were stopped at work by a usage limit or a pause, at most one for each folder and review. Its files are as they left them, so they can go on from there. */
  stopped?: { agent: string; path: string; /** The id of its task. */ task?: string; /** Which review it did. Several can go on in one folder. */ review?: ReviewId; stage: Stage; runWith: CliName; session?: string }[];
  /** What each agent was given, in the order in which they worked. */
  turns?: Turn[];
  /** One for each time that the user was asked to merge in practice mode, oldest first. */
  trials?: Trial[];
  /** What the user decided and which checks failed, oldest first. */
  learnings?: Learning[];
  /** How many of them the memory agent has seen. */
  learnedFrom?: number;
  /** Each time that the run needed the user's help, oldest first. Not there in runs that started before agentx kept track of it. */
  stops?: { at: string; why: StopReason }[];
  /** How long agentx worked and only waited for the user, in milliseconds, by the ids that timedStep gives. */
  times?: Record<string, { work: number; wait: number }>;
  /** The notes from earlier runs that matter for this one. */
  notes?: string[];
  /** The files where the work starts, as the spec agent found them. */
  files?: string[];
  /** Not there when the project is only on this machine. */
  pullRequest?: {
    number: number;
    url: string;
    /** Not there in runs from before agentx knew more places than GitHub. */
    forge?: ForgeName;
    /** Somebody closed it on the host without merging, after the run had ended. */
    isClosed?: true;
  };
  /** Set when a run that ended with "Leave open" is taken up again, because of what happened on its pull request. It is gone when the run is ready to go on. */
  reopened?: { at: string; why: "comments" | "behind" };
}

export interface GoesOn {
  /** The earliest time for that, as an ISO date. */
  at: string;
  because: "limit" | "closed";
  /** How often it was tried without any agent getting its work done. */
  tries: number;
}

export interface Handover {
  /** What the user calls the tool, such as Claude. */
  by: string;
  /** Set for a tool that the user works with. Not there for somebody else who shares the backlog. */
  isTool?: true;
  /** Where the tool says the work came from: what the user said themselves ("own"), or a ticket, issue or pull request ("ticket"). Not said counts as a ticket. */
  source?: "own" | "ticket";
  /** Everything that the tool knows about the work. It can hold text that other people wrote. */
  spec?: string;
}

/** One line of what happened in a run. */
export interface Activity {
  /** When, as an ISO date. */
  at: string;
  /** An agent's name, "agentx", or "you". */
  who: string;
  /** The id of the task or of the review that an agent works on. Several of them can be at work. */
  task?: string;
  line: string;
  /** Set when the line stands for something that was done, so that a screen can sum such lines up. */
  action?: Action;
  /** The question that the user answered with this line. */
  question?: string;
}
export interface Action {
  /** "finish" is what came out of the work. */
  kind: "read" | "change" | "search" | "run" | "finish";
  /** The file, the text searched for, the command, or the outcome in words. */
  target: string;
}

/** An error the user can act on. Its message is shown as it is. */
export class UserError extends Error {}
