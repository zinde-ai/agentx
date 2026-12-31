import { titleOf, type Run, type Trial } from "./types.js";

// Compares what agentx would have done in practice mode with what the user decided.

/** Older ones say little about the rules as they are now. */
const mostTrials = 20;

/** A change that agentx would have merged, and that the user did not want like that. */
export interface Miss {
  run: string;
  title: string;
  decided: "change" | "leave";
}

export interface PracticeRecord {
  /** How many changes agentx would have merged or not, and how many of those the user merged as they were. */
  merged: { all: number; agreed: number };
  waited: { all: number; agreed: number };
  /** Newest first. */
  misses: Miss[];
}

/** Notes a new verdict. One that the user has not decided about is out of date with it, such as after new commits on the base branch. */
export function noteTrial(run: Pick<Run, "trials">, trial: Trial) {
  run.trials = [...(run.trials ?? []).filter(({ decided }) => decided), trial];
}

/** Notes what the user made of the last verdict. */
export function decideTrial(run: Pick<Run, "trials">, decided: NonNullable<Trial["decided"]>) {
  const last = run.trials?.at(-1);
  if (last && !last.decided) last.decided = decided;
}

/** How practice mode did in the latest changes. Not there before the user has decided about one. */
export function recordOf(runs: Pick<Run, "id" | "idea" | "spec" | "trials">[]): PracticeRecord | undefined {
  const trials = runs
    .flatMap((run) => (run.trials ?? []).map((trial) => ({ run, trial })))
    .filter(({ trial }) => trial.decided)
    .sort((a, b) => b.trial.at.localeCompare(a.trial.at))
    .slice(0, mostTrials);
  if (trials.length === 0) return undefined;
  const count = (wouldMerge: boolean) => {
    const some = trials.filter(({ trial }) => trial.wouldMerge === wouldMerge);
    return { all: some.length, agreed: some.filter(({ trial }) => trial.decided === "merge").length };
  };
  const misses = trials.flatMap(({ run, trial: { wouldMerge, decided } }): Miss[] =>
    wouldMerge && decided && decided !== "merge" ? [{ run: run.id, title: titleOf(run), decided }] : [],
  );
  return { merged: count(true), waited: count(false), misses };
}
