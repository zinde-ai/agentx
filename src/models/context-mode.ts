import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { copyFile, mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { z } from "zod";
import { commandEnv, wrapForAgent, type SandboxPolicy } from "../shell.js";
import { hookCommand, self, shortenOutput } from "../shortener.js";
import { runInstalled } from "./installed.js";
import type { Tool } from "./provider.js";

/**
 * context-mode (https://github.com/mksglu/context-mode) hands an agent only the part of a long output that matters. It is a plugin that
 * the user can have in Claude or Codex, and agentx has no setting for it: when the plugin is on there, agentx's agents use it too.
 */
const plugin = "context-mode";

export interface ContextMode {
  version: string;
  /** The file that starts it. */
  server: string;
  /** What Claude calls the plugin. Not there when only Codex has it. */
  claudeId?: string;
}

const claudeList = z.array(z.object({ id: z.string(), version: z.string(), scope: z.string(), enabled: z.boolean(), installPath: z.string().optional() }));
const codexList = z.object({ installed: z.array(z.object({ name: z.string(), marketplaceName: z.string(), version: z.string(), enabled: z.boolean() })) });

async function inClaude(cwd: string, signal: AbortSignal): Promise<ContextMode | undefined> {
  const { stdout } = await runInstalled("claude", ["plugin", "list", "--json"], { cwd, signal }, "");
  // One that the repository turns on does not count: it must not change how its own agents run.
  const found = claudeList.parse(JSON.parse(stdout)).find(({ id, scope, enabled }) => id.split("@")[0] === plugin && enabled && scope !== "project");
  return found?.installPath ? { version: found.version, server: join(found.installPath, "server.mjs"), claudeId: found.id } : undefined;
}

async function inCodex(cwd: string, signal: AbortSignal): Promise<ContextMode | undefined> {
  const { stdout } = await runInstalled("codex", ["plugin", "list", "--json"], { cwd, signal }, "");
  const found = codexList.parse(JSON.parse(stdout)).installed.find(({ name, enabled }) => name === plugin && enabled);
  const folder = found && join(process.env.CODEX_HOME || join(homedir(), ".codex"), "plugins", "cache", found.marketplaceName, found.name, found.version);
  return folder ? { version: found.version, server: join(folder, "server.mjs") } : undefined;
}

const looked = new Map<string, { at: number; found: Promise<ContextMode | undefined> }>();

/** The context-mode that the user has turned on in Claude or in Codex. Looks again after a minute, because they can change that at any time. */
export function findContextMode(cwd: string): Promise<ContextMode | undefined> {
  const key = [cwd, process.env.CLAUDE_CONFIG_DIR, process.env.CODEX_HOME].join("\n");
  const last = looked.get(key);
  if (last && Date.now() - last.at < 60_000) return last.found;
  // Plugin discovery is optional. A CLI that hangs listing plugins must not hold up the run.
  const signal = AbortSignal.timeout(5_000);
  const isThere = (one: ContextMode | undefined) => (one && existsSync(one.server) ? one : undefined);
  const [claude, codex] = [inClaude, inCodex].map((look) => look(cwd, signal).then(isThere, () => undefined));
  const found = Promise.all([claude, codex]).then(([one, other]) => one ?? other);
  looked.set(key, { at: Date.now(), found });
  return found;
}

/** What an agent with these tools may use of context-mode. */
export function contextTools(tools: readonly Tool[]) {
  const canRun = tools.includes("commands");
  return {
    /** Only find what is stored already. */
    harmless: ["ctx_search", "ctx_resume"],
    /** Run whatever they are given, or open any file. */
    powerful: canRun ? ["ctx_execute"] : [],
    /** These do more than agents need, such as upgrading the user's installation, and each one costs tokens. */
    unused: [...(canRun ? [] : ["ctx_execute"]), "ctx_batch", "ctx_index", "ctx_stats", "ctx_doctor", "ctx_upgrade", "ctx_purge"],
  };
}

/** Where the whole outputs of an agent's commands are. */
const outputs = ({ cache }: SandboxPolicy) => join(cache, "output");

const rules = (name: string) => readFileSync(new URL(`../../agents/fixed/${name}.md`, import.meta.url), "utf8").trim();

/** What an agent is told about it. The plugin also cuts what an agent on Claude opens, but its hooks only count there without a sandbox. */
export function contextRules(tools: readonly Tool[], policy: SandboxPolicy, hasHooks: boolean): string {
  const parts = [tools.includes("commands") && rules("context-mode").replace("OUTPUT_FOLDER", outputs(policy)), hasHooks && rules("context-mode-files")].filter(Boolean);
  return parts.length > 0 ? `# Long output\n\n${parts.join("\n")}` : "";
}

/**
 * Copies for whatever runs in a sandbox, because the folders of Claude and Codex are closed there, and so can be that of agentx. Agents can
 * write to them, so nothing outside a sandbox may start them.
 */
async function copiesFor({ cache }: SandboxPolicy, { server, version }: ContextMode) {
  const folder = join(cache, "context-mode-program", version);
  const copies = { program: join(folder, self.endsWith(".ts") ? "shortener.mts" : "shortener.mjs"), server: join(folder, "server.mjs") };
  await mkdir(folder, { recursive: true });
  await Promise.all([copyFile(self, copies.program), copyFile(server, copies.server)]);
  return copies;
}

/** The command that an AI tool runs before each command of an agent. It has the output of tests, builds, and linters go through context-mode. */
export const shortenerHook = async (agent: "claude-code" | "codex", found: ContextMode, commands: readonly string[], policy: SandboxPolicy) =>
  hookCommand({ agent, ...(await copiesFor(policy, found)), folder: outputs(policy), commands: [...commands] });

/**
 * How an AI tool starts context-mode for one agent. It runs whatever the agent gives it, and the AI tool starts it
 * outside of its own sandbox. So agentx puts it in the sandbox that it has for commands. When that is off, the AI tool checks each command first.
 */
export async function serveContextMode(agent: "claude-code" | "codex", found: ContextMode, cwd: string, policy: SandboxPolicy, signal: AbortSignal) {
  const { server } = policy.enabled ? await copiesFor(policy, found) : found;
  const { command, release } = await wrapForAgent(`exec node '${server.replaceAll("'", `'\\''`)}' --agent ${agent}`, cwd, policy, signal);
  return { server: { command: "/bin/sh", args: ["-c", command] }, release };
}

/** The part that matters of what a command of agentx itself has printed. Nothing when the user does not have context-mode. */
export async function shortenForAgent(output: string, cwd: string, policy: SandboxPolicy): Promise<string | undefined> {
  const found = await findContextMode(cwd);
  if (!found) return undefined;
  // Beside the folder that agents can write to.
  const file = join(dirname(policy.cache), "output", `${randomBytes(4).toString("hex")}.txt`);
  return shortenOutput(output, { server: found.server, file, cwd, env: commandEnv(policy) });
}
