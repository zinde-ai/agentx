import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, realpathSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { agentxHome, parseConfig } from "../src/config.js";
import { CommandRunner, sandboxPolicy, sandboxProblem, stopSandbox } from "../src/shell.js";
import { fillCaches, movePnpmStore, toolEnv, toolFolders } from "../src/tools.js";
import { write } from "./helpers.js";

const before = { ...process.env };
function restore() {
  for (const name of Object.keys(process.env)) if (!(name in before)) delete process.env[name];
  Object.assign(process.env, before);
}
let root: string;
let home: string;
let cache: string;

/** A home folder with a tool that reads a file of its own, like the ones that version managers install. */
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "agentx-tools-")));
  home = join(root, "home");
  cache = join(root, "run", "cache");
  mkdirSync(cache, { recursive: true });
  write(home, {
    ".cargo/bin/greet": `#!/bin/sh\ncat "${home}/.rustup/toolchains/greeting"\n`,
    ".rustup/toolchains/greeting": "hello from a tool\n",
    ".cargo/credentials.toml": 'token = "hidden"\n',
  });
  chmodSync(join(home, ".cargo/bin/greet"), 0o755);
  restore();
  Object.assign(process.env, { HOME: home, PATH: `${join(home, ".cargo/bin")}${delimiter}${before.PATH}` });
  for (const name of ["CARGO_HOME", "RUSTUP_HOME", "GRADLE_USER_HOME", "GOPATH", "GOMODCACHE", "MAVEN_ARGS"]) delete process.env[name];
});
afterAll(async () => {
  restore();
  await stopSandbox();
});

describe("folders with tools", { concurrent: false }, () => {
  const at = (...paths: string[]) => paths.map((path) => join(home, path));

  it("opens the ones it knows and the ones on the PATH, with what is beside their programs", async () => {
    write(home, { ".new-tool/bin/x": "", "dev/kit/bin/x": "", "work/bin/x": "", "work/diary.txt": "", ".local/bin/x": "", ".config/bin/x": "", "Documents/letter.txt": "" });
    process.env.PATH = at(".new-tool/bin", "dev/kit/bin", "work/bin", ".local/bin", ".config/bin").join(delimiter);
    expect((await toolFolders([], [])).sort()).toEqual(at(".cargo", ".rustup", ".new-tool", "dev/kit", "work/bin", ".local/bin", ".config/bin").sort());
  });

  it("never opens a folder with secrets again, whoever asks for it", async () => {
    write(home, { ".docker/bin/x": "", ".docker/config.json": "", ".ssh/key": "", ".data/x": "" });
    symlinkSync(join(home, ".ssh"), join(home, "other-name"));
    process.env.PATH = at(".docker/bin").join(delimiter);
    const folders = await toolFolders(["~/.ssh", "~/.ssh/key", "~/.data"], ["~/.docker", "~/.ssh"]);
    expect(folders.sort()).toEqual(at(".cargo", ".rustup", ".data").sort());
    expect(await toolFolders(["~/other-name"], ["~/.ssh"])).not.toContain(join(home, ".ssh"));
  });

  it("opens certificates that a variable names", async () => {
    write(home, { "company/ca.pem": "" });
    process.env.SSL_CERT_FILE = join(home, "company/ca.pem");
    expect(await toolFolders([], [])).toContain(join(home, "company/ca.pem"));
  });
});

describe("what the user has downloaded before", { concurrent: false }, () => {
  it("can be used from where it is, with room for new things beside it", async () => {
    write(home, {
      ".cargo/config.toml": "[net]\n",
      ".cargo/registry/cache/index.crates.io-1/itoa-1.0.0.crate": "crate",
      ".cargo/registry/index/index.crates.io-1/config.json": "{}",
      ".cargo/registry/index/github.com-1/huge": "",
      ".cargo/git/db/private-1/HEAD": "ref",
      ".gradle/wrapper/dists/gradle-9-bin/abc/gradle-9.zip.ok": "",
      "go/bin/lint": "",
    });
    await fillCaches(cache);
    const crates = join(cache, "cargo/registry/cache/index.crates.io-1");
    expect(lstatSync(crates).isDirectory()).toBe(true);
    expect(readFileSync(join(crates, "itoa-1.0.0.crate"), "utf8")).toBe("crate");
    expect(lstatSync(join(cache, "cargo/registry/index/index.crates.io-1/config.json")).isFile()).toBe(true);
    expect(existsSync(join(cache, "cargo/registry/index/github.com-1"))).toBe(false);
    expect(readlinkSync(join(cache, "cargo/git/db/private-1"))).toBe(join(home, ".cargo/git/db/private-1"));
    expect(existsSync(join(cache, "gradle/wrapper/dists/gradle-9-bin/abc/gradle-9.zip.ok"))).toBe(true);
    expect(existsSync(join(cache, "go-path/bin/lint"))).toBe(true);
    expect(existsSync(join(cache, "cargo/config.toml"))).toBe(true);
    expect(existsSync(join(cache, "cargo/credentials.toml"))).toBe(false);
  });

  it("does not follow a link that an agent left", async () => {
    write(home, { ".cargo/registry/cache/index-1/a.crate": "", "mine/keep.txt": "" });
    symlinkSync(join(home, "mine"), join(cache, "cargo"));
    symlinkSync(join(home, "mine/keep.txt"), join(cache, "maven-settings.xml"));
    write(home, { ".m2/settings.xml": "<settings/>" });
    await fillCaches(cache);
    expect(lstatSync(join(home, "mine")).isDirectory()).toBe(true);
    expect(existsSync(join(home, "mine/registry"))).toBe(false);
    expect(readFileSync(join(home, "mine/keep.txt"), "utf8")).toBe("");
  });

  it("gives Maven the user's settings without their passwords", async () => {
    write(home, { ".m2/settings.xml": "<settings><servers><server><password>hidden-1</password></server></servers><mirrors><mirror/></mirrors><db.password>hidden-2</db.password></settings>" });
    await fillCaches(cache);
    const copy = join(cache, "maven-settings.xml");
    expect(readFileSync(copy, "utf8")).toBe("<settings><mirrors><mirror/></mirrors></settings>");
    expect((await toolEnv(cache)).MAVEN_ARGS).toContain(`-s ${copy}`);
  });
});

// A sandbox cannot start inside another one.
const cannotStart = sandboxProblem() !== undefined || process.env.SANDBOX_RUNTIME !== undefined;

describe("packages that pnpm installed as the user", { concurrent: false }, () => {
  const note = "work/node_modules/.modules.yaml";
  const stores = () => ({ own: join(cache, "pnpm/store"), noted: join(root, "run/pnpm-store") });
  const move = (to: "user" | "run") => movePnpmStore(join(root, "work"), to, stores());

  it.each([
    ["pnpm 10", "layoutVersion: 5\nstoreDir: /Users/me/Library/pnpm/store/v10\nvirtualStoreDir: .pnpm\n", "/v10"],
    ["pnpm 11", '{\n  "layoutVersion": 5,\n  "storeDir": "/Users/me/Library/pnpm/store/v11",\n  "virtualStoreDir": ".pnpm"\n}', "/v11"],
  ])("can be added to with the run's own store, and with the user's again: %s", async (_, text, version) => {
    write(root, { [note]: text });
    const read = () => readFileSync(join(root, note), "utf8");
    await move("run");
    await move("run");
    expect(read()).toBe(text.replace(/"?\/Users.*store\/v1\d"?/, JSON.stringify(stores().own + version)));
    await move("user");
    expect(read().replaceAll('"', "")).toBe(text.replaceAll('"', ""));
  });

  it("are left alone when an agent has put a link in their place", async () => {
    const text = "storeDir: /elsewhere/v10\n";
    write(root, { "other/.modules.yaml": text, "work/file": "" });
    symlinkSync(join(root, "other"), join(root, "work/node_modules"));
    await move("run");
    expect(readFileSync(join(root, "other/.modules.yaml"), "utf8")).toBe(text);
  });
});

describe("a run's commands", { concurrent: false }, () => {
  it("get a folder for temporary files whose path leaves room for a socket, however long the idea is", async () => {
    const { temp, claudeTemp, allowWrite } = await sandboxPolicy(parseConfig({ sandbox: { enabled: true } }), join(root, "a-very-long-idea".repeat(10)));
    expect(temp.length).toBeLessThan(agentxHome().length + 20);
    expect(allowWrite).toContain(temp);
    // The Claude CLI keeps things of its own in there.
    expect(allowWrite.some((folder) => claudeTemp.startsWith(folder))).toBe(false);
  });

  it.skipIf(cannotStart)("runs a tool from the home folder, which can write to its cache and nowhere else in there", async () => {
    const work = join(root, "work");
    mkdirSync(work);
    const runner = new CommandRunner(work, await sandboxPolicy(parseConfig({ sandbox: { enabled: true } }), join(root, "run")));
    await runner.takeDownloads();
    const { output } = await runner.sandboxed('greet; touch "$CARGO_HOME/new" && echo saved; touch ~/.cargo/new; cat ~/.cargo/credentials.toml', AbortSignal.timeout(30_000));
    expect(output).toContain("hello from a tool");
    expect(output).toContain("saved");
    expect(output).not.toContain("hidden");
    expect(existsSync(join(home, ".cargo/new"))).toBe(false);
  });

  it.skipIf(cannotStart)("unpacks packages with files such as .gitmodules, also when agentx was started in a folder above them", async () => {
    const work = join(root, "work");
    write(root, { "work/.vscode/settings.json": "old", "run/cache/.gitmodules": "old" });
    await stopSandbox();
    const startedIn = process.cwd();
    process.chdir(root);
    try {
      const runner = new CommandRunner(work, await sandboxPolicy(parseConfig({ sandbox: { enabled: true } }), join(root, "run")));
      const { output } = await runner.sandboxed(`echo new > .vscode/settings.json; echo new > "${cache}/.gitmodules"`, AbortSignal.timeout(30_000));
      expect(output).toBe("");
      expect(readFileSync(join(cache, ".gitmodules"), "utf8")).toBe("new\n");
      expect(readFileSync(join(work, ".vscode/settings.json"), "utf8")).toBe("new\n");
    } finally {
      process.chdir(startedIn);
    }
  });

  it("leaves the user's own caches in use without a sandbox", async () => {
    const policy = await sandboxPolicy(parseConfig({ sandbox: { enabled: false } }), join(root, "run"));
    expect(policy.env).not.toHaveProperty("CARGO_HOME");
    await new CommandRunner(root, policy).takeDownloads();
    expect(existsSync(join(cache, "cargo"))).toBe(false);
  });
});
