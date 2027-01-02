import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { AgentTask } from "../src/models/provider.js";
import { RunStore } from "../src/store.js";
import { tasksIn } from "../src/tasks.js";
import type { Spec, Task } from "../src/types.js";
import { statusOf, stepStart } from "../src/ui/format.js";
import { turnsOf } from "../src/ui/activity.js";
import { buildReport, FakeForge, git, good, leavesIt, pipelineFor, sampleRepo, ScriptedHost, ScriptedProvider, spec, workspaceFor, write } from "./helpers.js";

const until = (check: () => void) => vi.waitFor(check, { timeout: 60_000, interval: 20 });
const task = (id: string, title: string, after: string[] = [], files: string[] = []): Task => ({ id, title, goal: "", doneWhen: "", criteria: id === "T1" ? ["C1"] : [], files, after });
const planOf = (...tasks: Task[]) => ({ spec: [() => ({ spec: { ...spec, tasks } satisfies Spec })] });

type Job = Pick<AgentTask<unknown>, "cwd" | "prompt" | "session">;
const titleOf = ({ prompt }: Pick<Job, "prompt">) => /# Your task: (.+)/.exec(prompt)?.[1];
const fileOf = (title: string) => `${title.toLowerCase().replaceAll(" ", "-")}.txt`;

/** Builds each task in a file of its own, and notes who was at work at the same time. Nobody finishes before `first` have started. */
function crew(work: Record<string, (job: Job) => object | void> = {}, first = 1) {
  let [started, most] = [0, 0];
  const now = new Map<string, Set<string>>();
  const seen: { title: string; with: string[]; folder: string; session?: string | undefined; files: string[] }[] = [];
  const builder = async (job: Job) => {
    const title = titleOf(job) ?? "whole";
    const others = new Set(now.keys());
    for (const one of now.values()) one.add(title);
    now.set(title, others);
    most = Math.max(most, now.size);
    started++;
    await until(() => expect(started).toBeGreaterThanOrEqual(first));
    await new Promise((resolve) => setTimeout(resolve, 100));
    seen.push({ title, with: [...others].sort(), folder: basename(job.cwd), session: job.session, files: readdirSync(job.cwd).filter((file) => file.endsWith(".txt")).sort() });
    if (title === "Multiply") write(job.cwd, { "math.js": good });
    else if (!work[title]) write(job.cwd, { [fileOf(title)]: "done\n" });
    try {
      return { ...buildReport, summary: `Built: ${title}`, ...work[title]?.(job) };
    } finally {
      now.delete(title);
    }
  };
  return { builder: [builder], seen, most: () => most };
}
const filesOnMain = (sample: ReturnType<typeof sampleRepo>) => git(sample.origin, "ls-tree", "-r", "--name-only", "main").split("\n");
const folders = (home: string) => readdirSync(join(home, "worktrees"));

describe("builders at the same time", () => {
  it("each do a task in a folder of their own, and one change comes out of it", async () => {
    const sample = sampleRepo();
    const log = join(sample.root, "setup.log");
    const { builder, seen, most } = crew({}, 3);
    const provider = new ScriptedProvider({ ...planOf(task("T1", "Multiply"), task("T2", "Two"), task("T3", "Three"), task("T4", "Four"), task("T5", "Five", ["T1", "T2"])), builder });
    const forge = new FakeForge(sample.origin);
    // Notes where it runs, and how much of the agents' work is there.
    const setupCommand = `echo "$(basename "$PWD") $(ls *.txt 2>/dev/null | wc -l | tr -d ' ')" >> ${log}`;
    const { pipeline, run } = await pipelineFor(sample, { provider, forge, config: { sandbox: { enabled: false }, setupCommand } });
    await pipeline.start();
    expect(run.error).toBeUndefined();
    expect(run.stage).toBe("merged");
    expect(filesOnMain(sample)).toEqual(expect.arrayContaining(["math.js", "two.txt", "three.txt", "four.txt", "five.txt"]));
    expect(forge.merges).toBe(1);

    const of = (title: string) => seen.find((one) => one.title === title)!;
    expect(of("Multiply").with).toEqual(["Three", "Two"]);
    expect(most()).toBe(3);
    expect(new Set(["Multiply", "Two", "Three"].map((title) => of(title).folder)).size).toBe(3);
    // It needs that one, so it starts from it.
    expect(of("Five").files).toContain("two.txt");
    expect(provider.prompt("builder", 0)).toContain("(another builder is at it right now");
    // With the user's normal access, the setup only ever sees their own code.
    expect(readFileSync(log, "utf8").trim().split("\n").sort()).toEqual(["add-multiply-1 0", "add-multiply-1-builder-1 0", "add-multiply-1-builder-2 0", "add-multiply-1-builder-3 0"]);
    expect(folders(sample.home)).toEqual([]);
    expect(git(sample.repo, "worktree", "list").split("\n")).toHaveLength(1);
    expect(run.builds.map(({ task: id }) => id).sort()).toEqual(["T1", "T2", "T3", "T4", "T5"]);
  });

  it("do not take two tasks about the same file, and keep to the user's number", async () => {
    const together = async (config: { builders?: number }, ...tasks: Task[]) => {
      const { builder, seen } = crew({}, config.builders ?? 2);
      const { pipeline, run } = await pipelineFor(sampleRepo(), { provider: new ScriptedProvider({ ...planOf(...tasks), builder }), config: { sandbox: { enabled: false }, ...config } });
      await pipeline.start();
      expect(run.stage).toBe("merged");
      return seen;
    };
    const same = await together({}, task("T1", "Multiply", [], ["math.js"]), task("T2", "Two", [], ["math.js"]), task("T3", "Three"));
    expect(same.find(({ title }) => title === "Two")!.with).not.toContain("Multiply");
    expect(same.find(({ title }) => title === "Multiply")!.with).toEqual(["Three"]);
    const alone = await together({ builders: 1 }, task("T1", "Multiply"), task("T2", "Two"));
    expect(alone.map(({ with: others, folder }) => [others, folder])).toEqual([[[], "add-multiply-1"], [[], "add-multiply-1"]]);
  });

  /** Two tasks that both write the same new file. */
  const clash = { Two: ({ cwd }: Job) => write(cwd, { "list.txt": "two\n" }), Three: ({ cwd }: Job) => write(cwd, { "list.txt": "three\n" }) };
  const clashing = planOf(task("T1", "Multiply"), task("T2", "Two"), task("T3", "Three"));

  it("bring their work together when they changed the same lines", async () => {
    const { builder, seen } = crew({
      ...clash,
      whole: ({ cwd, prompt }) => {
        expect(prompt).toContain("- list.txt");
        expect(readFileSync(join(cwd, "list.txt"), "utf8")).toMatch(/<{7} .*\n(two|three)\n={7}\n(two|three)\n>{7} /);
        write(cwd, { "list.txt": "two\nthree\n" });
      },
    }, 3);
    const sample = sampleRepo();
    const { pipeline, run } = await pipelineFor(sample, { provider: new ScriptedProvider({ ...clashing, builder }) });
    await pipeline.start();
    expect(run.error).toBeUndefined();
    expect(run.stage).toBe("merged");
    expect(git(sample.origin, "show", "main:list.txt")).toBe("two\nthree");
    const fix = seen.filter(({ title }) => title === "whole");
    expect(fix).toHaveLength(1);
    expect(fix[0]).toMatchObject({ session: "builder-session", folder: expect.stringContaining("-builder-") });
  });

  it("do a task again when it could not be brought together", async () => {
    const { builder, seen } = crew({ ...clash, whole: () => {} }, 3);
    const sample = sampleRepo();
    const { pipeline, run } = await pipelineFor(sample, { provider: new ScriptedProvider({ ...clashing, builder }) });
    await pipeline.start();
    expect(run.stage).toBe("merged");
    const last = seen.at(-1)!;
    expect(seen.filter(({ title }) => title === last.title)).toHaveLength(2);
    expect(last).toMatchObject({ folder: "add-multiply-1", files: ["list.txt"], session: undefined });
    expect(git(sample.origin, "show", "main:list.txt")).toBe(last.title.toLowerCase());
  });

  it("finish what they are at when one of them stops the run, and only that task is done again", async () => {
    const sample = sampleRepo();
    const first = crew({ Two: () => { throw new Error("The limit is reached."); } }, 3);
    const plan = planOf(task("T1", "Multiply"), task("T2", "Two"), task("T3", "Three"), task("T4", "Four", ["T3"]), task("T5", "Five"));
    const stopped = await pipelineFor(sample, { provider: new ScriptedProvider({ ...plan, builder: first.builder }) });
    await stopped.pipeline.start();
    const saved = await stopped.store.load(stopped.run.id);
    expect(tasksIn({ run: saved }).map(({ task: { id }, state, note }) => [id, state, note])).toEqual([
      ["T1", "done", ""],
      ["T2", "blocked", "The limit is reached."],
      ["T3", "done", ""],
      ["T4", "waiting", ""],
      ["T5", "waiting", ""],
    ]);
    const second = crew();
    const again = await pipelineFor(sample, { run: saved, provider: new ScriptedProvider({ ...plan, builder: second.builder }) });
    await again.pipeline.start();
    expect(again.run.stage).toBe("merged");
    expect(second.seen.map(({ title }) => title).sort()).toEqual(["Five", "Four", "Two"]);
    expect(folders(sample.home)).toEqual([]);
  });

  it("wait for the user once the others are done, when one of them needs something", async () => {
    let isThere = false;
    const needsUser = { problem: "The compiler is missing.", steps: "Install it.", command: "" };
    const { builder, seen } = crew({ Two: () => (isThere ? {} : { needsUser }) }, 3);
    const host = new ScriptedHost({ "This needs you": () => ((isThere = true), "done") });
    const provider = new ScriptedProvider({ ...planOf(task("T1", "Multiply"), task("T2", "Two"), task("T3", "Three")), builder, planner: [() => leavesIt(needsUser)] });
    const { pipeline, run } = await pipelineFor(sampleRepo(), { provider, host });
    await pipeline.start();
    expect(run.error).toBeUndefined();
    expect(run.stage).toBe("merged");
    expect(seen.map(({ title }) => title).sort()).toEqual(["Multiply", "Three", "Two", "Two"]);
    expect(host.decisions.filter(({ title }) => title.startsWith("This needs you"))).toHaveLength(1);
  });

  it("ask about what they add one at a time, and it is installed for the steps after them", async () => {
    const sample = sampleRepo();
    const log = join(sample.root, "setup.log");
    const adds = (name: string) => ({ cwd }: Job) => {
      write(cwd, { "package.json": JSON.stringify({ name: "sample", type: "module", dependencies: { [name]: "1" } }, null, 2) });
    };
    const { builder } = crew({ Two: adds("left") }, 3);
    let open = 0;
    const host = new ScriptedHost({ "The builder wants to add": () => (expect(open++).toBe(0), "allow") });
    const setupCommand = `echo "$(basename "$PWD") $(grep -c left package.json)" >> ${log}`;
    const provider = new ScriptedProvider({ ...planOf(task("T1", "Multiply"), task("T2", "Two"), task("T3", "Three")), builder });
    const { pipeline, run } = await pipelineFor(sample, { provider, host, config: { sandbox: { enabled: false }, setupCommand } });
    await pipeline.start();
    expect(run.error).toBeUndefined();
    expect(run.stage).toBe("merged");
    expect(open).toBe(1);
    expect(readFileSync(log, "utf8").trim().split("\n").at(-1)).toBe("add-multiply-1 1");
  });

  it("work one after the other where a second folder cannot be set up", async () => {
    const { builder, seen } = crew();
    const provider = new ScriptedProvider({ ...planOf(task("T1", "Multiply"), task("T2", "Two")), builder });
    const { pipeline, run } = await pipelineFor(sampleRepo(), { provider, config: { sandbox: { enabled: false }, setupCommand: 'case "$PWD" in *-builder-*) exit 1;; esac' } });
    await pipeline.start();
    expect(run.error).toBeUndefined();
    expect(run.stage).toBe("merged");
    expect(seen.map(({ title, folder }) => [title, folder])).toEqual([["Multiply", "add-multiply-1"], ["Two", "add-multiply-1"]]);
  });

  it("show up side by side, and go away with the run", async () => {
    const sample = sampleRepo();
    const provider = new ScriptedProvider({
      ...planOf(task("T1", "Multiply"), task("T2", "Two"), task("T3", "Three")),
      builder: [
        async (job) => {
          job.onActivity(`Reads ${titleOf(job)}`, { kind: "read", target: "math.js" });
          await new Promise((_, reject) => job.signal.addEventListener("abort", () => reject(new Error("Stopped"))));
          return buildReport;
        },
      ],
    });
    const { workspace, view, decision, answer } = workspaceFor(sample, { provider });
    const id = await workspace.start("Add functions");
    await until(() => expect(decision(id)).toBeDefined());
    answer(id, "approve");
    await until(() => expect(provider.count("builder")).toBe(3));
    expect(statusOf(view(id))).toBe("Building 3 tasks, 0 done");
    await until(() => expect(turnsOf(view(id)).filter(({ isNow }) => isNow).map(({ who }) => who).sort()).toEqual(["Builder T1", "Builder T2", "Builder T3"]));
    // The time counts from the first of them, also when another one starts later.
    expect(stepStart(view(id))).toBe(view(id).activity.find(({ task }) => task)!.at);
    // The others are at work on the same objects, so they have to notice what is removed.
    await workspace.changeTasks(id, { do: "add", text: "Write a greeting" });
    await workspace.changeTasks(id, { do: "remove", id: "T4" });
    workspace.pause(id);
    await until(() => expect(view(id).state).toBe("idle"));
    expect(view(id).run.tasks!.map(({ state }) => state)).toEqual(["waiting", "waiting", "waiting"]);
    expect(folders(sample.home)).toHaveLength(4);
    await workspace.delete(id);
    expect(folders(sample.home)).toEqual([]);
    expect(git(sample.repo, "branch", "--list", "agentx/*")).toBe("");
    expect(existsSync(join(dirname(new RunStore(sample.home).dir(id)), id))).toBe(false);
    await workspace.close();
  });
});
