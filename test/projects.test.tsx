import { existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { basename, join } from "node:path";
import { tmpdir } from "node:os";
import { render } from "ink-testing-library";
import { expect, it, vi } from "vitest";
import { RootBacklog } from "../src/across.js";
import { newRun } from "../src/pipeline.js";
import { findRepositories } from "../src/project.js";
import { isTrustingHandover, Projects } from "../src/projects.js";
import { RunStore } from "../src/store.js";
import { App } from "../src/ui/app.js";
import { Mouse, MouseContext } from "../src/ui/mouse.js";
import type { Opening } from "../src/ui/project.js";
import { emptyFolder, git, questionsFor, look, moment, pass, questionsForAll, sampleRepo, ScriptedProvider, tell, workspaceFor, write } from "./helpers.js";

const enter = "\r";
const escape = "\u001b";
const down = "\u001b[B";
const ctrlC = "\u0003";
const ctrlP = "\u0010";
const ctrlS = "\u0013";
const ctrlX = "\u0018";

/** Two projects that share one agentx home, with names that differ. */
function twoProjects() {
  const { home, root } = emptyFolder();
  const clone = (name: string) => {
    const { origin } = sampleRepo();
    const path = join(root, "code", name);
    mkdirSync(join(root, "code"), { recursive: true });
    git(root, "clone", "--quiet", origin, path);
    git(path, "config", "user.name", "Test");
    git(path, "config", "user.email", "test@example.com");
    // So that it does not begin with the guided setup.
    write(path, { "agentx.config.json": "{}" });
    return { root, repo: path, origin, home };
  };
  const [shop, recipes] = [clone("shop"), clone("recipes")];
  const store = new RunStore(home);
  const projects = (provider?: ScriptedProvider, isRoot = false) =>
    new Projects({
      home,
      store,
      around: join(root, "code"),
      ...(isRoot && { root: join(root, "code") }),
      connectQuestions: questionsForAll(home, provider),
      connect: (path) => {
        const sample = [shop, recipes].find(({ repo }) => repo === path) ?? { root, repo: path, home };
        return { workspace: workspaceFor(sample, { store }).workspace, questions: questionsFor(sample) };
      },
    });
  return { root, home, store, shop, recipes, projects };
}

const startedIn = tmpdir();

function show(projects: Projects, props: { start?: Awaited<ReturnType<Projects["open"]>>; opening?: Opening; onConfirmWarning?(): void } = {}) {
  const onAttention = vi.fn();
  const openShell = vi.fn(async (_folder: string, _about: string) => {});
  const mouse = new Mouse();
  const app = render(
    <MouseContext value={mouse}>
      <App projects={projects} openEditor={async () => {}} openShell={openShell} startedIn={startedIn} openInBrowser={async () => true} onAttention={onAttention} {...props} />
    </MouseContext>,
  );
  const sees = async (text: string) => {
    await vi.waitFor(() => expect(app.lastFrame()).toContain(text), { timeout: 60_000, interval: 20 });
    await new Promise((resolve) => setTimeout(resolve, 20));
  };
  const type = async (...keys: string[]) => {
    for (const key of keys) {
      app.stdin.write(key);
      await moment();
    }
  };
  /** Clicks a name in the first line. */
  const clickOnTop = async (name: string) => {
    const lines = app.lastFrame()!.split("\n");
    const y = lines.findIndex((line) => line.includes("agentx"));
    mouse.emit({ kind: "click", x: lines[y]!.indexOf(name), y });
    await moment();
  };
  return { sees, type, clickOnTop, frame: () => app.lastFrame()!, onAttention, openShell };
}

it("starts nothing before the user has confirmed what agents can do", async () => {
  const { shop, store, projects } = twoProjects();
  const all = projects();
  const onConfirmWarning = vi.fn();
  const { sees, type, frame } = show(all, { start: await all.open(shop.repo), opening: { say: "Add multiply to math" }, onConfirmWarning });
  await sees("agents work with your access");
  for (const text of ["read, change, and delete your files", "can be wrong", "only on projects that you trust"]) expect(frame().replace(/[\s┃]+/g, " ")).toContain(text);
  // Longer than agentx needs to look for work.
  await new Promise((resolve) => setTimeout(resolve, 2500));
  expect(await store.all()).toEqual([]);
  expect(onConfirmWarning).not.toHaveBeenCalled();
  await type(enter);
  await sees("Build this?");
  expect(onConfirmWarning).toHaveBeenCalledTimes(1);
});

it("opens a shell in the selected project, or where agentx was started", async () => {
  const { shop, projects } = twoProjects();
  const all = projects();
  await all.open(shop.repo);
  const { sees, type, openShell } = show(all);
  await sees("○ shop");
  await type(ctrlS);
  await vi.waitFor(() => expect(openShell).toHaveBeenLastCalledWith(shop.repo, "the folder shop"));
  await type("something else entirely");
  await sees("Tell agentx: something else entirely");
  await type(ctrlS);
  await vi.waitFor(() => expect(openShell).toHaveBeenLastCalledWith(startedIn, "the folder where you started agentx"));
});

it("jumps between projects while their runs go on", async () => {
  const { shop, recipes, projects } = twoProjects();
  const all = projects();
  await all.open(recipes.repo);
  const { sees, type, frame, onAttention } = show(all, { start: await all.open(shop.repo) });
  await sees("Projects › shop");
  await type("Add multiply to math", enter);
  // The project can only be left once the run has started, which shows its steps.
  await sees("○ Merge");
  await type(ctrlP);
  await sees("Needs you 1");
  expect(frame()).toMatch(/◆ Add a multiply function {2}shop +Plan ready for you/);
  expect(frame()).toMatch(/◆ shop .*1 for you/);
  expect(frame()).toMatch(/○ recipes .*Nothing open/);
  expect(onAttention).toHaveBeenCalledTimes(1);

  await type("reci", enter);
  await sees("Projects › recipes");
  expect(frame()).toContain("◆ shop needs you");
  expect(frame()).not.toContain("Add a multiply function");

  // Straight to the run that waits, from the other project.
  await type(ctrlP, "multiply", enter);
  await sees("Build this?");
  await type(enter);
  await sees("Merge into main?");
  await type("1");
  await sees("✓ Merged");
  expect(git(shop.origin, "show", "main:math.js")).toContain("multiply");
  expect(git(recipes.origin, "show", "main:math.js")).not.toContain("multiply");
});

it("goes back with a click on a name at the top", async () => {
  const { shop, home, store, projects } = twoProjects();
  await store.save(newRun({ id: "one", idea: "Faster search", repoRoot: shop.repo, baseBranch: "main", home }));
  const all = projects();
  const { sees, type, clickOnTop } = show(all, { start: await all.open(shop.repo) });
  await sees("Paused 1");
  await type("\t");
  await sees("Projects › shop › Setup");
  await clickOnTop("shop");
  await sees("What do you want to build?");
  // From a run that was opened in the search, the name of the project skips the search.
  await type("\u0006", "faster");
  await sees("Projects › shop › Find");
  await type(enter);
  await sees("Projects › shop › Faster search");
  await clickOnTop("shop");
  await sees("What do you want to build?");
  await type(down, enter);
  await sees("Projects › shop › Faster search");
  await clickOnTop("Projects");
  await sees("or find a project");
  await type(enter);
  await sees("What do you want to build?");
  await clickOnTop("Projects");
  await sees("or find a project");
});

it("starts from a folder that only holds projects, and keeps the idea until one is chosen", async () => {
  const { projects, recipes } = twoProjects();
  const all = projects();
  const { sees, type, frame } = show(all, { opening: { say: "Add multiply to math" } });
  await sees("Found in");
  // The list can be there a moment before the idea is.
  await sees("Choose the project for: Add multiply to math");
  expect(frame()).toMatch(/› \+ recipes/);
  await type(enter);
  await sees("recipes › ");
  await sees("Build this?");
  await type(ctrlP);
  await sees("Needs you 1");
  expect(frame()).not.toContain("Choose the project for");
  expect(all.current().projects.map(({ path }) => path)).toEqual([recipes.repo]);
  expect(all.current().found!.paths.map((path) => basename(path))).toEqual(["shop"]);
  await type(ctrlC);
  await sees("1 run is at work.");
  await type(ctrlC);
  await vi.waitFor(() => expect(all.current().projects[0]!.runs[0]!.state).toBe("idle"), { timeout: 60_000, interval: 20 });
});

it("opens a folder that is typed, and says why when it cannot", async () => {
  const { root, shop, projects } = twoProjects();
  const { sees, type } = show(projects());
  await type(join(root, "nowhere"), enter);
  await sees("There is no folder");
  await type(escape, join(root, "code"), enter);
  await sees("not a git repository");
  await type(escape, shop.repo, enter);
  await sees("Projects › shop");
  await type(ctrlP, escape);
  await sees("What do you want to build?");
});

it("takes a project off the list and leaves its folder and runs alone", async () => {
  const { shop, recipes, home, store, projects } = twoProjects();
  await store.save(newRun({ id: "kept", idea: "Keep me", repoRoot: shop.repo, baseBranch: "main", home }));
  const all = projects();
  await all.open(shop.repo);
  await all.open(recipes.repo);
  const { sees, type, frame } = show(all);
  await sees("1 paused");
  await type(down, ctrlX);
  await sees("shop is off the list.");
  expect(frame()).not.toContain("1 paused");
  expect(existsSync(shop.repo)).toBe(true);
  expect(await store.list(shop.repo)).toHaveLength(1);
  // Another terminal agrees.
  const other = projects();
  await other.refresh();
  expect(other.current().projects.map(({ name }) => name)).toEqual(["recipes"]);
});

it("does not take a project off the list while agents work in it", async () => {
  const { shop, projects } = twoProjects();
  const all = projects();
  const { workspace } = await all.open(shop.repo);
  await workspace.start("Add multiply to math");
  await expect(all.forget(shop.repo)).rejects.toThrow("still working in shop");
  await all.close();
  await all.forget(shop.repo);
  expect(all.current().projects).toEqual([]);
});

it("knows the projects from before there was a list, and those whose folder is gone", async () => {
  const { shop, recipes, home, store, projects } = twoProjects();
  for (const { repo } of [shop, recipes]) await store.save(newRun({ id: basename(repo), idea: "An idea", repoRoot: repo, baseBranch: "main", home }));
  const all = projects();
  await all.refresh();
  expect(all.current().projects.map(({ name }) => name).sort()).toEqual(["recipes", "shop"]);
  await all.open(shop.repo);
  rmSync(recipes.repo, { recursive: true });
  await all.refresh();
  expect(all.current().projects.map(({ name, isMissing }) => [name, isMissing])).toEqual([
    ["shop", false],
    ["recipes", true],
  ]);
});

it("finds repositories below a folder, but not their worktrees, hidden folders, or packages", async () => {
  const { root } = emptyFolder();
  for (const path of ["one", "group/two", "group/two/inside", "node_modules/three", ".hidden/four"]) {
    mkdirSync(join(root, path), { recursive: true });
    git(join(root, path), "init", "--quiet");
  }
  write(root, { "worktree/.git": "gitdir: elsewhere", "notes/readme.txt": "" });
  const names = async (folder: string, home: string) => (await findRepositories(folder, home)).found.map((path) => path.slice(root.length + 1));
  expect(await names(root, "/home/nobody")).toEqual(["one", "group/two"]);
  // From the top of the disk, only the user's own folder is searched.
  expect(await findRepositories("/", join(root, "group"))).toEqual({ folder: join(root, "group"), found: [join(root, "group/two")] });
});

it("answers what is going on in all projects, from the list of projects", async () => {
  const { shop, recipes, home, store, projects } = twoProjects();
  await store.save({ ...newRun({ id: "slow", idea: "Faster search", repoRoot: recipes.repo, baseBranch: "main", home }), error: "The tests need a database" });
  const provider = new ScriptedProvider({ coordinator: [() => tell("**shop** waits for your approval of a plan.")] });
  const all = projects(provider);
  await all.open(recipes.repo);
  const { sees, type, frame } = show(all, { start: await all.open(shop.repo) });
  await type("Add multiply to math", enter);
  await sees("Build this?");
  await type(ctrlP);
  await sees("Needs you 1");
  await type("wat needs me");
  await sees("Tell agentx: wat needs me");
  await type(enter);
  await sees("shop waits for your approval");
  // It cannot be saved, because it belongs to no project.
  expect(frame()).not.toContain("save to docs");

  const [{ agent, task }] = provider.calls as [(typeof provider.calls)[number]];
  expect(agent).toBe("coordinator");
  expect(task).toMatchObject({ cwd: store.historyRoot, model: "haiku", tools: [] });
  expect(task.prompt).toMatch(/- shop: Add a multiply function\n  Id: add-multiply-to-math-\w+\n  Status: Plan ready for you, at step 1 of 6 \(Plan\)\n  Waits for the user to answer: Build this\? Choices: Approve and build/);
  expect(task.prompt).toMatch(/- recipes: Faster search\n.*\n  Status: Stopped by a problem.*\n  Problem: The tests need a database/);
  // The run that waits comes first.
  expect(task.prompt.indexOf("- shop: Add")).toBeLessThan(task.prompt.indexOf("- recipes: Faster"));

  await type(escape);
  await sees("Questions 1");
  // The same words again get a new answer.
  await type("wat needs me", enter);
  await sees("shop waits for your approval");
  expect(provider.calls).toHaveLength(2);

  await type(escape);
  await sees("Questions 2");
  await type(down, ctrlX);
  await sees("Delete this question?");
  await type(down, enter);
  await sees("Deleted.");
  await sees("Questions 1");
  // The list of projects stays as it is.
  expect(frame()).toMatch(/Projects 2/);
});

it("reads the project that a question is about, and no other", async () => {
  const { shop, recipes, projects } = twoProjects();
  write(shop.repo, { ".agentx/agents/question.md": "---\nmodel: opus\ntools: [web]\n---\nBe brief.\n" });
  const provider = new ScriptedProvider({ coordinator: [() => look("shop"), () => look("shop"), () => look("recipes")] });
  const all = projects(provider);
  await all.open(recipes.repo);
  await all.open(shop.repo);
  const { sees, type } = show(all, { opening: { say: "how does login work in shop" } });
  await sees("It adds two numbers.");
  await type(enter, "and why", enter);
  await vi.waitFor(() => expect(provider.count("question")).toBe(2), { timeout: 60_000 });
  await sees("› and why");
  await sees("enter ask more");
  await type(enter, "and in recipes", enter);
  await vi.waitFor(() => expect(provider.count("question")).toBe(3), { timeout: 60_000 });
  const [first, second, third] = provider.calls.filter(({ agent }) => agent === "question").map(({ task }) => task);
  expect(first).toMatchObject({ cwd: shop.repo, model: "opus", tools: ["web"], session: undefined });
  expect(second).toMatchObject({ cwd: shop.repo, session: "question-session" });
  expect(third).toMatchObject({ cwd: recipes.repo, model: "sonnet", tools: [], session: undefined });
  // The rules and tools of one project have no say in the coordinator, which sees all of them.
  const { task } = provider.calls[0]!;
  expect(task.tools).toEqual([]);
  expect(task.instructions).not.toContain("Be brief.");
});

it("passes work on to the project that the user confirms, and starts nothing before", async () => {
  const { shop, recipes, home, store, projects } = twoProjects();
  await store.save(newRun({ id: "old", idea: "Faster search", repoRoot: recipes.repo, baseBranch: "main", home }));
  const provider = new ScriptedProvider({
    coordinator: [
      () => pass("Add multiply to math", { as: "build", project: "recipes" }, { as: "build", project: "shop" }, { as: "change", project: "recipes", run: "old" }, { as: "build", project: "nowhere" }, { as: "change", project: "shop", run: "made-up" }),
    ],
  });
  const all = projects(provider);
  await all.open(recipes.repo);
  await all.open(shop.repo);
  const { sees, type, frame } = show(all);
  await type("add multiply to math pls", enter);
  await sees("Where should this go?");
  expect(frame()).toContain("1. Start a new run in recipes");
  expect(frame()).toContain("Recommended: it fits");
  expect(frame()).toContain("2. Start a new run in shop");
  expect(frame()).toContain('3. Change "Faster search" in recipes (Paused)');
  // What does not exist is not offered.
  expect(frame()).toContain("4. Start a new run in another project");
  expect(all.current().projects.flatMap(({ runs }) => runs)).toHaveLength(1);

  await type("2");
  await sees("Started in shop.");
  await sees("Needs you 1");
  expect(frame()).toMatch(/◆ Add a multiply function {2}shop/);
  // It is a run now, so it is not listed a second time.
  expect(frame()).not.toContain("Questions");
});

it("lets the user pick the project when nothing says which one", async () => {
  const { shop, projects } = twoProjects();
  const provider = new ScriptedProvider({ coordinator: [() => pass("Add multiply to math")] });
  const all = projects(provider);
  await all.open(shop.repo);
  const { sees, type } = show(all, { opening: { say: "add multiply" } });
  await sees("Where should this go?");
  await type("1");
  await sees("Choose the project for: Add multiply to math");
  await type("shop", enter);
  await sees("Build this?");
  expect(provider.count("coordinator")).toBe(1);
});

it("starts a run in each project when the work changes several of them, and tells each run about the others", async () => {
  const { root, shop, recipes, store, projects } = twoProjects();
  const provider = new ScriptedProvider({ coordinator: [() => pass("Show the calories of a recipe in the shop", { as: "build", project: "recipes", also: ["shop", "nowhere"] })] });
  const all = projects(provider, true);
  await all.open(recipes.repo);
  await all.open(shop.repo);
  const { sees, type, frame } = show(all);
  await type("recipes calories in the shop", enter);
  await sees("Pass this on?");
  expect(frame()).toContain("1. Start a run in each of recipes and shop, one for each part");
  expect(all.current().projects.flatMap(({ runs }) => runs)).toHaveLength(0);

  await type("1");
  await sees("Started in 2 projects: recipes, shop.");
  const runs = await store.all();
  expect(runs.map(({ repoRoot, across }) => [basename(repoRoot), across?.part, across?.projects])).toEqual(
    expect.arrayContaining([["recipes", "recipes", ["recipes", "shop"]], ["shop", "shop", ["recipes", "shop"]]]),
  );
  // The idea stays in the backlog of the root, with the runs that came from it.
  const [idea] = await new RootBacklog(join(root, "code")).list();
  expect(idea).toMatchObject({ idea: "Show the calories of a recipe in the shop", projects: ["recipes", "shop"] });
  expect(Object.keys(idea!.runs!)).toEqual(["recipes", "shop"]);
  expect(new Set(runs.map(({ id }) => id))).toEqual(new Set(Object.values(idea!.runs!)));
  expect(shop.repo).not.toBe(recipes.repo);
  await sees("Across projects");
  expect(frame()).toContain("Started in 2 projects");
});

it("keeps work across projects for later in the backlog of the root, and starts it from the list", async () => {
  const { root, projects, shop, recipes, store } = twoProjects();
  const provider = new ScriptedProvider({ coordinator: [() => pass("Add a loyalty card", { as: "later", project: "shop", also: ["recipes"] })] });
  const all = projects(provider, true);
  await all.open(shop.repo);
  await all.open(recipes.repo);
  const { sees, type, frame } = show(all);
  await type("loyalty card for later", enter);
  await sees("Pass this on?");
  expect(frame()).toContain("Keep it for later in the backlog of the root, for shop and recipes");
  await type("1");
  await sees("Kept for later in the backlog of the root");
  await sees("For later, in 2 projects");
  expect(await store.all()).toEqual([]);
  expect(readdirSync(join(root, "code", ".agentx", "across"))).toHaveLength(1);

  await type("loyalty", enter);
  await sees("Starting a run in each project");
  await sees("Started in shop, recipes");
  expect(await store.all()).toHaveLength(2);
  expect(shop.repo).not.toBe(recipes.repo);
});

it("has no backlog of the root when agentx was started in a project", async () => {
  const { shop, projects } = twoProjects();
  const all = projects();
  await all.open(shop.repo);
  await all.refresh();
  expect(all.current().across).toBeUndefined();
  await expect(all.keepAcross("Something", [shop.repo, join(shop.repo, "..", "recipes")])).rejects.toThrow("Start agentx there");
});

it("keeps auto mode and the trust in handed-over work apart for each project, and takes the trust back with auto mode", async () => {
  const { shop, recipes, projects, home } = twoProjects();
  const all = projects();
  await all.open(shop.repo);
  await all.open(recipes.repo);
  await all.setAutoMode(shop.repo, true);
  await all.setAutoMode(recipes.repo, true);
  await all.setTrustsHandover(shop.repo, true);
  await all.refresh();
  expect([all.autoMode(shop.repo), all.autoMode(recipes.repo)]).toEqual([true, true]);
  expect([all.trustsHandover(shop.repo), all.trustsHandover(recipes.repo)]).toEqual([true, false]);
  await all.setAutoMode(shop.repo, false);
  await all.refresh();
  expect([all.autoMode(shop.repo), all.autoMode(recipes.repo), all.trustsHandover(shop.repo)]).toEqual([false, true, false]);
  await all.setAutoMode(shop.repo, true);
  expect(all.trustsHandover(shop.repo)).toBe(false);
  expect(await isTrustingHandover(home, shop.repo)).toBe(false);
});
