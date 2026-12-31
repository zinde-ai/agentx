import { describe, expect, it } from "vitest";
import { estimatesFor } from "../src/size.js";
import { gatesOf } from "../src/steps.js";
import type { Run, RunSize, Stage } from "../src/types.js";
import { bad, buildReport, FakeForge, git, good, pipelineFor, sampleRepo, ScriptedHost, ScriptedProvider, spec, write } from "./helpers.js";

const small = { ...spec, size: "small" as const, sizeReason: "it is one function" };
const met = { summary: "Fine", findings: [], criteria: [{ id: "C1", met: true, evidence: "math.js:2 multiplies" }] };
const smallProvider = (script: ConstructorParameters<typeof ScriptedProvider>[0] = {}) =>
  new ScriptedProvider({ spec: [() => ({ spec: small })], reviewer: [() => met], ...script });

const withReadme = () => {
  const sample = sampleRepo();
  write(sample.repo, { "README.md": "It can add.\n" });
  git(sample.repo, "add", "--all");
  git(sample.repo, "commit", "--quiet", "--message", "Document it");
  git(sample.repo, "push", "--quiet", "origin", "main");
  return sample;
};

describe("a small run", () => {
  it("skips the tester and the docs step, and has the reviewer check the plan", async () => {
    const sample = withReadme();
    const provider = smallProvider();
    const forge = new FakeForge(sample.origin);
    const { pipeline, run } = await pipelineFor(sample, { provider, forge });
    await pipeline.start();
    expect(run.error).toBeUndefined();
    expect(run.stage).toBe("merged");
    expect(provider.calls.map(({ agent }) => agent)).toEqual(["spec", "builder", "reviewer"]);
    expect(run.steps!.map(({ label }) => label)).toEqual(["Plan", "Build", "Test", "Review", "Merge"]);
    expect(gatesOf(run).map(({ label, status, evidence }) => [label, status, evidence])).toEqual([
      ["Tests", "passed", "1 test passed"],
      ["Result", "passed", "Nothing to show: it is a function for other code"],
      ["Review", "passed", "No problems found, 1 of 1 criteria met"],
    ]);
    expect(forge.body).toContain("- [x] multiply(3, 4) returns 12 (math.js:2 multiplies)");
    // Without a docs writer the builder has to keep the documentation true.
    expect(provider.prompt("builder", 0)).toContain("Also update the documentation");
    expect(provider.prompt("builder", 0)).toContain("no tester works after you");
    expect(provider.prompt("reviewer", 0)).toContain("The project's own tests passed.");
  });

  it("goes back to the builder while the tests fail, or while a criterion is not met", async () => {
    const provider = smallProvider({
      builder: ["export const add = () => 0;\n", bad, good].map((text) => ({ cwd }) => (write(cwd, { "math.js": text }), buildReport)),
      reviewer: [() => ({ ...met, criteria: [{ id: "C1", met: false, evidence: "It adds" }] }), () => met],
    });
    const { pipeline, run } = await pipelineFor(sampleRepo(), { provider });
    await pipeline.start();
    expect(run.stage).toBe("merged");
    expect(provider.count("builder")).toBe(3);
    expect(provider.count("reviewer")).toBe(2);
    expect(provider.prompt("builder", 2)).toContain("C1 is not met: It adds");
  });

  it("has the reviewer complete a report that left a criterion out, without paying for a build", async () => {
    const provider = smallProvider({ reviewer: [() => ({ ...met, criteria: [] }), () => met] });
    const { pipeline, run } = await pipelineFor(sampleRepo(), { provider });
    await pipeline.start();
    expect(run.stage).toBe("merged");
    expect(provider.calls.map(({ agent }) => agent).slice(0, 4)).toEqual(["spec", "builder", "reviewer", "reviewer"]);
    expect(provider.prompt("reviewer", 1)).toContain("The report was not complete");
  });

  it("says so when there are no tests to run", async () => {
    const provider = smallProvider({ spec: [() => ({ spec: { ...small, testCommand: null } })] });
    const host = new ScriptedHost();
    const { pipeline, run } = await pipelineFor(sampleRepo({ "math.js": "export const add = (a, b) => a + b;\n" }), { provider, host });
    await pipeline.start();
    expect(run.error).toBeUndefined();
    expect(run.stage).toBe("merged");
    expect(run.gates.tests!.evidence).toBe("This project has no tests to run");
    expect(host.decisions[0]!.plan!.sizes.small.does).toContain("has no tests to run");
    expect(provider.prompt("reviewer", 0)).toContain("The project has no tests, so none were run.");
  });

  it("still takes every step that the user added", async () => {
    const provider = smallProvider({ Security: [() => ({ passed: true, summary: "Nothing leaks", problems: [], notes: "" })] });
    const agentFiles = { security: "---\nafter: docs-writer\n---\nLook for leaks." };
    const { pipeline, run } = await pipelineFor(sampleRepo(), { provider, agentFiles });
    await pipeline.start();
    expect(run.stage).toBe("merged");
    expect(provider.calls.map(({ agent }) => agent)).toEqual(["spec", "builder", "Security", "reviewer"]);
    expect(provider.calls[2]!.task.instructions).toContain("Its steps are: Plan, Build, Test, Security (you), Review, Merge.");
  });
});

describe("the size of a run", () => {
  it("can be changed with the approval, without costing a lesson", async () => {
    const provider = smallProvider({ reviewer: [() => ({ summary: "Fine", findings: [] })] });
    const host = new ScriptedHost({ "Build this?": { id: "approve", text: "", size: "medium" } });
    const { pipeline, run, store } = await pipelineFor(withReadme(), { provider, host });
    await pipeline.start();
    expect(run.stage).toBe("merged");
    expect(provider.calls.map(({ agent }) => agent)).toEqual(["spec", "builder", "tester", "docs-writer", "reviewer"]);
    expect((await store.load(run.id)).spec).toMatchObject({ size: "medium", sizeReason: "you chose it" });
    expect(run.estimate).toEqual({ tokens: 350_110, runs: 0 });
  });

  it("stays as chosen while the user edits the plan, and is told to the spec agent", async () => {
    const provider = smallProvider();
    const host = new ScriptedHost({
      "Build this?": [
        { id: "edit", text: "", size: "large", spec: { ...small, title: "Multiply" } },
        (decision) => {
          expect(decision.plan!.spec).toMatchObject({ title: "Multiply", size: "large" });
          return { id: "change", text: "Only whole numbers", size: "large" };
        },
        "approve",
      ],
    });
    const { pipeline, run } = await pipelineFor(sampleRepo(), { provider, host });
    await pipeline.start();
    expect(run.stage).toBe("merged");
    expect(provider.prompt("spec", 1)).toContain("Your current draft, as a large run");
  });

  it("is medium for a run from before there were sizes", async () => {
    const sample = sampleRepo();
    const { size: _, sizeReason: __, risks: ___, ...old } = spec;
    const first = await pipelineFor(sample, { host: new ScriptedHost({ "Build this?": () => { throw new Error("stop"); } }) });
    await first.pipeline.start();
    first.run.spec = old as typeof spec;
    const provider = new ScriptedProvider();
    const { pipeline, run } = await pipelineFor(sample, { run: first.run, provider });
    await pipeline.start();
    expect(run.stage).toBe("merged");
    expect(run.spec!.size).toBe("medium");
    expect(provider.count("tester")).toBe(1);
  });
});

describe("the estimate", () => {
  const runOf = (id: string, tokens: number, size?: RunSize, stage: Stage = "merged") => {
    const usage = { inputTokens: 0, cacheReadTokens: 5_000_000, cacheWriteTokens: 0, costUsd: 0 };
    return {
      id,
      stage,
      spec: { ...spec, size },
      usage: { a: { agent: "spec", outputTokens: 1000, ...usage }, b: { agent: "builder", outputTokens: tokens, ...usage } },
    } as unknown as Run;
  };
  const now = runOf("now", 0, "small", "approve");

  it("is a guess until a run of that size has finished", () => {
    const { small, medium, large } = estimatesFor(now, [now, runOf("a", 7, "small", "cancelled")]);
    expect([small.runs, medium.runs, large.runs]).toEqual([0, 0, 0]);
    expect(small.tokens).toBeLessThan(medium.tokens);
    expect(medium.tokens).toBeLessThan(large.tokens);
  });

  it("goes by the middle one of the earlier runs, on top of what the plan has used", () => {
    const earlier = [runOf("a", 20_000, "small"), runOf("b", 900_000, "small", "left-open"), runOf("c", 30_000, "small"), runOf("d", 200_000)];
    const { small, medium } = estimatesFor(now, earlier);
    expect(small).toEqual({ tokens: 31_000, runs: 3 });
    // A run without a size went through the steps of a medium one.
    expect(medium).toEqual({ tokens: 351_000, runs: 0 });
  });

  it("stays the first guess after one or two easy runs, but not after hard ones", () => {
    const guess = estimatesFor(now, []).small;
    const easy = [runOf("a", 48_000, "small"), runOf("b", 30_000, "small")];
    expect(estimatesFor(now, easy.slice(1)).small).toEqual(guess);
    expect(estimatesFor(now, easy).small).toEqual(guess);
    expect(estimatesFor(now, [runOf("c", 400_000, "small")]).small).toEqual({ tokens: 401_000, runs: 1 });
  });
});
