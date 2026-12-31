import { describe, expect, it } from "vitest";
import { acceptanceTest, bad, buildReport, FakeForge, git, good, pipelineFor, sampleRepo, ScriptedHost, ScriptedProvider, spec, testReport, write } from "./helpers.js";

const fine = { summary: "Fine", findings: [] };
const blocking = (location: string, problem = "Wrong") => ({ summary: "No", findings: [{ severity: "blocking", location, problem }] });
const builds = (...texts: string[]) => texts.map((text) => ({ cwd }: { cwd: string }) => (write(cwd, { "math.js": text }), buildReport));
const tests = (text: string, report: object = testReport) => ({ cwd }: { cwd: string }) => (write(cwd, { "test/multiply.test.js": text }), report);
const unmet = { ...testReport, criteria: [{ id: "C1", met: false, evidence: "It returned 7" }] };
const risky = { spec: { ...spec, risks: ["logins"] } };
const suite = "Running node --test";

/** Runs with documentation, so that every agent has something to do. */
async function start(script: ConstructorParameters<typeof ScriptedProvider>[0], options: { host?: ScriptedHost; config?: unknown; agentFiles?: Record<string, string> } = {}) {
  const sample = sampleRepo();
  write(sample.repo, { "README.md": "It can add.\n" });
  git(sample.repo, "add", "--all");
  git(sample.repo, "commit", "--quiet", "--message", "Document it");
  git(sample.repo, "push", "--quiet", "origin", "main");
  const provider = new ScriptedProvider({ spec: [() => risky], ...script });
  const host = options.host ?? new ScriptedHost();
  const { pipeline, run, store } = await pipelineFor(sample, { ...options, provider, host, forge: new FakeForge(sample.origin) });
  await pipeline.start();
  expect(run.error).toBeUndefined();
  expect(run.stage).toBe("merged");
  const agents = provider.calls.map(({ agent }) => agent);
  const first = ["spec", "builder", "tester", "docs-writer", "reviewer", "security-reviewer"];
  /** What ran after every agent had worked once. */
  const repeated = agents.slice(first.length).filter((agent) => agent !== "memory");
  return { sample, provider, host, run, store, agents, repeated, first };
}

describe("after a failed review", () => {
  it("repeats the tests and that review only", async () => {
    const { agents, first, repeated, provider, host, store, run } = await start({
      reviewer: [() => ({ summary: "No", findings: [...blocking("math.js:2", "Overflows").findings, { severity: "minor", location: "math.js:1", problem: "Slow" }] }), () => fine],
      builder: builds(good, `${good}// fixed\n`),
    });
    expect(agents.slice(0, first.length)).toEqual(first);
    expect(repeated).toEqual(["builder", "reviewer"]);
    // Twice around the tester, and once after the fix.
    expect(host.lines.filter((line) => line === suite)).toHaveLength(3);
    expect(host.lines).toContain("Sent back to the builder: Reviewer found 1 blocking problem");

    const again = provider.prompt("reviewer", 1);
    expect(again).toContain("- blocking, math.js:2: Overflows\n- minor, math.js:1: Slow");
    expect(again).toContain("fix-for-review.diff");
    expect(again).toContain("The builder's last report: Added multiply.");
    expect(provider.prompt("reviewer", 0)).not.toContain("reviewed before");
    // The others do not work again, so the builder has to know.
    expect(provider.prompt("builder", 1)).toContain("The docs writer has already worked");
    expect(provider.prompt("builder", 1)).toContain("The tester does not work again");
    // After the merge the user still sees everything that changed.
    expect(await store.lastDiff(run.id)).toMatch(/fixed[\s\S]*multiply\.test\.js/);
  });

  it("goes to the docs writer when a document is wrong", async () => {
    const { repeated, provider } = await start({
      reviewer: [() => blocking("README.md:1", "It cannot divide"), () => fine],
      "docs-writer": [() => ({ summary: "Nothing to update" }), ({ cwd }) => (write(cwd, { "README.md": "It can multiply.\n" }), { summary: "Corrected" })],
    });
    expect(repeated).toEqual(["docs-writer", "reviewer"]);
    expect(provider.prompt("docs-writer", 1)).toContain("README.md:1: It cannot divide");
  });

  it("goes to the tester when an acceptance test is wrong", async () => {
    const { repeated, provider } = await start({ reviewer: [() => blocking("./test/multiply.test.js:4", "Would always pass"), () => fine] });
    expect(repeated).toEqual(["tester", "reviewer"]);
    expect(provider.prompt("tester", 1)).toContain("Would always pass");
  });

  it("gives each agent its own part, in the order of their steps", async () => {
    const { repeated, provider } = await start({
      reviewer: [() => blocking("README.md", "Too old"), () => fine],
      "security-reviewer": [() => blocking("math.js:1", "Prints the key"), () => fine],
    });
    expect(repeated).toEqual(["builder", "docs-writer", "reviewer", "security-reviewer"]);
    expect(provider.prompt("builder", 1)).toContain("The security reviewer found:\n- math.js:1: Prints the key");
    expect(provider.prompt("builder", 1)).not.toContain("Too old");
    expect(provider.prompt("docs-writer", 1)).not.toContain("Prints the key");
  });

  it("catches a fix that breaks something, before it pays for another agent", async () => {
    const { repeated } = await start({
      reviewer: [() => blocking("math.js:2"), () => fine],
      builder: builds(good, bad, `${good}// fixed\n`),
    });
    expect(repeated).toEqual(["builder", "builder", "reviewer"]);
  });

  it("keeps what another agent has to fix while the builder needs a second try", async () => {
    const { repeated, provider } = await start({
      reviewer: [() => ({ summary: "No", findings: [...blocking("math.js:2").findings, ...blocking("README.md:1", "Too old").findings] }), () => fine],
      builder: builds(good, bad, `${good}// fixed\n`),
    });
    expect(repeated).toEqual(["builder", "builder", "docs-writer", "reviewer"]);
    expect(provider.prompt("docs-writer", 1)).toContain("Too old");
  });

  it("repeats the user's commands, which cost no tokens, but not their agents", async () => {
    const { repeated, host, agents } = await start(
      { reviewer: [() => blocking("math.js:2"), () => fine], Style: [() => ({ passed: true, summary: "Good", problems: [], notes: "" })] },
      { config: { sandbox: { enabled: false }, checks: [{ name: "Lint", command: "true" }] }, agentFiles: { style: "Look at the style." } },
    );
    expect(host.lines.filter((line) => line === "Running true")).toHaveLength(2);
    expect(agents.filter((agent) => agent === "Style")).toHaveLength(1);
    expect(repeated.slice(-2)).toEqual(["builder", "reviewer"]);
  });
});

describe("after a failed test step", () => {
  it.each([
    ["left a criterion out", tests(acceptanceTest, { ...testReport, criteria: [] }), "You did not say whether C1 is met"],
    ["wrote no tests", () => testReport, "You wrote no tests"],
    ["wrote a test that fails, and says all is well", tests(acceptanceTest.replace("12", "13")), '"node --test" did not pass'],
  ])("goes back to the tester when it %s", async (_name, first, reason) => {
    const { agents, provider } = await start({ tester: [first, tests(acceptanceTest)] });
    expect(agents.slice(0, 5)).toEqual(["spec", "builder", "tester", "tester", "docs-writer"]);
    expect(provider.prompt("tester", 1)).toContain(reason);
  });

  it("has the tester look again once the acceptance tests pass, and not before", async () => {
    const { agents, provider } = await start({ builder: builds(bad, `${bad}// still\n`, good), tester: [tests(acceptanceTest, unmet), () => testReport] });
    expect(agents.slice(0, 8)).toEqual(["spec", "builder", "tester", "builder", "planner", "builder", "tester", "docs-writer"]);
    expect(provider.prompt("tester", 1)).toContain("This was not met the last time, so look at it first. The other criteria need no new tests:\n- C1: It returned 7");
  });

  it("lets the tester decide when the builder says that a test is wrong", async () => {
    const wrong = acceptanceTest.replace("12", "13");
    const { agents, provider } = await start({
      builder: [builds(good)[0]!, () => ({ ...buildReport, wrongTest: "It expects 13" })],
      tester: [tests(wrong, unmet), tests(acceptanceTest)],
    });
    expect(agents.slice(0, 6)).toEqual(["spec", "builder", "tester", "builder", "tester", "docs-writer"]);
    expect(provider.prompt("tester", 1)).toContain("one of your tests contradicts the spec: It expects 13");
  });
});

it("checks everything again when the user wants something else", async () => {
  const host = new ScriptedHost({ "Merge into": [{ id: "change", text: "Rename it" }, "merge"] });
  const { repeated, provider } = await start({}, { host });
  expect(repeated).toEqual(["builder", "tester", "docs-writer", "reviewer", "security-reviewer"]);
  expect(provider.prompt("reviewer", 1)).toContain("Rename it");
  expect(provider.prompt("reviewer", 1)).not.toContain("reviewed before");
});

it("does not lose what has to be fixed when the user pauses at a question", async () => {
  const sample = sampleRepo();
  const withPackage = JSON.stringify({ name: "sample", type: "module", dependencies: { lodash: "4" } });
  const provider = new ScriptedProvider({
    reviewer: [() => blocking("math.js:2", "Overflows"), () => fine],
    builder: [builds(good)[0]!, ({ cwd }) => (write(cwd, { "package.json": withPackage }), buildReport)],
  });
  const stop = () => { throw new Error("stop"); };
  const first = await pipelineFor(sample, { provider, host: new ScriptedHost({ "The builder wants to add": stop }) });
  await first.pipeline.start();
  expect(first.run.stage).toBe("build");
  const again = new ScriptedProvider();
  const second = await pipelineFor(sample, { run: await first.store.load(first.run.id), provider: again, host: new ScriptedHost({ "The builder wants to add": "allow" }) });
  await second.pipeline.start();
  expect(second.run.stage).toBe("merged");
  expect(again.prompt("builder", 0)).toContain("Overflows");
  // A new package is a risk, so the security review that was not needed before is now.
  expect(again.calls.map(({ agent }) => agent)).toEqual(["builder", "reviewer", "security-reviewer", "memory"]);
});

it("goes on with a fix from before the other agents fixed their own work", async () => {
  const sample = sampleRepo();
  const stop = new ScriptedHost({ "Merge into": () => { throw new Error("stop"); } });
  const { run, pipeline } = await pipelineFor(sample, { host: stop });
  await pipeline.start();
  const provider = new ScriptedProvider();
  const second = await pipelineFor(sample, { run: { ...run, stage: "build", feedback: "Old problem" }, provider });
  await second.pipeline.start();
  expect(second.run.stage).toBe("merged");
  expect(second.run.feedback).toBeUndefined();
  expect(provider.prompt("builder", 0)).toContain("Old problem");
});
