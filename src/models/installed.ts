import { describeShortened, readShortened } from "../shortener.js";
import type { AgentTask } from "./provider.js";
import { run, type CommandResult } from "../shell.js";
import { UserError } from "../types.js";

type Options = Omit<Parameters<typeof run>[2], "shell">;

/** Runs a tool that the user installed, unchanged and with its own login. */
export async function runInstalled(command: string, args: string[], options: Options, howToInstall: string): Promise<CommandResult> {
  try {
    return await run(command, args, options);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    throw new UserError(howToInstall);
  }
}

export function isOlder(version: string, oldestVersion: number[]): boolean {
  const parts = version.split(".").map((part) => parseInt(part, 10));
  for (const [index, oldest] of oldestVersion.entries()) {
    const part = parts[index] ?? 0;
    if (part !== oldest) return !(part > oldest);
  }
  return false;
}

const forgeTokens = ["GH_TOKEN", "GITHUB_TOKEN", "GITLAB_TOKEN", "GITLAB_ACCESS_TOKEN", "OAUTH_TOKEN"];

/** The tool may need its own keys to reach its model, but has no use for the user's code host. */
export const withoutForgeTokens = (env: NodeJS.ProcessEnv): NodeJS.ProcessEnv => Object.fromEntries(Object.entries(env).filter(([name]) => !forgeTokens.includes(name)));

/** The same for a tool whose own settings can bring them back. */
export const noForgeTokens = Object.fromEntries(forgeTokens.map((name) => [name, ""]));

/** Commands can have many lines, such as a file that they write. Says so when there is more than the first. */
export const firstLine = (command: string) => {
  const [first = "", ...more] = command.trim().split("\n");
  return more.length > 0 ? `${first} …` : first;
};

export const shorten = (text: string) => (text.length > 400 ? `${text.slice(0, 400)}...` : text);

/** Says so when context-mode has shortened what an agent got. */
export function reportShortened(text: string, { onActivity, onShortened }: Pick<AgentTask<unknown>, "onActivity" | "onShortened">) {
  const size = readShortened(text);
  if (!size) return;
  onShortened?.(size);
  onActivity(describeShortened(size));
}
