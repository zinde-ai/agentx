import { describe, expect, it } from "vitest";
import { run as runCommand } from "../src/shell.js";
import type { AgentTask } from "../src/models/provider.js";
import { gatesOf } from "../src/steps.js";
import type { FirstTestsReport, RunSize } from "../src/types.js";
import { acceptanceTest, advice, bad, buildReport, FakeForge, git, good, pipelineFor, sampleRepo, ScriptedHost, ScriptedProvider, spec, testReport, write } from "./helpers.js";

type Job = AgentTask<unknown>;
const file = "test/multiply.test.js";
const wrong = acceptanceTest.replace("12)", "13)");
const weak = 'import { test } from "node:test";\ntest("multiplies", () => {});\n';
const suite = "Running node --test";
const fine = { summary: "Fine", findings: [] };
const blocking = (problem: string, location = "math.js:2") => ({ summary: "No", findings: [{ severity: "blocking", location, problem }] });
const writes = (files: Record<string, string>, said: object = buildReport) => ({ cwd }: Job) => (write(cwd, files), said);
const firstTest: FirstTestsReport = { tests: [{ criteria: ["C1"], file, command: `node --test ${file}`, holdsNow: "" }], untested: [], testCommand: "node --test", needsUser: null };
const wrongTest = "It expected 13, and 3 times 4 is 12";
const done = (more: object = {}) => ({ ...advice, next: "done", fixes: [], cause: "Large numbers overflowed.", ...more });

async function play(script: Record<string, ((job: Job) => unknown)[]>, { size = "medium" as RunSize, host = new ScriptedHost(), config = {}, files }: { size?: RunSize; host?: ScriptedHost; config?: object; files?: Record<string, string> } = {}) {
  const sample = sampleRepo(files);
  const provider = new ScriptedProvider({ spec: [() => ({ spec: { ...spec, size } })], ...script });
  const forge = new FakeForge(sample.origin);
  const { pipeline, run } = await pipelineFor(sample, { config: { sandbox: { enabled: false }, ...config }, provider, host, forge });
  await pipeline.start();
  expect(run.error).toBeUndefined();
  const agents = provider.calls.map(({ agent }) => agent).filter((agent) => agent !== "memory");
  return { sample, run, provider, host, forge, agents, suites: host.lines.filter((line) => line === suite).length, main: (path: string) => git(sample.origin, "show", `main:${path}`) };
}

describe("a test that is wrong", () => {
  const first = { testFirst: true };

  it("is corrected by the builder, and the reviewer and the user see why", async () => {
    const { run, agents, provider, main, forge, host } = await play(
      { tester: [writes({ [file]: wrong }, firstTest)], builder: [writes({ "math.js": good, [file]: acceptanceTest }, { ...buildReport, wrongTest })] },
      { config: first },
    );
    expect(run.stage).toBe("merged");
    expect(agents).toEqual(["spec", "tester", "builder", "reviewer"]);
    expect(main(file)).toBe(acceptanceTest.trim());
    expect(provider.prompt("reviewer", 0)).toContain(`${file}: ${wrongTest}`);
    expect(forge.body).toContain(`## Tests that were corrected\n- ${file}: ${wrongTest}`);
    expect(JSON.stringify(host.decisions.at(-1)!.sections)).toContain("Tests that were corrected");
    // It still shows the change: agentx has run the corrected one on the old code.
    expect(host.lines).toContain(`Checking that ${file} fails without the change`);
    expect(gatesOf(run).find(({ id }) => id === "acceptance")!.evidence).toContain("failed before the change");
  });

  it("does not count for the plan when it shows nothing after the correction", async () => {
    const { run, agents } = await play(
      { tester: [writes({ [file]: wrong }, firstTest), writes({ [file]: acceptanceTest }, testReport)], builder: [writes({ "math.js": good, [file]: weak }, { ...buildReport, wrongTest })] },
      { config: first },
    );
    expect(run.stage).toBe("merged");
    expect(agents).toEqual(["spec", "tester", "builder", "tester", "reviewer"]);
  });

  it("is put back when the builder gives no reason, and the builder hears about it", async () => {
    const { run, provider, main } = await play(
      { tester: [writes({ [file]: wrong }, firstTest)], builder: [writes({ "math.js": good, [file]: acceptanceTest }), writes({ [file]: acceptanceTest }, { ...buildReport, wrongTest })] },
      { config: first },
    );
    expect(run.stage).toBe("merged");
    expect(provider.count("builder")).toBe(2);
    expect(provider.prompt("builder", 1)).toContain(`agentx has put back your changes to ${file}, because you gave no reason in \`wrongTest\``);
    expect(main(file)).toBe(acceptanceTest.trim());
  });

  it("stays corrected through later fixes", async () => {
    const { run, main } = await play(
      {
        tester: [writes({ [file]: wrong }, firstTest)],
        builder: [writes({ "math.js": good, [file]: acceptanceTest }, { ...buildReport, wrongTest }), writes({ "math.js": `${good}// fixed\n` })],
        reviewer: [() => blocking("Add a comment"), () => fine],
      },
      { config: first },
    );
    expect(run.stage).toBe("merged");
    expect(main(file)).toBe(acceptanceTest.trim());
  });

  it("goes back to the builder of a small run when the reviewer says so, because no tester works there", async () => {
    const both = { ...buildReport, ...firstTest, newTests: "" };
    const criteria = testReport.criteria;
    const { run, provider } = await play(
      {
        builder: [writes({ "math.js": good, [file]: acceptanceTest }, both), writes({ [file]: `// clearer\n${acceptanceTest}` }, { ...buildReport, wrongTest: "It was not clear" })],
        reviewer: [() => ({ ...blocking("Not clear", `${file}:4`), criteria }), () => ({ ...fine, criteria })],
      },
      { size: "small", config: first },
    );
    expect(run.stage).toBe("merged");
    expect([provider.count("builder"), provider.count("reviewer"), provider.count("planner")]).toEqual([2, 2, 0]);
  });
});

describe("the planner", () => {
  it("puts a problem right itself, and the check that failed looks at it", async () => {
    const { run, agents, provider, main } = await play({
      reviewer: [() => blocking("Overflows"), () => blocking("Still overflows"), () => fine],
      builder: [writes({ "math.js": good }), writes({ "math.js": `${good}// 1\n` })],
      planner: [writes({ "math.js": `${good}// solved\n` }, done())],
    });
    expect(run.stage).toBe("merged");
    expect(agents).toEqual(["spec", "builder", "tester", "reviewer", "builder", "reviewer", "planner", "reviewer"]);
    expect(main("math.js")).toContain("// solved");
    expect(provider.calls.find(({ agent }) => agent === "planner")!.task.tools).toContain("edit");
    expect(provider.prompt("reviewer", 2)).toContain("The builder's last report: Large numbers overflowed.");
  });

  it("can correct a test of the tester, with a reason", async () => {
    const { run, agents, main } = await play({
      tester: [writes({ [file]: wrong }, { ...testReport, criteria: [{ id: "C1", met: false, evidence: "It returned 12" }] }), () => testReport],
      builder: [writes({ "math.js": good }), writes({ "math.js": `${good}// 1\n` })],
      planner: [writes({ [file]: acceptanceTest }, done({ wrongTest }))],
    });
    expect(run.stage).toBe("merged");
    expect(agents).toEqual(["spec", "builder", "tester", "builder", "planner", "tester", "reviewer"]);
    expect(main(file)).toBe(acceptanceTest.trim());
  });

  it("remembers what it has tried when the same step fails again", async () => {
    const { run, provider } = await play({
      reviewer: [...["a", "b", "c"].map((text) => () => blocking(text)), () => fine],
      builder: [writes({ "math.js": good }), writes({ "math.js": `${good}// 1\n` })],
      planner: [writes({ "math.js": `${good}// 2\n` }, done()), writes({ "math.js": `${good}// 3\n` }, done())],
    });
    expect(run.stage).toBe("merged");
    const turns = provider.calls.filter(({ agent }) => agent === "planner");
    expect(turns.map(({ task }) => task.session)).toEqual([undefined, "planner-session"]);
  });

  it("does not leave changes behind when somebody else has to solve it", async () => {
    const { run, main, sample } = await play({
      reviewer: [() => blocking("a"), () => blocking("b"), () => fine],
      builder: [writes({ "math.js": good }), writes({ "math.js": `${good}// 1\n` }), writes({ "math.js": `${good}// 2\n` })],
      planner: [writes({ "math.js": bad, "left.js": "1\n" }, advice)],
    });
    expect(run.stage).toBe("merged");
    expect(git(sample.origin, "ls-tree", "--name-only", "main")).not.toContain("left.js");
    expect(main("math.js")).toContain("// 2");
  });
});

it("counts the retries of each step on their own, so a run that gets further goes on", async () => {
  const unmet = { ...testReport, criteria: [{ id: "C1", met: false, evidence: "It returned 7" }] };
  let turn = 0;
  const { run, host } = await play({
    tester: [writes({ [file]: acceptanceTest }, unmet), () => testReport],
    builder: [({ cwd }) => (write(cwd, { "math.js": turn++ === 0 ? bad : `${good}// ${turn}\n` }), buildReport)],
    reviewer: [() => blocking("a"), () => blocking("b"), () => blocking("c"), () => fine],
  });
  expect(run.stage).toBe("merged");
  expect(host.decisions.map(({ title }) => title)).toEqual(["Build this?", "Merge into main?"]);
});

describe("the whole suite", () => {
  const newTests = `node --test ${file}`;

  it("runs after the build and before the merge, and only the tester's own tests in between", async () => {
    const { run, host, suites } = await play({ tester: [writes({ [file]: acceptanceTest }, { ...testReport, newTests })] });
    expect(run.stage).toBe("merged");
    expect(suites).toBe(2);
    expect(host.lines).toContain(`Running ${newTests}`);
    expect(gatesOf(run).find(({ id }) => id === "tests")!.evidence).toBe("2 tests passed");
  });

  it("runs after all when the tester's command does not work", async () => {
    const { run, suites } = await play({ tester: [writes({ [file]: acceptanceTest }, { ...testReport, newTests: "no-such-runner" })] });
    expect(run.stage).toBe("merged");
    expect(suites).toBe(2);
  });

  it("runs once when nothing changes after it, and once more when a document does", async () => {
    const run = (words: object) => play({ tester: [writes({ [file]: acceptanceTest }, firstTest)], ...words }, { config: { testFirst: true }, files: { "README.md": "It adds.\n", "package.json": '{"type":"module"}', "math.js": "export const add = (a, b) => a + b;\n", [`test/math.test.js`]: acceptanceTest.replace("multiply(3, 4), 12", "add(3, 4), 7").replace("{ multiply }", "{ add }") } });
    const quiet = await run({});
    expect([quiet.run.stage, quiet.suites]).toEqual(["merged", 1]);
    // The builder ended with it, so it does not run alone again.
    expect(quiet.host.lines.filter((line) => line === `Running ${newTests}`)).toHaveLength(2);
    const documented = await run({ "docs-writer": [writes({ "README.md": "It multiplies.\n" }, { summary: "Updated" })] });
    expect([documented.run.stage, documented.suites]).toEqual(["merged", 2]);
  });

  it("says that a test is unstable when the code has not changed since it passed", async () => {
    // Fails each time that a second test file is there for the first time.
    const flaky = 'import { existsSync } from "node:fs";\nimport { test } from "node:test";\ntest("adds", () => { if (existsSync("test/multiply.test.js")) throw new Error("port in use"); });\n';
    const { run, provider, main } = await play(
      {
        tester: [writes({ [file]: acceptanceTest }, testReport), writes({ "test/math.test.js": weak }, testReport)],
      },
      { files: { "package.json": '{"type":"module"}', "math.js": "export const add = (a, b) => a + b;\n", "test/math.test.js": flaky }, config: { testFirst: false } },
    );
    expect(run.stage).toBe("merged");
    expect(provider.prompt("tester", 1)).toContain(`only these files have changed: ${file}. If they are not the cause, a test fails only sometimes`);
    expect(provider.count("builder")).toBe(1);
    expect(main("test/math.test.js")).toBe(weak.trim());
  });
});

it("keeps in mind that the user wants an old failure fixed, so that nobody has it removed as unasked for", async () => {
  const old = 'import { test } from "node:test";\nimport { add } from "../math.js";\ntest("adds", () => { if (add(1, 2) !== 3) throw new Error("old problem"); });\n';
  const { run, provider } = await play(
    {
      builder: [writes({ "math.js": bad.replace("a + b", "a - b") }), writes({ "math.js": good })],
      planner: [() => ({ ...advice, cause: "add subtracts.", isOld: true, fixes: [{ who: "builder", what: "Add." }] })],
    },
    { host: new ScriptedHost({ '"node --test" failed before this change too': "fix" }), files: { "package.json": '{"type":"module"}', "math.js": "export const add = (a, b) => a - b;\n", "test/math.test.js": old } },
  );
  expect(run.stage).toBe("merged");
  const request = 'Also put right that "node --test" fails, although it did before this change. The cause: add subtracts.';
  expect(run.requests).toEqual([request]);
  for (const agent of ["tester", "reviewer"]) expect(provider.prompt(agent, 0)).toContain(request);
});

describe("a program that hangs", () => {
  it("is stopped once it has printed nothing for a while", async () => {
    const { isStalled, output } = await runCommand("echo started; sleep 60", [], { cwd: "/", shell: true, quiet: { limit: 400 } });
    expect([isStalled, output]).toEqual([true, "started\n"]);
  });

  it("goes on while it prints, or while it waits for the user", async () => {
    const talks = await runCommand("for i in 1 2 3 4 5 6 7 8; do echo $i; sleep 0.2; done", [], { cwd: "/", shell: true, quiet: { limit: 1000 } });
    expect([talks.isStalled, talks.exitCode]).toEqual([undefined, 0]);
    const waits = await runCommand("sleep 1", [], { cwd: "/", shell: true, quiet: { limit: 200, isWaiting: () => true } });
    expect([waits.isStalled, waits.exitCode]).toEqual([undefined, 0]);
  });
});
