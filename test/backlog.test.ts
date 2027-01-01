import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, renameSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { entryOf, readEntry, sameName } from "../src/backlog.js";
import { newRun } from "../src/pipeline.js";
import { tasksFor } from "../src/tasks.js";
import type { Run, Spec, Task } from "../src/types.js";
import { statusOf } from "../src/ui/format.js";
import { buildReport, git, good, pipelineFor, sampleRepo, ScriptedHost, ScriptedProvider, spec, workspaceFor, write } from "./helpers.js";

const until = (check: () => void) => vi.waitFor(check, { timeout: 20_000, interval: 20 });
const branch = "agentx/backlog";
type Sample = ReturnType<typeof sampleRepo>;

const filesIn = (origin: string) => git(origin, "ls-tree", "--name-only", branch).split("\n").filter((name) => name !== "README.md");
const textOf = (origin: string, id: string) => git(origin, "show", `${branch}:${id}.md`);
const commits = (origin: string) => Number(git(origin, "rev-list", "--count", branch));

/** The same project on the machine of somebody else. */
function colleague({ root, origin }: Sample): Sample {
  const repo = join(root, "theirs");
  git(root, "clone", "--quiet", origin, repo);
  return { root, origin, repo, home: join(root, "their-home") };
}

/** Changes the branch by hand, as Sam would on GitHub. */
function edit({ root, origin }: Sample, files: Record<string, string>, removed: string[] = []) {
  const folder = join(root, `edit-${Math.random()}`);
  git(root, "clone", "--quiet", "--branch", branch, origin, folder);
  write(folder, files);
  for (const name of removed) git(folder, "rm", "--quiet", name);
  git(folder, "add", "--all");
  execFileSync("git", ["commit", "--quiet", "-m", "By hand"], { cwd: folder, env: { ...process.env, GIT_AUTHOR_NAME: "Sam", GIT_AUTHOR_EMAIL: "sam@example.com" } });
  git(folder, "push", "--quiet", "origin", branch);
}

const task = (id: string, title: string, after: string[] = []): Task => ({ id, title, goal: `Goal of ${title}`, doneWhen: "It works", criteria: id === "T1" ? ["C1"] : [], files: [], after });
const plan: Spec = { ...spec, tasks: [task("T1", "Write the format"), task("T2", "Add the button", ["T1"])] };

describe("an idea in the repository", () => {
  const run: Run = { ...newRun({ id: "x-1", idea: "Let people\nmultiply", repoRoot: "/x", baseBranch: "main", home: "/home" }), stage: "build", spec: plan };

  it("has its plan and its tasks once the plan is approved, and nothing about this machine", () => {
    expect(entryOf(run, "Ada")).not.toContain("Write the format");
    const tasks = tasksFor(run);
    const text = entryOf({ ...run, tasks }, "Ada");
    expect(text).toContain("# Add a multiply function\n\n> Let people\n> multiply\n");
    expect(text).toContain("- [ ] multiply(3, 4) returns 12");
    expect(text).toContain("- [ ] **T2** Add the button (after T1)\n  - Goal of Add the button\n  - Done when: It works");
    expect(readEntry(text)).toMatchObject({ isLater: false, by: "Ada", idea: "Add a multiply function", tasks: [{ id: "T1", after: [] }, { id: "T2", title: "Add the button", after: ["T1"] }] });
    // Who builds what at this moment would only make noise.
    expect(entryOf({ ...run, tasks: tasks.map((one) => ({ ...one, state: "working", session: "s", folder: "/home/x" })) }, "Ada")).toBe(text);
    expect(entryOf({ ...run, tasks: tasks.map((one) => ({ ...one, state: "done" })) }, "Ada")).toContain("- [x] **T1**");
  });

  it("can be written by hand", () => {
    expect(readEntry("# Sell gift cards\n\nWith a code.\n")).toMatchObject({ isLater: true, idea: "Sell gift cards\n\nWith a code." });
    expect(readEntry("Ring \u001b[31mthe bell\u0007")!.idea).toBe("Ring [31mthe bell");
    expect(readEntry("---\nstatus: nonsense\n---\nHello")).toBeUndefined();
    expect(readEntry("  \n")).toBeUndefined();
  });
});

describe("the backlog in the repository", () => {
  it("has an idea from the start until it is merged, and then its plan is in main", async () => {
    const sample = sampleRepo();
    const { workspace, decision, answer, view } = workspaceFor(sample, { isShared: true, provider: new ScriptedProvider({ spec: [() => ({ spec: plan })], builder: [({ cwd, prompt }) => (write(cwd, prompt.includes("task: Write") ? { "math.js": readFileSync(join(cwd, "math.js"), "utf8") + "export const multiply = (a, b) => a * b;\n" } : { "button.txt": "x" }), buildReport)] }) });
    const id = await workspace.keep("Multiply numbers");
    await workspace.share(true);
    expect(textOf(sample.origin, id)).toBe("---\nstatus: later\n---\nMultiply numbers");
    expect(git(sample.origin, "show", `${branch}:README.md`)).toContain("# The backlog");
    // Nothing of it is in the user's own folder or branch.
    expect(git(sample.repo, "status", "--porcelain")).toBe("");
    expect(git(sample.repo, "branch", "--list", branch)).toBe("");

    await workspace.resume(id);
    await until(() => expect(decision(id)?.title).toBe("Build this?"));
    answer(id, "approve");
    await until(() => expect(decision(id)?.title).toContain("Merge into"));
    await workspace.share();
    expect(textOf(sample.origin, id)).toContain("- [x] **T2** Add the button (after T1)");
    answer(id, "merge");
    await until(() => expect(view(id).run.stage).toBe("merged"));
    await workspace.close();
    expect(filesIn(sample.origin)).toEqual([]);
    const merged = git(sample.origin, "show", `main:.agentx/plans/${id}.md`);
    expect(merged).toContain("# Add a multiply function\n\n> Multiply numbers");
    expect(merged).toContain("- [x] multiply(3, 4) returns 12");
    expect(merged).not.toContain("**T1**");
  });

  it("does nothing when nothing has changed", async () => {
    const sample = sampleRepo();
    const { workspace } = workspaceFor(sample, { isShared: true });
    await workspace.keep("Dark mode");
    for (const _ of [1, 2, 3]) await workspace.share(true);
    expect(commits(sample.origin)).toBe(1);
  });

  it("takes over what was only on this machine, and keeps it when the branch is gone", async () => {
    const sample = sampleRepo();
    const before = workspaceFor(sample);
    const [first, second] = [await before.workspace.keep("Dark mode"), await before.workspace.keep("Gift cards")];
    const after = workspaceFor(sample, { isShared: true });
    await after.workspace.refresh();
    await after.workspace.share(true);
    expect(filesIn(sample.origin)).toEqual([first, second].map((id) => `${id}.md`).sort());
    git(sample.origin, "update-ref", "-d", `refs/heads/${branch}`);
    await after.workspace.share(true);
    expect(after.workspace.current().runs).toHaveLength(2);
    expect(filesIn(sample.origin)).toHaveLength(2);
  });

  it("is shared: ideas come from others, change, and go away", async () => {
    const sample = sampleRepo();
    const mine = workspaceFor(sample, { isShared: true });
    const kept = await mine.workspace.keep("Dark mode");
    const gone = await mine.workspace.keep("Fireworks");
    await mine.workspace.share(true);
    edit(sample, { [`${kept}.md`]: "Dark mode, also for the login\n", "gift-cards.md": "# Sell gift cards\n", "not an idea.md": "no", "../x.txt": "no" }, [`${gone}.md`]);
    await mine.workspace.share(true);
    const ideas = () => Object.fromEntries(mine.workspace.current().runs.map(({ run }) => [run.id, run.idea]));
    expect(ideas()).toEqual({ [kept]: "Dark mode, also for the login", "gift-cards": "Sell gift cards" });
    // The agents hear that these are not the user's own words.
    expect(mine.view("gift-cards").run).toMatchObject({ isLater: true, handover: { by: "Sam" } });
    // What the user deletes is gone for everybody.
    await mine.workspace.delete("gift-cards");
    await mine.workspace.share(true);
    expect(filesIn(sample.origin).sort()).toEqual([`${kept}.md`, "not an idea.md"].sort());
    expect(Object.keys(ideas())).toEqual([kept]);
  });

  it("shows what others work on, and lets nobody start it twice", async () => {
    const sample = sampleRepo();
    const mine = workspaceFor(sample, { isShared: true });
    const id = await mine.workspace.keep("Multiply numbers");
    await mine.workspace.share(true);
    const theirs = workspaceFor(colleague(sample), { isShared: true, provider: new ScriptedProvider({ spec: [() => ({ spec: plan })], builder: [() => new Promise(() => {}) as never] }) });
    await theirs.workspace.share(true);
    // Git does not check the email of an author, so what comes in through the repository never counts as the user's own words.
    expect(theirs.view(id).run.handover).toEqual({ by: sameName });
    await theirs.workspace.resume(id);
    await until(() => expect(theirs.decision(id)?.title).toBe("Build this?"));
    theirs.answer(id, "approve");
    await until(() => expect(theirs.view(id).run.tasks?.[0]?.state).toBe("working"));
    await theirs.workspace.share(true);

    await expect(mine.workspace.resume(id)).rejects.toThrow("Somebody else has started");
    const { runs, shared } = mine.workspace.current();
    expect(runs).toEqual([]);
    expect(shared!.others).toHaveLength(1);
    expect(statusOf(shared!.others[0]!)).toBe("With Test");
    expect(shared!.others[0]!.run.tasks!.map(({ title }) => title)).toEqual(["Write the format", "Add the button"]);
    // It stays theirs, however often this side looks.
    const before = commits(sample.origin);
    await mine.workspace.share(true);
    expect(commits(sample.origin)).toBe(before);
  });

  it("keeps the changes of two people who save at the same moment", async () => {
    const sample = sampleRepo();
    const [mine, theirs] = [workspaceFor(sample, { isShared: true }), workspaceFor(colleague(sample), { isShared: true })];
    await Promise.all([mine.workspace.keep("Dark mode"), theirs.workspace.keep("Gift cards")]);
    await Promise.all([mine.workspace.share(true), theirs.workspace.share(true)]);
    expect(filesIn(sample.origin)).toHaveLength(2);
    expect([mine, theirs].map(({ workspace }) => workspace.current().shared?.problem)).toEqual([undefined, undefined]);
    await Promise.all([mine.workspace.share(true), theirs.workspace.share(true)]);
    expect([mine, theirs].map(({ workspace }) => workspace.current().runs.length)).toEqual([2, 2]);
  });

  it("lets nothing leave this computer before the user has said where ideas are kept", async () => {
    const sample = sampleRepo();
    const { workspace } = workspaceFor(sample, { isShared: "undecided" });
    const id = await workspace.keep("Dark mode");
    await workspace.start("Gift cards");
    for (const _ of [1, 2]) await workspace.share(true);
    expect(await workspace.isUndecided()).toBe(true);
    expect(workspace.current().shared).toEqual({ others: [], isUndecided: true });
    expect(git(sample.origin, "branch", "--list", branch)).toBe("");
    await workspace.close();
    expect(git(sample.origin, "branch", "--list", branch)).toBe("");

    await workspaceFor(sample, { isShared: "undecided" }).workspace.agreeToShare();
    // Once is enough, also for the next window and the background process.
    const next = workspaceFor(sample, { isShared: "undecided" }).workspace;
    await next.refresh();
    await next.share(true);
    expect(await next.isUndecided()).toBe(false);
    expect(filesIn(sample.origin)).toHaveLength(2);
    expect(textOf(sample.origin, id)).toContain("Dark mode");
  });

  it("does not ask where the backlog is in the repository already, where it is off, or where nothing could be pushed", async () => {
    const shared = sampleRepo();
    const mine = workspaceFor(shared, { isShared: true }).workspace;
    await mine.keep("Dark mode");
    await mine.share(true);
    const theirs = workspaceFor(colleague(shared), { isShared: "undecided" }).workspace;
    expect(await theirs.isUndecided()).toBe(false);
    expect(theirs.current().runs).toHaveLength(1);

    const off = sampleRepo();
    write(off.repo, { "agentx.config.json": JSON.stringify({ backlog: "local" }) });
    expect(await workspaceFor(off, { isShared: "undecided" }).workspace.isUndecided()).toBe(false);

    const alone = sampleRepo();
    git(alone.repo, "remote", "remove", "origin");
    const { workspace } = workspaceFor(alone, { isShared: "undecided" });
    await workspace.keep("Dark mode");
    expect(await workspace.isUndecided()).toBe(false);
    // Once there is an origin, there is something to ask.
    git(alone.repo, "remote", "add", "origin", alone.origin);
    await workspace.share(true);
    expect(await workspace.isUndecided()).toBe(true);
  });

  it("goes on without a connection, and saves later", async () => {
    const sample = sampleRepo();
    const { workspace } = workspaceFor(sample, { isShared: true });
    renameSync(sample.origin, `${sample.origin}.away`);
    await workspace.keep("Dark mode");
    await workspace.share(true);
    expect(workspace.current().shared?.problem).toContain("git ls-remote failed");
    renameSync(`${sample.origin}.away`, sample.origin);
    await workspace.share(true);
    expect(workspace.current().shared).toEqual({ others: [] });
    expect(filesIn(sample.origin)).toHaveLength(1);
  });

  it("works without an origin, and waits for the first commit", async () => {
    const sample = sampleRepo();
    git(sample.repo, "remote", "remove", "origin");
    const { workspace } = workspaceFor(sample, { isShared: true });
    const id = await workspace.keep("Dark mode");
    await workspace.share(true);
    expect(textOf(sample.repo, id)).toContain("Dark mode");
    await workspace.delete(id);
    await workspace.share(true);
    expect(filesIn(sample.repo)).toEqual([]);

    // The backlog must not become the main branch of an empty project.
    const empty = join(sample.root, "empty.git");
    git(sample.root, "init", "--quiet", "--bare", empty);
    git(sample.repo, "remote", "add", "origin", empty);
    await workspace.keep("Gift cards");
    await workspace.share(true);
    expect(git(empty, "for-each-ref")).toBe("");
  });
});

it("leaves the repository alone when the user wants the backlog only here", async () => {
  const sample = sampleRepo();
  const { pipeline, run } = await pipelineFor(sample, { config: { sandbox: { enabled: false }, backlog: "local" }, host: new ScriptedHost() });
  await pipeline.start();
  expect(run.stage).toBe("merged");
  expect(git(sample.origin, "ls-tree", "-r", "--name-only", "main")).not.toContain(".agentx");
  expect(existsSync(join(sample.home, "backlog"))).toBe(false);
});

it("leaves the plan out of a change when the user has said during the run that ideas stay here", async () => {
  const sample = sampleRepo();
  const builder = ({ cwd }: { cwd: string }) => {
    write(cwd, { "math.js": good });
    write(sample.repo, { "agentx.config.json": JSON.stringify({ backlog: "local" }) });
    return buildReport;
  };
  const { pipeline, run } = await pipelineFor(sample, { provider: new ScriptedProvider({ builder: [builder] }), host: new ScriptedHost() });
  await pipeline.start();
  expect(run.stage).toBe("merged");
  expect(git(sample.origin, "ls-tree", "-r", "--name-only", "main")).not.toContain(".agentx/plans");
});
