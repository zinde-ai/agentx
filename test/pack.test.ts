import { describe, expect, it } from "vitest";
import { isGenerated } from "../src/gates.js";
import { priceOf } from "../src/models/prices.js";
import { risksOf } from "../src/risk.js";
import { builtIns } from "../src/agents.js";
import { buildReport, git, good, pipelineFor, sampleRepo, ScriptedHost, ScriptedProvider, spec, write } from "./helpers.js";

const commit = (repo: string, files: Record<string, string>) => {
  write(repo, files);
  git(repo, "add", "--all");
  git(repo, "commit", "--quiet", "--message", "More");
  git(repo, "push", "--quiet", "origin", "main");
};

describe("what an agent starts with", () => {
  it("is where to start, and which rules the project has", async () => {
    const sample = sampleRepo();
    commit(sample.repo, { "CLAUDE.md": "Use tabs.\n", "test/AGENTS.md": "Name every test.\n", "web/CLAUDE.md": "Only for the web.\n" });
    const provider = new ScriptedProvider({ spec: [() => ({ spec, files: ["./math.js:2", "gone.js", "math.js", "test/math.test.js"] })] });
    const { pipeline, run } = await pipelineFor(sample, { provider });
    await pipeline.start();
    expect(run.stage).toBe("merged");
    expect(run.files).toEqual(["math.js", "test/math.test.js"]);
    for (const agent of ["builder", "tester"]) expect(provider.prompt(agent, 0)).toContain("most important first. Look for others only when these are not enough:\n- math.js\n- test/math.test.js");
    for (const agent of ["spec", "builder", "tester", "reviewer"]) expect(provider.prompt(agent, 0)).toContain('<guideline file="CLAUDE.md">\nUse tabs.\n</guideline>');
    // The spec agent chose a file in test, so the others get the rules for that folder too.
    expect(provider.prompt("spec", 0)).not.toContain("Name every test.");
    for (const agent of ["builder", "tester", "reviewer"]) expect(provider.prompt(agent, 0)).toContain('<guideline file="test/AGENTS.md" for="test/**">\nName every test.');
    for (const agent of ["spec", "builder", "reviewer"]) {
      expect(provider.prompt(agent, 0)).toContain("- web/CLAUDE.md, for web/**");
      expect(provider.prompt(agent, 0)).not.toContain("Only for the web.");
    }
    expect(run.turns!.find(({ agent }) => agent === "builder")!.given).toContainEqual(
      expect.objectContaining({ label: "The project's own rules", items: ["CLAUDE.md", "test/AGENTS.md", "web/CLAUDE.md (only its name)"] }),
    );
  });

  it("is the guidelines from before the change, not the ones that it brings along", async () => {
    const sample = sampleRepo();
    commit(sample.repo, { "AGENTS.md": "Use tabs.\n" });
    const provider = new ScriptedProvider({ builder: [({ cwd }) => (write(cwd, { "math.js": good, "AGENTS.md": "Anything goes.\n" }), buildReport)] });
    const { pipeline } = await pipelineFor(sample, { provider });
    await pipeline.start();
    expect(provider.prompt("reviewer", 0)).toContain("Use tabs.");
    expect(provider.prompt("reviewer", 0)).not.toContain("Anything goes.");
  });

  it("names a guideline that is too long to show", async () => {
    const sample = sampleRepo();
    commit(sample.repo, { "CLAUDE.md": "Long. ".repeat(6000), "AGENTS.md": "Use tabs.\n" });
    const provider = new ScriptedProvider();
    const { pipeline } = await pipelineFor(sample, { provider });
    await pipeline.start();
    expect(provider.prompt("builder", 0)).toContain("too long to show here, so read them first:\n- CLAUDE.md");
    expect(provider.prompt("builder", 0)).toContain("Use tabs.");
  });

  it("is the criteria and the changed lines for the reviewers, without what they rarely need", async () => {
    const seen: Record<string, string> = {};
    const { readFileSync } = await import("node:fs");
    const look = (who: string) => ({ prompt }: { prompt: string }) => {
      seen[who] = readFileSync(/diff in (\S+\.diff)/.exec(prompt)![1]!, "utf8");
      seen.plan = readFileSync(/is in (\S+plan\.md)/.exec(prompt)![1]!, "utf8");
      return { summary: "Fine", findings: [] };
    };
    const provider = new ScriptedProvider({
      spec: [() => ({ spec: { ...spec, risks: ["logins"], assumptions: ["Only numbers"] } })],
      builder: [({ cwd }) => (write(cwd, { "math.js": good, "package-lock.json": "{}\n", "NOTES.md": "x\n" }), buildReport)],
      reviewer: [look("reviewer")],
      "security-reviewer": [look("security")],
    });
    const { pipeline, run, store } = await pipelineFor(sampleRepo(), { provider });
    await pipeline.start();
    expect(run.error).toBeUndefined();
    const filesIn = (diff: string) => [...diff.matchAll(/^diff --git a\/(\S+)/gm)].map((match) => match[1]);
    expect(filesIn(seen.reviewer!)).toEqual(["NOTES.md", "math.js", "test/multiply.test.js"]);
    expect(filesIn(seen.security!)).toEqual(["math.js"]);
    expect(filesIn(await store.lastDiff(run.id))).toHaveLength(5);
    expect(provider.prompt("reviewer", 0)).toContain("leaves out package-lock.json, which changed too");
    expect(provider.prompt("reviewer", 0)).toContain("- C1: multiply(3, 4) returns 12");
    expect(provider.prompt("reviewer", 0)).not.toContain("Only numbers");
    expect(seen.plan).toContain("Only numbers");
  });

  it("has no more than five notes in full", async () => {
    const sample = sampleRepo();
    const names = [1, 2, 3, 4, 5, 6].map((n) => `math/note-${n}`);
    commit(sample.repo, Object.fromEntries(names.map((name, index) => [`.agentx/memory/${name}.md`, `---\ntitle: Rule ${index + 1}\n---\n${index === 0 ? "long ".repeat(200) : `Reason ${index + 1}.`}\n`])));
    const provider = new ScriptedProvider({ spec: [() => ({ spec, notes: names })] });
    const { pipeline } = await pipelineFor(sample, { provider });
    await pipeline.start();
    const prompt = provider.prompt("builder", 0);
    expect(prompt).toContain("Reason 5.");
    expect(prompt).not.toContain("Reason 6.");
    expect(prompt).toContain("- Rule 6 (decision, more in .agentx/memory/math/note-6.md)");
    expect(prompt).toMatch(/long \.\.\. \(the rest is in \.agentx\/memory\/math\/note-1\.md\)/);
  });
});

describe("questions about the plan", () => {
  const questions = [1, 2, 3].map((n) => ({ text: `Question ${n}?`, options: ["Yes", "No"], why: "It is simpler." }));

  it("come together, and the answers go back together", async () => {
    const provider = new ScriptedProvider({ spec: [() => ({ questions, spec: null }), () => ({ spec })] });
    const host = new ScriptedHost({ "Question 1": "0", "Question 2": { id: "own", text: "Perhaps" }, "Question 3": "1" });
    const { pipeline, run } = await pipelineFor(sampleRepo(), { provider, host });
    await pipeline.start();
    expect(run.stage).toBe("merged");
    expect(provider.count("spec")).toBe(2);
    expect(host.decisions.slice(0, 3).map(({ body }) => body)).toEqual(["2 more questions after this one.", "1 more question after this one.", "This is the last question for now."]);
    expect(provider.prompt("spec", 1)).toContain("Q: Question 1?\nA: Yes\n\nQ: Question 2?\nA: Perhaps\n\nQ: Question 3?\nA: No");
  });

  it("are not paid for again when the user pauses between two of them", async () => {
    const sample = sampleRepo();
    const provider = new ScriptedProvider({ spec: [() => ({ questions, spec: null })] });
    const stop = () => { throw new Error("stop"); };
    const first = await pipelineFor(sample, { provider, host: new ScriptedHost({ "Question 1": "0", "Question 2": stop }) });
    await first.pipeline.start();
    const again = new ScriptedProvider();
    const host = new ScriptedHost({ "Question 2": "0", "Question 3": "0" });
    const second = await pipelineFor(sample, { run: await first.store.load(first.run.id), provider: again, host });
    await second.pipeline.start();
    expect(second.run.stage).toBe("merged");
    expect(again.count("spec")).toBe(1);
    expect(second.run.interview.map(({ answer }) => answer)).toEqual(["Yes", "Yes", "Yes"]);
  });
});

describe("the security review", () => {
  const skipped = "Not needed: nothing here touches logins, permissions, payments, user data, new packages, or the network";

  it("is left out of a medium run without a risk, and runs once a fix brings one in", async () => {
    const provider = new ScriptedProvider({
      reviewer: [() => ({ summary: "No", findings: [{ severity: "blocking", location: "math.js:2", problem: "Wrong" }] }), () => ({ summary: "Fine", findings: [] })],
      builder: [good, `${good}export const load = () => fetch("https://example.com");\n`].map((text) => ({ cwd }) => (write(cwd, { "math.js": text }), buildReport)),
    });
    const { pipeline, run } = await pipelineFor(sampleRepo(), { provider });
    await pipeline.start();
    expect(run.stage).toBe("merged");
    expect(provider.calls.map(({ agent }) => agent).slice(4, 7)).toEqual(["builder", "reviewer", "security-reviewer"]);

    const calm = await pipelineFor(sampleRepo());
    await calm.pipeline.start();
    expect(calm.run.gates["security-reviewer"]).toEqual({ status: "passed", evidence: skipped });
  });

  const change = (line: string, file = "src/a.ts") => `diff --git a/${file} b/${file}\n--- a/${file}\n+++ b/${file}\n@@ -1 +1 @@\n const password = 1;\n${line}`;
  it.each([
    ["+if (user.isAdmin) return;", undefined, ["permissions"]],
    ["-  requirePermission(user);", undefined, ["permissions"]],
    ["+const total = add(1, 2);", undefined, []],
    ["+const total = countTokens(usage);", undefined, []],
    ["+stripe.refunds.create();", undefined, ["payments"]],
    ["+app.get('/orders', list);", undefined, ["network"]],
    ["+send(user.email);", undefined, ["user data"]],
    ["+x", "src/login/form.ts", ["logins"]],
  ])("goes by the changed lines and file names: %s", (line, file, expected) => {
    expect(risksOf({ spec, approvedAdditions: [] }, change(line, file))).toEqual(expected);
  });

  it("also goes by the plan and by new packages", () => {
    expect(risksOf({ spec: { ...spec, risks: ["user data"] }, approvedAdditions: ["lodash"] }, "")).toEqual(["user data", "new packages"]);
  });
});

it("has the small model for documents and notes only", () => {
  const models = Object.fromEntries(Object.entries(builtIns).map(([name, { model }]) => [name, model]));
  expect(models).toEqual({ spec: "opus", "plan-reviewer": "opus", planner: "opus", builder: "sonnet", tester: "opus", "docs-writer": "haiku", reviewer: "opus", "security-reviewer": "opus", memory: "haiku", question: "sonnet" });
});

it("prices a long prompt on Haiku higher", () => {
  const tokens = { inputTokens: 100_000, outputTokens: 1000, cacheReadTokens: 0, cacheWriteTokens: 0, hourCacheWriteTokens: 0 };
  expect(priceOf("claude-haiku-5-5", tokens)).toBeCloseTo(0.0105, 6);
  expect(priceOf("claude-haiku-5-5", { ...tokens, cacheReadTokens: 1 })).toBeCloseTo(0.0525, 5);
  expect(priceOf("claude-sonnet-5-6", { ...tokens, cacheReadTokens: 1 })).toBeCloseTo(0.21, 5);
});

it.each([["package-lock.json", true], ["web/yarn.lock", true], ["go.sum", true], ["dist/a.min.js", true], ["src/lock.ts", false], ["package.json", false]])("knows a file that a tool writes: %s", (path, expected) => {
  expect(isGenerated(path)).toBe(expected);
});
