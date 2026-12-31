import type { OwnStep, Step } from "./steps.js";
import { addUsage, countTokens, noUsage, runSizes, type Estimate, type Run, type RunSize } from "./types.js";

export const sizeLabels: Record<RunSize, string> = { small: "Small", medium: "Medium", large: "Large" };

/** Runs from before agentx had sizes went through every step, as a medium one does. */
export const sizeOf = ({ spec }: Pick<Run, "spec">): RunSize => spec?.size ?? "medium";

/**
 * Whether the plan only changes documentation or comments, whatever its size. Such a run takes the short way: no tests, no tester,
 * no docs writer, no security review. The reviewer, the result, the memory, and the merge stay, so it is recorded like any other run.
 */
export const isDocsOnly = (run: Pick<Run, "docsOnly">) => run.docsOnly !== undefined;

/** Whether a tester writes acceptance tests. In a small run, the reviewer checks the criteria instead. */
export const hasTester = (run: Pick<Run, "spec" | "docsOnly">) => sizeOf(run) !== "small" && !isDocsOnly(run);

/** Whether the tests have to run a certain part of the new lines. */
export const hasCoverageTarget = (run: Pick<Run, "spec" | "docsOnly">) => sizeOf(run) === "large" && !isDocsOnly(run);

/** Who looks at the finished change. The ids are also those of the gates. */
export const reviews = {
  review: { label: "Review", agent: "reviewer", who: "reviewer" },
  "second-review": { label: "Second review", agent: "reviewer", who: "second reviewer" },
  "security-reviewer": { label: "Security review", agent: "security-reviewer", who: "security reviewer" },
} as const;
export type ReviewId = keyof typeof reviews;

const reviewsBySize: Record<RunSize, ReviewId[]> = {
  small: ["review"],
  medium: ["review", "security-reviewer"],
  large: ["review", "second-review", "security-reviewer"],
};
export const reviewsFor = (run: Pick<Run, "spec" | "docsOnly">): ReviewId[] => (isDocsOnly(run) ? ["review"] : reviewsBySize[sizeOf(run)]);

/**
 * The steps that a run of this size takes. In a small one, the builder writes the tests together with the code.
 * A run that only changes documentation or comments also skips the tests. The user's own steps are always among them.
 */
export const stepsFor = <T extends Step | OwnStep>(size: RunSize, steps: readonly T[], isDocs = false): T[] =>
  steps.filter(({ id }) => (size !== "small" && !isDocs) || (id !== "docs-writer" && id !== "first-tests" && !(isDocs && id === "test")));

/**
 * Tokens that a run uses after its plan, counted as countTokens does. These are guesses
 * for as long as the project has too few finished runs of the same size.
 */
const firstGuess: Record<RunSize, number> = { small: 100_000, medium: 350_000, large: 1_000_000 };

/** Older runs say less about how the project and the models are now. */
const mostRuns = 10;

/** One run says little about the next. Fewer than this only count when they needed more than the first guess. */
const enoughRuns = 3;

/** What a run has used so far. */
export const tokensUsed = (run: Run) => countTokens(Object.values(run.usage).reduce(addUsage, noUsage));

/** What a run used apart from writing the plan. */
const tokensAfterPlan = (run: Run) =>
  countTokens(Object.values(run.usage).filter(({ agent }) => agent !== "spec").reduce(addUsage, noUsage));

/** What a run will have used by its end, for each size it could have. Earlier runs are given newest first. */
export function estimatesFor(run: Run, earlier: Run[]): Record<RunSize, Estimate> {
  const used = tokensUsed(run);
  // A short run says nothing about what a run of its size costs.
  const finished = earlier.filter((other) => other.id !== run.id && (other.stage === "merged" || other.stage === "left-open") && !isDocsOnly(other));
  const estimate = (size: RunSize): Estimate => {
    const same = finished.filter((other) => sizeOf(other) === size).slice(0, mostRuns);
    const usual = same.length > 0 ? median(same.map(tokensAfterPlan)) : 0;
    const isGuess = same.length < enoughRuns && usual <= firstGuess[size];
    return isGuess ? { tokens: used + firstGuess[size], runs: 0 } : { tokens: used + usual, runs: same.length };
  };
  return Object.fromEntries(runSizes.map((size) => [size, estimate(size)])) as Record<RunSize, Estimate>;
}

/** One unusual run hardly moves it. */
export function median(values: number[]): number {
  const sorted = values.toSorted((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2 === 1 ? sorted[middle]! : Math.round((sorted[middle - 1]! + sorted[middle]!) / 2);
}

/** What a run that only changes documentation or comments does, in one line for the user. */
export const docsOnlyText = (hasDocs: boolean) => `Only documentation or comments change, so there are no tests${hasDocs ? " and no docs step" : ""}. Builds and reviews, and records the run as usual.`;

/** What a run of each size does, in one line for the user. */
export function describeSizes({ hasDocs, hasTests, isTestFirst, coverageTarget }: { hasDocs: boolean; hasTests: boolean; isTestFirst: boolean; coverageTarget: number }): Record<RunSize, string> {
  const docs = hasDocs ? ", updates the docs" : "";
  return {
    small: isTestFirst
      ? `One builder writes the change and its test, and agentx checks that the test fails without the change. One review${hasDocs ? ", no docs step" : ""}.`
      : `Builds, ${hasTests ? "runs your tests" : "has no tests to run"}, and reviews. No new acceptance tests${hasDocs ? ", no docs step" : ""}.`,
    medium: `${isTestFirst ? "A tester writes tests, then builders build until they pass" : "Builds, writes and runs acceptance tests"}${docs}, and reviews. Checks security if the change is risky.`,
    large: `Like medium, always with a security check, a second reviewer, and tests for at least ${coverageTarget}% of the new lines.`,
  };
}

export function compact(value: number): string {
  if (value < 1000) return String(value);
  if (value < 1_000_000) return `${Math.round(value / 1000)}k`;
  return `${(value / 1_000_000).toFixed(1)}M`;
}

/** An estimate in words. More digits would look more certain than it is. */
export const roughly = (tokens: number) => `about ${compact(Number(tokens.toPrecision(2)))} tokens`;
