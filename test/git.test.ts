import { existsSync, mkdtempSync, realpathSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { Worktree } from "../src/git.js";
import { git, sampleRepo, write } from "./helpers.js";

/** A worktree in which an agent has made a repository of its own, with settings that name programs to run. */
async function withRepositoryInside() {
  const { repo } = sampleRepo();
  const root = realpathSync(mkdtempSync(join(tmpdir(), "agentx-git-")));
  const worktree = await Worktree.open({ repoRoot: repo, path: join(root, "work"), branch: "agentx/x", runDir: root, base: "main" });
  await worktree.settle();
  const inside = join(worktree.path, "inside");
  write(inside, { "file.txt": "one\n", ".gitattributes": "file.txt filter=own\n" });
  git(inside, "init", "--quiet");
  git(inside, "add", "--all");
  git(inside, "commit", "--quiet", "--message", "Start");
  const ran = join(root, "ran");
  git(inside, "config", "core.fsmonitor", `touch ${ran}; false`);
  git(inside, "config", "filter.own.clean", `touch ${ran}; cat`);
  // Without this, git would trust what the repository says about whether to look inside.
  write(worktree.path, { ".gitmodules": '[submodule "inside"]\n\tpath = inside\n\turl = x\n\tignore = none\n' });
  /** Makes git unsure whether the file has changed, so that it would have to read it. */
  const touch = () => utimesSync(join(inside, "file.txt"), new Date(), new Date(Date.now() - Math.random() * 1e6));
  return { worktree, inside, touch, ran: () => existsSync(ran) };
}

it("never runs a program that a repository inside the worktree names", async () => {
  const { worktree, inside, touch, ran } = await withRepositoryInside();
  const steps: (() => Promise<unknown>)[] = [
    () => worktree.commit("Add it"),
    () => worktree.changedFiles(),
    () => worktree.commit("Nothing new"),
    () => worktree.uncommitted(),
    () => worktree.currentDiff("main"),
    () => worktree.differing("main", []),
    () => worktree.keeping(async () => writeFileSync(join(inside, "file.txt"), "two\n")),
    () => worktree.discard(),
  ];
  for (const step of steps) {
    touch();
    await step();
    expect(ran(), String(step)).toBe(false);
  }
  // What the test would find otherwise.
  touch();
  git(worktree.path, "add", "--all");
  expect(ran()).toBe(true);
});

it("still takes over a new commit of a repository inside the worktree, and everything beside it", async () => {
  const { worktree, inside } = await withRepositoryInside();
  await worktree.commit("Add it");
  const before = git(inside, "rev-parse", "HEAD");
  write(worktree.path, { "inside/more.txt": "more", "beside.txt": "beside" });
  expect(await worktree.changedFiles()).toEqual(["beside.txt"]);
  git(inside, "-c", "core.fsmonitor=false", "add", "--all");
  git(inside, "-c", "core.fsmonitor=false", "commit", "--quiet", "--message", "More");
  expect(await worktree.commit("Change both")).toEqual(["beside.txt", "inside"]);
  const diff = await worktree.diff("HEAD~1");
  expect(diff).toContain(`-Subproject commit ${before}`);
  expect(diff).toContain(`+Subproject commit ${git(inside, "rev-parse", "HEAD")}`);
});
