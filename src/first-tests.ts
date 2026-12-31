import { countPassedTests, looksOutside } from "./gates.js";
import { hasTester } from "./size.js";
import type { FirstTest, FirstTests, FirstTestsReport, Run, RunTask, Spec } from "./types.js";

// The tests that show a change. agentx runs them itself, both times: without the change, where they have to fail, and with it, where
// they have to pass. A tester writes them before the build. In a small run the builder writes them with the code, which saves a turn.

/** A test runner says that a test failed. */
const failedTest = /\b[1-9]\d* (failed|failing|failures?)\b|^(#|ℹ) fail [1-9]|^\s*--- FAIL|^\s*FAIL(ED)?\b|\b(failures|errors)=[1-9]/m;

const noTests = /No test files found|no tests ran|No tests found|no tests to run|\[no test files\]|no test target named|^\s*0 passing/im;

/** What compilers and interpreters say about a file that they cannot read. A missing name is something else: that is a normal first failure. */
const typingMistake =
  /^(E\s+)?(IndentationError|TabError|SyntaxError: (?!The requested module))|^error: (expected (one of|`|identifier|expression|pattern|type)|unexpected closing delimiter|mismatched closing delimiter|this file contains an unclosed delimiter)|syntax error: |PARSE_ERROR|Transform failed with/;

/** Whether the test file itself cannot be read. Its name has to be near, because a program can also complain about its own input. */
function hasTypingMistake(output: string, file: string): boolean {
  const name = file.split("/").at(-1)!;
  const lines = output.replace(/\u001b\[[0-9;]*m/g, "").split("\n");
  return lines.some((line, index) => {
    if (!typingMistake.test(line)) return false;
    const before = lines.slice(Math.max(0, index - 5), index + 1);
    // JavaScript and Python point at the place first. Without that, it is an error from inside a test that did run.
    if (/SyntaxError/.test(line)) return before.some((one) => one.includes(name)) && before.some((one) => /^\s*(E\s+)?[\^~]+\s*$/.test(one));
    return [...before, ...lines.slice(index + 1, index + 4)].some((one) => one.includes(name));
  });
}

/** Whether a command of the project already failed on the code from before the change. Without any test there, it says nothing. */
export const failedBefore = (exitCode: number, output: string) => exitCode !== 0 && (failedTest.test(output) || !noTests.test(output));

export type FirstResult = "fails" | "passes" | "no tests" | "mistake" | "outside";

/** What a run of one new test file says. */
export function readFirst(file: string, exitCode: number, output: string): FirstResult {
  if (noTests.test(output) || (exitCode === 0 && countPassedTests(output) === 0)) return "no tests";
  if (exitCode === 0) return "passes";
  if (hasTypingMistake(output, file)) return "mistake";
  if (exitCode === 126 || exitCode === 127 || (looksOutside(exitCode, output) && !failedTest.test(output))) return "outside";
  return "fails";
}

/** What a test does on the code from before, when it is known to pass on the new code. Whatever stops it there is about the change. */
export const readBefore = (exitCode: number, output: string): FirstResult => (exitCode !== 0 ? "fails" : countPassedTests(output) === 0 ? "no tests" : "passes");

/** Whether the result is what it has to be while nothing is built. */
export const isExpected = (result: FirstResult, { holdsNow }: Pick<FirstTest, "holdsNow">) => result === (holdsNow ? "passes" : "fails");

/** What to tell the agent that wrote a test whose first result is not right. */
export function whyNotRight(result: FirstResult, { file, command, holdsNow }: FirstTest): string {
  const start = `${file}, run with \`${command}\`:`;
  if (result === "passes") return `${start} it passes without the change too, so it does not show it. Make it check what is new. If what it checks is already true and has to stay so, say why in \`holdsNow\`.`;
  if (result === "no tests") return `${start} the command ran no tests. Correct the command, or the place of the file.`;
  if (result === "mistake") return `${start} the test itself has a mistake, so it could never pass.`;
  if (result === "outside") return `${start} the command could not do its work.`;
  return holdsNow ? `${start} it fails, but you said that it already holds. If it shows something new, leave \`holdsNow\` empty.` : "";
}

/** The criteria that a test shows, with what it did before the change. */
export function shownCriteria({ spec, firstTests }: Pick<Run, "spec" | "firstTests">) {
  return spec!.criteria.map(({ id }) => {
    const mine = (firstTests?.tests ?? []).filter(({ criteria }) => criteria.includes(id));
    // One that passed without a reason does not show anything.
    const isShown = mine.length > 0 && mine.every(({ before, holdsNow }) => before === (holdsNow ? "passed" : "failed"));
    return { id, tests: mine, isShown, isNew: mine.some(({ before }) => before === "failed") };
  });
}

/** One line about how the new tests went before the build, and after it. */
export function firstEvidence(run: Pick<Run, "spec" | "firstTests">): string {
  const isFirst = hasTester(run);
  const all = shownCriteria(run);
  const [fail, hold] = [all.filter(({ isShown, isNew }) => isShown && isNew).length, all.filter(({ isShown, isNew }) => isShown && !isNew).length];
  const of = (count: number) => (count === all.length ? (count === 1 ? "" : count === 2 ? ", for both criteria" : `, for all ${count} criteria`) : `, for ${count} of ${all.length} criteria`);
  const { isPassed, isOutdated } = run.firstTests ?? {};
  const kept = hold > 0 ? `What must stay as it is ${isPassed ? "still passes" : isOutdated ? "already passed" : "already passes"}${of(hold)}` : "";
  if (fail === 0) return kept || (isFirst ? "No test could be written first" : "No test shows the change");
  const one = run.firstTests!.tests.filter(({ before }) => before === "failed").length === 1;
  const [test, fails, passes] = one ? ["test", "fails", "passes"] : ["tests", "fail", "pass"];
  if (!isFirst) return [`The new ${test} ${fails} without the change${isPassed ? ` and ${passes} with it` : ""}${of(fail)}`, kept].filter(Boolean).join(". ");
  // Once they are changed, what they did before is all that is known. The tester's own report says how they are now.
  const now = isOutdated ? "" : ` and ${passes} now`;
  return [isPassed || isOutdated ? `The new ${test} failed before the build${now}${of(fail)}` : `The new ${test} ${fails} as expected${of(fail)}`, kept].filter(Boolean).join(". ");
}

/** One line about what the tests of criteria did before the change, once all of them pass. */
export function shownEvidence(all: { isNew: boolean }[]): string {
  const fresh = all.filter(({ isNew }) => isNew).length;
  if (fresh === all.length) return "Their tests failed before the change and pass now";
  if (fresh === 0) return "Their tests passed before the change and still do";
  return `The tests for ${fresh} of them failed before the change and pass now. The others passed before and still do`;
}

/** What showed a criterion, once its tests pass. */
export function shownBy(tests: FirstTest[]): string {
  const [failed, held] = [tests.filter(({ before }) => before === "failed"), tests.filter(({ before }) => before !== "failed")];
  const names = (some: FirstTest[]) => some.map(({ file }) => file).join(", ");
  return [
    ...(failed.length > 0 ? [`${names(failed)} failed before the change and passes now`] : []),
    ...(held.length > 0 ? [`${names(held)} passed before the change and still does`] : []),
  ].join(". ");
}

/** The tests that were wrong and were corrected during the run, each with the reason. */
export const correctionsOf = ({ builds, combined = [] }: Pick<Run, "builds" | "combined">): string[] =>
  [...builds, ...combined].flatMap(({ correctedTests, wrongTest = "" }) => (correctedTests ? [`${correctedTests.join(", ")}: ${wrongTest.replace(/\s*\n\s*/g, " ")}`] : []));

/** The new tests that still have something to test. The user can take tasks out of the plan, and their criteria with them. */
export const currentTests = ({ spec, firstTests }: Pick<Run, "spec" | "firstTests">): FirstTest[] =>
  (firstTests?.tests ?? []).filter(({ criteria }) => spec!.criteria.some(({ id }) => criteria.includes(id)));

/** The ones that are not in the run's branch yet. */
export const openTests = (run: Pick<Run, "spec" | "firstTests">): FirstTest[] => currentTests(run).filter(({ isThere }) => !isThere);

/**
 * The tests that a builder gets along with its work. A test comes with the last of the tasks that it needs, so that no builder
 * has a test in its way that somebody else has to make pass. In some languages, such a test would keep all others from running.
 */
export function testsFor(run: Pick<Run, "spec" | "firstTests" | "tasks">, task?: RunTask): FirstTest[] {
  const open = openTests(run);
  if (!task || (run.tasks?.length ?? 0) < 2) return open;
  const isAbout = (one: RunTask, test: FirstTest) => one.criteria.some((id) => test.criteria.includes(id));
  return open.filter((test) => isAbout(task, test) && run.tasks!.every((other) => other.id === task.id || other.state === "done" || !isAbout(other, test)));
}

/** Every file that belongs to these tests, their helpers included. */
export const filesOf = (first: FirstTests | undefined, tests: FirstTest[]) => (tests.length > 0 ? [...new Set([...tests.map(({ file }) => file), ...first!.helpers])] : []);

/** Takes in what the agent wrote. Returns the tests, and what is missing. The files are the ones that can hold its tests. */
export function takeTests(spec: Spec, said: Pick<FirstTestsReport, "tests" | "untested">, written: string[]): { tests: FirstTest[]; missing: string[] } {
  const known = new Set(spec.criteria.map(({ id }) => id));
  const all = said.tests.map((test) => ({ ...test, file: test.file.replace(/^\.\//, ""), criteria: test.criteria.filter((id) => known.has(id)) }));
  const tests = all.filter(({ file, criteria, command }, index) => written.includes(file) && criteria.length > 0 && command && all.findIndex((other) => other.file === file) === index);
  const covered = new Set([...all.flatMap(({ criteria }) => criteria), ...said.untested.map(({ id }) => id)]);
  return {
    tests,
    missing: [
      ...all.filter(({ file }) => !written.includes(file)).map(({ file }) => `${file} is not a test file that you wrote, so agentx cannot use it. Put the test in a file where this repository keeps its tests.`),
      ...[...known].filter((id) => !covered.has(id)).map((id) => `You did not say anything about ${id}. Write a test for it, or say in \`untested\` why there can be none.`),
    ],
  };
}
