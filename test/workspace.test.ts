import { existsSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { ongoingIn } from "../src/ongoing.js";
import { RunStore } from "../src/store.js";
import { buildReport, git, good, sampleRepo, ScriptedProvider, spec, workspaceFor, write } from "./helpers.js";

const until = (check: () => void) => vi.waitFor(check, { timeout: 20_000, interval: 20 });

it("works on two runs side by side", async () => {
  const sample = sampleRepo();
  const { workspace, decision, answer } = workspaceFor(sample);
  const [first, second] = await Promise.all([workspace.start("Add multiply once"), workspace.start("Add multiply twice")]);
  await until(() => {
    expect(decision(first)?.title).toContain("Build this?");
    expect(decision(second)?.title).toContain("Build this?");
  });
  answer(first, "approve");
  await until(() => expect(decision(first)?.title).toContain("Merge into main?"));
  expect(decision(second)?.title).toContain("Build this?");
  answer(first, "merge");
  await until(() => expect(workspace.current().runs.find(({ run }) => run.id === first)).toMatchObject({ state: "idle", run: { stage: "merged" } }));
  answer(second, "cancel");
  await until(() => expect(workspace.current().runs.every(({ state }) => state === "idle")).toBe(true));
});

it("pauses, keeps what happened, and resumes in a new process", async () => {
  const sample = sampleRepo();
  const before = workspaceFor(sample);
  const id = await before.workspace.start("Add multiply to math");
  await until(() => expect(before.decision(id)).toBeDefined());
  await before.workspace.close();
  expect(before.view(id)).toMatchObject({ state: "idle", decision: undefined, run: { stage: "approve" } });

  const after = workspaceFor(sample);
  await after.workspace.refresh();
  expect(after.view(id).activity.map(({ line }) => line)).toContain("Making a separate copy of main to work in");
  await after.workspace.resume(id);
  await until(() => expect(after.decision(id)?.title).toContain("Build this?"));
  after.answer(id, "approve");
  await until(() => expect(after.decision(id)?.title).toContain("Merge into"));
  await after.workspace.close();
  expect(after.view(id).activity.map(({ who, line }) => `${who}: ${line}`)).toContain("you: Approve and build");
  // Without an open worktree, the changes come from the run's branch.
  expect(await after.workspace.diff(id)).toContain("+export const multiply");
});

it("does not start while the setup has a problem", async () => {
  const sample = sampleRepo();
  const { workspace } = workspaceFor(sample, { problem: "Your Claude CLI is too old." });
  await expect(workspace.start("Add multiply to math")).rejects.toThrow("Your Claude CLI is too old.");
  await workspace.refresh();
  expect(workspace.current().runs).toEqual([]);
});

it("leaves alone a run that another terminal has open", async () => {
  const sample = sampleRepo();
  const { workspace, view } = workspaceFor(sample);
  const id = await workspace.start("Add multiply to math");
  const other = workspaceFor(sample);
  await other.workspace.refresh();
  expect(other.view(id).state).toBe("elsewhere");
  // It still knows what the run asks there.
  const store = new RunStore(sample.home);
  await until(() => expect(view(id).decision).toBeDefined());
  expect(await ongoingIn(store, sample.repo, other.workspace.current().runs)).toContain("Waits for the user to answer: Build this?");
  await expect(other.workspace.resume(id)).rejects.toThrow("already open");
  await workspace.close();
  await other.workspace.refresh();
  expect(other.view(id).state).toBe("idle");
  expect(view(id).state).toBe("idle");
});

it("keeps how a run ended when it ends during a refresh", async () => {
  const sample = sampleRepo();
  const store = new RunStore(sample.home);
  const { workspace, view, decision, answer } = workspaceFor(sample, { store });
  const id = await workspace.start("Add multiply to math");
  await until(() => expect(decision(id)).toBeDefined());

  // The refresh reads the run while it is still open, and is slow to finish.
  const before = await store.list(sample.repo);
  let finishReading = () => {};
  const list = vi.spyOn(store, "list").mockImplementation(() => new Promise((resolve) => (finishReading = () => resolve(before))));
  store.isOpen = async () => true;
  const refresh = workspace.refresh();
  await until(() => expect(list).toHaveBeenCalled());
  answer(id, "cancel");
  await until(() => expect(view(id).state).toBe("idle"));
  finishReading();
  await refresh;
  expect(view(id)).toMatchObject({ state: "idle", run: { stage: "cancelled" } });
});

it("shows why a run stopped, without control characters from an agent", async () => {
  const sample = sampleRepo();
  const provider = new ScriptedProvider({
    spec: [
      ({ onActivity }) => {
        onActivity("Reading \u001b[2Jfiles\nand more");
        throw new Error("No connection");
      },
    ],
  });
  const { workspace, view } = workspaceFor(sample, { provider });
  const id = await workspace.start("Add multiply to math");
  await until(() => expect(view(id).state).toBe("idle"));
  expect(view(id).run.error).toContain("No connection");
  const lines = (await new RunStore(sample.home).activity(id, 10)).map(({ line }) => line);
  expect(lines).toContain("Reading [2Jfiles and more");
  expect(lines.at(-1)).toContain("Stopped: ");
  expect(git(sample.repo, "status", "--porcelain")).toBe("");
});

it("pauses a run to archive it, and brings it back when it is resumed", async () => {
  const sample = sampleRepo();
  const { workspace, view, decision } = workspaceFor(sample);
  const id = await workspace.start("Add multiply to math");
  await until(() => expect(decision(id)).toBeDefined());
  const other = workspaceFor(sample);
  await workspace.archive(id, true);
  const { updatedAt } = view(id).run;
  expect(view(id)).toMatchObject({ state: "idle", run: { stage: "approve", archivedAt: expect.any(String) } });
  await other.workspace.refresh();
  expect(other.view(id).run).toMatchObject({ updatedAt, archivedAt: expect.any(String) });
  await workspace.resume(id);
  await until(() => expect(decision(id)).toBeDefined());
  expect(view(id).run.archivedAt).toBeUndefined();
  await workspace.close();
});

it("says what deleting a run would lose, and leaves nothing of it behind", async () => {
  const sample = sampleRepo();
  const { workspace, view, decision, answer } = workspaceFor(sample);
  const id = await workspace.start("Add multiply to math");
  await until(() => expect(decision(id)).toBeDefined());
  expect(await workspace.unsavedWork(id)).toEqual({ commits: 0, files: 0 });
  answer(id, "approve");
  await until(() => expect(decision(id)?.title).toContain("Merge into"));
  const { branch, worktree } = view(id).run;
  // The branch is on GitHub by now.
  expect(await workspace.unsavedWork(id)).toEqual({ commits: 0, files: 0 });
  git(sample.repo, "update-ref", "-d", `refs/remotes/origin/${branch}`);
  write(worktree, { "math.js": "changed", "new.js": "new" });
  expect(await workspace.unsavedWork(id)).toEqual({ commits: 3, files: 2 });

  const other = workspaceFor(sample);
  await other.workspace.refresh();
  await workspace.delete(id);
  expect(workspace.current().runs).toEqual([]);
  expect(existsSync(worktree)).toBe(false);
  expect(existsSync(new RunStore(sample.home).dir(id))).toBe(false);
  expect(git(sample.repo, "branch", "--list", branch)).toBe("");
  expect(git(sample.origin, "branch", "--list", branch)).toContain(branch);
  await other.workspace.refresh();
  expect(other.workspace.current().runs).toEqual([]);
});

describe("telling a run something", () => {
  it("answers its question, changes its plan, or changes its work, but never approves", async () => {
    const question = { questions: [{ text: "Which name?", options: ["multiply"], why: "" }], spec: null };
    const provider = new ScriptedProvider({ spec: [() => question, () => ({ spec })] });
    const { workspace, view, decision, answer } = workspaceFor(sampleRepo(), { provider });
    const id = await workspace.start("Add multiply to math");
    await until(() => expect(decision(id)?.title).toBe("Which name?"));
    // Not an answer, so the question stays, and the agent gets both.
    expect(await workspace.tell(id, "Also handle zero", false)).toContain("once you have answered");
    expect(decision(id)?.title).toBe("Which name?");
    await workspace.tell(id, "times", true);
    await until(() => expect(decision(id)?.title).toBe("Build this?"));
    expect(provider.prompt("spec", 1)).toContain("A: times");
    expect(provider.prompt("spec", 1)).toContain("A: Also handle zero");

    await workspace.tell(id, "approve", false);
    await until(() => expect(provider.count("spec")).toBe(3));
    await until(() => expect(decision(id)?.title).toBe("Build this?"));
    expect(provider.count("builder")).toBe(0);

    answer(id, "approve");
    await until(() => expect(decision(id)?.title).toContain("Merge into"));
    await workspace.tell(id, "Add a comment", false);
    await until(() => expect(provider.count("builder")).toBe(2));
    await until(() => expect(decision(id)?.title).toContain("Merge into"));
    expect(view(id).run.requests).toEqual(["Add a comment"]);
    answer(id, "merge");
    await until(() => expect(view(id).run.stage).toBe("merged"));
    await expect(workspace.tell(id, "One more thing", false)).rejects.toThrow("has ended");
  });

  it("takes it in after the current step of a run at work", async () => {
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    const build = ({ cwd }: { cwd: string }) => {
      write(cwd, { "math.js": good });
      return buildReport;
    };
    const provider = new ScriptedProvider({ builder: [async (task) => (await held, build(task)), build] });
    const { workspace, decision, answer } = workspaceFor(sampleRepo(), { provider });
    const id = await workspace.start("Add multiply to math");
    await until(() => expect(decision(id)?.title).toBe("Build this?"));
    answer(id, "approve");
    await until(() => expect(provider.count("builder")).toBe(1));
    expect(await workspace.tell(id, "Add a comment", false)).toContain("when its current step is done");
    release();
    await until(() => expect(decision(id)?.title).toContain("Merge into"));
    expect(provider.prompt("builder", 1)).toContain("The user asks for this change:\nAdd a comment");
    // No review was spent on work that was about to change.
    expect(provider.count("tester")).toBe(1);
    expect(provider.count("reviewer")).toBe(1);
  });

  it("continues a paused run with it", async () => {
    const sample = sampleRepo();
    const provider = new ScriptedProvider();
    const before = workspaceFor(sample, { provider });
    const id = await before.workspace.start("Add multiply to math");
    await until(() => expect(before.decision(id)).toBeDefined());
    await before.workspace.close();

    const { workspace, decision, view } = workspaceFor(sample, { provider });
    await workspace.refresh();
    await workspace.tell(id, "Call it times", false);
    await until(() => expect(decision(id)?.title).toBe("Build this?"));
    expect(provider.prompt("spec", 1)).toContain("Call it times");
    expect(view(id).run.messages).toBeUndefined();
  });
});
