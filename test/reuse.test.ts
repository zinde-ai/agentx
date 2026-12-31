import { execFileSync } from "node:child_process";
import { copyFileSync, constants, existsSync, lstatSync, mkdtempSync, readdirSync, readFileSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { newRun } from "../src/pipeline.js";
import { isPlainInstall } from "../src/reuse.js";
import type { Task } from "../src/types.js";
import { turnsOf } from "../src/ui/activity.js";
import { acceptanceTest, buildReport, git, good, pipelineFor, sampleFiles, sampleRepo, ScriptedHost, ScriptedProvider, spec, testReport, write } from "./helpers.js";

const plain = { sandbox: { enabled: false } };
const task = (id: string, title: string): Task => ({ id, title, goal: "", doneWhen: "", criteria: id === "T1" ? ["C1"] : [], files: [], after: [] });
const split = { spec: [() => ({ spec: { ...spec, tasks: [task("T1", "Multiply"), task("T2", "Two"), task("T3", "Three")] } })] };
const nextRun = ({ repo, home }: ReturnType<typeof sampleRepo>, id = "second-2") => newRun({ id, idea: "Add more", repoRoot: repo, baseBranch: "main", home });
const hasCargo = (() => {
  try {
    return execFileSync("cargo", ["--version"]).length > 0;
  } catch {
    return false;
  }
})();
/** A small run has no tester, so many of them can follow each other. */
const small = {
  spec: [() => ({ spec: { ...spec, size: "small" as const } })],
  reviewer: [() => ({ summary: "Fine", findings: [], criteria: testReport.criteria })],
};
/** Whether the disk with the tests shares the space of copies. Elsewhere, no packages are kept for later runs. */
const sharesDisk = (() => {
  const folder = mkdtempSync(join(tmpdir(), "agentx-share-"));
  writeFileSync(join(folder, "a"), "a");
  try {
    copyFileSync(join(folder, "a"), join(folder, "b"), constants.COPYFILE_FICLONE_FORCE);
    return true;
  } catch {
    return false;
  }
})();

/** Notes what is in a folder when each builder starts, and does its work. */
function watching(look: (cwd: string) => unknown) {
  const seen: unknown[] = [];
  const builder = ({ cwd, prompt }: { cwd: string; prompt: string }) => {
    seen.push(look(cwd));
    const title = /# Your task: (.+)/.exec(prompt)?.[1];
    const now = existsSync(join(cwd, "math.js")) ? readFileSync(join(cwd, "math.js"), "utf8") : "";
    if (!title || title === "Multiply") write(cwd, { "math.js": now.startsWith(good) ? `${now}// more\n` : good });
    else write(cwd, { [`${title}.txt`]: "done\n" });
    return buildReport;
  };
  return { seen, builder: [builder] };
}

/** A project with a package of its own, so that nothing has to be downloaded. */
function withPackage(files: Record<string, string> = {}) {
  const lock = {
    name: "sample",
    lockfileVersion: 3,
    requires: true,
    packages: { "": { name: "sample", dependencies: { left: "file:left" } }, left: { version: "1.0.0" }, "node_modules/left": { resolved: "left", link: true } },
  };
  return sampleRepo({
    ...sampleFiles,
    ".gitignore": "node_modules\ntarget\n",
    "package.json": JSON.stringify({ name: "sample", type: "module", scripts: { test: "node --test" }, dependencies: { left: "file:left" } }),
    "package-lock.json": JSON.stringify(lock),
    "left/package.json": JSON.stringify({ name: "left", version: "1.0.0" }),
    ...files,
  });
}

/** What Cargo leaves, as far as agentx looks at it. */
const compiled = (text: string) => ({ "target/.rustc_info.json": "{}", "target/debug/deps/liba.rlib": text });
const rlib = "target/debug/deps/liba.rlib";
const ran = (host: ScriptedHost, command: string) => host.lines.filter((line) => line === `Running ${command}` || line.endsWith(`: ${command}`));

describe("a setup command", () => {
  it("only counts as an install when it does nothing else", () => {
    for (const command of ["npm ci", "yarn", "pnpm install --frozen-lockfile", "cd web && npm ci --no-audit", "cargo fetch --locked", "npm ci && cargo build"]) expect(isPlainInstall(command)).toBe(true);
    for (const command of ["npm ci && npm run build", "make", "npm ci; createdb x", "npm ci > log", "pip install -r requirements.txt", "npx foo", "cargo run", "npm ci && $(x)"]) expect(isPlainInstall(command)).toBe(false);
  });

  it("does not run again for builders at the same time, who get a copy of what it installed", async () => {
    const { seen, builder } = watching((cwd) => [lstatSync(join(cwd, "node_modules/left")).isSymbolicLink(), existsSync(join(cwd, "node_modules/.package-lock.json"))]);
    const host = new ScriptedHost();
    const { pipeline, run } = await pipelineFor(withPackage(), { host, provider: new ScriptedProvider({ ...split, builder }), config: { ...plain, setupCommand: "npm ci" } });
    await pipeline.start();
    expect(run.error).toBeUndefined();
    expect(run.stage).toBe("merged");
    expect(run.setupLeft).toEqual(["node_modules"]);
    expect(seen).toEqual([[true, true], [true, true], [true, true]]);
    expect(ran(host, "npm ci")).toEqual(["Running npm ci"]);
  });

  it("runs in each folder when it leaves something that may only work in one place", async () => {
    const sample = withPackage({ "package.json": JSON.stringify({ name: "sample", type: "module", scripts: { test: "node --test", postinstall: "mkdir -p .venv && pwd > .venv/home" }, dependencies: { left: "file:left" } }), ".gitignore": "node_modules\n.venv\n" });
    const { seen, builder } = watching((cwd) => readFileSync(join(cwd, ".venv/home"), "utf8").trim() === cwd);
    const { pipeline, run } = await pipelineFor(sample, { provider: new ScriptedProvider({ ...split, builder }), config: { ...plain, setupCommand: "npm ci" } });
    await pipeline.start();
    expect(run.error).toBeUndefined();
    expect(run.setupLeft).toEqual([".venv", "node_modules"]);
    expect(seen).toEqual([true, true, true]);
  });

  it.runIf(sharesDisk)("does not run in a later run that needs the same packages, but does when they changed", async () => {
    const sample = withPackage();
    const config = { ...plain, setupCommand: "npm ci" };
    const setups = async (id: string) => {
      const { seen, builder } = watching((cwd) => existsSync(join(cwd, "node_modules/left/package.json")));
      const host = new ScriptedHost();
      const { pipeline, run } = await pipelineFor(sample, { host, run: nextRun(sample, id), provider: new ScriptedProvider({ ...small, builder }), config });
      await pipeline.start();
      expect(run.error).toBeUndefined();
      expect(seen).toEqual([true]);
      return ran(host, "npm ci").length;
    };
    expect(await setups("one")).toBe(1);
    expect(await setups("two")).toBe(0);
    git(sample.repo, "pull", "--quiet", "origin", "main");
    write(sample.repo, { "left/package.json": JSON.stringify({ name: "left", version: "1.0.1" }) });
    git(sample.repo, "commit", "--quiet", "--all", "--message", "New version");
    git(sample.repo, "push", "--quiet", "origin", "main");
    expect(await setups("three")).toBe(1);
    const [project] = readdirSync(join(sample.home, "reuse"));
    // Only the newest is kept.
    expect(readdirSync(join(sample.home, "reuse", project!))).toHaveLength(1);
  });
});

describe("what Cargo has compiled", () => {
  it("comes from the user's checkout, and never counts as made from the code in the run", async () => {
    // The project does not even ignore the folder.
    const sample = sampleRepo();
    write(sample.repo, compiled("mine"));
    const { seen, builder } = watching((cwd) => [readFileSync(join(cwd, rlib), "utf8"), statSync(join(cwd, rlib)).mtimeMs < statSync(join(cwd, "math.js")).mtimeMs]);
    const { pipeline, run } = await pipelineFor(sample, { provider: new ScriptedProvider({ ...split, builder }) });
    await pipeline.start();
    expect(run.error).toBeUndefined();
    expect(run.stage).toBe("merged");
    expect(seen).toEqual([["mine", true], ["mine", true], ["mine", true]]);
    expect(git(sample.origin, "ls-tree", "-r", "--name-only", "main")).not.toContain("target");
    // The user has their own, so there is no need for another one.
    expect(existsSync(join(sample.home, "reuse"))).toBe(false);
  });

  it("is kept for later runs when the user has compiled nothing, for some time", async () => {
    const sample = sampleRepo({ ...sampleFiles, ".gitignore": "target\n" });
    const start = async (id: string, text: string) => {
      const { seen, builder } = watching((cwd) => {
        const found = existsSync(join(cwd, rlib)) && readFileSync(join(cwd, rlib), "utf8");
        write(cwd, compiled(text));
        return found;
      });
      const { pipeline, run } = await pipelineFor(sample, { run: nextRun(sample, id), provider: new ScriptedProvider({ ...small, builder }) });
      await pipeline.start();
      expect(run.error).toBeUndefined();
      return seen[0];
    };
    expect(await start("one", "first")).toBe(false);
    expect(await start("two", "second")).toBe("first");
    expect(await start("three", "third")).toBe("first");
    const [project] = readdirSync(join(sample.home, "reuse"));
    const kept = join(sample.home, "reuse", project!, "build");
    utimesSync(kept, new Date(0), new Date(0));
    expect(await start("four", "fourth")).toBe(false);
    expect(readFileSync(join(kept, rlib), "utf8")).toBe("fourth");
  });

  it("is not looked for behind a link", async () => {
    const sample = sampleRepo({ ...sampleFiles, ".gitignore": "target\n" });
    write(sample.root, { "elsewhere/.rustc_info.json": "{}" });
    symlinkSync(join(sample.root, "elsewhere"), join(sample.repo, "target"));
    const { seen, builder } = watching((cwd) => existsSync(join(cwd, "target")));
    const { pipeline, run } = await pipelineFor(sample, { provider: new ScriptedProvider({ builder }) });
    await pipeline.start();
    expect(run.error).toBeUndefined();
    expect(seen).toEqual([false]);
  });

  it.runIf(hasCargo)("does not pass for the user's unfinished code", async () => {
    const sample = sampleRepo({
      ...sampleFiles,
      ".gitignore": "target\n",
      "Cargo.toml": '[package]\nname = "sample"\nversion = "0.1.0"\nedition = "2021"\n',
      "Cargo.lock": 'version = 4\n\n[[package]]\nname = "sample"\nversion = "0.1.0"\n',
      "src/main.rs": 'fn main() { println!("committed"); }\n',
    });
    const host = new ScriptedHost({
      // By now the run has its copy of the files, so what is compiled here is newer than they are.
      "Build this?": () => {
        const committed = readFileSync(join(sample.repo, "src/main.rs"), "utf8");
        write(sample.repo, { "src/main.rs": 'fn main() { println!("unfinished"); }\n' });
        execFileSync("cargo", ["build", "--quiet", "--offline"], { cwd: sample.repo });
        write(sample.repo, { "src/main.rs": committed });
        return "approve";
      },
    });
    const { seen, builder } = watching((cwd) => [existsSync(join(cwd, "target/debug/sample")), execFileSync("cargo", ["run", "--quiet", "--offline"], { cwd, encoding: "utf8" }).trim()]);
    const { pipeline, run } = await pipelineFor(sample, { host, provider: new ScriptedProvider({ builder }) });
    await pipeline.start();
    expect(run.error).toBeUndefined();
    expect(seen).toEqual([[true, "committed"]]);
  });
});

describe("reviews", () => {
  const large = {
    spec: [() => ({ spec: { ...spec, size: "large" as const } })],
    tester: [({ cwd }: { cwd: string }) => (write(cwd, { "test/multiply.test.js": acceptanceTest }), { ...testReport, coverageCommand: null, coverageProblem: "no way" })],
  };
  const fine = { summary: "Fine", findings: [] };
  const until = (check: () => void) => vi.waitFor(check, { timeout: 20_000, interval: 20 });

  it("go on at the same time, and each one counts", async () => {
    let atWork = 0;
    const together = async () => {
      atWork++;
      await until(() => expect(atWork).toBe(3));
      return fine;
    };
    const { pipeline, run } = await pipelineFor(sampleRepo(), { provider: new ScriptedProvider({ ...large, reviewer: [together], "security-reviewer": [together] }) });
    await pipeline.start();
    expect(run.error).toBeUndefined();
    expect(run.stage).toBe("merged");
    expect(Object.keys(run.reviews!).sort()).toEqual(["review", "second-review", "security-reviewer"]);
  });

  it("have a card each on the screen, although their lines come mixed", () => {
    const run = { ...newRun({ id: "x", idea: "x", repoRoot: "/", baseBranch: "main", home: "/" }), stage: "review" as const };
    run.gates = { review: { status: "passed", evidence: "" }, "second-review": { status: "running", evidence: "" }, "security-reviewer": { status: "running", evidence: "" } };
    const at = "2026-12-30T10:00:00Z";
    const activity = [
      ...(["review", "second-review", "security-reviewer"] as const).map((task) => ({ at, who: task === "security-reviewer" ? task : "reviewer", task, line: "Starting" })),
      { at, who: "reviewer", task: "second-review", line: "Looks at the end" },
      { at, who: "reviewer", task: "review", line: "Fine" },
    ];
    expect(turnsOf({ run, state: "working", activity }).map(({ title, about }) => `${title}: ${about}`)).toEqual(["Reviewer: Fine", "Second reviewer, working now: Looks at the end", "Security reviewer, working now: Just started"]);
  });

  it("wait for each other when the user lets reviewers run commands", async () => {
    let [now, most] = [0, 0];
    const alone = async () => {
      most = Math.max(most, ++now);
      await new Promise((resolve) => setTimeout(resolve, 50));
      now--;
      return fine;
    };
    const { pipeline, run } = await pipelineFor(sampleRepo(), {
      provider: new ScriptedProvider({ ...large, reviewer: [alone], "security-reviewer": [alone] }),
      agentFiles: { reviewer: "---\ntools: [commands]\n---\nRun what you need.\n" },
    });
    await pipeline.start();
    expect(run.error).toBeUndefined();
    expect(most).toBe(1);
  });

  it("are not repeated when only one of them was stopped", async () => {
    const sample = sampleRepo();
    let done = 0;
    const finish = async () => (await new Promise((resolve) => setTimeout(resolve, 100)), done++, fine);
    const broken = new ScriptedProvider({ ...large, reviewer: [() => { throw new Error("No network"); }, finish], "security-reviewer": [finish] });
    const first = await pipelineFor(sample, { provider: broken });
    await first.pipeline.start();
    expect(first.run.error).toContain("No network");
    expect(done).toBe(2);
    const provider = new ScriptedProvider();
    const second = await pipelineFor(sample, { run: await first.store.load(first.run.id), provider });
    await second.pipeline.start();
    expect(second.run.stage).toBe("merged");
    expect(provider.calls.map(({ agent }) => agent)).toEqual(["reviewer"]);
  });
});
