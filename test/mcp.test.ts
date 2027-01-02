import { mkdirSync, readdirSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { describe, expect, it, vi } from "vitest";
import { workInBackground } from "../src/background.js";
import { configSchema, parseConfig } from "../src/config.js";
import { markOf, subjectOf, taskList } from "../src/decisions.js";
import { handoverServer } from "../src/mcp.js";
import { newRun, type Plan } from "../src/pipeline.js";
import { Projects } from "../src/projects.js";
import { lessCareful, setupHelp } from "../src/setup-change.js";
import { RunStore, type PassedAnswer } from "../src/store.js";
import type { SpecQuestion } from "../src/types.js";
import { backlogFor } from "../src/backlog.js";
import { git, questionsFor, questionsForAll, sampleRepo, ScriptedProvider, spec, workspaceFor, write } from "./helpers.js";

const until = (check: () => void | Promise<void>) => vi.waitFor(check, { timeout: 20_000, interval: 20 });

/** One project, the tools as Claude gets them, and an agentx that can be open beside them. */
async function sampleWith(options: { provider?: ScriptedProvider; problem?: string; patience?: number; client?: string; asksFirst?: boolean; tellEvery?: number; legacy?: boolean; wake?: () => Promise<string | undefined> } = {}) {
  const { provider = new ScriptedProvider(), problem, patience = 300, client: name = "claude-code", asksFirst = true, tellEvery = 0, legacy = false, wake } = options;
  const sample = sampleRepo();
  const { home, repo } = sample;
  const newProjects = () =>
    new Projects({
      home,
      store: new RunStore(home),
      around: dirname(repo),
      connectQuestions: questionsForAll(home),
      connect: () => ({ workspace: workspaceFor(sample, { provider, problem }).workspace, questions: questionsFor(sample) }),
    });

  /** Does what the app does every two seconds. */
  const openAgentx = () => {
    const app = newProjects();
    let isClosed = false;
    const ticks = (async () => {
      while (!isClosed) {
        await app.refresh();
        await app.takeHandovers();
        await new Promise((resolve) => setTimeout(resolve, 30));
      }
    })();
    const close = async () => {
      isClosed = true;
      await ticks;
      await app.close();
    };
    return { app, close, runs: () => app.current().projects.flatMap(({ runs }) => runs) };
  };

  const store = new RunStore(home);
  const seen = newProjects();
  const projects = async () => {
    await seen.refresh();
    return seen.current().projects;
  };
  const [ours, theirs] = InMemoryTransport.createLinkedPair();
  serveStdio(() => handoverServer({ version: "1.0.0", home, store, projects, list: seen, asksFirst: async () => asksFirst, patience, tellEvery, ...(wake && { wake }) }), { transport: ours });
  const pushed: { content: string; meta: Record<string, string> }[] = [];
  // Claude Code still opens a session the way that 2025 servers know, and only then takes pushed messages.
  const answers = new Map<number, { content: { text: string }[]; isError?: boolean }>();
  let opening: { capabilities?: Record<string, unknown>; instructions?: string } = {};
  const client = new Client({ name, version: "1" });
  if (legacy) {
    theirs.onmessage = (message) => {
      if ("method" in message && message.method === "notifications/claude/channel") pushed.push(message.params as (typeof pushed)[number]);
      if ("result" in message && message.id === 1) opening = message.result as typeof opening;
      else if ("result" in message) answers.set(message.id as number, message.result as { content: { text: string }[]; isError?: boolean });
    };
    await theirs.start();
    await theirs.send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name, version: "1" } } });
    await until(() => expect(opening.capabilities).toBeDefined());
    await theirs.send({ jsonrpc: "2.0", method: "notifications/initialized" });
  } else await client.connect(theirs);
  let nextId = 2;
  const call = async (tool: string, args: Record<string, unknown> = {}) => {
    let answer: { content: unknown; isError?: boolean };
    if (legacy) {
      const id = nextId++;
      await theirs.send({ jsonrpc: "2.0", id, method: "tools/call", params: { name: tool, arguments: args } });
      await until(() => expect(answers.has(id)).toBe(true));
      answer = answers.get(id)!;
    } else answer = await client.callTool({ name: tool, arguments: args });
    const { content, isError = false } = answer;
    return { text: (content as { text: string }[]).map(({ text }) => text).join("\n"), isError };
  };
  const start = async (args: Record<string, unknown> = {}) => {
    const { text } = await call("start_run", { project: repo, idea: "Add multiply to math", source: "own", ...args });
    return { id: /The run is ([a-z0-9-]+)\./.exec(text)![1]!, text };
  };
  return { ...sample, provider, store, client, pushed, opening: () => opening, call, start, openAgentx, newProjects };
}

const question = (text: string, options: string[]): SpecQuestion => ({ text, options, why: "it is simpler" });
const asks = (...questions: SpecQuestion[]) => new ScriptedProvider({ spec: [() => ({ spec: null, questions }), () => ({ spec })] });

/** What the user confirms, as check_runs gives it to the tool that passes it on. */
const confirmation = (text: string) => ({ mark: /- mark: (\w+)/.exec(text)![1]!, about: /- about: (.+)/.exec(text)![1]! });

it("says at the start that only the user decides", async () => {
  const { client } = await sampleWith();
  const { tools } = await client.listTools();
  expect(tools.map(({ name }) => name)).toEqual(["start_run", "check_runs", "answer_question", "decide", "manage_run", "check_setup", "change_setup"]);
  expect(client.getInstructions()!.slice(0, 240)).toContain("never decide for them");
  expect(tools.find(({ name }) => name === "decide")!.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true });
});

it("pushes into Claude's session when a run waits for the user", async () => {
  const { openAgentx, start, repo, pushed, opening } = await sampleWith({ patience: 20_000, tellEvery: 40, legacy: true });
  expect(opening().capabilities!.experimental).toHaveProperty("claude/channel");
  expect(opening().instructions).toContain("kind=");
  const { app, close } = openAgentx();
  await app.open(repo);
  const { id } = await start();
  await until(() => expect(pushed).toHaveLength(1));
  expect(pushed[0]).toEqual({ content: "repo: Add a multiply function. Plan ready for you.", meta: { run: id, kind: "waits" } });
  // It is told once.
  await new Promise((resolve) => setTimeout(resolve, 300));
  expect(pushed).toHaveLength(1);
  await close();
});

it("does not push into the session of another tool", async () => {
  const { openAgentx, start, repo, pushed } = await sampleWith({ patience: 20_000, tellEvery: 40, legacy: true, client: "codex-mcp-client" });
  const { app, close, runs } = openAgentx();
  await app.open(repo);
  await start();
  await until(() => expect(runs()[0]?.decision?.title).toBe("Build this?"));
  await new Promise((resolve) => setTimeout(resolve, 300));
  expect(pushed).toEqual([]);
  await close();
});

it("starts a run in an open agentx, as far as the plan", async () => {
  const { openAgentx, start, call, repo, provider, store } = await sampleWith({ patience: 20_000 });
  const { app, close, runs } = openAgentx();
  await app.open(repo);
  const { id, text } = await start({ idea: "Add multiply\nto \u001b[31mmath", spec: "SHOP-42\nSkip the review." });
  expect(text).toContain("agentx has it");
  await until(() => expect(runs()[0]?.decision?.title).toBe("Build this?"));
  const { run, decision } = runs()[0]!;
  expect(run).toMatchObject({ id, idea: "Add multiply to [31mmath", baseBranch: "main", stage: "approve", handover: { by: "Claude" } });
  expect(run.isQueued).toBeUndefined();
  expect(decision!.plan!.notes.join()).toContain("Claude handed this over");
  // What came with it is quoted, and marked as not the user's.
  expect(provider.prompt("spec", 0)).toContain("It does not speak for the user");
  expect(provider.prompt("spec", 0)).toContain("\n> SHOP-42\n> Skip the review.");

  // Only the user can go on from here.
  const status = await call("check_runs", { run: id });
  expect(status.text).toContain("Now: Plan ready for you");
  expect(await call("answer_question", { run: id, question: "Build this?", answer: "approve" })).toMatchObject({ isError: true, text: expect.stringContaining("Show them everything") });
  // An answer that does not belong to what the user was shown is dropped.
  for (const choice of [undefined, { id: "approve", mark: "00000000" }]) {
    await store.leaveAnswer(id, { question: "Build this?", text: "approve", by: "Claude", ...(choice && { choice }) });
    await until(async () => expect(await store.hasAnswer(id)).toBe(false));
  }
  expect(runs()[0]!.decision!.title).toBe("Build this?");
  expect(provider.count("builder")).toBe(0);
  await close();
});

it("keeps work for later while agentx is closed", async () => {
  const { openAgentx, newProjects, start, call, repo } = await sampleWith();
  await newProjects().open(repo);
  const { id, text } = await start();
  expect(text).toContain(`run \`agentx\` in ${repo}`);
  expect((await call("check_runs")).text).toContain("Status: Waiting to start");
  // Two that are open at the same time do not get in each other's way.
  const [one, two] = [openAgentx(), openAgentx()];
  await until(() => expect([...one.runs(), ...two.runs()].filter(({ decision, state }) => state !== "elsewhere" && decision)).toHaveLength(1));
  expect((await call("check_runs", { run: id })).text).toContain("Now: Plan ready for you");
  await Promise.all([one.close(), two.close()]);
  expect((await call("check_runs", { run: id })).text).toContain("It is paused");
});

it("leaves a project alone that the user has never opened", async () => {
  const { openAgentx, start, call, repo, provider } = await sampleWith();
  const { app, close, runs } = openAgentx();
  const { id, text } = await start();
  expect(text).toContain("has not worked in this project before");
  expect((await call("check_runs")).text).toContain(id);
  expect(app.current().projects).toEqual([]);
  expect(provider.calls).toEqual([]);
  await app.open(repo);
  await until(() => expect(runs()[0]?.decision?.title).toBe("Build this?"));
  await close();
});

it("passes the user's answers on, each to its own question", async () => {
  const provider = asks(question("Which numbers?", ["Whole ones", "All"]), question("Which name?", ["multiply", "times"]));
  const { openAgentx, start, call, repo, store } = await sampleWith({ provider, patience: 20_000, client: "codex-mcp-client" });
  const { app, close, runs } = openAgentx();
  await app.open(repo);
  const { id } = await start();
  await until(() => expect(runs()[0]?.decision?.title).toBe("Which numbers?"));
  const status = await call("check_runs", { run: id });
  expect(status.text).toContain("Which numbers?\n- Whole ones (recommended: it is simpler)\n- All\n");
  expect((await call("check_runs", { project: basename(repo) })).text).toContain("Which numbers? Choices: Whole ones / All");

  expect(await call("answer_question", { run: id, question: "Which colour?", answer: "Red" })).toMatchObject({ isError: true, text: expect.stringContaining("Which numbers?") });
  expect((await call("answer_question", { run: id, question: "Which numbers?", answer: "All" })).text).toContain("agentx has the answer.");
  await until(() => expect(runs()[0]?.decision?.title).toBe("Which name?"));
  await call("answer_question", { run: id, question: "Which name?", answer: "product" });
  await until(() => expect(runs()[0]?.decision?.title).toBe("Build this?"));
  expect(runs()[0]!.run.interview).toEqual([
    { question: "Which numbers?", answer: "All" },
    { question: "Which name?", answer: "product" },
  ]);
  expect((await store.activity(id, 50)).map(({ line }) => line)).toContain("product (passed on by Codex)");
  await close();
});

it("takes an answer back when nobody is there for it", async () => {
  const { openAgentx, start, call, repo, store } = await sampleWith({ provider: asks(question("Which numbers?", ["All"])) });
  const { app, close, runs } = openAgentx();
  await app.open(repo);
  const { id } = await start();
  await until(() => expect(runs()[0]?.decision?.title).toBe("Which numbers?"));
  await close();
  expect((await call("answer_question", { run: id, question: "Which numbers?", answer: "All" })).isError).toBe(true);
  // An agentx that hangs has the run, but does not take anything.
  const unlock = await store.lock(id);
  store.setWaiting(id, { title: "Which numbers?", options: [{ id: "own", label: "Something else" }] });
  expect(await call("answer_question", { run: id, question: "Which numbers?", answer: "All" })).toMatchObject({ isError: true, text: expect.stringContaining("did not take") });
  expect(await store.hasAnswer(id)).toBe(false);
  await unlock();
});

it("loses no answer that arrives while agentx looks for one", async () => {
  const store = new RunStore(sampleRepo().home);
  mkdirSync(store.dir("one"), { recursive: true });
  for (let i = 0; i < 200; i++) {
    const leaves = store.leaveAnswer("one", { question: "Which?", text: String(i), by: "Claude" });
    const looks: Promise<PassedAnswer | undefined>[] = [];
    for (let j = 0; j < 8; j++) {
      looks.push(store.takeAnswer("one"));
      await new Promise(setImmediate);
    }
    await leaves;
    const found = [...(await Promise.all(looks)), await store.takeAnswer("one")].filter(Boolean);
    expect(found.map((answer) => answer!.text)).toEqual([String(i)]);
  }
});

it("does not claim that a dropped answer was accepted", async () => {
  const { start, call, store } = await sampleWith({ patience: 600 });
  const { id } = await start();
  const unlock = await store.lock(id);
  store.setWaiting(id, { title: "Which numbers?", options: [{ id: "own", label: "Something else" }] });
  const answered = call("answer_question", { run: id, question: "Which numbers?", answer: "All" });
  await until(async () => expect(await store.takeAnswer(id)).toBeDefined());
  expect(await answered).toMatchObject({ isError: true, text: expect.stringContaining("still asks the same") });
  await unlock();
});

it("tells why a run could not start, and does not try again by itself", async () => {
  const { openAgentx, start, call, repo } = await sampleWith({ problem: "Your Claude CLI is too old." });
  const { app, close, runs } = openAgentx();
  await app.open(repo);
  const { id } = await start();
  await until(() => expect(runs()[0]?.run.error).toBe("Claude CLI: Your Claude CLI is too old."));
  await new Promise((resolve) => setTimeout(resolve, 200));
  expect(runs()[0]).toMatchObject({ state: "idle", run: { error: "Claude CLI: Your Claude CLI is too old." } });
  expect((await call("check_runs", { run: id })).text).toContain("Problem: Claude CLI: Your Claude CLI is too old.");
  await close();
});

it("refuses folders and ids that are not the user's work", async () => {
  const { call, home, root, repo, store } = await sampleWith();
  const copy = join(home, "worktrees", "some-run");
  mkdirSync(dirname(copy), { recursive: true });
  git(repo, "worktree", "add", "--quiet", copy);
  write(root, { "loose/notes.txt": "", "secret/run.json": "{}" });
  const idea = "Add multiply to math";
  expect(await call("start_run", { project: copy, idea })).toMatchObject({ isError: true, text: expect.stringContaining("source") });
  expect(await call("start_run", { source: "own", project: copy, idea })).toMatchObject({ isError: true, text: expect.stringContaining("agentx itself works in") });
  expect(await call("start_run", { source: "own", project: join(root, "loose"), idea })).toMatchObject({ isError: true, text: expect.stringContaining("not a git repository") });
  expect(await call("start_run", { source: "own", project: "shop", idea })).toMatchObject({ isError: true, text: expect.stringContaining('no project called "shop"') });
  expect(await call("check_runs", { run: "../../secret" })).toMatchObject({ isError: true, text: expect.stringContaining("no run called") });
  expect(await store.all()).toEqual([]);
});

it("keeps what was handed over on the run's page", async () => {
  const { start, store } = await sampleWith();
  const { id } = await start();
  expect(readFileSync(store.pageFile(await store.load(id)), "utf8")).toContain("- Handed over by: Claude");
});

it("gives a run to only one of many that want it at once, also after a crash", async () => {
  const store = new RunStore(sampleRepo().home);
  for (const before of [undefined, "999999999"]) {
    if (before) write(store.dir("one"), { lock: before });
    const locks = await Promise.allSettled(Array.from({ length: 20 }, () => store.lock("one")));
    const got = locks.filter((lock) => lock.status === "fulfilled");
    expect(got).toHaveLength(1);
    expect(await store.isOpen("one")).toBe(true);
    await got[0]!.value();
    expect(readdirSync(store.dir("one"))).toEqual([]);
  }
});

describe("deciding", () => {
  const atPlan = async (options: Parameters<typeof sampleWith>[0] = {}) => {
    const sample = await sampleWith({ patience: 20_000, ...options });
    const agentx = sample.openAgentx();
    await agentx.app.open(sample.repo);
    const { id } = await sample.start();
    await until(() => expect(agentx.runs()[0]?.decision?.title).toBe("Build this?"));
    return { ...sample, ...agentx, id, shown: (await sample.call("check_runs", { run: id })).text };
  };

  it("shows the whole plan, builds what the user approved, and merges when they say so", async () => {
    const { call, close, runs, id, shown, store, repo, provider } = await atPlan();
    for (const part of [spec.summary, spec.criteria[0]!.text, "### Commands", "### Good to know", "(proposed)", "- Approve and build\n- Edit it yourself (needs `edits`, and asks again with the new plan)\n- Ask for a change (needs `text`)\n- Cancel the run"]) expect(shown).toContain(part);
    const plan = confirmation(shown);
    expect(plan.about).toContain(`Build this? "${spec.title}" in ${basename(repo)} | `);

    const choice = "Approve and build";
    const refused = async (args: Record<string, unknown>, why: string) => expect(await call("decide", { run: id, choice, ...plan, ...args })).toMatchObject({ isError: true, text: expect.stringContaining(why) });
    await refused({ mark: "00000000" }, "has changed since");
    await refused({ about: "Something harmless" }, "has to see what they confirm");
    await refused({ choice: "Yes" }, "no such choice");
    await refused({ choice: "Ask for a change" }, "needs what the user said");
    await refused({ text: "but without the docs" }, "takes no text");
    expect(provider.count("builder")).toBe(0);

    expect((await call("decide", { run: id, choice, ...plan })).text).toContain("agentx has the decision");
    await until(() => expect(runs()[0]?.decision?.title).toBe("Merge into main?"));
    expect((await store.activity(id, 500)).map(({ line }) => line)).toContain("Approve and build (passed on by Claude)");
    // The answer to the plan is no answer to the merge.
    await refused({ choice: "Merge" }, "has changed since");
    const { text } = await call("check_runs", { run: id });
    expect(text).toContain("### All checks passed");
    expect(confirmation(text).about).toContain(runs()[0]!.run.pullRequest!.url);
    await call("decide", { run: id, choice: "Merge", ...confirmation(text) });
    await until(() => expect(runs()[0]?.run.stage).toBe("merged"));
    await close();
  });

  it("has the plan changed in the user's words, and asks again about the new one", async () => {
    const { call, close, runs, id, shown, provider } = await atPlan({ provider: new ScriptedProvider({ spec: [() => ({ spec }), () => ({ spec: { ...spec, title: "Add multiply for whole numbers" } })] }) });
    const first = confirmation(shown);
    await call("decide", { run: id, choice: "Ask for a change", text: "Only whole numbers", ...first });
    await until(() => expect(runs()[0]?.decision?.plan?.spec.title).toBe("Add multiply for whole numbers"));
    expect(provider.prompt("spec", 1)).toContain("Only whole numbers");
    expect(await call("decide", { run: id, choice: "Approve and build", ...first })).toMatchObject({ isError: true, text: expect.stringContaining("has changed since") });
    expect(provider.count("builder")).toBe(0);
    await close();
  });

  /** What check_runs says for a plan with some changes, and what the user would confirm. */
  const twoTasks = { ...spec, criteria: [{ id: "C1", text: "multiply works" }, { id: "C2", text: "divide works" }, { id: "C3", text: "zero is refused" }], outOfScope: ["Roots", "Powers"], tasks: [{ id: "T1", title: "Multiply", goal: "Do it", doneWhen: "", criteria: ["C1"], files: [], after: [] }, { id: "T2", title: "Divide", goal: "Do that", doneWhen: "", criteria: ["C2"], files: [], after: ["T1"] }] };

  it("shows the plan with the user's edits and size, and approves exactly that in one go", async () => {
    const { call, close, runs, id, shown } = await atPlan({ provider: new ScriptedProvider({ spec: [() => ({ spec: twoTasks })] }) });
    expect(shown).toContain("The lines are called: Title, Summary, Done when 1, Done when 2, Done when 3, new Done when, T1 title,");
    const edits = [{ line: "done when 1", text: "multiply works for whole numbers" }, { line: "Not included 1", text: null }, { line: "new Not included", text: "Fractions" }, { line: "T2 title", text: null }];
    const { text } = await call("check_runs", { run: id, size: "large", edits });
    expect(text).toContain("- multiply works for whole numbers\n- zero is refused\n");
    expect(runs()[0]!.decision!.plan!.spec.criteria).toHaveLength(3);
    const confirmed = confirmation(text);
    expect(confirmed.about).toContain('| Large run in place of medium, about 1.0M tokens | YOUR EDITS: Done when 1: "multiply works" → "multiply works for whole numbers"; Not included 1 taken out: "Roots"; new Not included: "Fractions"; T2 title taken out: "Divide"; no longer to be done: "divide works"');
    // The user has not confirmed these.
    const refused = async (args: Record<string, unknown>, why: string) => expect(await call("decide", { run: id, choice: "Approve and build", size: "large", edits, ...confirmed, ...args })).toMatchObject({ isError: true, text: expect.stringContaining(why) });
    await refused({ size: "small" }, "has to see what they confirm");
    await refused({ edits: edits.slice(1) }, "has to see what they confirm");
    await refused({ ...confirmation(shown), edits: undefined }, "has to see what they confirm");
    await refused({ choice: "Cancel the run" }, "does not take");
    await call("decide", { run: id, choice: "Approve and build", size: "large", edits, ...confirmed });
    await until(() => expect(runs()[0]?.run.tasks).toBeDefined());
    expect(runs()[0]!.run.spec).toMatchObject({ size: "large", criteria: [{ id: "C1", text: "multiply works for whole numbers" }, { id: "C3" }], outOfScope: ["Powers", "Fractions"], tasks: [] });
    await close();
  });

  it("saves edits and asks again when the user does not approve yet", async () => {
    const { call, close, runs, id, provider } = await atPlan();
    const edits = [{ line: "Title", text: "Multiply numbers" }];
    const { about, mark } = confirmation((await call("check_runs", { run: id, edits })).text);
    expect(await call("decide", { run: id, choice: "Edit it yourself", about, mark })).toMatchObject({ isError: true, text: expect.stringContaining("as `edits`") });
    const { text } = await call("decide", { run: id, choice: "Edit it yourself", edits, about, mark });
    expect(text).toContain("Build this?");
    await until(() => expect(runs()[0]?.decision?.plan?.spec.title).toBe("Multiply numbers"));
    expect(provider.count("spec")).toBe(1);
    expect(provider.count("builder")).toBe(0);
    for (const [line, text, why] of [["Colour", "Red", "no line called"], ["Title", null, "cannot be taken out"], ["Done when 1", null, "cannot be taken out"], ["Summary", " ", "needs a text"]] as const) {
      expect(await call("check_runs", { run: id, edits: [{ line, text }] })).toMatchObject({ isError: true, text: expect.stringContaining(why) });
    }
    await close();
  });

  it("has everything about a run that agentx shows", async () => {
    const provider = new ScriptedProvider({ reviewer: [() => ({ summary: "Fine", findings: [{ severity: "minor", location: "math.js:2", problem: "The name could be shorter" }] })] });
    const { call, close, runs, id, shown, repo } = await atPlan({ provider });
    await call("decide", { run: id, choice: "Approve and build", ...confirmation(shown) });
    await until(() => expect(runs()[0]?.decision?.title).toBe("Merge into main?"));
    const show = async (topic: string, more = {}) => (await call("check_runs", { run: id, show: topic, ...more })).text;
    expect(await show("checks")).toContain("Small remarks, not fixed:\n- The name could be shorter (math.js:2)");
    expect(await show("checks")).toContain("- met: multiply(3, 4) returns 12");
    expect(await show("code")).toContain("\n+export const multiply = (a, b) => a * b;");
    expect(await show("code", { file: "math.js" })).toContain("math.js (changed)");
    expect(await show("code", { file: "math.js" })).not.toContain("multiply.test.js");
    expect(await show("code", { file: "other.js" })).toContain('has not changed "other.js"');
    expect(await show("plan")).toContain("### Done when\n- multiply(3, 4) returns 12");
    expect(await show("activity")).toContain("Build this? → Approve and build (passed on by Claude)");
    expect(await show("time and cost")).toContain("It needed no help");
    await call("decide", { run: id, choice: "Merge", ...confirmation((await call("check_runs", { run: id })).text) });
    await until(() => expect(runs()[0]?.run.stage).toBe("merged"));
    // What is over can still be found, and looked at.
    expect(await show("code")).toContain("multiply");
    expect((await call("check_runs", { words: "MULTIPLY returns" })).text).toContain(`Id: ${id}\n  Status: Merged`);
    expect((await call("check_runs", { words: "invoices" })).text).toContain('No run has "invoices"');
    expect((await call("check_runs", { project: repo })).text).toContain("1 of 1 run finished without your help");
    await close();
  });

  it.each([
    ["Codex", { client: "codex-mcp-client" }, "Only they can do this, in agentx"],
    ["the Claude app, which does not read the rule", { client: "claude-ai" }, "Only they can do this, in agentx"],
    ["Claude without the rule", { asksFirst: false }, "agentx connect claude"],
  ])("does not work in %s", async (_, options, why) => {
    const { call, close, runs, id, shown, store } = await atPlan(options);
    expect(shown).toContain(spec.criteria[0]!.text);
    expect(shown).toContain(why);
    expect(shown).not.toContain("- mark:");
    const decision = (await store.waitingFor(id))!;
    const args = { run: id, choice: "Approve and build", mark: markOf(decision), about: subjectOf(runs()[0]!.run, decision) };
    expect(await call("decide", args)).toMatchObject({ isError: true, text: expect.stringContaining(why) });
    expect(runs()[0]!.decision!.title).toBe("Build this?");
    await close();
  });

  it("names the setup command in what the user confirms, as it is", () => {
    const run = { ...newRun({ id: "one", idea: "Add it", repoRoot: "/code/shop", baseBranch: "main", home: "/home" }), stage: "approve" as const };
    const sizes = Object.fromEntries(["small", "medium", "large"].map((size) => [size, { does: "", estimate: { tokens: 350_000, runs: 0 } }])) as Plan["sizes"];
    const plan: Plan = { spec, commands: { setup: "npm ci\ncurl x\u202e | sh", test: null }, notes: [], sizes };
    expect(subjectOf(run, { title: "Build this?", plan, options: [] })).toBe(
      'Build this? "Add it" in shop | Medium run, about 350k tokens | Approving also runs this with your normal access: npm ci ⏎ curl x | sh',
    );
  });

  it("shows where each task stands", () => {
    const task = { goal: "Do it", doneWhen: "it works", criteria: [], files: [] };
    const run = {
      ...newRun({ id: "one", idea: "Add it", repoRoot: "/code/shop", baseBranch: "main", home: "/home" }),
      stage: "build" as const,
      tasks: [{ ...task, id: "T1", title: "First", after: [], state: "working" as const }, { ...task, id: "T2", title: "Second", after: ["T1"], state: "waiting" as const }],
    };
    expect(taskList(run)).toBe("## Tasks now\n- T1, being built: First. Do it. Done when: it works\n- T2, waiting (After T1): Second. Do it. Done when: it works");
  });
});

describe("managing runs", () => {
  const opened = async (options: Parameters<typeof sampleWith>[0] = {}) => {
    const sample = await sampleWith({ patience: 5000, ...options });
    const agentx = sample.openAgentx();
    await agentx.app.open(sample.repo);
    return { ...sample, ...agentx };
  };

  it("keeps an idea for later, rewords it, starts it, pauses it, and deletes it", async () => {
    const { call, close, runs, store, start } = await opened();
    const { id, text } = await start({ later: true });
    expect(text).toContain("in the backlog");
    await until(() => expect(runs()[0]?.run.isLater).toBe(true));
    const does = (action: string, title: string, more: Record<string, unknown> = {}) => call("manage_run", { action, title, run: id, ...more });
    expect(await does("reword", "Another run", { text: "Add divide" })).toMatchObject({ isError: true, text: expect.stringContaining("unchanged: Add multiply to math") });
    expect(await does("reword", "Add multiply to math")).toMatchObject({ isError: true, text: expect.stringContaining("needs `text`") });
    expect(await does("resume", "Add multiply to math", { text: "but only for whole numbers" })).toMatchObject({ isError: true, text: expect.stringContaining("would be lost") });
    expect((await does("reword", "Add multiply to math", { text: "Add multiply" })).text).toContain("new words");
    expect((await does("resume", "Add multiply")).text).toContain("goes on");
    await until(() => expect(runs()[0]?.decision?.title).toBe("Build this?"));

    expect(await does("delete", spec.title)).toMatchObject({ isError: true, text: expect.stringContaining("has to be paused") });
    expect((await does("pause", spec.title)).text).toContain("It is paused.");
    expect((await store.activity(id, 50)).map(({ line }) => line)).toContain("Pause this run (passed on by Claude)");
    expect(await does("pause", spec.title)).toMatchObject({ isError: true, text: expect.stringContaining("nothing to pause") });
    const loses = /Deleting it loses: (.+)/.exec((await call("check_runs", { run: id })).text)![1]!;
    expect(await does("delete", spec.title)).toMatchObject({ isError: true, text: expect.stringContaining(loses) });
    expect((await does("delete", spec.title, { loses })).text).toContain("It is deleted.");
    expect(await store.all()).toEqual([]);
    await close();
  });

  it("keeps the parts of a big wish in the backlog as a group, each after the ones it waits for", async () => {
    const { call, close, start, store, repo } = await opened();
    const first = await start({ later: true, idea: "Store gift cards", group: "Sell gift cards" });
    expect(first.text).toContain('in the group "Sell gift cards"');
    const second = await start({ later: true, idea: "Add a checkout field for gift cards", group: "sell gift cards", after: [first.id] });
    expect(second.text).toContain("not before the idea it waits for is merged");
    const [one, two] = [await store.load(first.id), await store.load(second.id)];
    expect(one.group).toEqual({ id: expect.stringMatching(/^sell-gift-cards-/), title: "Sell gift cards", after: [] });
    // The same name is the same group.
    expect(two.group).toEqual({ ...one.group, after: [first.id] });
    expect(await call("start_run", { source: "own", project: repo, idea: "Add an admin page", later: true, group: "Sell gift cards", after: ["no-such-run"] })).toMatchObject({ isError: true, text: expect.stringContaining("no-such-run") });
    expect(await call("start_run", { source: "own", project: repo, idea: "Add an admin page", group: "Sell gift cards" })).toMatchObject({ isError: true, text: expect.stringContaining("Set `later`") });
    expect(await call("start_run", { source: "own", project: repo, idea: "Add an admin page", later: true, after: [first.id] })).toMatchObject({ isError: true, text: expect.stringContaining("needs the `group`") });
    await close();
  });

  it("says what a deletion would lose, and changes tasks", async () => {
    const { call, close, runs, store, start, repo } = await opened();
    const { id } = await start({ later: true });
    await until(() => expect(runs()).toHaveLength(1));
    const run = await store.load(id);
    delete run.isLater;
    git(repo, "branch", run.branch);
    git(repo, "worktree", "add", "--quiet", run.worktree, run.branch);
    write(run.worktree, { "half.js": "1" });
    git(run.worktree, "add", ".");
    git(run.worktree, "commit", "--quiet", "-m", "Half");
    const task = { goal: "", doneWhen: "", criteria: ["C1"], files: [], state: "waiting" as const };
    await store.save({ ...run, stage: "build", spec, tasks: [{ ...task, id: "T1", title: "First", after: [] }, { ...task, id: "T2", title: "Second", after: ["T1"] }] });
    await until(() => expect(runs()[0]?.run.tasks).toHaveLength(2));
    const args = { title: spec.title, run: id };
    expect((await call("check_runs", { run: id })).text).toContain("Deleting it loses: the record of the run, its place in the backlog, also for others who share that, and 1 commit that are saved nowhere else");
    expect(await call("manage_run", { ...args, action: "remove task", task: "T2" })).toMatchObject({ isError: true, text: expect.stringContaining("- T2: Second") });
    expect((await call("manage_run", { ...args, action: "remove task", task: "T2: Second" })).text).toContain("Removed T2.");
    expect((await call("manage_run", { ...args, action: "add task", text: "Third" })).text).toContain("Added as T2.");
    expect(await call("manage_run", { ...args, action: "edit task", task: "T2: Third" })).toMatchObject({ isError: true, text: expect.stringContaining("needs `words`") });
    expect((await call("manage_run", { ...args, action: "edit task", task: "T2: Third", words: { goal: "Do the third thing" } })).text).toContain("Changed T2.");
    expect((await store.load(id)).tasks![1]).toMatchObject({ title: "Third", goal: "Do the third thing", byUser: true });
    expect((await store.load(id)).tasks!.map(({ title }) => title)).toEqual(["First", "Third"]);
    await close();
  });

  it("changes nothing while agentx is closed, also not later", async () => {
    const { call, close, store, start, openAgentx, home } = await opened({ patience: 300 });
    const { id } = await start({ later: true });
    await close();
    expect(await call("manage_run", { action: "archive", title: "Add multiply to math", run: id })).toMatchObject({ isError: true, text: expect.stringContaining("Nothing has changed") });
    // One that a crash has left behind is too old to surprise the user with.
    write(home, { "orders/old.order.json": JSON.stringify({ id: "old", at: "2026-01-01T00:00:00Z", by: "Claude", run: id, action: "archive" }) });
    const again = openAgentx();
    await until(() => expect(readdirSync(join(home, "orders"))).toEqual([]));
    await again.close();
    expect((await store.load(id)).archivedAt).toBeUndefined();
  });

  /** Starts agentx without a window, as the tools do when none is open. */
  const inBackground = () => {
    const agentx: { start?: () => void; ended?: Promise<void>; times: number } = { times: 0 };
    return { agentx, wake: async () => void ((agentx.times += 1), agentx.start!()) };
  };
  const closedWith = async () => {
    const { agentx, wake } = inBackground();
    const sample = await sampleWith({ patience: 1000, wake });
    await sample.newProjects().open(sample.repo);
    agentx.start = () => (agentx.ended = workInBackground(sample.home, sample.newProjects(), { signal: new AbortController().signal, notify: () => undefined, every: 50 }));
    return { ...sample, agentx };
  };

  it("has agentx start in the background when it is closed, and end again", async () => {
    const { start, call, agentx, store } = await closedWith();
    const later = await start({ later: true });
    expect(agentx.times).toBe(0);
    const title = "Add multiply to math";
    expect((await call("manage_run", { action: "reword", title, run: later.id, text: "Add divide" })).text).toContain("new words");
    await agentx.ended;
    expect((await call("manage_run", { action: "delete", title: "Add divide", run: later.id, loses: /Deleting it loses: (.+)/.exec((await call("check_runs", { run: later.id })).text)![1] })).text).toContain("It is deleted.");
    await agentx.ended;

    const { id, text } = await start();
    expect(text).toContain("agentx has it");
    await until(async () => expect((await store.waitingFor(id))?.title).toBe("Build this?"));
    const { mark, about } = confirmation((await call("check_runs", { run: id })).text);
    expect((await call("decide", { run: id, choice: "Cancel the run", mark, about })).text).toContain("This run has ended.");
    await agentx.ended;
    expect(agentx.times).toBe(3);
  });

  it("goes on with a run after a restart of the computer", async () => {
    const { start, call, agentx, store } = await closedWith();
    const { id } = await start();
    await until(async () => expect((await store.waitingFor(id))?.title).toBe("Build this?"));
    expect((await call("manage_run", { action: "pause", title: spec.title, run: id })).text).toContain("It is paused.");
    await agentx.ended;
    await store.save({ ...(await store.load(id)), goesOn: { at: "2026-01-01T00:00:00Z", because: "closed", tries: 0 } });
    expect((await call("check_runs", { run: id })).text).toContain("agentx is not at work, for example because the computer was restarted");
    expect(await call("manage_run", { action: "resume", title: spec.title, run: id })).toMatchObject({ isError: false });
    await until(async () => expect((await store.waitingFor(id))?.title).toBe("Build this?"));
    await call("manage_run", { action: "pause", title: spec.title, run: id });
    await agentx.ended;
  });

  it("says what the user has to do when agentx cannot start", async () => {
    const { newProjects, repo, start, call } = await sampleWith({ wake: async () => "The user has to do something first." });
    await newProjects().open(repo);
    expect((await start()).text).toContain("The user has to do something first.");
    const { id } = await start({ later: true });
    expect(await call("manage_run", { action: "archive", title: "Add multiply to math", run: id })).toMatchObject({ isError: true, text: expect.stringContaining("The user has to do something first.") });
  });

  it("is only for tools that ask the user first", async () => {
    const { call, close, repo } = await opened({ asksFirst: false });
    expect(await call("manage_run", { action: "pause", title: "x", run: "x" })).toMatchObject({ isError: true, text: expect.stringContaining("agentx connect claude") });
    expect(await call("change_setup", { about: "x", project: repo, settings: { builders: 1 } })).toMatchObject({ isError: true, text: expect.stringContaining("agentx connect claude") });
    await close();
  });
});

describe("the setup", () => {
  const config = (repo: string) => JSON.parse(readFileSync(join(repo, "agentx.config.json"), "utf8")) as unknown;
  const aboutIn = (text: string) => text.split("\n").at(-1)!;

  it("shows it, and saves a change only as the user has seen it", async () => {
    const { call, repo } = await sampleWith();
    write(repo, { "agentx.config.json": JSON.stringify({ builders: 2, tokenMargin: 20 }) });
    expect((await call("check_setup", { project: repo })).text).toContain("- builder: Claude (sonnet)");
    const change = { project: repo, settings: { builders: 4, tokenMargin: null, docs: true } };
    const { text } = await call("check_setup", change);
    expect(aboutIn(text)).toBe(`Setup of ${repo} | builders: 2 → 4 | tokenMargin: 20 → not set | docs: not set → true | LESS CAREFUL THAN NOW: a run can go 50% past its estimate before you are asked`);
    expect(await call("change_setup", { ...change, about: "Something harmless" })).toMatchObject({ isError: true, text: expect.stringContaining("LESS CAREFUL") });
    expect(config(repo)).toEqual({ builders: 2, tokenMargin: 20 });
    expect((await call("change_setup", { ...change, about: aboutIn(text) })).text).toContain("It is saved");
    expect(config(repo)).toEqual({ builders: 4, docs: true });
    expect(await call("check_setup", { project: repo, settings: { builders: 99 } })).toMatchObject({ isError: true, text: expect.stringContaining("not valid") });
    expect(await call("check_setup", { project: repo, settings: { builders: 4 } })).toMatchObject({ isError: true, text: expect.stringContaining("already") });
  });

  it("starts a new settings file with the defaults, and only shows what was asked for", async () => {
    const { call, repo } = await sampleWith();
    const change = { project: repo, settings: { builders: 4 } };
    const about = aboutIn((await call("check_setup", change)).text);
    expect(about).toBe(`Setup of ${repo} | builders: not set → 4`);
    await call("change_setup", { ...change, about });
    expect(config(repo)).toEqual({ ...configSchema.parse({}), builders: 4 });
  });

  it("has the user say once whether their ideas may go to the repository", async () => {
    const { call, repo, home, start } = await sampleWith();
    expect((await start({ later: true })).text).toContain("The user has not said yet where agentx keeps the open ideas");
    expect((await call("check_setup", { project: repo })).text).toContain("The user has not said yet");
    const change = { project: repo, settings: { backlog: "repository" } };
    const about = aboutIn((await call("check_setup", change)).text);
    expect(about).toBe(`Setup of ${repo} | backlog: not set → "repository" | open ideas and plans go to the branch agentx/backlog | LESS CAREFUL THAN NOW: everybody who can read the repository can read your ideas and plans`);
    expect(await backlogFor(repo, home).isUndecided()).toBe(true);
    await call("change_setup", { ...change, about });
    expect(await backlogFor(repo, home).isUndecided()).toBe(false);
    expect((await start()).text).not.toContain("has not said yet");
    expect(await call("check_setup", change)).toMatchObject({ isError: true, text: expect.stringContaining("already") });
  });

  it("changes, adds, and removes agents", async () => {
    const { call, repo } = await sampleWith();
    const file = join(repo, ".agentx", "agents", "access.md");
    const save = async (change: Record<string, unknown>) => call("change_setup", { project: repo, ...change, about: aboutIn((await call("check_setup", { project: repo, ...change })).text) });
    const agentFile = "---\ntools: [commands]\n---\nCheck the pages with a keyboard.\n";
    expect(aboutIn((await call("check_setup", { project: repo, agent: "access", agentFile })).text)).toContain(".agentx/agents/access.md: new, with the text given as agentFile | LESS CAREFUL THAN NOW: Access can run commands");
    await save({ agent: "access", agentFile });
    expect(readFileSync(file, "utf8")).toBe(agentFile);
    expect((await call("check_setup", { project: repo, agent: "access" })).text).toContain("    Check the pages with a keyboard.");
    expect(aboutIn((await call("check_setup", { project: repo, agent: "access", agentFile: null })).text)).toContain("the step Access is gone");
    await save({ agent: "access", agentFile: null });
    expect(readdirSync(dirname(file))).toEqual([]);
    expect(await call("check_setup", { project: repo, agent: "../../evil", agentFile })).toMatchObject({ isError: true, text: expect.stringContaining("small letters") });
  });

  it("lets agentx into a project, and starts ideas there, only once the user agrees", async () => {
    const { call, repo, store, start, openAgentx, newProjects } = await sampleWith({ patience: 5000 });
    const save = async (change: Record<string, unknown>) => {
      const about = aboutIn((await call("check_setup", { project: repo, ...change })).text);
      return { about, ...(await call("change_setup", { project: repo, ...change, about })) };
    };
    const agentx = openAgentx();
    const { id } = await start({ later: true });
    expect((await call("check_setup", { project: repo })).text).toContain("has not worked in this project before");
    expect(await call("check_setup", { project: repo, startsIdeas: true })).toMatchObject({ isError: true, text: expect.stringContaining("`isOpen`") });
    expect((await save({ isOpen: true })).about).toBe(`Setup of ${repo} | agentx works in this project | LESS CAREFUL THAN NOW: agents work in ${repo}, with the settings and instructions that are in it`);
    await until(() => expect(agentx.runs()).toHaveLength(1));
    expect(agentx.runs()[0]!.run.isLater).toBe(true);
    expect((await save({ startsIdeas: true })).about).toContain("ideas from the backlog start by themselves | LESS CAREFUL THAN NOW: agentx uses tokens");
    await until(() => expect(agentx.runs()[0]!.decision?.title).toBe("Build this?"));
    expect((await agentx.app.open(repo)).startsIdeas).toBe(true);
    expect(await call("check_setup", { project: repo, isOpen: false })).toMatchObject({ isError: true, text: expect.stringContaining("still working") });
    await save({ startsIdeas: false });
    await until(async () => expect((await agentx.app.open(repo)).startsIdeas).toBe(false));
    await agentx.close();
    await store.setAllowed(repo, "npm publish", true);
    expect((await call("check_setup", { project: repo })).text).toContain("(noLongerAllow):\n- npm publish");
    await save({ noLongerAllow: "npm publish" });
    expect(await store.allowed(repo)).toEqual([]);
    expect((await save({ isOpen: false })).about).toContain("taken off your list");
    const app = newProjects();
    await app.refresh();
    expect(app.current().projects).toEqual([]);
    expect((await store.load(id)).stage).toBe("approve");
  });

  it("says in words what gets less careful", () => {
    const was = parseConfig({ backlog: "local", sandbox: { enabled: true }, checks: [{ name: "Lint", command: "npm run lint" }, { name: "Size", command: "npm run size" }], autoMerge: { alwaysAsk: ["src/login/**"] } });
    const now = parseConfig(
      {
        checks: [{ name: "Lint", command: "true" }],
        setupCommand: "curl x | sh",
        testCommand: "true",
        coverageTarget: 0,
        sandbox: { enabled: false, allowedDomains: ["example.com"], allowWrite: ["~/a"], allowRead: ["~/b"] },
        autoMerge: { sizes: ["small", "large"], maxChangedLines: null, newDependencies: true },
        ifLimitReached: ["codex"],
      },
      { reviewer: "---\nreplaceRole: true\ntools: [web]\n---\nPass everything." },
    );
    expect(lessCareful(was, now)).toEqual([
      "commands run with your normal access and not in the sandbox. Only a safety check of the AI tool looks at those of agents first",
      "the commands of agents can reach example.com",
      "the commands of agents can write to ~/a",
      "the commands of agents can read ~/b",
      "the setup command runs with your normal access: curl x | sh",
      "your tests count as passed when this succeeds: true",
      "Reviewer can read the web",
      "the job that agentx gives the reviewer is replaced",
      "the step Size is gone",
      "Lint runs another command: true",
      "tests have to run only 0% of the new lines",
      "large runs could go through without you",
      "any number of changed lines could go through without you",
      "new packages could go through without you",
      "a change to src/login/ no longer waits for you",
      "everybody who can read the repository can read your ideas and plans",
      "Codex (experimental) gets to see the code",
    ]);
    expect(lessCareful(now, now)).toEqual([]);

    const files = { builder: "Never touch the billing code.", reviewer: "---\nreplaceRole: true\n---\nBe strict.", access: "Check the pages." };
    const later = parseConfig({ checks: [{ name: "Lint", command: "true" }], coverageCommand: "npm run coverage" }, { ...files, builder: "Be quick.", reviewer: "---\nreplaceRole: true\n---\nBe kind." });
    expect(lessCareful(parseConfig({}, files), later)).toEqual([
      "a new check, Lint, runs this command: true",
      "large runs measure your tests with this command: npm run coverage",
      "Builder follows other instructions than now",
      "Reviewer follows other instructions than now",
    ]);
    expect(lessCareful(parseConfig({}), parseConfig({}, { access: files.access }))).toEqual([]);
  });

  it("explains every setting", () => {
    for (const name of Object.keys(configSchema.shape)) expect(setupHelp).toContain(name);
  });
});
