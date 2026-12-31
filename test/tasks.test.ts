import { describe, expect, it, vi } from "vitest";
import { placesIn } from "../src/coordinator.js";
import { pageOf } from "../src/history.js";
import { ongoingIn } from "../src/ongoing.js";
import { newRun } from "../src/pipeline.js";
import { RunStore } from "../src/store.js";
import { changeTasks, nextTask, orderTasks, readyTasks, tasksFor, tasksIn } from "../src/tasks.js";
import type { Run, Spec, Task } from "../src/types.js";
import { statusOf } from "../src/ui/format.js";
import { advice, FakeForge, buildReport, git, good, pass, leavesIt, pipelineFor, sampleRepo, ScriptedHost, ScriptedProvider, spec, testReport, workspaceFor, write, acceptanceTest } from "./helpers.js";

const until = (check: () => void) => vi.waitFor(check, { timeout: 20_000, interval: 20 });

const task = (id: string, after: string[] = [], more: Partial<Task> = {}): Task => ({ id, title: `Do ${id}`, goal: `Goal of ${id}`, doneWhen: `${id} works`, criteria: [], files: [], after, ...more });

/** A plan in three tasks, of which the last needs the first. */
const split: Spec = {
  ...spec,
  criteria: [...spec.criteria, { id: "C2", text: "divide(6, 3) returns 2" }],
  assumptions: ["Only plain numbers"],
  tasks: [
    task("T1", [], { title: "Add multiply", goal: "Export multiply from math.js", criteria: ["C1"], files: ["math.js"] }),
    task("T2", [], { title: "Add divide", goal: "Export divide from divide.js", criteria: ["C2"] }),
    task("T3", ["T1"], { title: "List the functions", goal: "Write functions.txt" }),
  ],
};
const report = { ...testReport, criteria: [...testReport.criteria, { id: "C2", met: true, evidence: "multiply.test.js" }] };

/** Builds what the task in its prompt asks for. */
const builder = ({ cwd, prompt }: { cwd: string; prompt: string }) => {
  const title = /# Your task: (.+)/.exec(prompt)?.[1];
  if (title === "Add multiply") write(cwd, { "math.js": good });
  else if (title === "Add divide") write(cwd, { "divide.js": "export const divide = (a, b) => a / b;\n" });
  else write(cwd, { [`${(title ?? "fix").toLowerCase().replaceAll(" ", "-")}.txt`]: "done\n" });
  return { ...buildReport, summary: `Built: ${title ?? "a fix"}` };
};
const script = {
  spec: [() => ({ spec: split })],
  builder: [builder],
  tester: [({ cwd }: { cwd: string }) => (write(cwd, { "test/multiply.test.js": acceptanceTest }), report)],
};

const approved = (change: Partial<Run> = {}): Run => {
  const run: Run = { ...newRun({ id: "x-1", idea: "Do it", repoRoot: "/x", baseBranch: "main", home: "/home" }), stage: "build", spec: structuredClone(split), ...change };
  run.tasks = tasksFor(run);
  return run;
};
const ids = (run: Run) => run.tasks!.map(({ id }) => id);

it("gives the builder of a task the guidelines for its own files", async () => {
  const sample = sampleRepo();
  write(sample.repo, { "CLAUDE.md": "Use tabs.", ".claude/rules/math.md": '---\npaths: "math.js"\n---\nNo floats.', "test/AGENTS.md": "Name every test." });
  git(sample.repo, "add", "--all");
  git(sample.repo, "commit", "--quiet", "--message", "Guidelines");
  const provider = new ScriptedProvider({ ...script, spec: [() => ({ spec: split, files: ["test/math.test.js"] })] });
  const { pipeline } = await pipelineFor(sample, { provider, config });
  await pipeline.start();
  const first = provider.prompt("builder", 0);
  expect(first).toContain("# Your task: Add multiply");
  for (const text of ["Use tabs.", "No floats.", "- test/AGENTS.md, for test/**"]) expect(first).toContain(text);
  expect(first).not.toContain("Name every test.");
});

describe("the order of tasks", () => {
  it("puts a task after what it needs, and gives them new names", () => {
    const ordered = orderTasks([task("b", ["a", "gone"]), task("a"), task("c", ["b", "c"])]);
    expect(ordered.map(({ id, title, after }) => [id, title, after])).toEqual([
      ["T1", "Do a", []],
      ["T2", "Do b", ["T1"]],
      ["T3", "Do c", ["T2"]],
    ]);
  });

  it("does not get stuck on tasks that wait for each other", () => {
    expect(orderTasks([task("a", ["b"]), task("b", ["a"])]).map(({ after }) => after)).toEqual([[], ["T1"]]);
  });

  it("is a single task in a small run, and in a plan without a split", () => {
    expect(tasksFor({ spec: { ...split, size: "small" } })).toMatchObject([{ id: "T1", title: spec.title, criteria: ["C1", "C2"] }]);
    expect(tasksFor({ spec })).toHaveLength(1);
  });
});

describe("changing tasks", () => {
  it("adds one that waits for the rest, until it is moved up", () => {
    const run = approved();
    expect(changeTasks(run, { do: "add", text: "Also add a menu" })).toBe("Added as T4.");
    expect(run.tasks!.at(-1)!.after).toEqual(["T1", "T2", "T3"]);
    expect(changeTasks(run, { do: "move", id: "T4", by: -1 })).toBe("Moved T4. T4 no longer waits for T3.");
    expect(ids(run)).toEqual(["T1", "T2", "T4", "T3"]);
    expect(() => changeTasks(run, { do: "move", id: "T1", by: -1 })).toThrow("cannot go further up");
  });

  it("removes one together with the criteria that only it would meet", () => {
    const run = approved();
    changeTasks(run, { do: "remove", id: "T1" });
    expect(ids(run)).toEqual(["T2", "T3"]);
    expect(run.tasks![1]!.after).toEqual([]);
    expect(run.spec!.criteria.map(({ id }) => id)).toEqual(["C2"]);
    expect(run.requests).toEqual(["Leave this part of the plan out: Add multiply. Export multiply from math.js. Done when: T1 works"]);
    expect(() => changeTasks(run, { do: "remove", id: "T2" })).toThrow("Nothing would be left");
  });

  it("leaves alone what is built or being built", () => {
    const run = approved();
    run.tasks![0]!.state = "done";
    run.tasks![1]!.state = "working";
    expect(() => changeTasks(run, { do: "remove", id: "T1" })).toThrow("T1 is done");
    expect(() => changeTasks(run, { do: "edit", id: "T2", to: { title: "x", goal: "", doneWhen: "" } })).toThrow("T2 is being built");
    expect(() => changeTasks(run, { do: "move", id: "T3", by: -1 })).toThrow("cannot go further up");
    expect(nextTask(run.tasks)!.id).toBe("T3");
  });

  it("has a task wait for one that is being built and is about the same file", () => {
    const run = approved();
    run.tasks![0]!.state = "working";
    run.tasks![1]!.files = ["math.js"];
    expect(tasksIn({ run }).map(({ note }) => note)).toEqual(["", "After T1", "After T1"]);
    expect(readyTasks(run.tasks!)).toEqual([]);
    run.tasks![0]!.state = "done";
    expect(readyTasks(run.tasks!).map(({ id }) => id)).toEqual(["T2", "T3"]);
  });
});

/** Several builders at a time are tested in builders.test.ts. */
const config = { sandbox: { enabled: false }, builders: 1 };

describe("a run in tasks", () => {
  it("gives each builder only its own task, and merges once", async () => {
    const sample = sampleRepo();
    const provider = new ScriptedProvider(script);
    const host = new ScriptedHost();
    const forge = new FakeForge(sample.origin);
    const { pipeline, run } = await pipelineFor(sample, { config, provider, host, forge });
    await pipeline.start();
    expect(run.error).toBeUndefined();
    expect(run.stage).toBe("merged");
    expect(run.tasks!.map(({ state }) => state)).toEqual(["done", "done", "done"]);
    expect(provider.calls.map(({ agent }) => agent)).toEqual(["spec", "builder", "builder", "builder", "tester", "reviewer"]);
    expect(git(sample.origin, "ls-tree", "-r", "--name-only", "main").split("\n")).toEqual(expect.arrayContaining(["divide.js", "list-the-functions.txt", "math.js"]));
    expect(forge.merges).toBe(1);

    const [first, second, third] = [0, 1, 2].map((turn) => provider.prompt("builder", turn));
    expect(first).toContain("Export multiply from math.js");
    expect(first).toContain("- C1: multiply(3, 4) returns 12");
    expect(first).not.toContain("divide(6, 3)");
    expect(first).not.toContain("Only plain numbers");
    expect(second).toContain("- Add multiply (built already)\n- List the functions");
    // It needs that one, so it hears what came out of it.
    expect(third).toContain("- Add multiply (built already)\n  Built: Add multiply\n- Add divide (built already)");
    // A conversation of its own costs less than one that goes on.
    expect(provider.calls.filter(({ agent }) => agent === "builder").map(({ task }) => task.session)).toEqual([undefined, undefined, undefined]);
    expect(host.decisions.at(-1)!.sections![0]!.text).toContain("- **Add multiply**: Built: Add multiply\n- **Add divide**: Built: Add divide");
    expect(pageOf(run)).toContain("## Tasks\n\n- [x] T1: Add multiply\n- [x] T2: Add divide");
    expect(run.turns!.filter(({ agent }) => agent === "builder").map(({ task }) => task)).toEqual(["Add multiply", "Add divide", "List the functions"]);
  });

  it("fixes a problem in the whole change, once all tasks are built", async () => {
    const provider = new ScriptedProvider({
      ...script,
      reviewer: [() => ({ summary: "No", findings: [{ severity: "blocking", location: "math.js:1", problem: "Overflows" }] }), () => ({ summary: "Fine", findings: [] })],
    });
    const { pipeline, run } = await pipelineFor(sampleRepo(), { config, provider });
    await pipeline.start();
    expect(run.stage).toBe("merged");
    expect(provider.count("builder")).toBe(4);
    expect(provider.prompt("builder", 3)).toContain("math.js:1: Overflows");
    expect(provider.prompt("builder", 3)).toContain("do not build them again:\n- **Add multiply**: Built: Add multiply");
    expect(provider.prompt("reviewer", 1)).toContain("The builder's last report: Built: a fix");
  });

  it("does a task again when the user refuses what it adds", async () => {
    const withPackage = JSON.stringify({ name: "sample", type: "module", dependencies: { lodash: "4" } });
    const provider = new ScriptedProvider({
      ...script,
      builder: [
        (job) => (write(job.cwd, { "package.json": withPackage }), builder(job)),
        (job) => (write(job.cwd, { "package.json": JSON.stringify({ name: "sample", type: "module" }) }), builder(job)),
        builder,
      ],
    });
    const { pipeline, run } = await pipelineFor(sampleRepo(), { config, provider, host: new ScriptedHost({ "The builder wants to add": "refuse" }) });
    await pipeline.start();
    expect(run.stage).toBe("merged");
    expect(provider.count("builder")).toBe(4);
    expect(provider.prompt("builder", 1)).toContain("# Your task: Add multiply");
    expect(provider.prompt("builder", 1)).toContain("The user refused these additions: lodash");
    expect(provider.calls.filter(({ agent }) => agent === "builder").map(({ task }) => task.session)).toEqual([undefined, "builder-session", undefined, undefined]);
  });

  it("asks the user about one task that a builder cannot finish, and only that builder goes on with it", async () => {
    const needsUser = { problem: "The compiler is missing.", steps: "Install it.", command: "" };
    const provider = new ScriptedProvider({ ...script, builder: [builder, () => ({ ...buildReport, summary: "Stopped", needsUser }), builder], planner: [() => leavesIt(needsUser)] });
    const seen: unknown[] = [];
    const host = new ScriptedHost({
      "This needs you": () => {
        seen.push(...tasksIn({ run }).map(({ state, note }) => [state, note]));
        expect(() => changeTasks(run, { do: "remove", id: "T2" })).toThrow("T2 has a problem that is not solved yet");
        return "done";
      },
    });
    const { pipeline, run } = await pipelineFor(sampleRepo(), { config, provider, host });
    await pipeline.start();
    expect(run.error).toBeUndefined();
    expect(run.stage).toBe("merged");
    expect(seen).toEqual([["done", ""], ["blocked", "The compiler is missing."], ["waiting", ""]]);
    expect(provider.calls.map(({ agent }) => agent)).toEqual(["spec", "builder", "builder", "planner", "builder", "builder", "tester", "reviewer", "memory"]);
    expect(provider.prompt("builder", 2)).toContain("# Your task: Add divide");
    expect(provider.prompt("builder", 2)).toContain("The user has put this right: The compiler is missing.\nGo on, and finish your task.");
    expect(provider.prompt("builder", 3)).not.toContain("The compiler is missing.");
  });

  it("goes on after a task that needs no change", async () => {
    const provider = new ScriptedProvider({ ...script, builder: [builder, () => ({ ...buildReport, summary: "It is there already" }), builder] });
    const { pipeline, run } = await pipelineFor(sampleRepo(), { config, provider });
    await pipeline.start();
    expect(run.stage).toBe("merged");
    expect(provider.count("builder")).toBe(3);
    expect(provider.count("planner")).toBe(0);
  });

  it("has the planner look into a task that cannot work, and tells its builder what to do", async () => {
    const provider = new ScriptedProvider({ ...script, builder: [builder, () => ({ ...buildReport, planProblem: "There is no such number." }), builder], planner: [() => advice] });
    const { pipeline, run } = await pipelineFor(sampleRepo(), { config, provider });
    await pipeline.start();
    expect(run.stage).toBe("merged");
    expect(provider.count("builder")).toBe(4);
    expect(provider.prompt("planner", 0)).toContain("It came up in one task of the plan: Add divide.");
    expect(provider.prompt("planner", 0)).toContain("because they come later:\n- List the functions");
    expect(provider.prompt("builder", 2)).toContain("What you have to do: Multiply the numbers.");
  });

  it("keeps what is built when the plan changes in the middle", async () => {
    const changed = { ...split, tasks: [split.tasks[0]!, { ...split.tasks[1]!, title: "Add subtract", files: ["subtract.js"] }] };
    const provider = new ScriptedProvider({
      ...script,
      spec: [() => ({ spec: split }), () => ({ spec: changed })],
      builder: [builder, () => ({ ...buildReport, planProblem: "Nobody can divide." }), builder],
      planner: [() => ({ ...advice, next: "plan", fixes: [], steps: "Subtract instead." })],
    });
    const host = new ScriptedHost();
    const { pipeline, run } = await pipelineFor(sampleRepo(), { config, provider, host });
    await pipeline.start();
    expect(run.error).toBeUndefined();
    expect(run.stage).toBe("merged");
    expect(host.decisions.filter(({ title }) => title === "Build this?")).toHaveLength(2);
    expect(provider.prompt("spec", 1)).toMatch(/These tasks are built.*\n- Add multiply$/m);
    expect(run.tasks!.map(({ id, title, state }) => [id, title, state])).toEqual([["T1", "Add multiply", "done"], ["T2", "Add subtract", "done"]]);
    // The new task, and one look at the whole change for what no longer belongs to it.
    expect(provider.count("builder")).toBe(4);
    expect(provider.prompt("builder", 2)).toContain("# Your task: Add subtract");
    expect(provider.prompt("builder", 3)).toContain("The user has approved a changed plan");
  });

  it("goes on with the tasks that are left after a problem, and shows which one is blocked", async () => {
    const sample = sampleRepo();
    const broken = new ScriptedProvider({ ...script, builder: [builder, () => { throw new Error("The limit is reached."); }] });
    const first = await pipelineFor(sample, { config, provider: broken });
    await first.pipeline.start();
    const saved = await first.store.load(first.run.id);
    expect(tasksIn({ run: saved }).map(({ state, note }) => [state, note])).toEqual([
      ["done", ""],
      ["blocked", "Unexpected error: The limit is reached."],
      ["waiting", ""],
    ]);
    const provider = new ScriptedProvider(script);
    const second = await pipelineFor(sample, { config, run: saved, provider });
    await second.pipeline.start();
    expect(second.run.stage).toBe("merged");
    expect(provider.count("builder")).toBe(2);
  });

  it("builds a task that was added while it asked to merge, and checks everything again", async () => {
    const provider = new ScriptedProvider(script);
    let pipeline: Awaited<ReturnType<typeof pipelineFor>>["pipeline"];
    const host = new ScriptedHost({
      "Merge into": [
        () => {
          void pipeline.change({ do: "add", text: "Write a greeting" });
          return "merge";
        },
        "merge",
      ],
    });
    const sample = sampleRepo();
    const made = await pipelineFor(sample, { config, provider, host });
    pipeline = made.pipeline;
    await pipeline.start();
    expect(made.run.stage).toBe("merged");
    expect(git(sample.origin, "ls-tree", "-r", "--name-only", "main")).toContain("write-a-greeting.txt");
    expect(provider.prompt("tester", 1)).toContain("- Write a greeting");
    expect(provider.prompt("reviewer", 1)).toContain("which win over the criteria:\n- Write a greeting");
  });

  it("continues a run from before there were tasks", async () => {
    const sample = sampleRepo();
    const first = await pipelineFor(sample, { config, host: new ScriptedHost({ "Merge into": () => { throw new Error("Stop"); } }) });
    await first.pipeline.start();
    const saved = await first.store.load(first.run.id);
    delete saved.tasks;
    delete (saved.spec as Partial<Spec>).tasks;
    for (const build of saved.builds) delete build.task;
    const provider = new ScriptedProvider();
    const second = await pipelineFor(sample, { run: saved, provider });
    await second.pipeline.start();
    expect(second.run.stage).toBe("merged");
    expect(provider.calls).toEqual([]);
  });
});

describe("the backlog", () => {
  it("keeps an idea for later, and starts it when the user wants it", async () => {
    const sample = sampleRepo();
    const { workspace, view, decision } = workspaceFor(sample);
    const id = await workspace.keep("Add a dark mode");
    expect(statusOf(view(id))).toBe("Kept for later");
    await expect(workspace.tell(id, "Make it blue", false)).rejects.toThrow("only kept for later");
    await workspace.reword(id, "Add multiply to math");
    // It is still there in a new process, and does not start by itself.
    const later = workspaceFor(sample);
    await later.workspace.refresh();
    await later.workspace.takeHandovers();
    expect(later.view(id)).toMatchObject({ state: "idle", run: { idea: "Add multiply to math", isLater: true } });
    const known = await ongoingIn(new RunStore(sample.home), sample.repo, later.workspace.current().runs);
    expect(known).toContain("- Add multiply to math\n  Id: ");
    expect(known).toContain("Status: Kept for later\n");
    await workspace.resume(id);
    await until(() => expect(decision(id)?.title).toBe("Build this?"));
    expect(view(id).run).toMatchObject({ baseBranch: "main" });
    expect(view(id).run.isLater).toBeUndefined();
    await workspace.close();
  });

  it("changes the tasks of a paused run and of one at work", async () => {
    const sample = sampleRepo();
    let finish = () => {};
    const held = new Promise<void>((resolve) => (finish = resolve));
    const provider = new ScriptedProvider({ ...script, builder: [async (job) => (await held, builder(job)), builder] });
    const { workspace, view, decision, answer } = workspaceFor(sample, { provider, config });
    const id = await workspace.start("Add functions");
    await until(() => expect(decision(id)).toBeDefined());
    await expect(workspace.changeTasks(id, { do: "remove", id: "T1" })).rejects.toThrow("not approved yet");
    answer(id, "approve");
    await until(() => expect(provider.count("builder")).toBe(1));
    expect(statusOf(view(id))).toBe("Building, task 1 of 3");
    expect(await workspace.changeTasks(id, { do: "remove", id: "T3" })).toBe("Removed T3.");
    await expect(workspace.changeTasks(id, { do: "remove", id: "T1" })).rejects.toThrow("T1 is being built");
    const known = await ongoingIn(new RunStore(sample.home), sample.repo, workspace.current().runs);
    expect(known).toContain("Tasks: T1 Add multiply (working); T2 Add divide (waiting)");
    finish();
    await until(() => expect(decision(id)?.title).toContain("Merge into"));
    expect(provider.count("builder")).toBe(2);
    await workspace.close();
    expect(await workspace.changeTasks(id, { do: "add", text: "Write a greeting" })).toBe("Added as T3.");
    expect((await new RunStore(sample.home).load(id)).tasks!.map((one) => one.id)).toEqual(["T1", "T2", "T3"]);
  });

  it("only offers places for a message that can take it", () => {
    const later = { ...newRun({ id: "later-1", idea: "Dark mode", repoRoot: "/x", baseBranch: "", home: "/home" }), isLater: true as const };
    const planned: Run = { ...approved(), id: "planned-1", stage: "approve" };
    delete planned.tasks;
    const runs = [approved(), planned, later].map((run) => ({ run, state: "idle" as const, activity: [] }));
    const projects = [{ path: "/x", name: "x", isMissing: false, runs }];
    const places = (as: "task" | "change" | "later", run?: string) => placesIn(pass("Add a menu", { as, project: "x", ...(run && { run }) }), "", projects).to.map((place) => place.as);
    expect(places("task", "x-1")).toEqual(["task"]);
    expect(places("task", "planned-1")).toEqual(["change"]);
    expect(places("change", "later-1")).toEqual(["open"]);
    expect(places("later")).toEqual(["later"]);
  });
});
