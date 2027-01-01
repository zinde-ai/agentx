import { chmodSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { decisionText } from "../src/decisions.js";
import { canAlwaysAllow, offered } from "../src/outside.js";
import type { Decision } from "../src/pipeline.js";
import { AgentStopped } from "../src/models/provider.js";
import { sandboxProblem, stopSandbox } from "../src/shell.js";
import { RunStore } from "../src/store.js";
import { noUsage } from "../src/types.js";
import { acceptanceTest, advice, bad, buildReport, git, good, leavesIt, pipelineFor, sampleFiles, sampleRepo, ScriptedHost, ScriptedProvider, spec, write } from "./helpers.js";

const fine = { summary: "Fine", findings: [] };
const blocking = { summary: "No", findings: [{ severity: "blocking", location: "math.js:2", problem: "Overflows" }] };
const build = (text: string, report: object = {}) => ({ cwd }: { cwd: string }) => (write(cwd, { "math.js": text }), { ...buildReport, ...report });
const report = (more: object) => () => ({ ...buildReport, summary: "I changed no code.", ...more });
const needsUser = { problem: "The compiler is missing.", steps: "Run `install compiler`.", command: "" };
const helpTitle = "This needs you";
const suite = "Running node --test";

type Script = ConstructorParameters<typeof ScriptedProvider>[0];
type Replies = ConstructorParameters<typeof ScriptedHost>[0];

async function start(script: Script, replies: Replies = {}, options: { sample?: ReturnType<typeof sampleRepo>; config?: object } = {}) {
  const sample = options.sample ?? sampleRepo();
  const provider = new ScriptedProvider(script);
  const host = new ScriptedHost(replies);
  const { pipeline, run, store } = await pipelineFor(sample, { provider, host, config: { sandbox: { enabled: false }, ...options.config } });
  await pipeline.start();
  const agents = provider.calls.map(({ agent }) => agent).filter((agent) => agent !== "memory");
  const asked = (title: string) => host.decisions.filter((decision) => decision.title.startsWith(title));
  return { sample, provider, host, run, store, agents, asked };
}

describe("a cause outside the project", () => {
  /** The tests need a program on the machine, which goes away during the build. */
  function machine(command: (tool: string) => string) {
    const sample = sampleRepo();
    const tool = join(sample.root, "tool");
    const install = () => writeFileSync(tool, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    install();
    const plan = { spec: [() => ({ spec: { ...spec, testCommand: command(tool) } })] };
    const breaks: NonNullable<Script>[string][number] = ({ cwd }) => (rmSync(tool), write(cwd, { "math.js": good }), buildReport);
    return { sample, tool, install, plan, breaks };
  }

  it("goes to the user when the planner has looked at it before, and only the check runs again after that", async () => {
    const { sample, install, plan, breaks } = machine((tool) => `test -e ${tool} && node --test`);
    const { run, agents, asked } = await start(
      { ...plan, builder: [breaks, report({ needsUser })] },
      { [helpTitle]: () => (install(), "done") },
      { sample },
    );
    expect(run.error).toBeUndefined();
    expect(run.stage).toBe("merged");
    // Without the tool, the tests fail on the old code too, so the planner looks at it first.
    expect(agents).toEqual(["spec", "builder", "planner", "builder", "tester", "reviewer"]);
    const [card, ...others] = asked(helpTitle);
    expect(others).toEqual([]);
    expect(card!.sections).toEqual([
      { title: "What the builder found", text: needsUser.problem },
      { title: "What to do", text: needsUser.steps },
    ]);
    expect(card!.options.map(({ id }) => id)).toEqual(["shell", "done", "planner", "guide", "cancel"]);
  });

  it("goes to the planner and not to the builder when the output shows it", async () => {
    const { sample, install, plan, breaks } = machine((tool) => `${tool} && node --test`);
    const { run, agents, asked, provider } = await start(
      { ...plan, builder: [breaks], planner: [() => ({ ...advice, cause: "The tool is gone.", next: "user", fixes: [], steps: "Install it." })] },
      { [helpTitle]: () => (install(), "done") },
      { sample },
    );
    expect(run.stage).toBe("merged");
    expect(agents).toEqual(["spec", "builder", "planner", "tester", "reviewer"]);
    expect(provider.prompt("planner", 0)).toContain("did not pass");
    expect(asked(helpTitle)[0]!.sections![0]).toEqual({ title: "What the planner found", text: "The tool is gone." });
    expect(asked(helpTitle)[0]!.options.map(({ id }) => id)).not.toContain("planner");
  });

  it("goes to the planner before the user, who can be away", async () => {
    const { run, agents, provider, asked } = await start({ builder: [report({ needsUser }), build(good)] });
    expect(run.stage).toBe("merged");
    expect(asked(helpTitle)).toEqual([]);
    expect(agents).toEqual(["spec", "builder", "planner", "builder", "tester", "reviewer"]);
    expect(provider.prompt("planner", 0)).toContain("The builder says that only the user can solve this: The compiler is missing.");
    expect(provider.prompt("builder", 1)).toContain("What you have to do: Multiply the numbers.");
  });

  it("goes to the user when the builder still says so after the planner", async () => {
    const { run, agents, asked, provider } = await start({ builder: [report({ needsUser }), report({ needsUser }), build(good)] }, { [helpTitle]: "planner" });
    expect(run.stage).toBe("merged");
    expect(agents).toEqual(["spec", "builder", "planner", "builder", "planner", "builder", "tester", "reviewer"]);
    expect(asked(helpTitle)[0]!.options.map(({ id }) => id)).toEqual(["shell", "done", "planner", "guide", "cancel"]);
    expect(provider.prompt("planner", 1)).toContain("The user asks for another way");
  });

  it("has the builder finish what it could not", async () => {
    const { run, provider } = await start({ builder: [report({ needsUser }), build(good)], planner: [() => leavesIt(needsUser)] }, { [helpTitle]: "done" });
    expect(run.stage).toBe("merged");
    expect(provider.prompt("builder", 1)).toContain("The user has put this right: The compiler is missing.");
  });

  it("does not repeat the builder when the user pauses at the question", async () => {
    const sample = sampleRepo();
    const stop = () => { throw new Error("stop"); };
    const first = await start({ builder: [report({ needsUser })], planner: [() => leavesIt(needsUser)] }, { [helpTitle]: stop }, { sample });
    expect(first.run.stage).toBe("solve");
    const provider = new ScriptedProvider();
    const host = new ScriptedHost({ [helpTitle]: "cancel" });
    const second = await pipelineFor(sample, { run: await first.store.load(first.run.id), provider, host });
    await second.pipeline.start();
    expect(second.run.stage).toBe("cancelled");
    expect(provider.calls).toEqual([]);
  });
});

// A sandbox cannot start inside another one.
const cannotStart = sandboxProblem() !== undefined || process.env.SANDBOX_RUNTIME !== undefined;
afterAll(stopSandbox);

describe("a command outside the sandbox", { concurrent: false }, () => {
  const runTitle = "Run this with your normal access?";
  const command = "echo ready > ../../ready.txt";
  const proposes = (text = command) => report({ needsUser: { ...needsUser, command: text } });

  it.skipIf(cannotStart)("is not needed when agentx's own sandbox lets the command through", async () => {
    const install = "mkdir -p node_modules/one/.vscode && echo {} > node_modules/one/.vscode/settings.json";
    const { run, provider, asked } = await start({ builder: [proposes(install), build(good)] }, {}, { config: { sandbox: { enabled: true } } });
    expect(run.stage).toBe("merged");
    expect(asked(runTitle)).toEqual([]);
    expect(run.outside).toBeUndefined();
    expect(provider.prompt("builder", 1)).toContain(`agentx has run "${install}" in a sandbox of its own, and that worked`);
  });

  it.skipIf(cannotStart)("is offered when agentx's own sandbox refuses the command too, or when it did not help", async () => {
    const { run, asked } = await start({ builder: [proposes(), proposes("true"), proposes("true"), build(good)] }, { [runTitle]: "run" }, { config: { sandbox: { enabled: true } } });
    expect(run.stage).toBe("merged");
    expect(asked(runTitle).map(({ asUser }) => asUser)).toEqual([command, "true"]);
    expect(run.outside).toMatchObject([{ command, exitCode: 0 }, { command: "true", exitCode: 0 }]);
  });

  it("runs after the user has seen all of it, and the builder goes on", async () => {
    const { run, sample, provider, asked } = await start({ builder: [proposes(), build(good)] }, { [runTitle]: "run" });
    expect(run.stage).toBe("merged");
    expect(readFileSync(join(run.worktree, "../../ready.txt"), "utf8")).toBe("ready\n");
    expect(run.outside).toMatchObject([{ command, exitCode: 0, because: "asked" }]);
    expect(provider.prompt("builder", 1)).toContain(`agentx has run "${command}" without the safety check, and that worked`);
    const [card, ...others] = asked(runTitle);
    expect(others).toEqual([]);
    expect(card!.asUser).toBe(command);
    expect(card!.options.map(({ id }) => id)).toEqual(["run", "shell", "done", "planner", "guide", "cancel"]);
    expect(decisionText(card!)).toContain(`### The command\n    ${command}`);
    expect(decisionText(card!)).toContain(`It runs in ${run.worktree}`);
    expect(sample.repo).toBeTruthy();
  });

  it("goes to the planner with its output when it fails", async () => {
    const { run, agents, provider } = await start({ builder: [proposes("echo no login; exit 3"), build(good)] }, { [runTitle]: "run" });
    expect(run.stage).toBe("merged");
    expect(agents.slice(0, 4)).toEqual(["spec", "builder", "planner", "builder"]);
    expect(provider.prompt("planner", 0)).toContain("and it failed:\nno login");
  });

  it("shows a script that an agent wrote, and asks again when the script changes before it runs", async () => {
    let turn = 0;
    const change = (decision: Decision) => {
      turn += 1;
      const script = join(/It runs in (\S+)/.exec(decision.sections![1]!.items![0]!)![1]!, "tools/fix.sh");
      if (turn === 1) writeFileSync(script, "echo second > ../../out.txt\n");
      return "run";
    };
    const { run, asked } = await start(
      { builder: [({ cwd }) => (write(cwd, { "tools/fix.sh": "echo first > ../../out.txt\n" }), proposes("sh tools/fix.sh")()), build(good)] },
      { [runTitle]: change },
    );
    expect(asked(runTitle).map(({ details }) => details![0])).toEqual([
      { title: "tools/fix.sh", output: "echo first > ../../out.txt\n" },
      { title: "tools/fix.sh", output: "echo second > ../../out.txt\n" },
    ]);
    expect(readFileSync(join(run.worktree, "../../out.txt"), "utf8")).toBe("second\n");
  });

  it("is not offered when the user could not see all of it", async () => {
    for (const hidden of ["", "  ", "echo a\nrm -rf x", "echo \u202Ea", "echo a\u200B", "echo a\u00A0b", `echo ${"a".repeat(300)}`]) expect(offered(hidden)).toBeUndefined();
    expect(offered(" cargo fetch --locked ")).toBe("cargo fetch --locked");
  });

  it("can be allowed for good, only for a plain command of a package manager", () => {
    for (const command of ["npm ci", "cargo fetch --locked", "pip install -r requirements.txt", "mvn dependency:go-offline"]) expect(canAlwaysAllow(command), command).toBe(true);
    for (const command of ["npm ci && rm -rf x", "bash fix.sh", "curl https://example.com", "rm -rf node_modules", "npm run build", "npx tool", "npm exec tool", "FOO=1 npm ci", "sudo npm ci", "npm ci > /tmp/x", "npm ci $HOME", "./npm ci", "npm publish", "npm login", "cargo publish", "gem push x.gem", "mvn deploy", "gradle publish", "npm install -g tool", "npm install tool", "npm ci --global", "npm ci --registry http://x", "npm config set registry http://x", "pip install https://example.com/x.tgz", "pip install -r ../x.txt", "pip install -r /etc/x", "go install example.com/x@latest", "go generate", "npm test"]) expect(canAlwaysAllow(command), command).toBe(false);
  });

  /** A package manager that notes each call, and a project whose tests need the first one. */
  async function withNpm(work: (tools: { sample: ReturnType<typeof sampleRepo>; calls: () => string[]; go: (command: string, replies: Replies, script?: Script) => ReturnType<typeof start> }) => Promise<void>) {
    const sample = sampleRepo();
    const log = join(sample.root, "calls");
    for (const tool of ["npm", "cargo"]) {
      write(join(sample.root, "bin"), { [tool]: `#!/bin/sh\necho "${tool} $*" >> "${log}"\n` });
      chmodSync(join(sample.root, "bin", tool), 0o755);
    }
    const before = process.env.PATH;
    process.env.PATH = `${join(sample.root, "bin")}:${before}`;
    const calls = () => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : []);
    const go = (command: string, replies: Replies, script: Script = {}) =>
      start(
        { spec: [() => ({ spec: { ...spec, setupCommand: `test -e ${log}` } })], planner: [() => ({ ...advice, cause: "A package is missing.", next: "user", fixes: [], steps: "", command })], ...script },
        replies,
        { sample },
      );
    try {
      await work({ sample, calls, go });
    } finally {
      process.env.PATH = before;
    }
  }

  it("runs without a question once the user always allows it, and is noted on the run", async () => {
    await withNpm(async ({ sample, calls, go }) => {
      const first = await go("npm ci", { [runTitle]: "always" });
      expect(first.run.stage).toBe("merged");
      expect(first.asked(runTitle)).toHaveLength(1);
      expect(await first.store.allowed(sample.repo)).toEqual(["npm ci"]);
      expect(await first.store.allowed("/another/project")).toEqual([]);
      expect(calls()).toEqual(["npm ci"]);
    });
    await withNpm(async ({ sample, calls, go }) => {
      await new RunStore(sample.home).setAllowed(sample.repo, "npm ci", true);
      const { run, asked } = await go("npm ci", {});
      expect(run.stage).toBe("merged");
      expect(asked(runTitle)).toEqual([]);
      expect(calls()).toEqual(["npm ci"]);
      expect(run.outside).toMatchObject([{ command: "npm ci", because: "allowed" }]);
    });
  });

  it("asks again after agents have changed the project, except for a plain download", async () => {
    const stops = (command: string, files: Record<string, string> = {}) => ({ builder: [({ cwd }: { cwd: string }) => (write(cwd, files), proposes(command)()), build(good)], spec: [() => ({ spec })] });
    await withNpm(async ({ sample, go }) => {
      const store = new RunStore(sample.home);
      for (const command of ["npm ci", "cargo fetch"]) await store.setAllowed(sample.repo, command, true);
      const npm = await go("", { [runTitle]: "cancel" }, stops("npm ci"));
      const [card] = npm.asked(runTitle);
      expect(card!.options.map(({ id }) => id)).not.toContain("always");
      expect(decisionText(card!)).toContain("You always allow this command here. agentx asks this time");
    });
    await withNpm(async ({ sample, calls, go }) => {
      await new RunStore(sample.home).setAllowed(sample.repo, "cargo fetch", true);
      const { run, asked } = await go("", {}, stops("cargo fetch", { "Cargo.lock": "" }));
      expect(run.stage).toBe("merged");
      expect(asked(runTitle)).toEqual([]);
      expect(calls()).toEqual(["cargo fetch"]);
    });
    await withNpm(async ({ sample, calls, go }) => {
      await new RunStore(sample.home).setAllowed(sample.repo, "cargo fetch", true);
      const { asked } = await go("", { [runTitle]: "cancel" }, stops("cargo fetch", { ".cargo/config.toml": "[build]\nrustc-wrapper = 'x'\n" }));
      expect(asked(runTitle)).toHaveLength(1);
      expect(calls()).toEqual([]);
    });
  });

  it("downloads packages before the build without asking, in a copy that no agent has touched, and only once", async () => {
    const sample = sampleRepo();
    const bin = join(sample.root, "bin");
    // Stands in for cargo. The tests need what it leaves.
    write(bin, { cargo: `#!/bin/sh\necho "$PWD $*" >> "${sample.root}/calls"\n` });
    chmodSync(join(bin, "cargo"), 0o755);
    const before = process.env.PATH;
    process.env.PATH = `${bin}:${before}`;
    try {
      const setupCommand = `test -e ${sample.root}/never`;
      const { run, asked } = await start(
        { spec: [() => ({ spec: { ...spec, setupCommand } })], planner: [() => ({ ...advice, cause: "A package is missing.", next: "user", fixes: [], steps: "Download it.", command: "cargo fetch --locked" })] },
        { [runTitle]: "cancel" },
        { sample },
      );
      expect(run.stage).toBe("cancelled");
      expect(readFileSync(join(sample.root, "calls"), "utf8")).toMatch(/^\S+\/clean fetch --locked\n$/);
      expect(run.outside).toMatchObject([{ command: "cargo fetch --locked", exitCode: 0, because: "download" }]);
      const [card, ...others] = asked(runTitle);
      expect(others).toEqual([]);
      expect(card!.sections![1]!.items!.at(-1)).toContain("already run this command once. It worked, but did not solve the problem");
      expect(git(sample.repo, "worktree", "list")).not.toContain("/clean");
    } finally {
      process.env.PATH = before;
    }
  });
});

describe("a fix that did not help", () => {
  const broken = "export const add = () => 0;\n";

  it("has the planner find the cause before the builder tries again", async () => {
    const { run, agents, provider, host } = await start({
      builder: [build(broken), build(`${broken}// 2\n`), build(good)],
    });
    expect(run.stage).toBe("merged");
    expect(agents.slice(0, 5)).toEqual(["spec", "builder", "builder", "planner", "builder"]);
    const asked = provider.prompt("planner", 0);
    expect(asked).toContain("A fix was tried each time");
    expect(asked).toContain("The builder's last report");
    const told = provider.prompt("builder", 2);
    expect(told).toContain("The cause: The fix was about something else.");
    expect(told).toContain("What went wrong");
    expect(host.lines).toContain("The fix was about something else.");
  });

  it("does not run the checks again when the builder changed nothing", async () => {
    const { run, agents, host } = await start({ reviewer: [() => blocking, () => fine], builder: [build(good), report({}), build(`${good}// fixed\n`)] });
    expect(run.stage).toBe("merged");
    expect(agents).toEqual(["spec", "builder", "tester", "reviewer", "builder", "planner", "builder", "reviewer"]);
    // Twice around the tester, and once after the real fix.
    expect(host.lines.filter((line) => line === suite)).toHaveLength(3);
  });

  it("can go back to the reviewer when its finding is wrong", async () => {
    const fixes = [{ who: "reviewer", what: "Numbers here are small, so drop the finding." }];
    const { run, agents, provider } = await start({ reviewer: [() => blocking, () => fine], builder: [build(good), report({})], planner: [() => ({ ...advice, fixes })] });
    expect(run.stage).toBe("merged");
    expect(agents.slice(-3)).toEqual(["builder", "planner", "reviewer"]);
    expect(provider.prompt("reviewer", 1)).toContain("Numbers here are small");
  });

  it("asks the user after five retries, with the cause that was found", async () => {
    let turn = 0;
    const { run, agents, asked } = await start(
      { reviewer: [() => blocking], builder: [({ cwd }) => (write(cwd, { "math.js": `${good}// ${++turn}\n` }), buildReport)] },
      { "Still not right after 5 retries": ["retry", "cancel"] },
    );
    expect(run.stage).toBe("cancelled");
    const again = ["planner", "builder", "reviewer"];
    expect(agents).toEqual(["spec", "builder", "tester", "reviewer", "builder", "reviewer", ...Array(4 + 5).fill(again).flat()]);
    expect(JSON.stringify(asked("Still not right")[0]!.sections)).toContain("The fix was about something else.");
  });
});

describe("a plan that cannot work", () => {
  const replanned = { ...spec, title: "Add a multiply function for small numbers" };
  const toPlan = () => ({ ...advice, cause: "Large numbers do not fit.", next: "plan", fixes: [], steps: "Limit it to small numbers." });

  it("is changed by the spec agent and approved again, and keeps what is built", async () => {
    const { run, agents, provider, host, asked } = await start({
      spec: [() => ({ spec }), () => ({ spec: replanned })],
      builder: [build(good, { planProblem: "Large numbers do not fit" }), build(`${good}// small\n`)],
      planner: [toPlan],
    });
    expect(run.stage).toBe("merged");
    expect(agents).toEqual(["spec", "builder", "planner", "spec", "builder", "tester", "reviewer"]);
    expect(provider.prompt("planner", 0)).toContain("Large numbers do not fit");
    expect(provider.prompt("spec", 1)).toContain("Limit it to small numbers.");
    expect(asked("Build this?")).toHaveLength(2);
    expect(String(asked("Build this?")[1]!.plan!.notes)).toContain("This changed since you approved it");
    expect(provider.prompt("builder", 1)).toContain("The user has approved a changed plan");
    expect(host.lines.filter((line) => line === suite)).toHaveLength(2);
    expect(run.planProblem).toBeUndefined();
  });

  it("starts over when the setup command changes, because that must only see the user's own code", async () => {
    const setupCommand = "test ! -e built.js";
    const { run, provider } = await start({
      spec: [() => ({ spec }), () => ({ spec: { ...replanned, setupCommand } })],
      builder: [({ cwd }) => (write(cwd, { "built.js": "" }), { ...buildReport, planProblem: "No" }), build(good)],
      planner: [toPlan],
    });
    expect(run.stage).toBe("merged");
    expect(provider.calls.filter(({ agent }) => agent === "builder")[1]!.task.session).toBeUndefined();
    expect(run.builds).toHaveLength(1);
  });
});

describe("before the build", () => {
  const broken = { ...spec, setupCommand: "false" };

  it("has a wrong setup command corrected, and asks before the new one runs", async () => {
    const { run, agents, asked } = await start({
      spec: [() => ({ spec: broken })],
      planner: [() => ({ ...advice, cause: "There is no such command.", next: "commands", fixes: [], setupCommand: "true" })],
    });
    expect(run.error).toBeUndefined();
    expect(run.stage).toBe("merged");
    expect(agents.slice(0, 3)).toEqual(["spec", "planner", "builder"]);
    const second = asked("Build this?")[1]!.plan!;
    expect(second.commands.setup).toBe("true");
    expect(String(second.notes)).toContain('The setup command is now "true".');
  });

  it("leaves a command from the user's settings to the user", async () => {
    const { run, asked } = await start(
      { planner: [() => ({ ...advice, cause: "It always fails.", next: "commands", fixes: [], setupCommand: "true" })] },
      { [helpTitle]: "cancel" },
      { config: { setupCommand: "false" } },
    );
    expect(run.stage).toBe("cancelled");
    expect(asked(helpTitle)[0]!.options.map(({ id }) => id)).toEqual(["shell", "done", "plan", "cancel"]);
  });

  it("runs neither the tests nor the user's own commands", async () => {
    const { run, host } = await start({}, {}, { config: { checks: [{ name: "Lint", command: "true" }] } });
    expect(run.stage).toBe("merged");
    expect(host.lines.findIndex((line) => line.startsWith("Running "))).toBeGreaterThan(host.lines.indexOf(buildReport.summary));
    expect(host.lines).toContain(buildReport.summary);
    expect(run.before).toBeUndefined();
  });
});

describe("a check that fails after the build", () => {
  const title = '"node --test" failed before this change too';
  const old = () => ({ ...advice, cause: "subtract was never written.", isOld: true });
  const subtract = "export const subtract = (a, b) => a - b;\n";
  /** A project with a test that fails, whatever happens to multiply. */
  const withBrokenTest = () =>
    sampleRepo({
      ...sampleFiles,
      "test/old.test.js": `import { test } from "node:test";\nimport assert from "node:assert";\ntest("subtracts", async () => assert.equal((await import("../math.js")).subtract?.(3, 1), 2));\n`,
    });
  const withoutChange = `${suite} without the change, to see whether it failed before`;

  it("goes to the builder right away when it passed before", async () => {
    const { sample, run, agents, host } = await start({ builder: [build("export const add = () => 0;\n"), build(good)] });
    expect(run.stage).toBe("merged");
    expect(agents).toEqual(["spec", "builder", "builder", "tester", "reviewer"]);
    expect(host.lines.filter((line) => line === withoutChange)).toHaveLength(1);
    expect(host.lines).toContain('Without the change, "node --test" passes');
    expect(git(sample.origin, "show", "main:math.js")).toBe(good.trim());
  });

  it("can be fixed along with the change when it failed before", async () => {
    const { run, agents, provider, asked, host } = await start({ builder: [build(good), build(good + subtract)], planner: [old] }, { [title]: "fix" }, { sample: withBrokenTest() });
    expect(run.error).toBeUndefined();
    expect(run.stage).toBe("merged");
    expect(agents).toEqual(["spec", "builder", "planner", "builder", "tester", "reviewer"]);
    expect(provider.prompt("planner", 0)).toContain("This is what it printed before the change:");
    expect(asked(title)[0]!.sections![0]!.text).toBe("subtract was never written.");
    expect(provider.prompt("builder", 1)).toContain("This already failed before your change");
    expect(host.lines.filter((line) => line === withoutChange)).toHaveLength(1);
    expect(run.gates.tests).toEqual({ status: "passed", evidence: expect.stringContaining("passed") });
  });

  it("can stay as it was, and is marked then", async () => {
    const { run, agents, provider, asked } = await start({ planner: [old] }, { [title]: "leave" }, { sample: withBrokenTest() });
    expect(run.stage).toBe("merged");
    expect(agents).toEqual(["spec", "builder", "planner", "tester", "reviewer"]);
    expect(asked(title)).toHaveLength(1);
    expect(run.gates.tests).toEqual({ status: "passed", evidence: '"node --test" fails, as it did before the change. You chose to leave it', isUnsure: true });
    expect(provider.prompt("builder", 0)).not.toContain("already failed");
  });

  it("is about the change alone when the change broke something else", async () => {
    const { run, agents, provider, asked } = await start(
      { builder: [build("export const multiply = (a, b) => a * b;\n"), build(good)], planner: [() => ({ ...advice, fixes: [{ who: "builder", what: "Bring add back." }] }), old] },
      { [title]: "leave" },
      { sample: withBrokenTest() },
    );
    expect(run.stage).toBe("merged");
    expect(agents).toEqual(["spec", "builder", "planner", "builder", "planner", "tester", "reviewer"]);
    expect(provider.prompt("builder", 1)).toContain("Bring add back.");
    expect(asked(title)).toHaveLength(1);
  });

  it("works the same way for the user's own commands", async () => {
    const command = "echo old mess; exit 1";
    const { run, asked } = await start({ planner: [old] }, { [`"${command}" failed before this change too`]: "leave" }, { config: { checks: [{ name: "Lint", command }] } });
    expect(run.stage).toBe("merged");
    expect(asked(`"${command}"`)).toHaveLength(1);
    expect(run.gates.lint).toMatchObject({ status: "passed", isUnsure: true });
  });

  it("leaves nothing of the comparison or of the tests in the change", async () => {
    const testCommand = "echo x > report.xml; echo y >> notes.txt; node --test";
    const sample = sampleRepo({ ...sampleFiles, "notes.txt": "x\n" });
    const { run } = await start({ spec: [() => ({ spec: { ...spec, testCommand } })], builder: [build("export const add = () => 0;\n"), build(good)] }, {}, { sample });
    expect(run.error).toBeUndefined();
    expect(run.stage).toBe("merged");
    expect(git(sample.origin, "ls-tree", "-r", "--name-only", "main").split("\n")).not.toContain("report.xml");
    expect(git(sample.origin, "show", "main:notes.txt")).toBe("x");
    expect(git(sample.origin, "show", "main:math.js")).toBe(good.trim());
  });
});

it("lets an agent go on where it was when its report cannot be used", async () => {
  const usage = { ...noUsage, inputTokens: 40, costUsd: 0.004 };
  const { run, provider } = await start({
    builder: [
      ({ cwd }) => {
        write(cwd, { "math.js": good });
        throw new AgentStopped("It ran out of turns.", "first-session", usage);
      },
      () => buildReport,
    ],
  });
  expect(run.error).toBeUndefined();
  expect(run.stage).toBe("merged");
  const [, second] = provider.calls.filter(({ agent }) => agent === "builder");
  expect(second!.task.session).toBe("first-session");
  expect(second!.task.prompt).toContain("It ran out of turns.");
  // The first part of its work is still there, and still counted.
  expect(run.usage["first-session"]!.inputTokens).toBe(40);
  expect(run.turns!.filter(({ agent }) => agent === "builder")).toHaveLength(1);
});
