import { readFile, realpath, stat } from "node:fs/promises";
import { isAbsolute, relative, resolve } from "node:path";

// Commands that an agent proposes to run outside its limits. An agent can be misled by what it reads, so the user has to see
// everything that such a command runs.

/** These only download what the project's own files name, and run nothing of the project. */
const downloads = ["cargo fetch", "cargo fetch --locked", "go mod download"];
export const isDownload = (command: string) => downloads.includes(command);

/** Files that decide what a download runs, such as .cargo/config.toml or rust-toolchain.toml. */
export const steersDownloads = (file: string) => /(^|\/)(\.|rust-toolchain)/.test(file);

/** A flag that only switches something on. A flag with a value, such as --registry, is not one of these. */
const flag = String.raw`(?: --(?!global\b|location\b|force\b|user\b|unsafe)[a-z][a-z-]*)*`;
/** A file of the project, by a plain relative name. */
const projectFile = String.raw`(?!-)(?!.*\.\.)[\w][\w./-]*`;

/**
 * The commands that the user can allow for good: the ones that install or download what the project itself names. Publishing, logging in,
 * changing the tool's settings, installing a package by its name or its address, and running scripts are not among them.
 */
const installs = [
  String.raw`(?:npm|pnpm) (?:ci|install|i)${flag}`,
  String.raw`yarn(?: install)?${flag}`,
  String.raw`bun install${flag}`,
  String.raw`cargo (?:fetch|check|build)${flag}`,
  String.raw`go mod (?:download|tidy)`,
  String.raw`pip3? install${flag}(?: -r ${projectFile})?`,
  String.raw`uv (?:sync|lock)${flag}`,
  String.raw`poetry install${flag}`,
  String.raw`pipenv install${flag}`,
  String.raw`bundle install${flag}`,
  String.raw`composer install${flag}`,
  String.raw`mvn (?:dependency:go-offline|dependency:resolve|compile|test-compile)${flag}`,
  String.raw`gradle (?:dependencies|assemble|classes)${flag}`,
  String.raw`dotnet (?:restore|build)${flag}`,
  String.raw`mix deps\.get`,
  String.raw`(?:dart|flutter) pub get`,
  String.raw`swift package resolve`,
  String.raw`pod install${flag}`,
].map((pattern) => new RegExp(`^${pattern}$`));

/** Whether the user can allow a command for good. Only one plain install of what the project names, and none that starts another program. */
export const canAlwaysAllow = (command: string): boolean => installs.some((pattern) => pattern.test(command));

/** A longer one is hard to judge. Whoever proposes it can still describe it as a step. */
const longest = 300;

/** The command, if the user can see all of it. Not when it has several lines, or characters that do not show or change how others show. */
export function offered(proposed: string | undefined): string | undefined {
  const command = proposed?.trim();
  return command && command.length <= longest && !/[\p{C}\p{Zl}\p{Zp}]|[^\S ]/u.test(command) ? command : undefined;
}

export interface Script {
  name: string;
  text: string;
}

/**
 * The files named in a command that are not as they were before the run, so an agent may have written them.
 * @param original What a file held before the run.
 */
export async function scriptsIn(command: string, folder: string, original: (file: string) => Promise<string>): Promise<Script[]> {
  const root = await realpath(folder);
  const words = [...new Set(command.split(/[\s;|&()<>"'`=:,]+/).filter(Boolean))];
  const kinds = await Promise.all(words.map((word) => stat(resolve(root, word)).catch(() => undefined)));
  // The command can go to a folder first.
  const folders = [root, ...words.filter((_, index) => kinds[index]?.isDirectory()).map((word) => resolve(root, word))];
  const named = new Set(folders.flatMap((from) => words.map((word) => resolve(from, word))));
  const found = await Promise.all(
    [...named].map(async (path): Promise<Script[]> => {
      const name = relative(root, path);
      if (!name || name.startsWith("..") || isAbsolute(name)) return [];
      const about = await stat(path).catch(() => undefined);
      if (!about?.isFile()) return [];
      const real = await realpath(path);
      if (real !== path) return [{ name, text: `A link to ${real}` }];
      if (about.size > 50_000) return [{ name, text: "This file is too long to show. Open it before you run the command." }];
      const text = await readFile(path, "utf8");
      return text === (await original(name)) ? [] : [{ name, text }];
    }),
  );
  return found.flat();
}
