import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { constants, copyFile, mkdir, readdir, readFile, readlink, realpath, rename, rm, stat, statfs, utimes, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join } from "node:path";
import { isLockFile, isManifest } from "./gates.js";
import { untrackedFolders, type Worktree } from "./git.js";
import { run as runProgram } from "./shell.js";
import type { Run } from "./types.js";

// Every run works in a copy of the repository of its own, which has only what git knows. What is installed and compiled there is
// taken over from where it is already, as a copy: two runs that write to the same folder would wait for each other, or take the
// other one's code for their own. Most disks share the space of such a copy until one of the two changes.

/** How long something is kept for later runs. Compiled code is also made anew after that, so that what nobody needs any more does not pile up. */
const mostAge = 14 * 24 * 3_600_000;

/** How long a copy may take, in milliseconds. After that, compiling can be faster. */
const mostTime = 3 * 60_000;

/** Where the disk cannot share, a copy may take one part in this many of the space that is left. */
const spaceParts = 10;

/** Installs and nothing else, so everything that it does is in the folders that it leaves. */
const plainInstall = /^(cd [\w./-]+|corepack enable|yarn|(npm|pnpm|yarn|bun) (ci|install|i)|cargo (fetch|build|check|test --no-run))( --?[\w=./-]+)*$/;
export const isPlainInstall = (command: string) => command.split("&&").every((part) => plainInstall.test(part.trim()));

/** Whether a command fills the folder that Cargo compiles to. */
export const compiles = (command: string) => /\bcargo (build|check|test)\b/.test(command);

/** Scripts of the project that run with an install. They can read any of its files. */
const installScripts = ["preinstall", "install", "postinstall", "preprepare", "prepare", "postprepare"];

/** What else an install reads: the settings of package managers, and the schemas that Prisma makes its client from. */
const steersInstall = (file: string) => isManifest(file) || isLockFile(file) || /(^|\/)(\.npmrc|\.yarnrc(\.yml)?|\.pnpmfile\.c?js|pnpm-workspace\.yaml|bunfig\.toml|\.node-version|\.nvmrc|\.tool-versions)$|\.prisma$/.test(file);

/** Cargo writes this file into each folder that it compiles to. */
const isCargoOutput = (folder: string) => existsSync(join(folder, ".rustc_info.json"));

interface ReuseOptions {
  run: Run;
  /** Where agentx keeps what later runs of all projects can use. */
  folder: string;
  signal: AbortSignal;
  /** Whether runs may use what others left. Not on the strict level, where each one has folders of its own for packages. */
  isShared: boolean;
  say(line: string): void;
}

/** What a run takes over from the user's own checkout and from earlier runs, and what it leaves for later ones. All of it only saves time, so a failure is never a problem. */
export class Reuse {
  private readonly folder: string;

  constructor(private readonly options: ReuseOptions) {
    this.folder = join(options.folder, createHash("sha256").update(options.run.repoRoot).digest("hex").slice(0, 10));
  }

  private get builds() {
    return join(this.folder, "build");
  }

  /** Takes over what Cargo has compiled in the user's checkout. Returns the folders. */
  async takeUsersBuild(to: Worktree): Promise<string[]> {
    const { repoRoot } = this.options.run;
    if (!this.options.isShared) return [];
    return this.takeBuild(repoRoot, await untrackedFolders(repoRoot).catch(() => []), to, "Taking over what is compiled in your own checkout");
  }

  /** The same with what an earlier run has left. Only after the setup command, because agents have worked there, and it runs with the user's normal access. */
  async takeKeptBuild(to: Worktree): Promise<string[]> {
    if (!this.options.isShared) return [];
    await this.dropOld();
    const paths = await readFile(join(this.builds, "paths.json"), "utf8").then((text) => JSON.parse(text) as string[], () => []);
    return this.takeBuild(this.builds, paths, to, "Taking over what an earlier run has compiled");
  }

  /** The same for one of several builders, with what is compiled in the run's own folder by now. */
  async takeRunsBuild(from: Worktree, to: Worktree): Promise<void> {
    await this.takeBuild(from.path, await from.untracked(), to);
  }

  private async takeBuild(from: string, paths: string[], to: Worktree, text?: string): Promise<string[]> {
    const { signal, say } = this.options;
    const taken: string[] = [];
    for (const path of paths.filter((one) => isCargoOutput(join(from, one)))) {
      const target = join(to.path, path);
      if (existsSync(target) || !existsSync(dirname(target))) continue;
      if (text && taken.length === 0) say(text);
      const before = await stateOf(join(from, path));
      if (!(await copyFolder(from, to.path, path, signal))) continue;
      // The user can be compiling at this moment, and then the copy may have half of something.
      if ((await stateOf(join(from, path))) === before) taken.push(path);
      else await rm(target, { recursive: true, force: true });
    }
    // Cargo goes by the time of a file, and what was compiled can be from other code than what is here. So all of the project's own code counts as new.
    if (taken.length > 0) await to.touch();
    return taken;
  }

  /** Keeps what a finished run has compiled, unless the user's checkout has something too or an earlier run left enough. */
  async keepBuild(from: Worktree): Promise<void> {
    const { run, isShared } = this.options;
    if (!isShared || existsSync(this.builds)) return;
    const compiled = async (folder: string, paths: Promise<string[]>) => (await paths).filter((path) => isCargoOutput(join(folder, path)));
    if ((await compiled(run.repoRoot, untrackedFolders(run.repoRoot))).length > 0) return;
    const paths = await compiled(from.path, from.untracked());
    if (paths.length === 0) return;
    await this.keep(this.builds, paths, (part) =>
      each(paths, async (path) => {
        await mkdir(dirname(join(part, path)), { recursive: true });
        await rename(join(from.path, path), join(part, path));
        return true;
      }),
    );
  }

  /** Takes over installed packages from an earlier run that would have installed the same ones. Returns the folders. */
  async takePackages(to: Worktree, setup: string): Promise<string[] | undefined> {
    const { signal, say } = this.options;
    if (!this.options.isShared || !isPlainInstall(setup)) return undefined;
    await this.dropOld();
    const kept = await this.packagesFor(to, setup);
    const paths = await readFile(join(kept, "paths.json"), "utf8").then((text) => JSON.parse(text) as string[], () => undefined);
    if (!paths || !(await copyAll(kept, to.path, paths, signal))) return undefined;
    // It is still of use.
    await utimes(kept, new Date(), new Date()).catch(() => undefined);
    say(`Took over the installed packages of an earlier run, because ${setup} would install the same ones`);
    return paths;
  }

  /** Keeps what the setup command has just installed. Only the newest, and only where the disk shares its space with the copies. */
  async keepPackages(from: Worktree, setup: string, paths: string[]): Promise<void> {
    const { signal, isShared } = this.options;
    if (!isShared || !(await this.isPortable(from.path, setup, paths)) || paths.some((path) => isCargoOutput(join(from.path, path)))) return;
    const kept = await this.packagesFor(from, setup);
    if (existsSync(kept)) return;
    await mkdir(this.folder, { recursive: true });
    if (!(await each(paths, (path) => canShare(join(from.path, path), this.folder)))) return;
    await this.keep(kept, paths, (part) => copyAll(from.path, part, paths, signal, true));
    if (!existsSync(kept)) return;
    for (const name of await readdir(this.folder)) if (name.startsWith("packages-") && !name.includes(".part-") && name !== basename(kept)) await drop(join(this.folder, name));
  }

  /**
   * Gives a builder's folder what the setup command has left in the run's own one, so that it does not have to run again.
   * Returns whether that is all of it.
   */
  async copySetup(from: Worktree, to: Worktree, setup: string): Promise<boolean> {
    const paths = this.options.run.setupLeft ?? [];
    if (!(await this.isPortable(from.path, setup, paths)) || !(await copyAll(from.path, to.path, paths, this.options.signal))) return false;
    if (paths.some((path) => isCargoOutput(join(to.path, path)))) await to.touch();
    return true;
  }

  /** Whether these folders are all that a setup command does, and also work in another place. A virtual environment of Python does not, for example. */
  private async isPortable(root: string, setup: string, paths: string[]): Promise<boolean> {
    if (paths.length === 0 || !isPlainInstall(setup)) return false;
    return each(paths, async (path) => {
      const folder = join(root, path);
      if (basename(path) === "node_modules") return !(await hasFixedLinks(folder));
      return path === ".husky/_" || isCargoOutput(folder);
    });
  }

  /** Where the packages are kept that a setup command installs for the files that the run starts from. */
  private async packagesFor(worktree: Worktree, setup: string): Promise<string> {
    const { run, signal } = this.options;
    const files = await worktree.blobs(run.baseSha);
    const manifests = files.filter(({ path }) => basename(path) === "package.json");
    const scripts = await Promise.all(manifests.map(async ({ path }) => hasInstallScript(await worktree.show(run.baseSha, path))));
    const { stdout: node } = await runProgram("node --version", [], { cwd: worktree.path, shell: true, signal });
    const inputs = scripts.includes(true) ? files : files.filter(({ path }) => steersInstall(path));
    const facts = [setup, node.trim(), process.platform, process.arch, ...inputs.map(({ path, id }) => `${id} ${path}`)];
    return join(this.folder, `packages-${createHash("sha256").update(facts.join("\0")).digest("hex").slice(0, 20)}`);
  }

  /** Puts something together beside its place first, so that nobody ever finds half of it. */
  private async keep(place: string, paths: string[], fill: (part: string) => Promise<boolean>): Promise<void> {
    const part = `${place}.part-${this.options.run.id}`;
    try {
      await rm(part, { recursive: true, force: true });
      await mkdir(part, { recursive: true });
      if (!(await fill(part))) return;
      await writeFile(join(part, "paths.json"), JSON.stringify(paths));
      await rename(part, place);
    } catch {
      this.options.signal.throwIfAborted(); // Otherwise the disk is full, or another run was faster.
    } finally {
      await rm(part, { recursive: true, force: true });
    }
  }

  /** Removes what is too old, also that of projects that nobody works on any more. */
  private async dropOld(): Promise<void> {
    const list = (folder: string) => readdir(folder).then((names) => names.map((name) => join(folder, name)), () => []);
    for (const kept of (await Promise.all((await list(this.options.folder)).map(list))).flat()) {
      const { mtimeMs } = await stat(kept).catch(() => ({ mtimeMs: Date.now() }));
      if (Date.now() - mtimeMs > mostAge) await drop(kept);
    }
  }
}

/** Whether all of them pass, looked at one after the other. */
async function each(paths: string[], check: (path: string) => Promise<boolean>): Promise<boolean> {
  for (const path of paths) if (!(await check(path))) return false;
  return true;
}

/** Moved away first: whoever is copying it then notices that it is gone. */
async function drop(folder: string): Promise<void> {
  const gone = `${folder}.part-gone-${process.pid}`;
  await rename(folder, gone).then(() => rm(gone, { recursive: true, force: true })).catch(() => undefined);
}

/** Copies all of these folders, or none. */
async function copyAll(from: string, to: string, paths: string[], signal: AbortSignal, makesParents = false): Promise<boolean> {
  if (paths.some((path) => existsSync(join(to, path)))) return false;
  const done: string[] = [];
  for (const path of paths) {
    if (makesParents) await mkdir(dirname(join(to, path)), { recursive: true });
    if (!(await copyFolder(from, to, path, signal))) {
      for (const one of done) await rm(join(to, one), { recursive: true, force: true });
      return false;
    }
    done.push(path);
  }
  return true;
}

/** Copies a folder with the times of its files. Returns whether it is there now, and complete. */
async function copyFolder(root: string, to: string, path: string, signal: AbortSignal): Promise<boolean> {
  const from = join(root, path);
  const target = join(to, path);
  const part = `${target}.agentx-part`;
  try {
    // An agent can have put a link somewhere on the way.
    if ((await realpath(from)) !== join(await realpath(root), path)) return false;
    await rm(part, { recursive: true, force: true });
    if (!(await canShare(from, dirname(target))) && !(await isSmall(from, dirname(target), signal))) return false;
    // Far faster than copying file by file from here. Each system has its own word for sharing the space.
    const [program, how] = process.platform === "darwin" ? ["/bin/cp", ["-cRp"]] : ["cp", ["-a", "--reflink=auto"]];
    const { exitCode } = await runProgram(program!, [...how!, from, part], { cwd: to, signal: AbortSignal.any([signal, AbortSignal.timeout(mostTime)]) });
    if (exitCode !== 0 || !existsSync(from)) return false;
    await rename(part, target);
    return true;
  } catch {
    signal.throwIfAborted();
    return false;
  } finally {
    await rm(part, { recursive: true, force: true });
  }
}

/** Whether a copy of a folder shares its space with it. Tried with one of its files. */
async function canShare(from: string, to: string): Promise<boolean> {
  const file = await anyFile(from);
  if (!file) return false;
  const trial = join(to, `.agentx-trial-${process.pid}-${Math.random().toString(36).slice(2)}`);
  try {
    await copyFile(file, trial, constants.COPYFILE_FICLONE_FORCE);
    return true;
  } catch {
    return false;
  } finally {
    await rm(trial, { force: true });
  }
}

/** The first file with something in it, in the folder or a few levels below. */
async function anyFile(folder: string, depth = 4): Promise<string | undefined> {
  const entries = await readdir(folder, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) if (entry.isFile() && (await stat(join(folder, entry.name))).size > 0) return join(folder, entry.name);
  if (depth === 0) return undefined;
  for (const entry of entries.filter((one) => one.isDirectory()).slice(0, 5)) {
    const found = await anyFile(join(folder, entry.name), depth - 1);
    if (found) return found;
  }
  return undefined;
}

async function isSmall(from: string, to: string, signal: AbortSignal): Promise<boolean> {
  const { exitCode, stdout } = await runProgram("du", ["-sk", from], { cwd: to, signal });
  const { bavail, bsize } = await statfs(to);
  return exitCode === 0 && Number.parseInt(stdout, 10) * 1024 * spaceParts < bavail * bsize;
}

/** Changes whenever Cargo starts or finishes something in a folder that it compiles to, for each profile and platform. */
async function stateOf(folder: string): Promise<string> {
  const level = async (path: string) => (await readdir(path, { withFileTypes: true }).catch(() => [])).filter((entry) => entry.isDirectory()).map(({ name }) => join(path, name));
  const first = await level(folder);
  const all = [...first, ...(await Promise.all(first.filter((path) => !existsSync(join(path, "deps"))).map(level))).flat()];
  const times = await Promise.all(all.flatMap((path) => ["deps", ".fingerprint", "build"].map((name) => stat(join(path, name)).then(({ mtimeMs }) => `${path} ${name} ${mtimeMs}`, () => ""))));
  return times.join("\n");
}

/** Whether installed packages have links that name a whole path. A copy would then still use the code of the place it came from. */
async function hasFixedLinks(folder: string): Promise<boolean> {
  const entries = await readdir(folder, { withFileTypes: true });
  const targets = await Promise.all(entries.filter((entry) => entry.isSymbolicLink()).map(({ name }) => readlink(join(folder, name))));
  if (targets.some((target) => isAbsolute(target))) return true;
  for (const { name } of entries.filter((entry) => entry.isDirectory() && (entry.name.startsWith("@") || entry.name === ".bin"))) if (await hasFixedLinks(join(folder, name))) return true;
  return false;
}

function hasInstallScript(manifest: string): boolean {
  try {
    const { scripts } = JSON.parse(manifest) as { scripts?: Record<string, string> };
    return installScripts.some((name) => scripts?.[name] !== undefined);
  } catch {
    return true; // Then nobody can tell.
  }
}
