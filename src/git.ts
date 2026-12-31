import { lstat, lutimes, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import type { Snapshot } from "./guidelines.js";
import { run, type Remote } from "./shell.js";
import { UserError } from "./types.js";

export async function git(cwd: string, args: string[], env?: NodeJS.ProcessEnv, more: { input?: string; signal?: AbortSignal } = {}): Promise<string> {
  // Without hooks and signing, so nothing waits for input behind the board. What a repository inside this one says about itself never
  // counts, because git would run programs that its settings name.
  const fixed = ["core.hooksPath=/dev/null", "commit.gpgsign=false", "core.fsmonitor=false", "submodule.recurse=false", "push.recurseSubmodules=no"].flatMap((setting) => ["-c", setting]);
  let at = 0;
  while (args[at] === "-c") at += 2;
  const command = args[at]!;
  const looksInside = command === "status" || command === "diff";
  const { exitCode, stdout, output } = await run("git", [...fixed, ...args.slice(0, at + 1), ...(looksInside ? ["--ignore-submodules=dirty"] : []), ...args.slice(at + 1)], {
    cwd,
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0", ...env },
    ...more,
  });
  if (exitCode !== 0) throw new UserError(`git ${command} failed: ${output.trim()}`);
  return stdout;
}

export const succeeds = (promise: Promise<unknown>) =>
  promise.then(
    () => true,
    () => false,
  );

export async function findRepoRoot(cwd: string): Promise<string> {
  try {
    // The main checkout, also when the user is inside one of its worktrees.
    const list = await git(cwd, ["worktree", "list", "--porcelain"]);
    return list.split("\n")[0]!.slice("worktree ".length);
  } catch {
    throw new UserError("Run agentx inside a git repository.");
  }
}

/** The folder that all worktrees of a repository share, with its settings and branches. None in a folder that belongs to no repository. */
export const commonGitDir = (cwd: string): Promise<string[]> =>
  git(cwd, ["rev-parse", "--path-format=absolute", "--git-common-dir"]).then((path) => [path.trim()], () => []);

/** Has some work done in a copy of a commit that nobody has changed, and removes the copy. */
export async function inCleanCopy<T>({ repoRoot, commit, path }: { repoRoot: string; commit: string; path: string }, work: () => Promise<T>): Promise<T> {
  const remove = () => git(repoRoot, ["worktree", "remove", "--force", path]).catch(() => undefined);
  // An earlier one can be left when agentx was stopped.
  await remove();
  await git(repoRoot, ["worktree", "add", "--detach", "--force", path, commit]);
  try {
    return await work();
  } finally {
    await remove();
  }
}

export async function currentBranch(cwd: string): Promise<string> {
  const branch = (await git(cwd, ["branch", "--show-current"])).trim();
  if (!branch) throw new UserError("You are not on a branch. Check one out, or pass --base.");
  return branch;
}

/** The addresses of all remotes, and which of them are only for pushing. */
export async function remotesOf(repoRoot: string): Promise<Remote[]> {
  const entries = (await git(repoRoot, ["config", "--null", "--get-regexp", "^remote\\..*\\.(url|pushurl)$"]).catch(() => "")).split("\0").filter(Boolean);
  return entries.map((entry) => {
    const [name = "", ...url] = entry.split("\n");
    return { url: url.join("\n"), isForPush: name.endsWith(".pushurl") };
  });
}

/** Nothing when the project is only on this machine. */
export const originUrl = async (repoRoot: string): Promise<string | undefined> =>
  (await git(repoRoot, ["remote", "get-url", "origin"]).catch(() => "")).trim() || undefined;

/** Whether nothing was ever pushed to origin. */
export const remoteIsEmpty = async (repoRoot: string) => (await git(repoRoot, ["ls-remote", "--heads", "origin"])).trim() === "";

/** The editor that git would open, as a shell command. It knows about $VISUAL and $EDITOR too. */
export const editorCommand = async (repoRoot: string) => (await git(repoRoot, ["var", "GIT_EDITOR"])).trim();

/** The newest commits, one per line. Empty in a folder that has none yet. */
export const recentCommits = async (cwd: string) =>
  (await git(cwd, ["log", "--max-count=20", "--date=short", "--format=%h %ad %s"]).catch(() => "")).trim();

export const hasUncommittedChanges = async (cwd: string) =>
  (await git(cwd, ["status", "--porcelain", "--untracked-files=no"])).trim() !== "";

/**
 * The commit a run starts from: the local branch, so that agents see what this machine has,
 * unless GitHub is simply further ahead.
 */
export async function startingPoint(repoRoot: string, branch: string, hasRemote: boolean): Promise<{ sha: string; unpushed: number }> {
  const target = await targetOf(repoRoot, branch, hasRemote);
  const local = `refs/heads/${branch}`;
  if (!(await succeeds(commitOf(repoRoot, local)))) return { sha: await commitOf(repoRoot, target), unpushed: 0 };
  if (await isAncestor(repoRoot, local, target)) return { sha: await commitOf(repoRoot, target), unpushed: 0 };
  const unpushed = Number(await git(repoRoot, ["rev-list", "--count", `${target}..${local}`]));
  return { sha: await commitOf(repoRoot, local), unpushed };
}

/** The up to date branch that a run will be merged into: the one on GitHub, or the local one if GitHub has none. */
async function targetOf(repoRoot: string, branch: string, hasRemote: boolean): Promise<string> {
  const local = `refs/heads/${branch}`;
  if (hasRemote) {
    try {
      await fetchBranch(repoRoot, branch);
      return `refs/remotes/origin/${branch}`;
    } catch (error) {
      if (!(await remoteIsEmpty(repoRoot).catch(() => false))) throw error;
    }
  }
  if (!(await succeeds(commitOf(repoRoot, local)))) throw new UserError(`There is no branch called ${branch}.`);
  return local;
}

/** The newest commit of the base branch, when it has commits that a change built on `base` does not have. */
export async function newerBaseOf(repoRoot: string, branch: string, base: string, hasRemote: boolean): Promise<string | undefined> {
  const newest = await commitOf(repoRoot, await targetOf(repoRoot, branch, hasRemote));
  return (await isAncestor(repoRoot, newest, base)) ? undefined : newest;
}

const commitOf = async (repoRoot: string, ref: string) => (await git(repoRoot, ["rev-parse", "--verify", `${ref}^{commit}`])).trim();

let fetching: Promise<unknown> = Promise.resolve();

async function fetchBranch(cwd: string, branch: string): Promise<void> {
  // One at a time, because git refuses to update a branch that another fetch is updating.
  const fetch = fetching.then(() => git(cwd, ["fetch", "origin", `+refs/heads/${branch}:refs/remotes/origin/${branch}`]));
  fetching = fetch.catch(() => undefined);
  try {
    await fetch;
  } catch (error) {
    throw new UserError(`Could not fetch the branch ${branch} from origin.\n${(error as Error).message}`);
  }
}

/** What a run has committed so far, for when its worktree is not open. */
export const branchDiff = (repoRoot: string, base: string, branch: string) =>
  git(repoRoot, ["diff", "--no-ext-diff", "--no-textconv", `${base}..refs/heads/${branch}`]);

const isAncestor = (cwd: string, older: string, newer: string) =>
  succeeds(git(cwd, ["merge-base", "--is-ancestor", older, newer]));

const hasBranch = (repoRoot: string, branch: string) => succeeds(git(repoRoot, ["rev-parse", "--verify", `refs/heads/${branch}`]));

export interface WorktreePlace {
  repoRoot: string;
  path: string;
  /** Left out for a copy that has no branch of its own, because its commits end up in that of the run. */
  branch?: string;
  /** Where agentx keeps its own files about the run. */
  runDir: string;
}

/** Work that exists only in a run's branch and folder. */
export interface UnsavedWork {
  commits: number;
  files: number;
}

export async function unsavedWork(place: WorktreePlace): Promise<UnsavedWork> {
  const { repoRoot, branch } = place;
  // A commit is safe when another branch has it, here or on GitHub.
  const others = ["--not", `--exclude=${branch}`, "--branches", "--remotes"];
  const commits = branch && (await hasBranch(repoRoot, branch)) ? Number(await git(repoRoot, ["rev-list", "--count", `refs/heads/${branch}`, ...others])) : 0;
  const files = (await (await Worktree.find(place))?.uncommitted()) ?? 0;
  return { commits, files };
}

/** Removes a run's folder and its local branch. Nothing on GitHub changes. */
export async function removeWork(place: WorktreePlace): Promise<void> {
  const { repoRoot, branch } = place;
  await (await Worktree.find(place))?.remove({ deleteBranch: false });
  if (branch) await forgetAside(repoRoot, branch);
  if (branch && (await hasBranch(repoRoot, branch))) await git(repoRoot, ["branch", "--delete", "--force", branch]);
}

const guardPattern = (pattern: string) => `:(glob,icase)${pattern}`;

/** The files of the project that a pattern of the safeguards stands for. */
export const filesMatching = async (repoRoot: string, pattern: string) =>
  (await git(repoRoot, ["ls-files", "-z", "--", guardPattern(pattern)])).split("\0").filter(Boolean);

/** Every file that is committed or about to be. None in a folder that is no repository yet. */
export const projectFiles = async (repoRoot: string) => (await git(repoRoot, ["ls-files", "-z"]).catch(() => "")).split("\0").filter(Boolean);

/** Folders that git knows nothing of, such as installed packages. One in another one is not named, and neither are single files. */
export const untrackedFolders = async (repoRoot: string) =>
  foldersIn(await git(repoRoot, ["ls-files", "--others", "--directory", "--no-empty-directory", "-z"]));

const foldersIn = (list: string) => list.split("\0").flatMap((path) => (path.endsWith("/") ? [path.slice(0, -1)] : []));

/** One run's own copy of the repository, on its own branch. Only agentx commits in it, never the agents. */
export class Worktree {
  private readonly env: NodeJS.ProcessEnv;

  private constructor(
    private readonly repoRoot: string,
    readonly path: string,
    readonly branch: string | undefined,
    gitDir: string,
    private readonly excludeFile: string,
  ) {
    // Naming the git folder means a changed .git file in the worktree cannot redirect these commands.
    this.env = { GIT_DIR: gitDir, GIT_WORK_TREE: path };
  }

  /** Creates the worktree, or opens it again when the run is resumed. */
  static async open(options: WorktreePlace & { base: string }): Promise<Worktree> {
    const { repoRoot, path, branch, base } = options;
    const known = await Worktree.find(options);
    if (known) return known;
    const exists = branch && (await hasBranch(repoRoot, branch));
    await git(repoRoot, ["worktree", "add", ...(!branch ? ["--detach", path, base] : exists ? [path, branch] : ["-b", branch, path, base])]);
    return (await Worktree.find(options))!;
  }

  /** The worktree of a run, if it has one. */
  static async find({ repoRoot, path, branch, runDir }: WorktreePlace): Promise<Worktree | undefined> {
    await git(repoRoot, ["worktree", "prune"]);
    const known = (await git(repoRoot, ["worktree", "list", "--porcelain"])).split("\n");
    if (!known.includes(`worktree ${path}`)) return undefined;
    // Asked from the main checkout, which agents cannot write to.
    const common = (await git(repoRoot, ["rev-parse", "--path-format=absolute", "--git-common-dir"])).trim();
    const gitDir = join(common, "worktrees", await worktreeName(common, path));
    return new Worktree(repoRoot, path, branch, gitDir, join(runDir, "ignored-files"));
  }

  private git(...args: string[]) {
    return git(this.path, ["-c", `core.excludesFile=${this.excludeFile}`, ...args], this.env);
  }

  /**
   * Stages everything, or one folder. Git would look for changes inside of a repository in this one with the settings of that repository,
   * which an agent can write and which can name programs to run. So of those, only the commit is taken over.
   */
  private async stage(folder = "."): Promise<void> {
    const nested: string[] = [];
    for (const entry of await this.names("ls-files", "--stage", "-z", "--", folder)) {
      const path = entry.slice(entry.indexOf("\t") + 1);
      if (entry.startsWith("160000 ") && (await succeeds(lstat(join(this.path, path, ".git"))))) nested.push(path);
    }
    if (nested.length === 0) return void (await this.git("add", "--all", "--", folder));
    await this.git("add", "--all", "--", folder, ...nested.map((path) => `:(exclude,literal)${path}`));
    // One that has no commit, or leads nowhere, stays as it was.
    for (const path of nested) await this.git("update-index", "--", path).catch(() => undefined);
  }

  head = async () => (await this.git("rev-parse", "HEAD")).trim();

  /**
   * Called after setup, before any agent edits: undoes changes to tracked files, and leaves files
   * that the setup created out of every later commit.
   */
  async settle(alwaysIgnore: string[] = []): Promise<void> {
    await writeFile(this.excludeFile, [(await userExcludes(this.repoRoot)).trimEnd(), ...alwaysIgnore, ""].join("\n"));
    await this.git("reset", "--hard");
    const status = await this.git("status", "--porcelain", "-z");
    const created = status
      .split("\0")
      .filter((line) => line.startsWith("?? "))
      .map((line) => `/${line.slice(3).replace(/[\\*?[\]!#]/g, "\\$&")}`);
    const existing = await readFile(this.excludeFile, "utf8");
    await writeFile(this.excludeFile, [existing.trimEnd(), ...created, ""].join("\n"));
  }

  /** What is left out of every commit here, for another copy of the repository. */
  ignored = async (): Promise<string[]> => (await readFile(this.excludeFile, "utf8").catch(() => "")).split("\n").filter(Boolean);

  /** Commits everything in the worktree. Returns the files that changed. */
  async commit(message: string): Promise<string[]> {
    await this.stage();
    const files = await this.names("diff", "--cached", "--name-only", "-z");
    if (files.length > 0) await this.git("commit", "--quiet", "--message", message);
    return files;
  }

  /** How many files differ from the last commit. Only looks, because the user can be in the middle of something there. */
  uncommitted = async () => (await this.git("status", "--porcelain", "--no-renames", "-z")).split("\0").filter(Boolean).length;

  /** Files that differ from the last commit, new ones included. With patterns, only the ones that match. */
  async changedFiles(patterns: string[] = []): Promise<string[]> {
    await this.stage();
    return this.names("diff", "--cached", "--no-renames", "--name-only", "-z", "--", ...patterns.map((p) => `:(glob)${p}`));
  }

  /** Puts files back to how they are in a commit, and removes the ones it does not have. */
  async restore(commit: string, files: string[]): Promise<void> {
    if (files.length === 0) return;
    await this.git("restore", `--source=${commit}`, "--staged", "--worktree", "--", ...files.map((f) => `:(literal)${f}`));
  }

  /** Which of these files are not as they are in a commit. Without any, all that are not. */
  async differing(commit: string, files: string[]): Promise<string[]> {
    await this.stage();
    return this.names("diff", "--cached", "--no-renames", "--name-only", "-z", commit, "--", ...files.map((file) => `:(literal)${file}`));
  }

  private async names(...args: string[]) {
    return (await this.git(...args)).split("\0").filter(Boolean);
  }

  /** What the board shows: everything since the base, committed or not. */
  currentDiff = (base: string) => this.git("diff", "--no-ext-diff", "--no-textconv", base);

  /** What was committed since the base, without the files that are named. */
  diff = (base: string, without: string[] = []) =>
    this.git("diff", "--no-ext-diff", "--no-textconv", `${base}..HEAD`, ...(without.length > 0 ? ["--", ".", ...without.map((file) => `:(exclude,literal)${file}`)] : []));

  /** What a file held in a commit, or nothing if it was not there. */
  show = (commit: string, file: string) => this.git("show", `${commit}:${file}`).catch(() => "");

  /** The same, but throws when git cannot tell. For decisions where a missing file and a mistake must not look alike. */
  async read(commit: string, file: string): Promise<string | undefined> {
    const found = await this.names("ls-tree", "--name-only", "-z", commit, "--", file);
    return found.length > 0 ? this.git("show", `${commit}:${file}`) : undefined;
  }

  /** Every file that was added, changed, or removed since the base, with its number of changed lines. Pictures and the like have none. */
  async changesSince(base: string): Promise<{ file: string; lines?: number }[]> {
    return (await this.names("diff", "--no-ext-diff", "--no-textconv", "--no-renames", "--numstat", "-z", `${base}..HEAD`)).map((entry) => {
      const [added, removed, ...name] = entry.split("\t");
      return { file: name.join("\t"), ...(added !== "-" && { lines: Number(added) + Number(removed) }) };
    });
  }

  /** The files changed since the base that match a pattern. A moved file counts in both places, and small and capital letters are the same. */
  matchingSince = (base: string, pattern: string) =>
    this.names("diff", "--no-renames", "--name-only", "-z", `${base}..HEAD`, "--", guardPattern(pattern));

  filesBetween = (older: string, newer: string) => this.names("diff", "--no-renames", "--name-only", "-z", older, newer);

  filesSince = (base: string) => this.names("diff", "--name-only", "-z", `${base}..HEAD`);

  /** The files in one folder that differ between a commit and the last one. */
  filesIn = (folder: string, base: string) => this.names("diff", "--no-renames", "--name-only", "-z", `${base}..HEAD`, "--", folder);

  /** Every file that is committed or about to be. */
  allFiles = () => this.names("ls-files", "-z");

  /** The files of one commit. A link is read as the path that it points to. */
  async snapshot(commit: string): Promise<Snapshot> {
    const entries = (await this.names("ls-tree", "-r", "-z", "--full-tree", commit)).map((entry) => {
      const [info = "", ...path] = entry.split("\t");
      return { info, path: path.join("\t") };
    });
    return {
      // Without submodules, which have a commit of their own.
      files: entries.filter(({ info }) => info.includes(" blob ")).map(({ info, path }) => ({ path, isLink: info.startsWith("120000") })),
      read: (path) => this.show(commit, path),
    };
  }

  /** Everything here that is not committed or about to be, also what git ignores. Of a folder with nothing else in it, only the folder. */
  untracked = async () => (await this.names("ls-files", "--others", "--directory", "--no-empty-directory", "-z")).map((path) => path.replace(/\/$/, ""));

  /** The files of one commit, each with an id that stands for what is in it. */
  async blobs(commit: string): Promise<{ path: string; id: string }[]> {
    return (await this.names("ls-tree", "-r", "-z", "--full-tree", commit)).map((entry) => {
      const [info = "", ...path] = entry.split("\t");
      return { path: path.join("\t"), id: info.split(" ")[2]! };
    });
  }

  /** Makes every committed file look as if it had just been written, for tools that go by the time of a file. */
  async touch(): Promise<void> {
    const now = new Date();
    // Some at a time, because a process can only have so many files open. One that was deleted has no time.
    const files = await this.allFiles();
    for (let at = 0; at < files.length; at += 200) await Promise.all(files.slice(at, at + 200).map((file) => lutimes(join(this.path, file), now, now).catch(() => undefined)));
  }

  /** Commits one folder and leaves everything else as it is. */
  async commitFolder(folder: string, message: string): Promise<void> {
    await this.stage(folder);
    if ((await this.names("diff", "--cached", "--name-only", "-z", "--", folder)).length === 0) return;
    await this.git("commit", "--quiet", "--message", message, "--", folder);
  }

  /** Undoes what some work does to the files here, committed or not. What git ignores stays, such as caches. */
  async keeping<T>(work: () => Promise<T>): Promise<T> {
    await this.stage();
    const tree = (await this.git("write-tree")).trim();
    try {
      return await work();
    } finally {
      await this.stage();
      await this.restore(tree, await this.names("diff", "--cached", "--no-renames", "--name-only", "-z", tree));
    }
  }

  /** Drops changes that were not committed, left by a stage that was interrupted. */
  async discard(): Promise<void> {
    await this.git("reset", "--hard");
    await this.git("clean", "-d", "--force");
  }

  /** The same, and also removes what git ignores, such as installed packages. */
  async empty(): Promise<void> {
    await this.git("reset", "--hard");
    await this.git("clean", "-d", "--force", "--force", "-x");
  }

  /** Goes back to a commit, as if nothing had happened since. */
  reset = async (commit: string) => void (await this.git("reset", "--hard", commit));

  /** Puts the last commit on top of another one, without committing it yet. Returns the files in which both changed the same lines. */
  async moveOnto(commit: string): Promise<string[]> {
    const mine = await this.head();
    await this.reset(commit);
    try {
      await this.git("cherry-pick", "--no-commit", mine);
      return [];
    } catch (error) {
      const files = await this.names("diff", "--no-renames", "--name-only", "--diff-filter=U", "-z");
      if (files.length === 0) throw error;
      return files;
    }
  }

  /** Which of these files still have the marks that git leaves where two changes meet. */
  async unresolved(files: string[]): Promise<string[]> {
    await this.stage();
    const marked = this.names("grep", "--cached", "--files-with-matches", "-z", "--extended-regexp", "^(<{7}|>{7}) ", "--", ...files.map((file) => `:(literal)${file}`));
    // Git also calls it a failure when it finds nothing.
    return marked.catch(() => []);
  }

  /** Takes over commits that build on the last one here. */
  follow = async (commit: string) => void (await this.git("merge", "--quiet", "--ff-only", commit));

  /** The newest commit of the base branch, if the run does not start from it already. */
  newerBase = (branch: string, base: string, hasRemote: boolean) => newerBaseOf(this.repoRoot, branch, base, hasRemote);

  /**
   * Merges newer commits of the base branch into the run's branch. Does nothing if the user already did. Returns the files in
   * which both changed the same lines. The merge is not finished then: git has marked these places.
   */
  async catchUp(newest: string): Promise<string[]> {
    try {
      // With what was there before both changes, which often shows what each of them wanted.
      await this.git("-c", "merge.conflictStyle=diff3", "-c", "rerere.enabled=false", "merge", "--no-edit", newest);
      return [];
    } catch (error) {
      const files = await this.names("diff", "--no-renames", "--name-only", "--diff-filter=U", "-z");
      if (files.length > 0) return files;
      await this.git("merge", "--abort").catch(() => undefined);
      throw error;
    }
  }

  /** Whether a merge of this commit has begun and is not finished. */
  isMerging = async (commit: string) => (await this.git("rev-parse", "--quiet", "--verify", "MERGE_HEAD").catch(() => "")).trim() === commit;

  /** Keeps an unfinished merge as it is now, with its marks, in a commit beside the branch. That shows later what was done about them. */
  async keepMarked(newest: string): Promise<string> {
    await this.stage();
    const tree = (await this.git("write-tree")).trim();
    const commit = (await this.git("commit-tree", tree, "-p", "HEAD", "-p", newest, "-m", "An unfinished merge")).trim();
    await git(this.repoRoot, ["update-ref", markedRef(this.branch!), commit]);
    return commit;
  }

  /** Commits a merge that was brought to its end. Also when it leaves the files as they were in the run. */
  async finishMerge(newest: string, message: string): Promise<void> {
    await this.stage();
    if (await this.isMerging(newest)) await this.git("commit", "--quiet", "--message", message);
  }

  /** Also starts the base branch when the repository on GitHub is still empty. */
  async push(base: { branch: string; sha: string }): Promise<void> {
    if (await remoteIsEmpty(this.repoRoot)) await git(this.repoRoot, ["push", "origin", `${base.sha}:refs/heads/${base.branch}`]);
    await git(this.repoRoot, ["push", "origin", `refs/heads/${this.branch}:refs/heads/${this.branch}`]);
  }

  /** Merges a commit of the run into a branch on this machine. The run has to contain that branch already. */
  async mergeInto(branch: string, options: { sha: string; method: "squash" | "merge" | "rebase"; title: string }): Promise<void> {
    const { sha, method, title } = options;
    const ref = `refs/heads/${branch}`;
    const tip = await commitOf(this.repoRoot, ref);
    const parents = method === "merge" ? [tip, sha] : [tip];
    // The run's own commits can move the branch as they are, so "rebase" needs no new commit.
    const merged =
      method === "rebase" ? sha : (await this.git("commit-tree", `${sha}^{tree}`, ...parents.flatMap((parent) => ["-p", parent]), "-m", title)).trim();
    const checkouts = (await git(this.repoRoot, ["worktree", "list", "--porcelain"])).split("\n\n").map((entry) => entry.split("\n"));
    const checkout = checkouts.find((lines) => lines.includes(`branch ${ref}`));
    // Where the branch is checked out, its files have to follow. Git refuses if that would overwrite the user's own changes.
    if (checkout) await git(checkout[0]!.slice("worktree ".length), ["merge", "--quiet", "--ff-only", merged]);
    else await git(this.repoRoot, ["update-ref", ref, merged, tip]);
  }

  /** Removes the folder, and the branch too when asked. The commits on a kept branch stay. */
  async remove({ deleteBranch }: { deleteBranch: boolean }): Promise<void> {
    await git(this.repoRoot, ["worktree", "remove", "--force", this.path]);
    if (this.branch) await forgetAside(this.repoRoot, this.branch);
    if (deleteBranch && this.branch) await git(this.repoRoot, ["branch", "--delete", "--force", this.branch]);
  }

  /** Commits everything beside the branch, which stays where it is. Returns that commit. The files are gone from the folder then. */
  async setAside(message: string): Promise<string> {
    const before = await this.head();
    await this.commit(message);
    const commit = await this.head();
    // Git removes commits after a while when nothing leads to them.
    await git(this.repoRoot, ["update-ref", asideRef(this.branch!), commit]);
    await this.reset(before);
    return commit;
  }
}

/** Leads to the commit that a run has set aside. */
const asideRef = (branch: string) => `refs/agentx-aside/${branch}`;
/** The same for a merge that had marks in it. */
const markedRef = (branch: string) => `${asideRef(branch)}-marked`;
async function forgetAside(repoRoot: string, branch: string): Promise<void> {
  for (const ref of [asideRef(branch), markedRef(branch)]) await git(repoRoot, ["update-ref", "-d", ref]);
}

/** How long a look at origin may take when nobody waits for it. */
const patience = 20_000;

/** A branch with files of its own, which is never checked out. Everybody who works on the project can add to it. */
export class SideBranch {
  constructor(
    private readonly repoRoot: string,
    readonly name: string,
  ) {}

  /** Whether the project has a first commit, here and on origin. Before that, this could become its main branch. */
  async isReady(): Promise<boolean> {
    if (!(await succeeds(git(this.repoRoot, ["rev-parse", "--verify", "HEAD"])))) return false;
    return !(await originUrl(this.repoRoot)) || (await this.remote(["ls-remote", "--heads", "origin"])).trim() !== "";
  }

  /** Whether origin has it. Throws when origin cannot be asked. */
  isThere = async (): Promise<boolean> => (await this.remote(["ls-remote", "--heads", "origin", `refs/heads/${this.name}`])).trim() !== "";

  /** The newest commit, or nothing if the branch is not there. Throws when origin cannot be asked. */
  async tip(): Promise<string | undefined> {
    const local = `refs/heads/${this.name}`;
    if (!(await originUrl(this.repoRoot))) return commitOf(this.repoRoot, local).catch(() => undefined);
    const [sha] = (await this.remote(["ls-remote", "--heads", "origin", local])).split("\t");
    if (!sha?.trim()) return undefined;
    const isKnown = await succeeds(commitOf(this.repoRoot, sha));
    if (!isKnown) await this.remote(["fetch", "--quiet", "--no-tags", "origin", `+${local}:refs/remotes/origin/${this.name}`]);
    return isKnown ? sha : commitOf(this.repoRoot, `refs/remotes/origin/${this.name}`);
  }

  /** The normal files at its top, by name. A link is left out, because it could lead anywhere. */
  async files(commit: string): Promise<{ name: string; blob: string }[]> {
    return (await git(this.repoRoot, ["ls-tree", "-z", commit]))
      .split("\0")
      .filter((entry) => /^100(644|755) blob /.test(entry))
      .map((entry) => ({ name: entry.slice(entry.indexOf("\t") + 1), blob: entry.split(/[ \t]/)[2]! }));
  }

  read = (blob: string) => git(this.repoRoot, ["cat-file", "blob", blob]);

  /** Who changed a file last, and when. */
  async lastChange(commit: string, name: string): Promise<{ by: string; email: string; at: string }> {
    const [by = "", email = "", at = ""] = (await git(this.repoRoot, ["log", "-1", "--format=%an%x00%ae%x00%aI", commit, "--", `:(top,literal)${name}`])).trim().split("\0");
    return { by, email, at };
  }

  /**
   * Writes files, and removes the ones without a text. The user's own checkout is not touched.
   * Returns nothing when somebody else was faster. Their work is there then, so the caller has to look again.
   */
  async commit(parent: string | undefined, files: Map<string, string | undefined>, message: string): Promise<string | undefined> {
    const folder = await mkdtemp(join(tmpdir(), "agentx-index-"));
    const env = { GIT_INDEX_FILE: join(folder, "index") };
    try {
      await git(this.repoRoot, ["read-tree", parent ?? "--empty"], env);
      for (const [name, text] of files) {
        if (text === undefined) await git(this.repoRoot, ["update-index", "--force-remove", "--", name], env);
        else {
          const blob = (await git(this.repoRoot, ["hash-object", "-w", "--stdin"], undefined, { input: text })).trim();
          await git(this.repoRoot, ["update-index", "--add", "--cacheinfo", `100644,${blob},${name}`], env);
        }
      }
      const tree = (await git(this.repoRoot, ["write-tree"], env)).trim();
      const commit = (await git(this.repoRoot, ["commit-tree", tree, ...(parent ? ["-p", parent] : []), "-m", message])).trim();
      return (await this.publish(commit, parent)) ? commit : undefined;
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  }

  private async publish(commit: string, parent: string | undefined): Promise<boolean> {
    const ref = `refs/heads/${this.name}`;
    try {
      // Both fail if the branch is not where it was before.
      if (await originUrl(this.repoRoot)) await this.remote(["push", "--quiet", `--force-with-lease=${ref}:${parent ?? ""}`, "origin", `${commit}:${ref}`]);
      else await git(this.repoRoot, ["update-ref", ref, commit, parent ?? "0".repeat(commit.length)]);
      return true;
    } catch (error) {
      if ((await this.tip()) !== parent) return false;
      throw error;
    }
  }

  /** Talks to origin behind the screens, so nothing may ask for a password there. */
  private async remote(args: string[]): Promise<string> {
    const configured = (await git(this.repoRoot, ["config", "core.sshCommand"]).catch(() => "")).trim();
    const ssh = process.env.GIT_SSH_COMMAND || configured || process.env.GIT_SSH || "ssh";
    return git(this.repoRoot, args, { GIT_SSH_COMMAND: `${ssh} -o BatchMode=yes` }, { signal: AbortSignal.timeout(patience) });
  }
}

/** Who makes commits here. */
export async function author(repoRoot: string): Promise<{ name: string; email: string }> {
  const [, name = "", email = ""] = /^(.*) <(.*)> \d+ \S+$/.exec((await git(repoRoot, ["var", "GIT_AUTHOR_IDENT"])).trim()) ?? [];
  return { name, email };
}

async function worktreeName(commonDir: string, path: string): Promise<string> {
  for (const name of await readdir(join(commonDir, "worktrees"))) {
    const target = await readFile(join(commonDir, "worktrees", name, "gitdir"), "utf8").catch(() => "");
    if (target.trim() === join(path, ".git")) return name;
  }
  throw new Error(`git does not know the worktree ${path}`);
}

/** The user's own global ignore list, which the run's list stands in for. */
async function userExcludes(repoRoot: string): Promise<string> {
  const configured = await git(repoRoot, ["config", "--type=path", "core.excludesFile"]).catch(() => "");
  const file = configured.trim() || join(process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config"), "git", "ignore");
  return readFile(file, "utf8").catch(() => "");
}
