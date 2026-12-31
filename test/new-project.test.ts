import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { runChecks } from "../src/checks.js";
import { unsavedWork } from "../src/git.js";
import { findProject, installedTools, isNewProject, isUnstarted, startProject } from "../src/project.js";
import { acceptanceTest, buildReport, emptyFolder, git, good, pipelineFor, sampleRepo, ScriptedHost, ScriptedProvider, testReport, write } from "./helpers.js";

const local = { sandbox: { enabled: false } };
const log = (repo: string, branch = "main") => git(repo, "log", "--format=%s", branch).split("\n");

/** An empty folder that a run can start in. */
async function newProject() {
  const sample = emptyFolder();
  write(sample.repo, { "agentx.config.json": JSON.stringify(local) });
  await startProject(sample.repo);
  return sample;
}

it("builds a new project from an empty folder and merges it there", async () => {
  const sample = await newProject();
  const provider = new ScriptedProvider({
    builder: [
      ({ cwd }) => {
        write(cwd, { "math.js": good, "package.json": '{"type":"module"}', "node_modules/left/index.js": "" });
        return buildReport;
      },
    ],
  });
  const host = new ScriptedHost();
  const { pipeline, run } = await pipelineFor(sample, { provider, host });
  await pipeline.start();

  expect(run).toMatchObject({ stage: "merged", isNew: true });
  expect(run.error).toBeUndefined();
  expect(run.pullRequest).toBeUndefined();
  expect(log(sample.repo)).toEqual(["Add a multiply function", "Start the project"]);
  expect(readFileSync(join(sample.repo, "math.js"), "utf8")).toBe(good);
  expect(git(sample.repo, "ls-files")).not.toContain("node_modules");
  expect(git(sample.repo, "status", "--porcelain")).toBe("");
  expect(git(sample.repo, "branch", "--format=%(refname:short)")).toBe("main");
  expect(existsSync(run.worktree)).toBe(false);
  // There is nothing to install or test before the build, whatever the plan says.
  expect(host.decisions[0]!.plan).toMatchObject({ commands: { setup: null, test: null }, notes: [] });
  expect(JSON.stringify(host.decisions.at(-1)!.sections)).toContain("only on this machine");
  expect(provider.prompt("spec", 0)).toMatch(/This is a new project[^]*Installed on this machine: .*node/);
  expect(provider.prompt("builder", 0)).toContain("Write `.gitignore` before you install anything");
});

it("treats the next idea as a change to a normal project", async () => {
  const sample = await newProject();
  write(sample.repo, { "math.js": good, "test/multiply.test.js": acceptanceTest, "package.json": '{"type":"module"}' });
  git(sample.repo, "add", "--all");
  git(sample.repo, "commit", "--quiet", "--message", "Build it");
  const provider = new ScriptedProvider({
    builder: [({ cwd }) => (write(cwd, { "new.js": "" }), buildReport)],
    tester: [({ cwd }) => (write(cwd, { "test/new.test.js": acceptanceTest }), { ...testReport, criteria: [{ id: "C1", met: true, evidence: "new.test.js" }] })],
  });
  const { pipeline, run } = await pipelineFor(sample, { provider });
  await pipeline.start();
  expect(run.stage).toBe("merged");
  expect(run.isNew).toBeUndefined();
  expect(provider.prompt("spec", 0)).not.toContain("new project");
  expect(provider.prompt("builder", 0)).not.toContain("new project");
});

it("tests again when the branch moved while the user decided", async () => {
  const sample = await newProject();
  const host = new ScriptedHost({
    "Merge into": [
      () => {
        write(sample.repo, { "notes.md": "Mine" });
        git(sample.repo, "add", "--all");
        git(sample.repo, "commit", "--quiet", "--message", "My own commit");
        return "merge";
      },
      "merge",
    ],
  });
  const { pipeline, run } = await pipelineFor(sample, { host });
  await pipeline.start();
  expect(run.stage).toBe("merged");
  expect(host.decisions.filter(({ title }) => title.startsWith("Merge into"))).toHaveLength(2);
  expect(host.lines.filter((line) => line === "Running node --test").length).toBeGreaterThanOrEqual(2);
  expect(log(sample.repo)).toEqual(["Add a multiply function", "My own commit", "Start the project"]);
  expect(readFileSync(join(sample.repo, "notes.md"), "utf8")).toBe("Mine");
});

it("never overwrites the user's own files when it merges", async () => {
  const sample = await newProject();
  const mine = join(sample.repo, "math.js");
  const host = new ScriptedHost({
    "Merge into": () => (writeFileSync(mine, "mine"), "merge"),
    "The merge did not go through": "leave",
  });
  const { pipeline, run, store } = await pipelineFor(sample, { host });
  await pipeline.start();
  expect(run.stage).toBe("left-open");
  expect(JSON.stringify(host.decisions.at(-1)!.sections)).toContain("math.js");
  expect(host.decisions.at(-1)!.options.at(-1)!.label).toContain(run.branch);
  expect(readFileSync(mine, "utf8")).toBe("mine");
  expect(log(sample.repo)).toEqual(["Start the project"]);
  expect(log(sample.repo, run.branch)).toContain("Add a multiply function");
  // Deleting this run would lose the change, its tests, and its plan, because no other branch has them.
  expect(await unsavedWork({ ...run, path: run.worktree, runDir: store.dir(run.id) })).toEqual({ commits: 3, files: 0 });
});

it.each([
  { mergeMethod: "merge", parents: 2 },
  { mergeMethod: "rebase", parents: 1 },
])("merges with $mergeMethod, also into a branch that is not checked out", async ({ mergeMethod, parents }) => {
  const sample = await newProject();
  git(sample.repo, "checkout", "--quiet", "-b", "other");
  const { pipeline, run } = await pipelineFor(sample, { config: { ...local, mergeMethod } });
  await pipeline.start();
  expect(run.stage).toBe("merged");
  expect(git(sample.repo, "rev-list", "--parents", "--max-count=1", "main").split(" ")).toHaveLength(parents + 1);
  expect(git(sample.repo, "show", "main:math.js")).toBe(good.trim());
  expect(existsSync(join(sample.repo, "math.js"))).toBe(false);
});

it("starts an empty repository on GitHub with its first commit", async () => {
  const sample = emptyFolder();
  const origin = join(sample.root, "origin.git");
  git(sample.root, "init", "--quiet", "--bare", "--initial-branch=main", origin);
  git(sample.repo, "init", "--quiet", "--initial-branch=main");
  git(sample.repo, "remote", "add", "origin", origin);
  await startProject(sample.repo);
  const { pipeline, run } = await pipelineFor({ ...sample, origin });
  await pipeline.start();
  expect(run.error).toBeUndefined();
  expect(run).toMatchObject({ stage: "merged", isNew: true, pullRequest: { number: 1 } });
  expect(git(origin, "log", "--format=%s", "main").split("\n").at(-1)).toBe("Start the project");
});

it("starts only where nothing can get lost", async () => {
  const { repo } = emptyFolder();
  expect(await findProject(repo)).toBe(repo);
  expect(await isUnstarted(repo)).toBe(true);
  expect(existsSync(join(repo, ".git"))).toBe(false); // Looking changes nothing.

  write(repo, { ".agentx/agents/builder.md": "Use tabs." });
  expect(await findProject(repo)).toBe(repo);
  await startProject(repo);
  await startProject(repo);
  expect(await isUnstarted(repo)).toBe(false);
  expect(git(repo, "ls-files")).toBe(".agentx/agents/builder.md");
  expect(git(repo, "rev-list", "--count", "HEAD")).toBe("1");
  expect(await isNewProject(repo, "HEAD")).toBe(true);

  const full = emptyFolder().repo;
  write(full, { "thesis.txt": "" });
  await expect(findProject(full)).rejects.toThrow("not a git repository");
  git(full, "init", "--quiet");
  await expect(startProject(full)).rejects.toThrow("Nothing is committed");

  const { root, origin } = sampleRepo();
  const behind = join(root, "behind");
  git(root, "init", "--quiet", behind);
  git(behind, "remote", "add", "origin", origin);
  await expect(startProject(behind)).rejects.toThrow("git pull");
});

it("knows a project with code from one that GitHub just made", async () => {
  const check = (files: Record<string, string>) => {
    const { repo } = sampleRepo(files);
    return isNewProject(repo, "HEAD");
  };
  expect(await check({ "README.md": "# Idea", LICENSE: "", ".gitignore": "" })).toBe(true);
  expect(await check({ "README.md": "# Idea", "main.py": "" })).toBe(false);
});

it("finds the tools of this machine, and does not ask for GitHub without an origin", async () => {
  expect(await installedTools()).toContain("node");
  expect(await installedTools("/nowhere")).toEqual([]);
  const { repo } = emptyFolder();
  expect(await runChecks(repo)).toContainEqual({ name: "Code hosting", ok: true, detail: expect.stringContaining("not needed") });
});
