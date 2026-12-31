import { labelOf } from "../agents.js";
import { clock, engineName } from "../limits.js";
import { maxRetries } from "../pipeline.js";
import { hostGate } from "../requests.js";
import { compact } from "../size.js";
import { currentStep, stepsOfRun } from "../steps.js";
import { countDone, isSplit } from "../tasks.js";
import { addUsage, countTokens, isFinished, noUsage, requestOn, runAgents, type GateStatus, type OwnStage, type Run, type Stage, type Usage } from "../types.js";
import { isGoingOn, type RunView } from "../workspace.js";

export interface Step {
  label: string;
  state: "done" | "active" | "waiting";
}

export function stepsOf(run: Run): Step[] {
  const steps = stepsOfRun(run);
  const active = steps.findIndex(({ id }) => id === currentStep(run));
  return steps.map(({ id, label }, index) => {
    if (run.stage === "merged") return { label, state: "done" };
    if (run.stage === "left-open") return { label, state: id === "merge" ? "waiting" : "done" };
    if (active === -1) return { label, state: "waiting" };
    return { label, state: index < active ? "done" : index === active ? "active" : "waiting" };
  });
}

export const stepMark: Record<Step["state"], string> = { done: "✓", active: "●", waiting: "○" };
export const gateMark: Record<GateStatus, string> = { passed: "✓", failed: "✗", running: "●", waiting: "○" };

/** Where a run stands, in words that need no knowledge of how agentx works. */
export function statusOf({ run, state, decision }: Pick<RunView, "run" | "state" | "decision">): string {
  if (decision) {
    if (run.stage === "spec") return "Has a question for you";
    if (run.stage === "approve") return "Plan ready for you";
    if (run.stage === "merge") return "Ready to merge";
    return "Needs a decision";
  }
  if (state === "starting") return "Starting";
  if (state === "pausing") return "Pausing";
  if (run.heldBy) return run.isLater ? `Kept for later by ${run.heldBy}` : `With ${run.heldBy}`;
  if (state === "elsewhere" && run.isLater) return "Starting";
  if (isAtWork(state) && run.stage === "solve") return doing.solve;
  if (isAtWork(state)) return run.attempt > 1 && Object.keys(run.fixes ?? {}).length > 0 ? `Fixing, try ${run.attempt} of ${maxRetries + 1}` : doingNow(run);
  if (isFinished(run)) return doingNow(run);
  if (run.isLater) return "Kept for later";
  if (run.isQueued) return "Waiting to start";
  if (isGoingOn({ run })) return isDue(run) ? "Goes on in a moment" : `Goes on at ${clock(run.goesOn!.at)}`;
  return run.error ? "Stopped by a problem" : "Paused";
}

/** Whether agentx works on a run, in this window or outside it. */
export const isAtWork = (state: RunView["state"]) => state === "working" || state === "elsewhere";

const isDue = (run: Run) => Date.parse(run.goesOn!.at) <= Date.now();

/** What happens with a run that goes on by itself. */
export const standsBy = (run: Run) => `It goes on by itself ${isDue(run) ? "in a moment" : `at ${clock(run.goesOn!.at)}`}.`;

function doingNow(run: Run): string {
  const step = currentStep(run);
  if (run.stage === "left-open") return run.pullRequest ? `${labelOf(requestOn(run.pullRequest.forge))} ${run.pullRequest.isClosed ? "closed" : "left open"}` : "Left on its branch";
  const together = workingOn(run).length;
  if (run.stage === "build" && together > 1) return `Building ${together} tasks, ${countDone(run)} done`;
  if (run.stage === "build" && isSplit(run) && countDone(run) < run.tasks!.length) return `Building, task ${countDone(run) + 1} of ${run.tasks!.length}`;
  if (run.stage === "merge" && run.conflict) return `Bringing it together with ${run.baseBranch}`;
  if (run.stage === "merge" && run.gates[hostGate]?.status === "running") return `Waiting for the checks on ${run.pullRequest?.forge ?? "GitHub"}`;
  return doing[run.stage as keyof typeof doing] ?? `At ${stepsOfRun(run).find(({ id }) => id === step)?.label ?? step}`;
}

const doing: Record<Exclude<Stage, OwnStage | "left-open">, string> = {
  prepare: "Getting ready",
  spec: "Writing the plan",
  approve: "Writing the plan",
  baseline: "Setting up your project",
  "first-tests": "Writing the tests first",
  solve: "Finding the cause of a problem",
  build: "Building",
  test: "Testing",
  "docs-writer": "Updating the docs",
  review: "Reviewing",
  merge: "Preparing the merge",
  merged: "Merged",
  cancelled: "Cancelled",
};

/** Where to find the result of a run that has ended. */
export function resultOf({ stage, pullRequest, branch, baseBranch }: Run): string {
  if (pullRequest) return pullRequest.url;
  if (stage === "merged") return `It is in your ${baseBranch} branch.`;
  return stage === "left-open" ? `It is on the branch ${branch}.` : "";
}

/** Runs that need the user come first, then the ones at work, the paused ones, the finished ones, and the ideas for later. */
export function rankOf({ run, state, decision }: RunView): number {
  if (decision) return 0;
  if (state !== "idle") return 1;
  if (run.isLater) return 4;
  return isFinished(run) ? 3 : 2;
}

export const whoLabel = (who: string) => (who === "agentx" ? "agentx" : labelOf(who));

/** The agents that take part in a run. */
export const agentsOf = (run: Run): string[] => ["titles", ...runAgents, ...stepsOfRun(run).flatMap(({ id, kind }) => (kind === "agent" ? [id] : []))];

/** Wide enough for each label, up to a limit. Cut longer ones to it. */
export const columnFor = (labels: string[]) => Math.min(16, Math.max(8, ...labels.map((label) => label.length)));
export const cell = (text: string, width: number) => (text.length > width ? `${text.slice(0, width - 1)}…` : text.padEnd(width));

/** When the step that is running now began. */
export function stepStart({ run, activity }: RunView): string | undefined {
  const building = workingOn(run).map(({ id }) => activity.findLast(({ task, line }) => task === id && line === "Starting")?.at);
  // Of several builders, the one that has been at it for the longest.
  if (building.length > 1) return building.filter((at) => at !== undefined).sort()[0];
  return activity.findLast(({ who, line }) => who === "agentx" || line === "Starting")?.at;
}

const workingOn = ({ tasks = [] }: Run) => tasks.filter(({ state }) => state === "working");

/** The agent at work, or "agentx" while it runs commands itself. */
export function workerOf({ state, decision, activity }: RunView): string | undefined {
  if (!isAtWork(state) || decision) return undefined;
  const who = activity.at(-1)?.who;
  return who === "you" ? "agentx" : who;
}

/** Why the agent at work is not on the AI that it usually has. */
export function insteadOf(item: RunView): string | undefined {
  const turn = item.run.turns?.at(-1);
  if (!turn?.on || !turn.because || workerOf(item) !== turn.agent) return undefined;
  return `The ${labelOf(turn.agent).toLowerCase()} works with ${engineName(turn.on)}. ${turn.because}.`;
}

/** What one agent, one run, or several runs have used. */
export function usageOf(runs: Run[], agent?: string): Usage {
  return runs
    .flatMap((run) => Object.values(run.usage))
    .filter((usage) => !agent || usage.agent === agent)
    .reduce<Usage>(addUsage, noUsage);
}

export const tokensOf = (usage: Usage) => compact(countTokens(usage));

export const priceOf = (usage: Usage) => `$${usage.costUsd.toFixed(2)}`;

/** The price is an estimate at API prices. A Claude or ChatGPT plan is not billed by the token. */
export const consumption = (usage: Usage) => `${tokensOf(usage)} tokens, est. ${priceOf(usage)}`;

export function age(date: string, now = Date.now()): string {
  const minutes = Math.floor((now - Date.parse(date)) / 60_000);
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)}h`;
  return `${Math.floor(minutes / (24 * 60))}d`;
}

export function elapsed(since: string, now = Date.now()): string {
  const seconds = Math.max(0, Math.floor((now - Date.parse(since)) / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

export const timeOf = (date: string) => new Date(date).toTimeString().slice(0, 5);

/** Breaks text into screen lines, so that a view can scroll through them. */
export function wrap(text: string, width: number): string[] {
  return text.split("\n").flatMap((line) => {
    const lines: string[] = [];
    // Control characters in a file or a log must not reach the terminal.
    let rest = line.replace(/\t/g, "  ").replace(/\p{Cc}/gu, "");
    const indent = rest.startsWith("- ") ? "  " : "";
    while (rest.length > width) {
      const space = rest.lastIndexOf(" ", width);
      const cut = space > indent.length ? space : width;
      lines.push(rest.slice(0, cut));
      rest = indent + rest.slice(cut).trimStart();
    }
    return [...lines, rest];
  });
}
