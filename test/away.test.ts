import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it, vi, type TestContext } from "vitest";
import { isInBackground, stopBackground, workInBackground } from "../src/background.js";
import { goesOnAt } from "../src/limits.js";
import { LimitReached, type AgentTask, type CliName } from "../src/models/provider.js";
import { newRun } from "../src/pipeline.js";
import { Projects } from "../src/projects.js";
import { RunStore } from "../src/store.js";
import type { Run } from "../src/types.js";
import { statusOf } from "../src/ui/format.js";
import { mostAutoStarted, nextIdea, type Leaving, type RunView } from "../src/workspace.js";
import { bad, buildReport, good, questionsFor, questionsForAll, sampleRepo, ScriptedProvider, workspaceFor, write } from "./helpers.js";

const until = (check: () => void) => vi.waitFor(check, { timeout: 60_000, interval: 20 });
type Sample = ReturnType<typeof sampleRepo>;
type Task = AgentTask<unknown>;

/** One agentx, as a window or the background process has it. */
async function agentxFor(test: TestContext, sample: Sample, provider = new ScriptedProvider()) {
  const store = new RunStore(sample.home);
  const projects = new Projects({
    home: sample.home,
    around: sample.root,
    store,
    connect: () => ({ workspace: workspaceFor(sample, { provider, store }).workspace, questions: questionsFor(sample, provider) }),
    connectQuestions: questionsForAll(sample.home, provider),
  });
  const look = async () => (await projects.refresh(), projects.takeHandovers());
  /** Looks again and again, like the app does every two seconds. */
  const goOn = () => {
    const timer = setInterval(() => void look().catch(() => undefined), 50);
    test.onTestFinished(async () => (clearInterval(timer), projects.close()));
  };
  const view = (id: string): RunView => projects.current().projects.flatMap(({ runs }) => runs).find(({ run }) => run.id === id)!;
  return { projects, provider, store, look, goOn, view };
}

/** A window with a run that has got as far as the user wants. */
async function windowWith(test: TestContext, sample: Sample, provider?: ScriptedProvider) {
  const agentx = await agentxFor(test, sample, provider);
  const { workspace } = await agentx.projects.open(sample.repo);
  return { ...agentx, workspace };
}

/** Works in the background until it ends by itself or is told to. */
function background(test: TestContext, sample: Sample, { projects }: { projects: Projects }) {
  const end = new AbortController();
  const notify = vi.fn((_title: string, _text: string) => undefined);
  const ended = workInBackground(sample.home, projects, { signal: end.signal, notify, every: 50, quiet: 0 });
  test.onTestFinished(async () => (end.abort(), ended));
  return { ended, notify, end: () => end.abort() };
}

describe("closing agentx while a run is at work", () => {
  /** A builder that has begun, and one that finishes what it finds. */
  const halfway = () => new ScriptedProvider({
    builder: [
      (task: Task) => {
        write(task.cwd, { "math.js": bad });
        task.onUsage("talk", { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0 });
        return new Promise((_, reject) => task.signal!.addEventListener("abort", () => reject(task.signal!.reason)));
      },
    ],
  });
  const finisher = () => {
    const found: { math: string; session: string | undefined }[] = [];
    const provider = new ScriptedProvider({ builder: [({ cwd, session }) => (found.push({ math: readFileSync(join(cwd, "math.js"), "utf8"), session }), write(cwd, { "math.js": good }), buildReport)] });
    return { found, provider };
  };
  const closed = async (test: TestContext, leaving: Leaving) => {
    const sample = sampleRepo();
    const here = await windowWith(test, sample, halfway());
    const id = await here.workspace.start("Add multiply to math");
    await until(() => expect(here.workspace.current().runs[0]!.decision?.title).toBe("Build this?"));
    here.workspace.answer(id, { id: "approve", text: "" });
    await until(() => expect(here.provider.count("builder")).toBe(1));
    await here.projects.close(leaving);
    return { sample, id, here };
  };

  it("goes on in the background, from where the agent was, until the user has to decide", async (test) => {
    const { sample, id, here } = await closed(test, "go on");
    expect(here.projects.goesOn()).toBe(true);
    expect(statusOf(here.view(id))).toBe("Goes on in a moment");

    const { found, provider } = finisher();
    const there = await agentxFor(test, sample, provider);
    const { notify, ended } = background(test, sample, there);
    await until(() => expect(there.view(id)?.decision?.title).toContain("Merge into"));
    expect(found).toEqual([{ math: bad, session: "talk" }]);
    await until(() => expect(notify).toHaveBeenCalledWith("agentx, repo", expect.stringMatching(/^Add a multiply function\nReady to merge: Merge into/)));
    expect(notify).toHaveBeenCalledTimes(1);

    // A window that opens now shows what the run asks, and the user can answer there.
    const window = await windowWith(test, sample);
    window.goOn();
    await until(() => expect(window.view(id)).toMatchObject({ state: "elsewhere", decision: { title: expect.stringContaining("Merge into") } }));
    expect(window.projects.summary().waiting).toMatchObject([{ runs: 1 }]);
    const { decision } = window.view(id);
    await window.look();
    expect(window.view(id).decision).toBe(decision);
    window.workspace.answer(id, { id: "merge", text: "" });
    expect(window.view(id).decision).toBeUndefined();
    await until(() => expect(window.view(id).run.stage).toBe("merged"));
    // Nothing is left to do, so it ends by itself.
    await ended;
    expect(await isInBackground(sample.home)).toBe(false);
  });

  it("stays where it is when the user pauses it", async (test) => {
    const { sample, id, here } = await closed(test, "pause");
    expect(here.projects.goesOn()).toBe(false);
    const there = await agentxFor(test, sample);
    await background(test, sample, there).ended;
    expect(there.view(id)).toMatchObject({ state: "idle", run: { stage: "build" } });
    expect(there.view(id).run.goesOn).toBeUndefined();
    // Whoever goes on with it does not start over either.
    expect(there.view(id).run.stopped).toMatchObject([{ agent: "builder", session: "talk" }]);
  });

  it("goes on the next time when the background process has to end", async (test) => {
    const { sample, id } = await closed(test, "go on");
    const there = await agentxFor(test, sample, halfway());
    const { ended, end } = background(test, sample, there);
    await until(() => expect(there.provider.count("builder")).toBe(1));
    end();
    await ended;
    expect((await there.store.load(id)).goesOn).toMatchObject({ because: "closed" });
  });

  it("pauses everything when the user stops the background process", async (test) => {
    const { sample, id } = await closed(test, "go on");
    const there = await agentxFor(test, sample, halfway());
    const { ended } = background(test, sample, there);
    await until(() => expect(there.provider.count("builder")).toBe(1));
    expect(await stopBackground(sample.home)).toBe(true);
    await ended;
    expect((await there.store.load(id)).goesOn).toBeUndefined();
    expect(await stopBackground(sample.home)).toBe(false);
  });

  it("lets a window pause, change, and archive a run that is at work in the background", async (test) => {
    const { sample, id } = await closed(test, "go on");
    const there = await agentxFor(test, sample, halfway());
    background(test, sample, there);
    const window = await windowWith(test, sample);
    await until(() => expect(there.provider.count("builder")).toBe(1));
    await window.look();
    expect(statusOf(window.view(id))).toBe("Building");
    expect(await window.workspace.changeTasks(id, { do: "add", text: "Also divide" })).toBe("Added as T2.");
    expect(await window.workspace.tell(id, "Handle zero", false)).toContain("when its current step is done");
    expect(await window.workspace.order(id, "pause")).toBe("It is paused.");
    await window.look();
    expect(window.view(id)).toMatchObject({ state: "idle", run: { messages: ["Handle zero"], tasks: [{}, { title: "Also divide" }] } });
    await window.workspace.archive(id, true);
    expect(window.view(id).run.archivedAt).toBeDefined();
  });

  it("does not take the place of a process that is still there", async (test) => {
    const sample = sampleRepo();
    await mkdir(sample.home, { recursive: true });
    writeFileSync(join(sample.home, "background.lock"), String(process.pid));
    expect(await isInBackground(sample.home)).toBe(true);
    // Its number can belong to another program after a restart of the computer.
    const { utimes } = await import("node:fs/promises");
    await utimes(join(sample.home, "background.lock"), new Date(0), new Date(0));
    expect(await isInBackground(sample.home)).toBe(false);
    await background(test, sample, await agentxFor(test, sample)).ended;
    expect(existsSync(join(sample.home, "background.lock"))).toBe(false);
  });
});

describe("a usage limit", () => {
  const minute = 60_000;
  const limit = (at: number) => ({ runWith: "claude" as const, until: new Date(at).toISOString(), says: "You've hit your limit" });

  it("ends when the AI tool says so, and is tried less and less often when it does not end then", () => {
    const now = Date.parse("2026-12-30T10:00:00Z");
    const at = (end: number | undefined, tries: number) => (Date.parse(goesOnAt(end === undefined ? undefined : new Date(end).toISOString(), tries, now)) - now) / minute;
    expect(at(now + 60 * minute, 0)).toBe(61);
    expect([0, 1, 2, 9].map((tries) => at(now - minute, tries))).toEqual([1, 2, 4, 30]);
    expect(at(undefined, 0)).toBe(30);
  });

  /** The builder is used up, as often as it should be, and then works. */
  const usedUp = (times: number, end: number) =>
    new ScriptedProvider({ builder: [...Array.from({ length: times }, () => () => { throw new LimitReached("The usage limit of Claude is reached.", limit(end), "half"); }), ({ cwd }) => (write(cwd, { "math.js": good }), buildReport)] });
  const stopped = async (test: TestContext, sample: Sample, provider: ScriptedProvider, tools: CliName[] = ["claude"]) => {
    provider.ready = async () => tools;
    const window = await windowWith(test, sample, provider);
    window.goOn();
    const id = await window.workspace.start("Add multiply to math");
    await until(() => expect(window.view(id)?.decision?.title).toBe("Build this?"));
    window.workspace.answer(id, { id: "approve", text: "" });
    return { ...window, id };
  };
  /** Makes it later for a run that waits. */
  const letItEnd = async (store: RunStore, run: Run) => store.save({ ...run, goesOn: { ...run.goesOn!, at: new Date().toISOString() } });

  it("lets the run go on by itself once it is over", async (test) => {
    const { view, id, store, provider } = await stopped(test, sampleRepo(), usedUp(1, Date.now() + 60 * minute));
    await until(() => expect(view(id)).toMatchObject({ state: "idle", run: { stage: "build", goesOn: { because: "limit", tries: 1 } } }));
    expect(statusOf(view(id))).toMatch(/^Goes on at \d\d:\d\d/);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(provider.count("builder")).toBe(1);
    await letItEnd(store, await store.load(id));
    await until(() => expect(view(id).decision?.title).toContain("Merge into"));
    expect(view(id).run.goesOn).toBeUndefined();
    expect(provider.calls.filter(({ agent }) => agent === "builder")[1]!.task.session).toBe("half");
  });

  it("stays paused when the user does not want that", async (test) => {
    const { view, id, workspace, look, projects } = await stopped(test, sampleRepo(), usedUp(1, Date.now() + 60 * minute));
    await until(() => expect(view(id).run.goesOn).toBeDefined());
    // The run has to come to its end first.
    await until(() => expect(projects.goesOn()).toBe(true));
    await workspace.callOff(id);
    await look();
    expect(view(id).run.goesOn).toBeUndefined();
    expect(statusOf(view(id))).toBe("Stopped by a problem");
    expect(projects.goesOn()).toBe(false);
  });

  it("answers its own question when nobody does", async (test) => {
    // The other AI tool could take over, but the limit is over before the user has said whether it may.
    const { view, id, store } = await stopped(test, sampleRepo(), usedUp(1, Date.now() + 60 * minute), ["claude", "codex"]);
    await until(() => expect(view(id).decision?.title).toContain("Go on with Codex?"));
    const { options, otherwise } = view(id).decision!;
    expect(options.at(-1)!.label).toMatch(/^Wait\. The run goes on by itself at \d\d:\d\d/);
    otherwise!.at = new Date().toISOString();
    await until(() => expect(view(id).run.goesOn).toBeDefined());
    expect(view(id).activity.map(({ who, line }) => `${who}: ${line}`)).toContainEqual(expect.stringContaining("agentx: Nobody has answered, so it is: Wait."));
    await letItEnd(store, await store.load(id));
    await until(() => expect(view(id).decision?.title).toContain("Merge into"));
  });
});

describe("ideas from the backlog", () => {
  const ideas = ["Add multiply", "Add divide", "Add power", "Add root"];

  it("start by themselves only when the user wants that, one at a time, and not more than the user can see to", async (test) => {
    const window = await windowWith(test, sampleRepo());
    const ids: string[] = [];
    for (const idea of ideas) {
      ids.push(await window.workspace.keep(idea));
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    window.goOn();
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(window.provider.calls).toEqual([]);
    expect(window.projects.goesOn()).toBe(false);

    await window.projects.startIdeas(window.projects.current().projects[0]!.path, true);
    await until(() => expect(ids.slice(0, mostAutoStarted).map((id) => window.view(id).decision?.title)).toEqual(ids.slice(0, mostAutoStarted).map(() => "Build this?")));
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(window.view(ids[3]!).run.isLater).toBe(true);
    expect(window.provider.count("spec")).toBe(mostAutoStarted);
    expect(window.provider.count("builder")).toBe(0);

    // One is out of the way, so there is room for the last one.
    window.workspace.answer(ids[0]!, { id: "cancel", text: "" });
    await until(() => expect(window.view(ids[3]!).decision?.title).toBe("Build this?"));
  });

  it("start in the background too, and it remembers that the user wants it", async (test) => {
    const sample = sampleRepo();
    const window = await windowWith(test, sample);
    const id = await window.workspace.keep("Add multiply");
    await window.projects.startIdeas(sample.repo, true);
    await window.projects.close("go on");
    expect(window.projects.goesOn()).toBe(true);
    const there = await agentxFor(test, sample);
    background(test, sample, there);
    await until(() => expect(there.view(id)?.decision?.title).toBe("Build this?"));
    expect((await windowWith(test, sample)).projects.current().projects).toHaveLength(1);
  });

  it("wait their turn, and those of other people are left alone", () => {
    const idea = (id: string, more: Partial<Run> = {}, state: RunView["state"] = "idle"): RunView => ({
      run: { ...newRun({ id, idea: id, repoRoot: "/repo", baseBranch: "main", home: "/home" }), isLater: true, ...more },
      state,
      activity: [],
    });
    const work = (id: string, state: RunView["state"], more: Partial<Run> = {}): RunView => {
      const { run, ...item } = idea(id, more, state);
      delete run.isLater;
      return { run, ...item };
    };
    const [old, young] = [idea("old", { createdAt: "2026-01-01" }), idea("young", { createdAt: "2026-01-02" })];
    expect(nextIdea([young, old])?.id).toBe("old");
    expect(nextIdea([work("one", "working"), old])).toBeUndefined();
    expect(nextIdea([work("one", "elsewhere"), old])).toBeUndefined();
    expect(nextIdea([idea("one", {}, "starting"), old])).toBeUndefined();
    expect(nextIdea([work("one", "idle", { goesOn: { at: "2099-01-01", because: "limit", tries: 1 } }), old])).toBeUndefined();
    expect(nextIdea([{ ...work("one", "working"), decision: { title: "Build this?", options: [] } }, old])?.id).toBe("old");
    // The user has paused it, and does something else.
    expect(nextIdea([work("one", "idle"), old])?.id).toBe("old");
    expect(nextIdea([idea("theirs", { handover: { by: "Sam" } })])).toBeUndefined();
    expect(nextIdea([idea("mine", { handover: { by: "Claude", isTool: true } })])?.id).toBe("mine");
    expect(nextIdea([idea("away", { archivedAt: "2026-01-01" })])).toBeUndefined();
  });

  it("say why one could not start, and do not keep the background process for that", async (test) => {
    const sample = sampleRepo();
    const store = new RunStore(sample.home);
    const { workspace } = workspaceFor(sample, { problem: "Sign in first." });
    const projects = new Projects({ home: sample.home, around: sample.root, store, connect: () => ({ workspace, questions: questionsFor(sample) }), connectQuestions: questionsForAll(sample.home) });
    await projects.open(sample.repo);
    const id = await workspace.keep("Add multiply");
    await projects.startIdeas(sample.repo, true);
    await background(test, sample, { projects }).ended;
    expect(workspace.current().startProblem).toContain("Sign in first.");
    expect((await store.load(id)).isLater).toBe(true);
  });
});
