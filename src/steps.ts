import { hostGate } from "./requests.js";
import { hasCoverageTarget, hasTester, reviews, reviewsFor } from "./size.js";
import { UserError, isFinished, type Gate, type ReviewReport, type Run, type Stage } from "./types.js";

/** One step of a run, as the user sees it. */
export interface Step {
  id: string;
  label: string;
  kind: "built-in" | "agent" | "command";
}

/** A step the user added. Its id is also the name of its gate. */
export interface OwnStep extends Step {
  kind: "agent" | "command";
  /** The id of the step it follows. */
  after: string;
  /** The shell command of a "command" step. */
  command?: string;
  /** For an "agent" step, the files it may change. */
  changes: string[];
}

/** Left out when the user turns it off, and in runs where a test cannot come first. */
const firstTestsStep: Step = { id: "first-tests", label: "Write tests", kind: "built-in" };

export const builtInSteps: readonly Step[] = [
  { id: "plan", label: "Plan", kind: "built-in" },
  { id: "build", label: "Build", kind: "built-in" },
  { id: "test", label: "Test", kind: "built-in" },
  { id: "review", label: "Review", kind: "built-in" },
  { id: "merge", label: "Merge", kind: "built-in" },
];

/** Left out when the user turns it off. */
const docsStep: Step = { id: "docs-writer", label: "Docs", kind: "built-in" };

/** Puts the user's steps between the built-in ones. Steps after the same one keep their order. */
export function orderSteps(own: OwnStep[], { docs, testFirst }: { docs: boolean; testFirst: boolean }): (Step | OwnStep)[] {
  const follow = (id: string): OwnStep[] => own.filter(({ after }) => after === id).flatMap((step) => [step, ...follow(step.id)]);
  const [plan, build, test, ...rest] = builtInSteps;
  const builtIn = [plan!, ...(testFirst ? [firstTestsStep] : []), build!, test!, ...(docs ? [docsStep] : []), ...rest];
  const steps = builtIn.flatMap((step) => [step, ...follow(step.id)]);
  const position = (id: string) => steps.findIndex((step) => step.id === id);
  for (const { id, label, after, changes } of own) {
    if (position(id) === -1) {
      const known = steps.filter((step) => step.id !== "merge").map((step) => step.id);
      throw new UserError(`${label} runs after "${after}", which is not a step of a run. It can run after: ${known.join(", ")}.`);
    }
    if (position(id) > position("merge")) throw new UserError(`${label} cannot run after the merge, because a run ends there.`);
    if (changes.length > 0 && position(id) > position("review")) {
      throw new UserError(`${label} changes files, so it has to run before the review. Otherwise nobody would check its changes.`);
    }
  }
  return steps;
}

/** The step that a stage belongs to. */
export function stepOf(stage: Stage): string {
  if (stage.startsWith("own:")) return stage.slice("own:".length);
  // The check of the untouched project comes before anything is written, so it does not belong to the build.
  return ["prepare", "spec", "approve", "baseline", "solve"].includes(stage) ? "plan" : stage;
}

/** The step that a run is at. While a problem is looked into, that is the step that has it. */
export const currentStep = ({ stage, problem }: Pick<Run, "stage" | "problem">): string => stepOf(stage === "solve" && problem ? problem.stage : stage);

/** Runs from before agentx had steps of the user's own do not list any. */
export const stepsOfRun = (run: Run): readonly Step[] => run.steps ?? builtInSteps;

export interface NamedGate extends Gate {
  id: string;
  label: string;
  kind: Step["kind"];
}

/** The gates of a run, in the order in which it reaches them. */
export function gatesOf(run: Run): NamedGate[] {
  return stepsOfRun(run).flatMap(({ id, label, kind }) => {
    const gate = (gateId: string, name: string) => ({ id: gateId, label: name, kind, ...(run.gates[gateId] ?? waiting) });
    if (kind !== "built-in") return [gate(id, label)];
    if (id === "test") return [gate("tests", "Tests"), ...(hasTester(run) ? [gate("acceptance", "Acceptance")] : run.isTestFirst ? [gate("first-tests", "New tests")] : []), ...(hasCoverageTarget(run) ? [gate("coverage-target", "Coverage")] : [])];
    if (id === "merge") return run.gates[hostGate] ? [gate(hostGate, run.pullRequest?.forge ?? "GitHub")] : [];
    if (id === "docs-writer" || id === "first-tests") return [gate(id, label)];
    if (id !== "review") return [];
    // A run that ended before agentx had all of these only shows the ones it had.
    const result = isFinished(run) && !run.gates.result ? [] : [gate("result", "Result")];
    return [...result, ...reviewsFor(run).filter((review) => !isFinished(run) || review === "review" || run.gates[review]).map((review) => gate(review, reviews[review].label))];
  });
}

/** What the reviewers found, in the order of their gates. */
export const reviewReports = (run: Run): ReviewReport[] => (run.reviews ? Object.values(run.reviews) : run.review ? [run.review] : []);

const waiting: Gate = { status: "waiting", evidence: "" };
