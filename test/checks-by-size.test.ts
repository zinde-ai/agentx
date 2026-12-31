import { describe, expect, it } from "vitest";
import { newRun } from "../src/pipeline.js";
import { gatesOf } from "../src/steps.js";
import { RunStore } from "../src/store.js";
import { buildReport, FakeForge, git, good, pipelineFor, sampleRepo, ScriptedHost, ScriptedProvider, spec, testReport, acceptanceTest, write } from "./helpers.js";

const coverageCommand = "node --test --experimental-test-coverage --test-reporter=lcov --test-reporter-destination=agentx-coverage.lcov";
const large = { ...spec, size: "large" as const };
const risky = () => ({ spec: { ...spec, risks: ["logins"] } });
const tester = (report: object) => [
  ({ cwd }: { cwd: string }) => {
    write(cwd, { "test/multiply.test.js": acceptanceTest });
    return { ...testReport, coverageProblem: "", ...report };
  },
];
const blocking = (problem: string) => ({ summary: "No", findings: [{ severity: "blocking", location: "math.js:2", problem }] });
const fine = { summary: "Fine", findings: [] };

describe("a medium run", () => {
  it("has its security checked, and hears about all problems at once", async () => {
    const provider = new ScriptedProvider({
      spec: [risky],
      reviewer: [() => blocking("Overflows"), () => fine],
      "security-reviewer": [() => blocking("Prints the key"), () => ({ summary: "Fine", findings: [{ severity: "minor", location: "math.js:1", problem: "Old" }] })],
    });
    const sample = sampleRepo();
    const forge = new FakeForge(sample.origin);
    const { pipeline, run } = await pipelineFor(sample, { provider, forge });
    await pipeline.start();
    expect(run.stage).toBe("merged");
    expect(run.attempt).toBe(2);
    expect(provider.prompt("builder", 1)).toContain("The reviewer found:\n- math.js:2: Overflows\n\nThe security reviewer found:\n- math.js:2: Prints the key");
    expect(run.gates["security-reviewer"]!.evidence).toBe("No blocking security problems, 1 small remark");
    expect(forge.body).toContain("- Security review: No blocking");
    expect(forge.body).toContain("- math.js:1: Old");
  });

  it("does not pay for a security check of documents and tests", async () => {
    const provider = new ScriptedProvider({ builder: [({ cwd }) => (write(cwd, { "NOTES.md": "Multiply\n" }), buildReport)], tester: [({ cwd }) => (write(cwd, { "test/x.test.js": 'import { test } from "node:test";\ntest("x", () => {});\n' }), testReport)] });
    const { pipeline, run } = await pipelineFor(sampleRepo(), { provider });
    await pipeline.start();
    expect(run.stage).toBe("merged");
    expect(provider.count("security-reviewer")).toBe(0);
    expect(run.gates["security-reviewer"]!.evidence).toBe("Nothing changed that could affect security");
  });

  it("repeats only the review that was interrupted", async () => {
    const sample = sampleRepo();
    const abort = new AbortController();
    const interrupted = new ScriptedProvider({
      spec: [risky],
      "security-reviewer": [
        () => {
          abort.abort(new Error("Paused by the user"));
          throw abort.signal.reason;
        },
      ],
    });
    const first = await pipelineFor(sample, { provider: interrupted, signal: abort.signal });
    await first.pipeline.start();
    const provider = new ScriptedProvider();
    const second = await pipelineFor(sample, { run: await first.store.load(first.run.id), provider });
    await second.pipeline.start();
    expect(second.run.stage).toBe("merged");
    expect(provider.calls.map(({ agent }) => agent)).toEqual(["security-reviewer"]);
  });

  it("does not show checks that did not exist when an old run ended", async () => {
    const run = { ...newRun({ id: "x", idea: "x", repoRoot: "/", baseBranch: "main", home: "/" }), stage: "merged" as const, gates: { review: { status: "passed" as const, evidence: "" } } };
    expect(gatesOf(run).map(({ id }) => id)).toEqual(["tests", "acceptance", "review"]);
  });
});

describe("a large run", () => {
  it("has two reviewers and measures what the tests run", async () => {
    const provider = new ScriptedProvider({ spec: [() => ({ spec: large })], tester: tester({ coverageCommand }) });
    const sample = sampleRepo();
    const { pipeline, run } = await pipelineFor(sample, { provider });
    await pipeline.start();
    expect(run.error).toBeUndefined();
    expect(run.stage).toBe("merged");
    expect(provider.calls.map(({ agent }) => agent)).toEqual(["spec", "builder", "tester", "reviewer", "reviewer", "security-reviewer"]);
    expect(provider.prompt("reviewer", 0)).not.toContain("two reviewers");
    expect(provider.prompt("reviewer", 1)).toContain("two reviewers");
    expect(gatesOf(run).map(({ label, evidence }) => `${label}: ${evidence}`)).toEqual([
      "Tests: 2 tests passed",
      "Acceptance: 1 of 1 criteria met",
      "Coverage: Tests run 100% of the new lines, and 80% are needed",
      "Docs: This project has no documentation",
      "Result: Nothing to show: it is a function for other code",
      "Review: No problems found",
      "Second review: Second reviewer: no problems found",
      "Security review: No security problems found",
    ]);
    expect(git(sample.origin, "ls-tree", "-r", "--name-only", "main")).not.toContain("lcov");
  });

  it("goes back to the tester with the lines that no test runs", async () => {
    const untested = `${good}export function divide(a, b) {\n  const result = a / b;\n  return result;\n}\n`;
    const divides = 'import { test } from "node:test";\nimport assert from "node:assert";\nimport { divide } from "../math.js";\ntest("divides", () => assert.equal(divide(4, 2), 2));\n';
    const provider = new ScriptedProvider({
      spec: [() => ({ spec: large })],
      tester: [...tester({ coverageCommand: null }), ({ cwd }) => (write(cwd, { "test/divide.test.js": divides }), { ...testReport, coverageCommand: null, coverageProblem: "" })],
      builder: [({ cwd }) => (write(cwd, { "math.js": untested }), buildReport)],
    });
    // The user's own command wins over what the tester says.
    const config = { sandbox: { enabled: false }, coverageCommand, coverageTarget: 90 };
    const { pipeline, run } = await pipelineFor(sampleRepo(), { provider, config });
    await pipeline.start();
    expect(run.error).toBeUndefined();
    expect(run.stage).toBe("merged");
    expect(provider.count("builder")).toBe(1);
    expect(provider.prompt("tester", 1)).toMatch(/Tests run \d\d% of the new lines, and 90% are needed.*\n- math\.js: lines /);
    expect(provider.count("reviewer")).toBe(2);
    expect(run.gates["coverage-target"]!.evidence).toContain("Tests run 100%");
  });

  it.each([
    ["the tester cannot measure it", { coverageCommand: null, coverageProblem: "pytest-cov is not installed" }, "Coverage was not measured: pytest-cov is not installed"],
    ["the command writes nothing", { coverageCommand: "true" }, 'Coverage was not measured: "true" wrote no report'],
  ])("says so before the merge when %s", async (_name, report, evidence) => {
    const provider = new ScriptedProvider({ spec: [() => ({ spec: large })], tester: tester(report) });
    const host = new ScriptedHost();
    const { pipeline, run } = await pipelineFor(sampleRepo(), { provider, host });
    await pipeline.start();
    expect(run.stage).toBe("merged");
    expect(host.decisions.at(-1)!.sections!.at(-1)!.items!.join("\n")).toContain(evidence);
  });
});

describe("a run that needs more tokens than expected", () => {
  const title = "This run needs more tokens than expected";

  /** Each agent uses 110 tokens. An earlier run makes agentx expect 210, so it asks after 315. */
  async function start(answer: string, config = {}) {
    const sample = sampleRepo();
    const usage = { agent: "builder", inputTokens: 100, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0 };
    // Enough of them for the estimate to go by.
    for (const id of ["a", "b", "c"]) {
      const earlier = newRun({ id, idea: "x", repoRoot: sample.repo, baseBranch: "main", home: sample.home });
      await new RunStore(sample.home).save({ ...earlier, stage: "merged", spec, usage: { a: usage } });
    }
    const provider = new ScriptedProvider({ reviewer: [() => blocking("Overflows"), () => fine] });
    const host = new ScriptedHost({ [title]: answer });
    const { pipeline, run } = await pipelineFor(sample, { provider, host, config: { sandbox: { enabled: false }, memory: false, ...config } });
    await pipeline.start();
    expect(run.error).toBeUndefined();
    return { run, provider, asked: host.decisions.filter((decision) => decision.title.startsWith(title)) };
  }

  it("asks at the next step, and again after more of them", async () => {
    const { run, asked } = await start("continue");
    expect(run.stage).toBe("merged");
    expect(asked.length).toBeGreaterThan(1);
    expect(asked[0]!.sections![0]!.items).toEqual(["It has used about 330 tokens. You approved it at about 210 tokens.", "The next step is Docs."]);
    expect(asked[0]!.options[0]!.label).toBe("Go on, and ask again after about 110 tokens more");
    expect(asked.at(-1)!.sections![0]!.items!.slice(1)).toEqual(["The next step is Build.", "The work has gone back to the builder 1 time."]);
  });

  it("does not ask again when the user says so, or when the margin is wide", async () => {
    const always = await start("always");
    expect(always.run.stage).toBe("merged");
    expect(always.asked).toHaveLength(1);
    expect((await start("cancel", { tokenMargin: 1000 })).asked).toHaveLength(0);
  });

  it("can be cancelled there", async () => {
    const { run, provider } = await start("cancel");
    expect(run.stage).toBe("cancelled");
    expect(provider.count("reviewer")).toBe(0);
  });
});
