import { median } from "./size.js";
import { stepOf, stepsOfRun } from "./steps.js";
import { isFinished, type Run, type StopReason } from "./types.js";

// Shows how well runs finish: whether they needed the user's help, and how long their steps took.

/** Why a run needed the user, in words that go after "needed you for". */
export const reasonLabels: Record<StopReason, string> = {
  permission: "a permission for an agent",
  limit: "a usage limit",
  tokens: "more tokens than expected",
  plan: "a plan that had to change",
  "own-step": "a problem that one of your steps found",
  help: "something that only you could solve",
  "old-failure": "a check that had failed before",
  retries: "a problem that agentx could not solve",
  conflict: "new commits that did not fit together with the change",
  merge: "a merge that did not go through",
  change: "a change that you asked for at the end",
  error: "an error that stopped agentx",
};

/** The time before the build that no agent works in: the run's own copy of the project, and its packages. */
const setup = { id: "setup", label: "Set up" };

/** What the time of a run counts for now. While a problem is looked into, that is the step that has it. */
export function timedStep({ stage, problem }: Pick<Run, "stage" | "problem">): string {
  const at = stage === "solve" && problem ? problem.stage : stage;
  return at === "prepare" || at === "baseline" ? setup.id : stepOf(at);
}

export interface TimedStep {
  id: string;
  label: string;
  /** Both in milliseconds. */
  work: number;
  wait: number;
}

/** Runs from before agentx measured this, or that had started by then, would only show a part of it. */
const isMeasured = (run: Run): run is Run & Required<Pick<Run, "stops">> => run.stops !== undefined;

/** How long each step of a run took so far, in their order. */
export function timesOf(run: Run): TimedStep[] {
  if (!isMeasured(run)) return [];
  const [plan, ...rest] = stepsOfRun(run);
  return [plan!, setup, ...rest].flatMap(({ id, label }) => {
    const time = run.times?.[id];
    return time ? [{ id, label, ...time }] : [];
  });
}

export const totalOf = (times: Pick<TimedStep, "work" | "wait">[]) =>
  times.reduce((sum, { work, wait }) => ({ work: sum.work + work, wait: sum.wait + wait }), { work: 0, wait: 0 });

/** Why a run needed the user, each reason once. Not there when agentx did not keep track of it. */
export const reasonsOf = (run: Run): StopReason[] | undefined => (isMeasured(run) ? [...new Set(run.stops.map(({ why }) => why))] : undefined);

const isDone = ({ stage }: Run) => stage === "merged" || stage === "left-open";

/** How a run went, in one line. Only for one that has ended with a result. */
export function howItWent(run: Run): string | undefined {
  const reasons = reasonsOf(run);
  if (!reasons || !isDone(run)) return undefined;
  const { work, wait } = totalOf(timesOf(run));
  return `${reasons.length === 0 ? "No help needed" : "Needed your help"}: ${duration(work)} of work, ${duration(wait)} waiting for you.`;
}

/** Older ones say little about how agentx works now. */
const mostRuns = 20;

export interface Outcomes {
  /** How many runs have ended, and how many of those had a result without the user's help. */
  ended: number;
  alone: number;
  /** How many ended without a result. */
  dropped: number;
  /** In how many runs there was each reason, the most frequent one first. */
  reasons: { why: StopReason; runs: number }[];
  /** What was usual in the runs with a result, in milliseconds. */
  usual: { work: number; wait: number; steps: { label: string; work: number }[] };
}

/** How the latest runs ended. Those whose plan was never approved do not count. Not there before one has ended. */
export function outcomesOf(runs: Run[]): Outcomes | undefined {
  const ended = runs
    // Who puts an unfinished run out of sight has given up on it.
    .filter((run) => isMeasured(run) && run.tasks && (isFinished(run) || run.archivedAt))
    .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, mostRuns);
  if (ended.length === 0) return undefined;
  const done = ended.filter(isDone);
  const counts = new Map<StopReason, number>();
  for (const why of ended.flatMap((run) => reasonsOf(run)!)) counts.set(why, (counts.get(why) ?? 0) + 1);
  const times = done.map(timesOf);
  const all = times.flat();
  // From the longest list on, so that the steps of a small run do not decide the order.
  const ids = new Map(times.toSorted((a, b) => b.length - a.length).flat().map(({ id, label }) => [id, label]));
  const totals = times.map(totalOf);
  return {
    ended: ended.length,
    alone: done.filter((run) => reasonsOf(run)!.length === 0).length,
    dropped: ended.length - done.length,
    reasons: [...counts].map(([why, runs]) => ({ why, runs })).sort((a, b) => b.runs - a.runs),
    usual: {
      work: median(totals.map(({ work }) => work)),
      wait: median(totals.map(({ wait }) => wait)),
      steps: [...ids].map(([id, label]) => ({ label, work: median(all.filter((time) => time.id === id).map(({ work }) => work)) })),
    },
  };
}

export const outcomesLine = ({ ended, alone }: Outcomes) => `${alone} of ${ended} ${ended === 1 ? "run" : "runs"} finished without your help`;

/** What is behind that line. */
export function outcomesDetails({ ended, dropped, reasons, usual }: Outcomes): { label: string; text: string }[] {
  const hasResults = dropped < ended;
  return [
    ...(reasons.length > 0 ? [{ label: "Needed you for", text: reasons.map(({ why, runs }) => `${reasonLabels[why]} (${runs})`).join(", ") }] : []),
    ...(dropped > 0 ? [{ label: "Never finished", text: `${dropped} ${dropped === 1 ? "run" : "runs"}` }] : []),
    ...(hasResults
      ? [
          { label: "Usual work", text: `${duration(usual.work)}: ${usual.steps.map(({ label, work }) => `${label} ${duration(work)}`).join(", ")}` },
          { label: "Usual wait", text: `${duration(usual.wait)} for you` },
        ]
      : []),
  ];
}

/** A length of time in words, such as "1 h 5 min". */
export function duration(milliseconds: number): string {
  const minutes = Math.round(milliseconds / 60_000);
  if (minutes < 1) return "under 1 min";
  const hours = Math.floor(minutes / 60);
  return [...(hours > 0 ? [`${hours} h`] : []), ...(minutes % 60 > 0 ? [`${minutes % 60} min`] : [])].join(" ");
}
