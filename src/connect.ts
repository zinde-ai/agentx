import { mkdir, readFile, realpath, rename, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { clis } from "./models/clis.js";
import type { CliName } from "./models/provider.js";
import { run } from "./shell.js";
import { UserError } from "./types.js";

/** How each tool is told to start a program that gives it tools. Both keep it in the user's own settings, for every project. */
const commands: Record<CliName, { add(env: string[]): string[]; remove: string[] }> = {
  claude: {
    add: (env) => ["mcp", "add", "--scope", "user", "agentx", ...env.flatMap((pair) => ["--env", pair]), "--", "agentx", "mcp"],
    remove: ["mcp", "remove", "--scope", "user", "agentx"],
  },
  codex: {
    add: (env) => ["mcp", "add", "agentx", ...env.flatMap((pair) => ["--env", pair]), "--", "agentx", "mcp"],
    remove: ["mcp", "remove", "agentx"],
  },
};

/** Lets the user hand work to agentx from another AI tool. Doing it again brings the setting up to date. */
export async function connectTo(name: CliName): Promise<void> {
  const { add, remove } = commands[name];
  const start = (args: string[]) =>
    run(name, args, { cwd: process.cwd() }).catch((error: NodeJS.ErrnoException) => {
      throw error.code === "ENOENT" ? new UserError(`The ${clis[name].label} is not installed.`) : error;
    });
  // Claude refuses a name that it has already. When there is none, removing it fails, and that is fine.
  await start(remove);
  // The tool may not pass this on by itself.
  const { exitCode, output } = await start(add(["AGENTX_HOME", "CLAUDE_CONFIG_DIR"].flatMap((variable) => (process.env[variable] ? [`${variable}=${process.env[variable]}`] : []))));
  if (exitCode !== 0) throw new UserError(`The ${clis[name].label} could not add agentx: ${output.trim()}`);
  if (name === "claude") await askFirst();
}

/**
 * The tools that Claude must not use without a yes from the user, each time. A rule in Claude's own settings sees to that. It
 * counts in every permission mode, wins over "always allow", and can be answered on a phone. The mark that a tool can carry
 * itself (anthropic/requiresUserInteraction) cannot: with Remote Control, Claude Code then asks only in the terminal.
 */
const askedFirst = ["mcp__agentx__decide", "mcp__agentx__manage_run", "mcp__agentx__change_setup"];

const claudeSettings = () => join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude"), "settings.json");

interface ClaudeSettings {
  permissions?: { ask?: string[] };
}

/** Whether Claude has these rules. Without them, a model could decide on its own. */
export async function asksFirst(): Promise<boolean> {
  const { permissions } = await readClaudeSettings().catch((): ClaudeSettings => ({}));
  return askedFirst.every((rule) => permissions?.ask?.includes(rule));
}

/** Adds them to what the user has set. */
async function askFirst(): Promise<void> {
  const file = claudeSettings();
  try {
    const settings = await readClaudeSettings();
    const ask = settings.permissions?.ask ?? [];
    const missing = askedFirst.filter((rule) => !ask.includes(rule));
    if (missing.length === 0) return;
    await mkdir(dirname(file), { recursive: true });
    // Some people keep their settings elsewhere, with a link to them.
    const real = await realpath(file).catch(() => file);
    const { mode } = await stat(real).catch(() => ({ mode: 0o600 }));
    await writeFile(`${real}.agentx`, `${JSON.stringify({ ...settings, permissions: { ...settings.permissions, ask: [...ask, ...missing] } }, null, 2)}\n`, { mode });
    await rename(`${real}.agentx`, real);
  } catch (error) {
    throw new UserError(
      `Claude can hand work to agentx now, but you cannot decide through it yet, because agentx could not change ${file}: ${(error as Error).message}\nAdd ${askedFirst.map((rule) => `"${rule}"`).join(", ")} to "ask" below "permissions" there yourself, or correct the file and run this again.`,
    );
  }
}

async function readClaudeSettings(): Promise<ClaudeSettings> {
  const text = await readFile(claudeSettings(), "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return "{}";
    throw error;
  });
  const settings = JSON.parse(text) as ClaudeSettings;
  const isObject = (value: unknown) => typeof value === "object" && value !== null && !Array.isArray(value);
  const { permissions = {} } = isObject(settings) ? settings : { permissions: null };
  if (!isObject(permissions) || !Array.isArray(permissions?.ask ?? [])) throw new Error("it does not look like Claude's settings");
  return settings;
}
