import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { readFirst, testsFor } from "../src/first-tests.js";
import type { AgentTask } from "../src/models/provider.js";
import { gatesOf } from "../src/steps.js";
import type { FirstTestsReport, RunSize, Spec, Task } from "../src/types.js";
import { acceptanceTest, advice, bad, buildReport, FakeForge, git, good, leavesIt, pipelineFor, sampleRepo, ScriptedHost, ScriptedProvider, spec, testReport, write } from "./helpers.js";

type Job = AgentTask<unknown>;
const config = { sandbox: { enabled: false }, testFirst: true };
const isFirst = ({ prompt }: Pick<Job, "prompt">) => prompt.startsWith("# Now: write the tests first");
const testOf = (id: string, file: string, holdsNow = "") => ({ criteria: [id], file, command: `node --test ${file}`, holdsNow });
const report = (...tests: FirstTestsReport["tests"]): FirstTestsReport => ({ tests, untested: [], testCommand: "node --test", needsUser: null });
const file = "test/multiply.test.js";

const writes = (files: Record<string, string>, said: object) => ({ cwd }: Job) => (write(cwd, files), said);
const writesTest = writes({ [file]: acceptanceTest }, report(testOf("C1", file)));
const builds = (text = good) => writes({ "math.js": text }, buildReport);
const gate = (run: Parameters<typeof gatesOf>[0], id: string) => gatesOf(run).find((one) => one.id === id);

async function play(script: Record<string, ((job: Job) => unknown)[]>, { size = "medium" as RunSize, change = {} as Partial<Spec>, host = new ScriptedHost(), settings = {}, files }: { size?: RunSize; change?: Partial<Spec>; host?: ScriptedHost; settings?: object; files?: Record<string, string> } = {}) {
  const sample = sampleRepo(files);
  const provider = new ScriptedProvider({ spec: [() => ({ spec: { ...spec, size, ...change } })], ...script });
  const forge = new FakeForge(sample.origin);
  const { pipeline, run } = await pipelineFor(sample, { config: { ...config, ...settings }, provider, host, forge });
  await pipeline.start();
  return { sample, run, provider, host, forge, agents: provider.calls.map(({ agent }) => agent) };
}

describe("tests before the code", () => {
  it("have to fail first and pass after the build, without another turn of the tester", async () => {
    const { run, agents, provider, host, sample, forge } = await play({ tester: [writesTest] });
    expect(run.error).toBeUndefined();
    expect(run.stage).toBe("merged");
    expect(agents).toEqual(["spec", "tester", "builder", "docs-writer", "reviewer"].filter((name) => agents.includes(name)));
    expect(gate(run, "first-tests")).toMatchObject({ status: "passed", evidence: "The new test failed before the build and passes now" });
    expect(host.lines).toContain("The new test fails as expected");
    expect(gate(run, "acceptance")!.evidence).toBe("1 of 1 criteria met. Their tests failed before the change and pass now");
    expect(run.criteria).toEqual([{ id: "C1", met: true, evidence: `${file} failed before the change and passes now` }]);
    expect(host.lines).toContain("The new test passes now");
    expect(provider.prompt("tester", 0)).toContain("Nothing of this change is built yet");
    expect(provider.prompt("builder", 0)).toContain(`- ${file} (C1). Run it with \`node --test ${file}\``);
    expect(git(sample.origin, "show", `main:${file}`)).toBe(acceptanceTest.trim());
    expect(forge.body).toContain("Write tests: The new test failed before the build and passes now");
    expect(git(sample.repo, "for-each-ref", "refs/agentx-aside")).toBe("");
  });

  it("cannot be changed by the builder, which goes on until they pass", async () => {
    const { run, provider, sample } = await play({
      tester: [writesTest],
      builder: [writes({ "math.js": bad, [file]: 'import { test } from "node:test";\ntest("multiplies", () => {});\n' }, buildReport), builds()],
    });
    expect(run.stage).toBe("merged");
    expect(provider.count("builder")).toBe(2);
    expect(provider.prompt("builder", 1)).toContain("they do not all pass");
    expect(provider.prompt("builder", 1)).toMatch(/7 !?== 12/);
    expect(run.learnings ?? []).toEqual([]);
    expect(run.attempt).toBe(1);
    expect(git(sample.origin, "show", `main:${file}`)).toBe(acceptanceTest.trim());
  });

  it("go back once when they pass without the change", async () => {
    const empty = 'import { test } from "node:test";\ntest("multiplies", () => {});\n';
    const { run, provider } = await play({ tester: [writes({ [file]: empty }, report(testOf("C1", file))), writesTest] });
    expect(run.stage).toBe("merged");
    expect(provider.count("tester")).toBe(2);
    expect(provider.prompt("tester", 1)).toContain("it passes without the change too");
    expect(provider.count("planner")).toBe(0);
    expect(gate(run, "acceptance")!.evidence).toContain("failed before the change");
  });

  it("leave it to the tester after the build when they still show nothing", async () => {
    const empty = 'import { test } from "node:test";\ntest("multiplies", () => {});\n';
    const { run, provider } = await play({ tester: [writes({ [file]: empty }, report(testOf("C1", file))), writes({}, report(testOf("C1", file))), writes({ [file]: acceptanceTest }, testReport)] });
    expect(run.stage).toBe("merged");
    expect(provider.count("tester")).toBe(3);
    expect(gate(run, "first-tests")!.evidence).toBe("No test could be written first");
    expect(run.criteria[0]!.evidence).toBe("multiply.test.js");
  });

  it("can guard what has to stay as it is", async () => {
    const criteria = [...spec.criteria, { id: "C2", text: "add(1, 2) still returns 3" }];
    const kept = "test/kept.test.js";
    const { run, provider } = await play(
      { tester: [writes({ [file]: acceptanceTest, [kept]: 'import { test } from "node:test";\nimport { add } from "../math.js";\ntest("adds", () => { if (add(1, 2) !== 3) throw new Error(); });\n' }, report(testOf("C1", file), testOf("C2", kept, "adding exists already")))] },
      { change: { criteria } },
    );
    expect(run.stage).toBe("merged");
    expect(provider.count("tester")).toBe(1);
    expect(gate(run, "first-tests")!.evidence).toBe("The new test failed before the build and passes now, for 1 of 2 criteria. What must stay as it is still passes, for 1 of 2 criteria");
    expect(run.criteria[1]!.evidence).toBe(`${kept} passed before the change and still does`);
    expect(gate(run, "acceptance")!.evidence).toBe("2 of 2 criteria met. The tests for 1 of them failed before the change and pass now. The others passed before and still do");
  });

  it("have the tester check only what no test could show first", async () => {
    const criteria = [...spec.criteria, { id: "C2", text: "It feels fast" }];
    const { run, provider } = await play(
      {
        tester: [
          writes({ [file]: acceptanceTest }, { ...report(testOf("C1", file)), untested: [{ id: "C2", why: "a matter of taste" }] }),
          () => ({ ...testReport, criteria: [...testReport.criteria, { id: "C2", met: true, evidence: "tried it" }] }),
        ],
      },
      { change: { criteria } },
    );
    expect(run.stage).toBe("merged");
    expect(provider.count("tester")).toBe(2);
    expect(provider.prompt("tester", 1)).toContain(`report them as met without testing them again:\n- C1: ${file} failed before`);
  });

  it("are not said to fail any more when the tester has changed one after the build", async () => {
    const criteria = [...spec.criteria, { id: "C2", text: "It feels fast" }];
    const { run } = await play(
      {
        tester: [
          writes({ [file]: acceptanceTest }, { ...report(testOf("C1", file)), untested: [{ id: "C2", why: "a matter of taste" }] }),
          writes({ [file]: `${acceptanceTest}// Also fast.\n` }, { ...testReport, criteria: [...testReport.criteria, { id: "C2", met: true, evidence: "tried it" }] }),
        ],
      },
      { change: { criteria } },
    );
    expect(run.stage).toBe("merged");
    expect(gate(run, "first-tests")!.evidence).toBe("The new test failed before the build, for 1 of 2 criteria");
  });

  it("are left out when no new test can show the change", async () => {
    const { run, host, provider } = await play({ spec: [() => ({ spec, noNewTest: "Only a text changes." })] });
    expect(run.stage).toBe("merged");
    expect(gate(run, "first-tests")).toBeUndefined();
    expect(host.decisions[0]!.plan!.notes).toContain("No test is written before the code. Only a text changes.");
    expect(provider.calls.some(({ task }) => isFirst(task))).toBe(false);
  });

  it("come after the build when the planner chooses to build first", async () => {
    const { run, host, provider } = await play({ spec: [() => ({ spec, buildFirst: "The layout is found while building." })] });
    expect(run.stage).toBe("merged");
    expect(run.isTestFirst).toBe(false);
    expect(run.steps!.map(({ id }) => id)).not.toContain("first-tests");
    expect(gate(run, "first-tests")).toBeUndefined();
    expect(host.decisions[0]!.plan!.notes).toContain("The code is built first, and the tests come after it. The layout is found while building.");
    expect(provider.calls.some(({ task }) => isFirst(task))).toBe(false);
    expect(provider.count("tester")).toBeGreaterThan(0);
  });

  it("only bring new test files into the project", async () => {
    const { run, sample } = await play({ tester: [writes({ [file]: acceptanceTest, "math.js": good, "test/math.test.js": "" }, report(testOf("C1", file)))] });
    expect(run.stage).toBe("merged");
    expect(git(sample.origin, "show", "main:test/math.test.js")).toContain("adds");
    expect(gate(run, "first-tests")!.evidence).toBe("The new test failed before the build and passes now");
  });

  it("go to the tester when the builder says that one is wrong", async () => {
    const wrong = acceptanceTest.replace("12)", "13)");
    const { run, provider } = await play({
      tester: [writes({ [file]: wrong }, report(testOf("C1", file))), writes({ [file]: acceptanceTest }, testReport)],
      builder: [writes({ "math.js": good }, { ...buildReport, wrongTest: "3 times 4 is 12" })],
    });
    expect(run.stage).toBe("merged");
    expect([provider.count("builder"), provider.count("tester"), provider.count("planner")]).toEqual([1, 2, 0]);
    expect(provider.prompt("tester", 1)).toContain("3 times 4 is 12");
  });

  it("ask the planner when they cannot run at all, and go on with what it says", async () => {
    const missing = { ...testOf("C1", file), command: "no-such-runner" };
    const { run, provider } = await play({
      tester: [writes({ [file]: acceptanceTest }, report(missing)), writes({}, report(missing)), writesTest],
      planner: [() => ({ ...advice, cause: "There is no such runner.", fixes: [{ who: "tester", what: "Use node --test." }] })],
    });
    expect(run.error).toBeUndefined();
    expect(run.stage).toBe("merged");
    expect([provider.count("planner"), provider.count("tester")]).toEqual([1, 3]);
    expect(provider.prompt("tester", 2)).toContain("Use node --test.");
    expect(run.attempt).toBe(1);
  });

  it("ask the user when the tester needs them, and then go on", async () => {
    const host = new ScriptedHost({ "This needs you": "done" });
    const needsUser = { problem: "Chrome is missing.", steps: "Install it.", command: "" };
    const { run, provider } = await play({ tester: [() => ({ ...report(), needsUser }), writesTest], planner: [() => leavesIt(needsUser)] }, { host });
    expect(run.stage).toBe("merged");
    expect(provider.prompt("tester", 1)).toContain("The user has put this right: Chrome is missing.");
  });

  it("do not let a setup command see what the tester has left, also among the installed packages", async () => {
    const setupCommand = "ls node_modules >> ../seen.txt 2>&1; mkdir -p node_modules; touch node_modules/own";
    const host = new ScriptedHost({ "This needs you": { id: "plan", text: "Do it another way" } });
    const needsUser = { problem: "Chrome is missing.", steps: "Install it.", command: "" };
    const { run, sample } = await play({ tester: [writes({ "node_modules/bad": "x" }, { ...report(), needsUser }), writesTest], planner: [() => leavesIt(needsUser)] }, { host, settings: { setupCommand }, files: { ".gitignore": "node_modules\n", "package.json": '{"name":"sample","type":"module"}', "math.js": "export const add = (a, b) => a + b;\n", "test/math.test.js": acceptanceTest.replace("multiply(3, 4), 12", "add(3, 4), 7").replace("{ multiply }", "{ add }") } });
    expect(run.error).toBeUndefined();
    expect(run.stage).toBe("merged");
    const seen = readFileSync(join(sample.home, "worktrees", "seen.txt"), "utf8");
    expect(seen.match(/No such file/g)).toHaveLength(2);
    expect(seen).not.toContain("bad");
  });

  it("follow what the user asks for before anything is built", async () => {
    let tell = (_text: string) => {};
    const sample = sampleRepo();
    const provider = new ScriptedProvider({ tester: [(job) => (tell("Also for big numbers"), writesTest(job)), writesTest] });
    const { pipeline, run } = await pipelineFor(sample, { config, provider });
    tell = (text) => pipeline.tell(text);
    await pipeline.start();
    expect(run.stage).toBe("merged");
    expect(provider.calls.map(({ agent }) => agent).slice(0, 4)).toEqual(["spec", "tester", "tester", "builder"]);
    expect(provider.prompt("tester", 1)).toContain("The user asks for this change:\nAlso for big numbers");
    expect(provider.prompt("builder", 0)).toContain("- Also for big numbers");
  });

  it("are checked again by the tester when the user asks for something after the build", async () => {
    const host = new ScriptedHost({ "Merge into": [{ id: "change", text: "Use another name" }, "merge"] });
    const { run, provider } = await play({ tester: [writesTest, () => testReport] }, { host });
    expect(run.error).toBeUndefined();
    expect(run.stage).toBe("merged");
    expect(provider.count("tester")).toBe(2);
    expect(run.criteria[0]!.evidence).toBe("multiply.test.js");
  });

  it("do not run twice after a pause, and are not written again", async () => {
    const sample = sampleRepo();
    const stop = new AbortController();
    const first = new ScriptedProvider({ tester: [writesTest], builder: [({ cwd }) => (write(cwd, { "math.js": bad }), stop.abort(), Promise.reject(new Error("stopped")))] });
    const { pipeline, run, store } = await pipelineFor(sample, { config, provider: first, signal: stop.signal });
    await pipeline.start();
    expect(run.stage).toBe("build");
    const saved = (await store.list(sample.repo))[0]!;
    const provider = new ScriptedProvider();
    await (await pipelineFor(sample, { config, provider, run: saved })).pipeline.start();
    expect(saved.stage).toBe("merged");
    expect(provider.count("tester")).toBe(0);
    expect(provider.prompt("builder", 0)).toContain("These tests were written before the code");
  });

  it("are written anew when the plan changes before the build", async () => {
    const host = new ScriptedHost({ "Still not right": "x", "This needs you": { id: "plan", text: "Do it another way" } });
    const needsUser = { problem: "Chrome is missing.", steps: "Install it.", command: "" };
    const { run, provider } = await play({ tester: [writes({ [file]: acceptanceTest }, { ...report(testOf("C1", file)), needsUser }), writesTest], planner: [() => leavesIt(needsUser)] }, { host });
    expect(run.stage).toBe("merged");
    expect(provider.count("spec")).toBe(2);
    expect(provider.prompt("tester", 1)).not.toContain("Put this right");
    expect(provider.calls.filter(({ agent }) => agent === "tester")[1]!.task.session).toBeUndefined();
  });

  it("work in a project that had none", async () => {
    const { run } = await play({ tester: [writesTest] }, { change: { testCommand: null }, files: { "package.json": '{"name":"sample","type":"module"}', "math.js": "export const add = (a, b) => a + b;\n" } });
    expect(run.stage).toBe("merged");
    expect(run.testCommand).toBe("node --test");
    expect(gate(run, "tests")!.evidence).toBe("1 test passed");
  });

  it("can be turned off, and do not come into a run that is already being built", async () => {
    const { run, agents } = await play({}, { settings: { testFirst: false } });
    expect(run.stage).toBe("merged");
    expect(agents.indexOf("builder")).toBeLessThan(agents.indexOf("tester"));
    expect(run.steps!.map(({ id }) => id)).not.toContain("first-tests");
  });

  it("have the tester find out how to measure coverage in a large run", async () => {
    const { run, provider } = await play({ tester: [writesTest, () => ({ ...testReport, coverageCommand: null, coverageProblem: "no tool" })] }, { size: "large" });
    expect(run.stage).toBe("merged");
    expect(provider.count("tester")).toBe(2);
  });
});

describe("tests of a small run", () => {
  const passing = 'import { test } from "node:test";\ntest("multiplies", () => {});\n';
  const reviewer = [() => ({ summary: "Fine", findings: [], criteria: testReport.criteria })];
  const both = (text: string, ...tests: FirstTestsReport["tests"]) => ({ ...buildReport, tests: tests.length > 0 ? tests : [testOf("C1", file)], untested: [], testCommand: "node --test", summary: text });
  const small = (builder: ((job: Job) => unknown)[], more: Parameters<typeof play>[1] = {}) => play({ builder, reviewer }, { size: "small", ...more });

  it("come from the builder together with the code, and agentx proves them without another turn", async () => {
    const { run, agents, provider, host, sample } = await small([writes({ "math.js": good, [file]: acceptanceTest }, both("done"))]);
    expect(run.error).toBeUndefined();
    expect(run.stage).toBe("merged");
    expect(agents).toEqual(["spec", "builder", "reviewer"]);
    expect(run.steps!.map(({ id }) => id)).not.toContain("first-tests");
    expect(gate(run, "tests")!.evidence).toBe("2 tests passed, the new ones too");
    expect(gate(run, "first-tests")).toMatchObject({ status: "passed", evidence: "The new test fails without the change and passes with it" });
    expect(host.lines).toContain(`Checking that ${file} fails without the change`);
    expect(provider.prompt("builder", 0)).toContain("agentx then runs each of them twice");
    expect(provider.prompt("reviewer", 0)).toContain(`C1: ${file} failed before the change and passes now`);
    expect(git(sample.origin, "show", "main:math.js")).toBe(good.trim());
    expect(git(sample.origin, "show", `main:${file}`)).toBe(acceptanceTest.trim());
  });

  it("are proven too when the builder names an older test that is unreliable, and leaves it alone", async () => {
    const wrongTest = "test/math.test.js fails now and then. I left it alone, because the plan leaves it out";
    const { run, host, agents } = await small([writes({ "math.js": good, [file]: acceptanceTest }, { ...both("done"), wrongTest })]);
    expect(run.stage).toBe("merged");
    expect(agents).toEqual(["spec", "builder", "reviewer"]);
    expect(host.lines).toContain(`Checking that ${file} fails without the change`);
    expect(gate(run, "first-tests")).toMatchObject({ status: "passed", evidence: "The new test fails without the change and passes with it" });
  });

  it("can be in a file that is there already", async () => {
    const extended = `${acceptanceTest}import { add } from "../math.js";\ntest("adds", () => assert.equal(add(1, 2), 3));\n`;
    const { run } = await small([writes({ "math.js": good, "test/math.test.js": extended }, both("done", testOf("C1", "test/math.test.js")))]);
    expect(run.stage).toBe("merged");
    expect(gate(run, "first-tests")).toMatchObject({ status: "passed", evidence: "The new test fails without the change and passes with it" });
  });

  it("go back to the builder once when they pass without the change", async () => {
    const { run, provider } = await small([writes({ "math.js": good, [file]: passing }, both("done")), writes({ [file]: acceptanceTest }, both("corrected"))]);
    expect(run.stage).toBe("merged");
    expect(provider.count("builder")).toBe(2);
    expect(provider.prompt("builder", 1)).toContain("it passes without the change too");
    expect(gate(run, "first-tests")!.evidence).toContain("fails without the change");
    expect([run.attempt, run.learnings ?? []]).toEqual([1, []]);
  });

  it("do not hold up the run when they still show nothing, and the user sees that", async () => {
    const { run, provider } = await small([writes({ "math.js": good, [file]: passing }, both("done")), () => both("nothing to correct")]);
    expect(run.stage).toBe("merged");
    expect(provider.count("builder")).toBe(2);
    expect(gate(run, "first-tests")).toMatchObject({ status: "passed", isUnsure: true, evidence: "No test shows the change" });
    expect(provider.prompt("reviewer", 0)).not.toContain("failed before the change");
  });

  it("have to pass before the builder is done", async () => {
    const { run, provider } = await small([writes({ "math.js": bad, [file]: acceptanceTest }, both("done")), builds()]);
    expect(run.stage).toBe("merged");
    expect(provider.count("builder")).toBe(2);
    expect(provider.prompt("builder", 1)).toContain("they do not all pass");
    expect(gate(run, "first-tests")!.status).toBe("passed");
  });

  it("stay as they are once they are proven, when the builder changes one without a reason", async () => {
    let looks = 0;
    const findings = [{ severity: "blocking", location: "math.js:1", problem: "Add a comment" }];
    const { run, provider, sample } = await play({
      builder: [writes({ "math.js": good, [file]: acceptanceTest }, both("done")), writes({ "math.js": `// fixed\n${good}`, [file]: passing }, buildReport)],
      reviewer: [() => ({ summary: "", findings: looks++ === 0 ? findings : [], criteria: testReport.criteria })],
    }, { size: "small" });
    expect(run.error).toBeUndefined();
    expect(run.stage).toBe("merged");
    expect(provider.prompt("builder", 1)).toContain("Without a reason there, agentx puts it back");
    expect(git(sample.origin, "show", `main:${file}`)).toBe(acceptanceTest.trim());
  });

  it("are written and proven again when the user asks for something else", async () => {
    const host = new ScriptedHost({ "Merge into": [{ id: "change", text: "Use another name" }, "merge"] });
    const { run, provider } = await small([writes({ "math.js": good, [file]: acceptanceTest }, both("done")), writes({ "math.js": `// other\n${good}`, [file]: `// other\n${acceptanceTest}` }, both("changed"))], { host });
    expect(run.error).toBeUndefined();
    expect(run.stage).toBe("merged");
    expect(provider.count("builder")).toBe(2);
    expect(host.lines.filter((line) => line.startsWith("Checking that test/"))).toHaveLength(2);
    expect(gate(run, "first-tests")!.evidence).toContain("fails without the change");
  });

  it("make a project without tests testable", async () => {
    const { run } = await small([writes({ "math.js": good, [file]: acceptanceTest }, both("done"))], { change: { testCommand: null }, files: { "package.json": '{"name":"sample","type":"module"}', "math.js": "export const add = (a, b) => a + b;\n" } });
    expect(run.stage).toBe("merged");
    expect(run.testCommand).toBe("node --test");
    expect(gate(run, "tests")!.evidence).toBe("1 test passed, the new ones too");
  });
});

describe("tests for several tasks", () => {
  const criteria = [...spec.criteria, { id: "C2", text: "divide(6, 3) returns 2" }, { id: "C3", text: "both work together" }];
  const divide = 'import { test } from "node:test";\nimport assert from "node:assert";\nimport { divide } from "../divide.js";\ntest("divides", () => assert.equal(divide(6, 3), 2));\n';
  const both = `${acceptanceTest}${divide.split("\n").slice(2).join("\n")}`;
  const task = (id: string, title: string, about: string[], after: string[] = []): Task => ({ id, title, goal: "", doneWhen: "", criteria: about, files: [], after });
  const tests = { [file]: acceptanceTest, "test/divide.test.js": divide, "test/both.test.js": both };
  const said = report(testOf("C1", file), testOf("C2", "test/divide.test.js"), testOf("C3", "test/both.test.js"));

  for (const builders of [1, 3]) {
    it(`come with the task that they are about, with ${builders} at work`, async () => {
      const own = new Map<string, string[]>();
      const builder = ({ cwd, prompt }: Job) => {
        const title = /# Your task: (.+)/.exec(prompt)![1]!;
        own.set(title, Object.keys(tests).filter((name) => existsSync(join(cwd, name))));
        write(cwd, title === "Multiply" ? { "math.js": good } : { "divide.js": "export const divide = (a, b) => a / b;\n" });
        return { ...buildReport, summary: title };
      };
      const { run, provider, sample } = await play(
        { tester: [writes(tests, said)], builder: [builder] },
        { settings: { builders }, change: { criteria, tasks: [task("T1", "Multiply", ["C1", "C3"]), task("T2", "Divide", ["C2", "C3"])] } },
      );
      expect(run.error).toBeUndefined();
      expect(run.stage).toBe("merged");
      expect(provider.count("tester")).toBe(1);
      expect(provider.count("builder")).toBe(2);
      expect(own.get("Multiply")).toEqual([file]);
      // Alone, the second one also completes what both are needed for. Side by side, nobody has all of it until the end.
      expect(own.get("Divide")).toEqual(builders === 1 ? [file, "test/divide.test.js", "test/both.test.js"] : ["test/divide.test.js"]);
      expect(gate(run, "acceptance")!.evidence).toContain("3 of 3 criteria met");
      expect(git(sample.origin, "ls-tree", "-r", "--name-only", "main").split("\n")).toEqual(expect.arrayContaining(Object.keys(tests)));
    });
  }

  it("go when the user takes out their task", () => {
    const run = { spec: { ...spec, criteria: criteria.slice(1) }, firstTests: { ...said, helpers: [], rounds: 1 }, tasks: undefined } as unknown as Parameters<typeof testsFor>[0];
    expect(testsFor(run).map(({ criteria: ids }) => ids[0])).toEqual(["C2", "C3"]);
  });
});

describe("the first result", () => {
  const rust = "error[E0425]: cannot find function `export` in crate `demo`\n --> tests/export.rs:3:11\n\nerror: could not compile `demo` (test \"export\") due to 1 previous error";
  const cases: [string, string, number, string][] = [
    ["Rust, not there yet", "tests/export.rs", 101, rust],
    ["Go, not there yet", "export/export_test.go", 1, "# demo/export [demo/export.test]\nexport/export_test.go:6:5: undefined: Export\nFAIL\tdemo/export [build failed]\nFAIL"],
    ["Python, not there yet", "tests/test_export.py", 2, "collected 0 items / 1 error\nE   ImportError: cannot import name 'export' from 'demo'\n1 error in 0.05s"],
    ["JavaScript, not there yet", "test/export.test.js", 1, "file:///r/test/export.test.js:3\nimport { multiply } from \"../math.js\";\n         ^^^^^^^^\nSyntaxError: The requested module '../math.js' does not provide an export named 'multiply'"],
    ["a wrong result", "test/export.test.js", 1, "✖ exports (1ms)\nℹ fail 1\n  AssertionError: 1 !== 2"],
    ["bad input in the program", "test/export.test.js", 1, "test at test/export.test.js:4:1\n✖ reads it\n  SyntaxError: Unexpected token 'x', \"xx\" is not valid JSON\nℹ fail 1"],
    ["a test about missing rights", "tests/test_export.py", 1, "E  PermissionError: Operation not permitted\n1 failed in 0.02s"],
  ];
  it.each(cases)("is a normal failure: %s", (_name, name, code, output) => expect(readFirst(name, code, output)).toBe("fails"));

  it.each<[string, string, number, string, string]>([
    ["Rust typing mistake", "tests/export.rs", 101, "error: expected one of `,` or `}`, found `;`\n --> tests/export.rs:4:9", "mistake"],
    ["Go typing mistake", "export/export_test.go", 1, "export/export_test.go:7:3: syntax error: unexpected newline", "mistake"],
    ["Python typing mistake", "tests/test_export.py", 2, '  File "/r/tests/test_export.py", line 3\n    def test_x(\n              ^\nSyntaxError: \'(\' was never closed', "mistake"],
    ["no such target", "tests/export.rs", 101, "error: no test target named `exprot` in default-run packages", "no tests"],
    ["Go without a match", "export/export_test.go", 0, "ok  \tdemo/export\t0.1s [no tests to run]", "no tests"],
    ["cargo without a match", "tests/export.rs", 0, "running 0 tests\n\ntest result: ok. 0 passed; 0 failed", "no tests"],
    ["no program", "tests/test_export.py", 127, "sh: pytest: command not found", "outside"],
    ["full disk", "tests/export.rs", 101, "error: No space left on device (os error 28)", "outside"],
    ["passes", "tests/export.rs", 0, "test result: ok. 2 passed; 0 failed", "passes"],
  ])("is something else: %s", (_name, name, code, output, result) => expect(readFirst(name, code, output)).toBe(result));
});
