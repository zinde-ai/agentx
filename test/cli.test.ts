import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { stripVTControlCharacters } from "node:util";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { newRun } from "../src/pipeline.js";
import { Shells } from "../src/shells.js";
import { git, spec, write } from "./helpers.js";

/** Runs the built program, as a user would. */
const root = dirname(dirname(fileURLToPath(import.meta.url)));
const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { version: string };
const onlyVersion = { status: 0, stdout: `${manifest.version}\n`, stderr: "" };

const newFolder = () => realpathSync(mkdtempSync(join(tmpdir(), "agentx-cli-")));

function agentx(cwd: string, args: string[], cli = join(root, "dist", "cli.js"), agentxHome?: string) {
  const home = newFolder();
  const env = { ...process.env, HOME: home, AGENTX_HOME: agentxHome ?? join(home, ".agentx") };
  const { status, stdout, stderr } = spawnSync(process.execPath, [cli, ...args], { cwd, env, encoding: "utf8", timeout: 30_000 });
  return { result: { status, stdout, stderr }, written: readdirSync(home) };
}

beforeAll(() => {
  // The compiler keeps the permissions of a file that is already there, so start without it, like a fresh clone.
  rmSync(join(root, "dist", "cli.js"), { force: true });
  execFileSync("npm", ["run", "build"], { cwd: root, stdio: "pipe" });
}, 120_000);

// npm link makes the command executable only when it creates the link, not when the link is already there.
it("is executable after every build", () => {
  expect(statSync(join(root, "dist", "cli.js")).mode & 0o111).toBe(0o111);
});

it("is published with only what it needs to run", () => {
  const [{ files }] = JSON.parse(execFileSync("npm", ["pack", "--dry-run", "--json", "--ignore-scripts"], { cwd: root, encoding: "utf8" })) as [{ files: { path: string }[] }];
  const parts = new Set(files.map(({ path }) => path.split("/")[0]));
  expect([...parts].sort()).toEqual(["LICENSE", "README.md", "agents", "dist", "package.json"]);
  expect(files.map(({ path }) => path)).toContain("dist/cli.js");
});

describe("agentx --version", () => {
  it("prints only the version from package.json", () => {
    expect(agentx(root, ["--version"]).result).toEqual(onlyVersion);
  });

  it("reads the version from package.json instead of a copy in the code", () => {
    const installed = newFolder();
    for (const folder of ["dist", "agents"]) cpSync(join(root, folder), join(installed, folder), { recursive: true });
    symlinkSync(join(root, "node_modules"), join(installed, "node_modules"));
    write(installed, { "package.json": JSON.stringify({ ...manifest, version: "98.7.6" }) });
    expect(agentx(installed, ["--version"], join(installed, "dist", "cli.js")).result).toEqual({ ...onlyVersion, stdout: "98.7.6\n" });

    // Without the source code, agentx came from npm.
    const update = "To update it, run: npm install -g agentx-factory@latest\n";
    expect(agentx(newFolder(), ["doctor"], join(installed, "dist", "cli.js")).result.stdout).toContain(`agentx: version 98.7.6. ${update}`);
  });

  it("comes with how to update a copy of the source code", () => {
    for (const command of ["doctor", "--help"]) expect(agentx(newFolder(), [command]).result.stdout).toContain(`run: git pull && npm install, in ${root}`);
  });

  it("works outside a git repository", () => {
    const folder = newFolder();
    // Shows that the folder really is outside a repository, because only an empty one can become a project.
    write(folder, { "notes.txt": "" });
    expect(agentx(folder, ["doctor"]).result.status).toBe(1);
    expect(agentx(folder, ["--version"]).result).toEqual(onlyVersion);
  });

  it("ignores the package.json of the current folder", () => {
    const folder = newFolder();
    write(folder, { "package.json": JSON.stringify({ name: "other", version: "55.5.5" }) });
    expect(agentx(folder, ["--version"]).result).toEqual(onlyVersion);
  });

  it.each([
    { args: ["runs", "--version"] },
    { args: ["--version", "runs"] },
    { args: ["doctor", "--version"] },
    { args: ["resume", "--version"] },
    { args: ["resume", "some-id", "--version"] },
    { args: ["Add a CSV export", "--version"] },
    { args: ["--version", "--base", "main", "Add a CSV export"] },
  ])("starts nothing for $args", ({ args }) => {
    const repo = newFolder();
    git(repo, "init", "--quiet");
    const { result, written } = agentx(repo, args);
    expect(result).toEqual(onlyVersion);
    expect(written).toEqual([]);
  });

  it("is listed under Options in the help", () => {
    const { status, stdout } = agentx(root, ["--help"]).result;
    expect(status).toBe(0);
    expect(stdout.split("\nOptions:\n")[1]).toMatch(/^ +--version {2,}\w+.*$/m);
  });

  it("shows the help when --help is given too", () => {
    const help = agentx(root, ["--help"]).result;
    expect(help.stdout).toContain("Usage");
    expect(agentx(root, ["--version", "--help"]).result).toEqual(help);
  });
});

describe("agentx update", () => {
  it("chooses how updates go, and keeps that in the home folder", () => {
    const home = newFolder();
    const agentxHome = join(home, ".agentx");
    const { result } = agentx(root, ["update", "auto"], undefined, agentxHome);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("Updates are auto:");
    expect(JSON.parse(readFileSync(join(agentxHome, "update.json"), "utf8"))).toEqual({ mode: "auto" });
  });

  it("refuses a way that it does not know", () => {
    const { result } = agentx(root, ["update", "sometimes"]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("Choose one of: ask, auto, off");
  });

  it("leaves a copy of the source code to git", () => {
    const { result } = agentx(root, ["update"]);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("git pull && npm install");
  });

  it("is in the help", () => {
    expect(agentx(root, ["--help"]).result.stdout).toContain("agentx update [mode]");
  });
});

describe("agentx with words that it does not know", () => {
  const repo = newFolder();
  git(repo, "init", "--quiet");
  const fails = (args: string[], says: string) => {
    const { result, written } = agentx(repo, args);
    expect(result).toMatchObject({ status: 1, stdout: "", stderr: expect.stringContaining(says) });
    // A sentence for the user, without the stack of an error.
    expect(result.stderr).not.toMatch(/TypeError|\n\s+at /);
    // Nothing was started. Its own folder is made for any command.
    expect(written.filter((name) => name !== ".agentx")).toEqual([]);
  };

  it("names an option that does not exist, instead of showing an error", () => {
    fails(["--bogus"], "agentx has no option --bogus. See agentx --help.");
    fails(["runs", "--bogus"], "agentx has no option --bogus");
    fails(["Add a CSV export", "-x"], "agentx has no option -x");
  });

  it("says that --base needs a branch", () => {
    fails(["--base"], "--base needs a value, such as: agentx --base main");
    fails(["Add a CSV export", "--base"], "--base needs a value");
  });

  it.each(["doctor", "stop", "phone", "setup", "connect", "agents", "resume"])("does not take a typo after %s as an idea", (command) => {
    fails([command, "one", "two"], `"agentx ${command}" does not take "one two". To give agentx an idea that starts with "${command}", put it in quotes: agentx "${command} one two"`);
  });

  it("names the tools when connecting one that it does not know", () => {
    fails(["connect", "cursor"], 'agentx cannot connect "cursor". Name the tool to connect: agentx connect claude, or agentx connect codex.');
  });

  it("still takes an idea in quotes that starts with a command", () => {
    // A quoted idea is one word for the terminal. Without a terminal, agentx cannot open, but it does not refuse the words.
    for (const idea of ["stop the server from crashing", "connect the shop to Stripe"]) {
      const { result } = agentx(repo, [idea]);
      expect(result.stderr).toContain("agentx needs an interactive terminal");
    }
  });
});

it("draws with React's fast build, and keeps that from the commands it starts", () => {
  const code = `
    process.argv = [process.argv[0], "agentx", "--version"];
    await import(${JSON.stringify(pathToFileURL(join(root, "dist", "cli.js")).href)});
    const react = await import("react");
    // Only the build for developers can do this.
    console.log("act" in react.default, process.env.NODE_ENV);`;
  const run = (NODE_ENV?: string) => {
    const { NODE_ENV: _, ...env } = process.env;
    return spawnSync(process.execPath, ["--input-type=module", "-e", code], { cwd: root, env: { ...env, ...(NODE_ENV && { NODE_ENV }) }, encoding: "utf8" }).stdout;
  };
  expect(run()).toContain("false undefined");
  expect(run("test")).toContain("false test");
});

it("keeps its folder to the user, and what others wrote from doing something in the terminal", () => {
  const [home, repo] = [newFolder(), newFolder()];
  git(repo, "init", "--quiet");
  mkdirSync(join(home, ".agentx"), { mode: 0o755 });
  const saved = { ...newRun({ id: "one", idea: "x", repoRoot: repo, baseBranch: "main", home: join(home, ".agentx") }), spec: { ...spec, title: "Safe\u001b]52;c;aGk=\u0007 title\u001b[2J" } };
  write(home, { ".agentx/runs/one/run.json": JSON.stringify(saved) });
  const { AGENTX_HOME: _, ...env } = process.env;
  const { stdout } = spawnSync(process.execPath, [join(root, "dist", "cli.js"), "runs"], { cwd: repo, env: { ...env, HOME: home }, encoding: "utf8", timeout: 30_000 });
  expect(stdout).toContain("Safe title\n");
  expect(stdout).not.toContain("\u001b");
  expect(statSync(join(home, ".agentx")).mode & 0o777).toBe(0o700);
});

describe("agentx agents", () => {
  const repo = newFolder();
  beforeAll(() => {
    git(repo, "init", "--quiet");
    write(repo, { ".agentx/agents/security.md": "Look for leaks.", ".agentx/agents/builder.md": "Use tabs." });
  });

  it("lists who does what", () => {
    const { stdout, status } = agentx(repo, ["agents"]).result;
    expect(status).toBe(0);
    expect(stdout).toMatch(/Plan +Spec +Claude opus\nWrite tests +Tester +Claude opus\nBuild +Builder +Claude sonnet +changed by you\nTest +Tester +Claude opus\nSecurity +agent +Claude opus +your agent\n/);
  });

  it("shows everything one agent is told", () => {
    const { stdout } = agentx(repo, ["agents", "builder"]).result;
    for (const part of ["Runs with: Claude CLI, model: sonnet", "You make the change that the spec describes.", "An automatic check looks at them", "Use tabs."]) expect(stdout).toContain(part);
    expect(agentx(repo, ["agents", "security"]).result.stdout).toContain("Plan, Write tests, Build, Test, Security (you), Docs, Review, Merge");
    expect(agentx(repo, ["agents", "nobody"]).result).toMatchObject({ status: 1, stdout: "" });
  });
});

describe("agentx for other AI tools", () => {
  /** A home folder of its own, with agentx and the tools on the PATH. */
  const machine = () => {
    const home = newFolder();
    mkdirSync(join(home, "bin"));
    writeFileSync(join(home, "bin", "agentx"), `#!/bin/sh\nexec "${process.execPath}" "${join(root, "dist", "cli.js")}" "$@"\n`, { mode: 0o755 });
    const env = {
      ...process.env,
      HOME: home,
      CLAUDE_CONFIG_DIR: join(home, ".claude"),
      CODEX_HOME: join(home, ".codex"),
      AGENTX_HOME: join(home, "my agentx"),
      PATH: `${join(home, "bin")}:${join(root, "node_modules", ".bin")}:${process.env.PATH}`,
    };
    mkdirSync(env.CODEX_HOME);
    const start = (command: string, ...args: string[]) => spawnSync(command, args, { cwd: home, env, encoding: "utf8", timeout: 50_000 });
    return { home, env, start };
  };

  it("connects to the real Claude CLI, also a second time", () => {
    const { start, env } = machine();
    const file = join(env.CLAUDE_CONFIG_DIR, "settings.json");
    write(env.CLAUDE_CONFIG_DIR, { "settings.json": JSON.stringify({ model: "opus", permissions: { allow: ["mcp__agentx"], ask: ["Bash(git push *)"] } }) });
    for (const _ of [1, 2]) expect(start("agentx", "connect", "claude")).toMatchObject({ status: 0, stdout: expect.stringContaining("Claude can now hand work to agentx") });
    const { stdout } = start("claude", "mcp", "get", "agentx");
    expect(stdout).toContain("Connected");
    expect(stdout).toContain("User config");
    expect(stdout).toContain("my agentx");
    // Claude has to ask before it passes a decision on, whatever else the user allows.
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ model: "opus", permissions: { allow: ["mcp__agentx"], ask: ["Bash(git push *)", "mcp__agentx__decide", "mcp__agentx__manage_run", "mcp__agentx__change_setup"] } });
  });

  it("leaves settings of Claude alone that it cannot read", () => {
    const { start, env } = machine();
    write(env.CLAUDE_CONFIG_DIR, { "settings.json": "{ // mine\n}" });
    expect(start("agentx", "connect", "claude")).toMatchObject({ status: 1, stderr: expect.stringContaining('"mcp__agentx__change_setup" to "ask"') });
    expect(readFileSync(join(env.CLAUDE_CONFIG_DIR, "settings.json"), "utf8")).toBe("{ // mine\n}");
  });

  it.skipIf(spawnSync("codex", ["--version"]).error)("connects to the real Codex CLI, also a second time", () => {
    const { start } = machine();
    for (const _ of [1, 2]) expect(start("agentx", "connect", "codex")).toMatchObject({ status: 0, stdout: expect.stringContaining("Codex can now hand work to agentx") });
    expect(JSON.parse(start("codex", "mcp", "get", "agentx", "--json").stdout)).toMatchObject({ enabled: true, transport: { type: "stdio", command: "agentx", args: ["mcp"] } });
  });

  it("speaks the protocol and nothing else on its output", async () => {
    const { home, env } = machine();
    const errors: Error[] = [];
    const client = new Client({ name: "claude-code", version: "1" });
    client.onerror = (error) => errors.push(error);
    await client.connect(new StdioClientTransport({ command: "agentx", args: ["mcp"], env, cwd: home }));
    expect(client.getServerVersion()).toMatchObject({ name: "agentx", version: manifest.version });
    expect((await client.callTool({ name: "check_runs", arguments: {} })).content).toEqual([{ type: "text", text: "agentx knows no projects yet." }]);
    await client.close();
    expect(errors).toEqual([]);
  });

  it("starts agentx in the background for what the user wants from another AI tool, once they have seen the warning", async () => {
    const { home, env } = machine();
    const repo = join(home, "shop");
    mkdirSync(repo);
    git(repo, "init", "--quiet");
    write(env.AGENTX_HOME, { "projects.json": JSON.stringify([{ path: repo, openedAt: "2026-12-30T00:00:00Z" }]) });
    write(env.CLAUDE_CONFIG_DIR, { "settings.json": JSON.stringify({ permissions: { ask: ["decide", "manage_run", "change_setup"].map((name) => `mcp__agentx__${name}`) } }) });
    const client = new Client({ name: "claude-code", version: "1" });
    await client.connect(new StdioClientTransport({ command: "agentx", args: ["mcp"], env, cwd: home }));
    const call = async (name: string, args: Record<string, unknown>) => ((await client.callTool({ name, arguments: args })).content as { text: string }[]).map(({ text }) => text).join("\n");
    const run = /The run is ([a-z0-9-]+)\./.exec(await call("start_run", { project: repo, idea: "Sell gift cards", source: "own", later: true }))![1]!;
    const archive = () => call("manage_run", { action: "archive", title: "Sell gift cards", run });
    expect(await archive()).toContain("Open `agentx` on this computer once first");
    write(env.AGENTX_HOME, { "saw-warning": "" });
    expect(await archive()).toContain("It is in the archive.");
    await client.close();
    // Nothing is left to do, so it does not stay.
    await vi.waitFor(() => expect(readdirSync(env.AGENTX_HOME)).not.toContain("background.lock"), { timeout: 20_000, interval: 200 });
  });

  it("hands the terminal to Claude for the phone, with everything set up", async () => {
    const { home, env } = machine();
    const repo = join(home, "shop");
    mkdirSync(repo);
    git(repo, "init", "--quiet");
    // Stands in for the real one, which needs a login.
    write(join(home, "bin"), { claude: '#!/bin/sh\necho "claude $*, session: ${CLAUDE_CODE_SESSION_ID:-none}" >> "$HOME/calls"\n' });
    chmodSync(join(home, "bin", "claude"), 0o755);
    const phone = () => spawnSync("script", process.platform === "darwin" ? ["-q", "/dev/null", "agentx", "phone"] : ["-qec", "agentx phone", "/dev/null"], { cwd: repo, env: { ...env, CLAUDE_CODE_SESSION_ID: "outer" }, encoding: "utf8", timeout: 50_000 });
    expect(phone().stdout).toContain("confirm what it says about agents");
    expect(readdirSync(home)).not.toContain("calls");
    write(env.AGENTX_HOME, { "saw-warning": "" });
    expect(phone().stdout).toContain("Press space for a code to scan");
    expect(readFileSync(join(home, "calls"), "utf8").trim().split("\n").at(-1)).toBe("claude remote-control --name agentx, session: none");
    expect(readFileSync(join(env.CLAUDE_CONFIG_DIR, "settings.json"), "utf8")).toContain("mcp__agentx__decide");
    expect(JSON.parse(readFileSync(join(env.AGENTX_HOME, "projects.json"), "utf8"))).toMatchObject([{ path: repo }]);
  });

  it("names the tools that it can connect", () => {
    expect(machine().start("agentx", "connect")).toMatchObject({ status: 1, stderr: expect.stringContaining("agentx connect claude, or agentx connect codex") });
  });
});

it("lists runs by folder, and searches them", () => {
  const repo = newFolder();
  git(repo, "init", "--quiet");
  const home = newFolder();
  const run = (id: string, category: string, archivedAt?: string) => ({
    ...newRun({ id, idea: `Idea ${id}`, repoRoot: repo, baseBranch: "main", home }),
    spec: { ...spec, title: `Title ${id}`, category },
    ...(archivedAt && { archivedAt }),
  });
  for (const saved of [run("one", "reports"), run("two", "login"), run("three", "login", "2026-01-01")]) {
    write(home, { [`runs/${saved.id}/run.json`]: JSON.stringify(saved) });
  }
  const list = (...words: string[]) => agentx(repo, ["runs", ...words], undefined, home).result.stdout;
  expect(list()).toMatch(/^login\/\n  two .*Title two\nreports\/\n  one .*Title one\n1 archived\./);
  expect(list("title", "three")).toMatch(/^login\/\n  three /);
  expect(list("banana")).toContain('No run has "banana"');

  // In a folder that is no project itself, the runs of every project are listed.
  const other = newFolder();
  git(other, "init", "--quiet");
  write(home, { "runs/four/run.json": JSON.stringify({ ...run("four", "search"), repoRoot: other }) });
  const outside = newFolder();
  write(outside, { "notes.txt": "" });
  const all = agentx(outside, ["runs"], undefined, home).result.stdout;
  expect(all).toMatch(new RegExp(`${basename(repo)} +${repo}\nlogin/`));
  expect(all).toMatch(new RegExp(`${basename(other)} +${other}\nsearch/\n  four `));
  expect(list()).not.toContain("four");
});

it("does not spend tokens on a question about all projects when there are none", () => {
  const outside = newFolder();
  write(outside, { "notes.txt": "" });
  expect(agentx(outside, ["ask", "What is running?"]).result).toMatchObject({ status: 1, stdout: "", stderr: expect.stringContaining("Open one first") });
});

it("warns once on each computer about what agents can do, before anything else", async () => {
  const [folder, home] = [newFolder(), newFolder()];
  write(folder, { "notes.txt": "" });
  /** Opens agentx in a terminal of its own, and presses each key once the text before it is there. */
  const open = async (...steps: [text: string, key: string][]) => {
    const shells = new Shells({ shell: "/bin/sh", onBell: () => undefined });
    const screen = () => (shells.current()?.lines ?? []).map(({ text }) => stripVTControlCharacters(text)).join("\n");
    const seen: string[] = [];
    try {
      shells.fit(100, 30);
      const ended = shells.show(folder, "a test");
      // On a build server, Ink would draw nothing until the end.
      shells.take(`CI=false HOME="${home}" AGENTX_HOME="${join(home, ".agentx")}" exec "${process.execPath}" "${join(root, "dist", "cli.js")}"\r`);
      for (const [text, key] of steps) {
        await vi.waitFor(() => expect(screen()).toContain(text), { timeout: 20_000, interval: 50 });
        seen.push(screen());
        // Ink listens for keys a moment after it draws.
        await new Promise((resolve) => setTimeout(resolve, 200));
        shells.take(key);
      }
      await ended;
      return seen.join("\n");
    } finally {
      shells.close();
    }
  };
  const [warning, list, escape, enter, ctrlC] = ["agents work with your access", "find a project", "\u001b", "\r", "\u0003"];
  // Whoever closes it has not agreed to anything, so it comes up again.
  expect(await open([warning, escape])).not.toContain(list);
  await open([warning, enter], [list, ctrlC]);
  expect(await open([list, ctrlC])).not.toContain(warning);
}, 90_000);
