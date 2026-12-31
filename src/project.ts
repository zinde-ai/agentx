import { constants } from "node:fs";
import { access, readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { delimiter, join, sep } from "node:path";
import { agentsFolder, configFile, isSetupFile } from "./config.js";
import { findRepoRoot, git, originUrl, remoteIsEmpty, succeeds } from "./git.js";
import { UserError } from "./types.js";

/** What a folder can hold and still count as empty: agentx's own files, and what git and macOS leave there. */
const setupPaths = [agentsFolder.split("/")[0]!, configFile];
const blank = new Set([...setupPaths, ".git", ".DS_Store"]);

const isEmptyFolder = async (folder: string) => (await readdir(folder)).every((name) => blank.has(name));

const isRepository = (folder: string) => succeeds(git(folder, ["rev-parse", "--git-dir"]));
const hasCommits = async (folder: string) => (await git(folder, ["rev-list", "--all", "--max-count=1"])).trim() !== "";

/** The folder that agentx works on: the repository around it, or an empty folder that can become one. */
export async function findProject(folder: string): Promise<string> {
  const project = await projectAt(folder);
  if (project) return project;
  throw new UserError(`${folder} has files, but it is not a git repository. Commit them to one first, or use an empty folder.`);
}

/** The same, or nothing in a folder that is no project, such as one that holds several of them. */
export async function projectAt(folder: string): Promise<string | undefined> {
  const isFolder = await stat(folder).then((found) => found.isDirectory(), () => false);
  if (!isFolder) throw new UserError(`There is no folder ${folder}.`);
  if (await isRepository(folder)) return findRepoRoot(folder);
  return (await isEmptyFolder(folder)) ? folder : undefined;
}

/** Folders that hold no projects of the user, or far too many files. */
const notSearched = new Set(["node_modules", "vendor", "Library", "Applications", "Movies", "Music", "Pictures"]);
/** How far below a folder to look, and how many folders to open at most. */
const searchDepth = 4;
const searchLimit = 5000;

/** The git repositories below a folder, the nearest ones first. The user's home stands in for a folder around it, such as /. */
export async function findRepositories(folder: string, home = homedir()): Promise<{ folder: string; found: string[] }> {
  const start = `${home}${sep}`.startsWith(folder.endsWith(sep) ? folder : `${folder}${sep}`) ? home : folder;
  const found: string[] = [];
  let level = [start];
  let opened = 0;
  for (let depth = 0; depth <= searchDepth && level.length > 0 && opened < searchLimit; depth++) {
    const here = level.slice(0, searchLimit - opened);
    opened += here.length;
    const next: string[] = [];
    // Some at a time, because a process can only have so many folders open.
    for (let at = 0; at < here.length; at += 50) {
      const batch = here.slice(at, at + 50);
      const inside = await Promise.all(batch.map((path) => readdir(path, { withFileTypes: true }).catch(() => [])));
      for (const [index, entries] of inside.entries()) {
        const folders = entries.filter((entry) => entry.isDirectory()).map(({ name }) => name);
        // In a worktree or a submodule, .git is a file. Those belong to another repository.
        if (folders.includes(".git") && batch[index] !== start) found.push(batch[index]!);
        else next.push(...folders.filter((name) => !name.startsWith(".") && !notSearched.has(name)).map((name) => join(batch[index]!, name)));
      }
    }
    level = next.sort();
  }
  return { folder: start, found };
}

/** Whether nothing has been committed here yet. */
export const isUnstarted = async (folder: string) => !(await isRepository(folder)) || !(await hasCommits(folder));

/** Gives a project that has no commits yet the first one, because every run starts from a commit. */
export async function startProject(folder: string): Promise<void> {
  if (!(await isRepository(folder))) {
    const branch = (await git(folder, ["config", "init.defaultBranch"]).catch(() => "")).trim() || "main";
    await git(folder, ["init", "--quiet", `--initial-branch=${branch}`]);
  }
  if (await hasCommits(folder)) return;
  if (!(await isEmptyFolder(folder))) {
    throw new UserError("Nothing is committed in this repository yet. Commit your files first, so that agentx can work with them.");
  }
  if ((await originUrl(folder)) && !(await remoteIsEmpty(folder))) {
    throw new UserError("The repository at origin already has commits. Run git pull first.");
  }
  const names = await readdir(folder);
  const setup = setupPaths.filter((name) => names.includes(name));
  if (setup.length > 0) await git(folder, ["add", "--", ...setup]);
  await git(folder, ["commit", "--quiet", "--allow-empty", "--message", "Start the project"]);
}

const notCode = /^(readme|licen[cs]e|copying|\.gitignore|\.gitattributes)(\.\w+)?$/i;

/** Whether a commit holds no code yet, only files such as the ones GitHub offers to start with. */
export async function isNewProject(repoRoot: string, commit: string): Promise<boolean> {
  const files = (await git(repoRoot, ["ls-tree", "-r", "-z", "--name-only", commit])).split("\0").filter(Boolean);
  return files.every((file) => notCode.test(file) || isSetupFile(file));
}

const languageTools = ["node", "npm", "pnpm", "bun", "deno", "python3", "uv", "go", "cargo", "java", "gradle", "mvn", "ruby", "php", "dotnet", "swift", "gcc", "clang", "make"];

/** The tools on this machine that decide what a new project can be built with. */
export async function installedTools(path = process.env.PATH ?? ""): Promise<string[]> {
  const folders = path.split(delimiter).filter(Boolean);
  const isInstalled = async (tool: string) =>
    (await Promise.all(folders.map((folder) => succeeds(access(join(folder, tool), constants.X_OK))))).includes(true);
  const found = await Promise.all(languageTools.map(isInstalled));
  return languageTools.filter((_, index) => found[index]);
}
