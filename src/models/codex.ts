import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { access, constants, mkdtemp, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { z } from "zod";
import { experimentalNote } from "../experimental.js";
import { isSecretVariable, macAccess, quietAgent, type SandboxPolicy } from "../shell.js";
import { noUsage, UserError, type Action, type Usage } from "../types.js";
import { withoutShortener } from "../shortener.js";
import { contextRules, contextTools, findContextMode, serveContextMode, shortenerHook } from "./context-mode.js";
import { firstLine, isOlder, reportShortened, runInstalled, shorten, withoutForgeTokens } from "./installed.js";
import { priceOf } from "./prices.js";
import { describeLimit } from "../limits.js";
import { AgentStopped, LimitReached, stalled, type AgentResult, type AgentTask, type Limit, type ModelProvider } from "./provider.js";

/** The oldest Codex CLI that agentx was tried with. */
const oldestVersion = [0, 170, 0];

/** The name of the permissions that agentx gives to an agent, in the settings of that one call. */
const profile = "agentx";

/**
 * Parts of Codex that are off for agents. Some reach out of the sandbox, such as plugins and hooks, and
 * the others only cost tokens. Codex refuses names it does not know, so each has to exist in the oldest version.
 */
const unused = [
  "apps",
  "plugins",
  "hooks",
  "goals",
  "multi_agent",
  "multi_agent_v2",
  "memories",
  "image_generation",
  "browser_use",
  "computer_use",
  "in_app_browser",
  "tool_suggest",
  "skill_mcp_dependency_install",
  // It would copy variables from the user's shell profile into the agents' commands.
  "shell_snapshot",
];

const usageSchema = z.object({
  input_tokens: z.number(),
  cached_input_tokens: z.number().default(0),
  cache_write_input_tokens: z.number().default(0),
  output_tokens: z.number(),
});

// The parts of Codex's events that agentx reads.
const itemSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("agent_message"), text: z.string() }),
  z.object({ type: z.literal("reasoning"), text: z.string() }),
  z.object({ type: z.literal("command_execution"), command: z.string(), aggregated_output: z.string().nullish() }),
  z.object({ type: z.literal("file_change"), changes: z.array(z.object({ path: z.string(), kind: z.string() })) }),
  z.object({ type: z.literal("web_search"), query: z.string() }),
  z.object({ type: z.literal("mcp_tool_call"), tool: z.string(), arguments: z.looseObject({ code: z.string().optional() }), result: z.object({ content: z.array(z.looseObject({ text: z.string().optional() })) }).nullish() }),
]);
type Item = z.infer<typeof itemSchema>;
const eventSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("thread.started"), thread_id: z.string() }),
  z.object({ type: z.enum(["item.started", "item.completed"]), item: itemSchema }),
  z.object({ type: z.literal("turn.completed"), usage: usageSchema }),
  z.object({ type: z.literal("turn.failed"), error: z.object({ message: z.string() }) }),
]);

const codex = (args: string[], options: Parameters<typeof runInstalled>[2]) =>
  runInstalled("codex", args, options, "The Codex CLI is not installed. See https://learn.chatgpt.com/docs/codex/cli.");

/** Confirms that the Codex CLI is recent enough, signed in, and able to limit agents. Returns a line that says how it is signed in. */
export async function checkCodex(): Promise<string> {
  const cwd = process.cwd();
  const version = (await codex(["--version"], { cwd })).stdout.trim().split(" ").at(-1) ?? "";
  if (isOlder(version, oldestVersion)) {
    throw new UserError(`Your Codex CLI is ${version}. agentx needs ${oldestVersion.join(".")} or newer: run "codex update".`);
  }
  // Also when the user turned the sandbox off, because Codex reads files with commands and agentx limits those in any case.
  const trial = [...toArgs(await permissionsFor({ canEdit: false, readable: [], unreadable: [] })), "--", "true"];
  const { exitCode, output } = await codex(["sandbox", "--permission-profile", profile, ...trial], { cwd });
  if (exitCode !== 0) throw new UserError(`The Codex CLI cannot start its sandbox: ${output.trim().slice(-500)}`);

  if (process.env.CODEX_API_KEY) return `${version}, using CODEX_API_KEY.${experimentalNote("Codex")}`;
  const status = await codex(["login", "status"], { cwd });
  if (status.exitCode !== 0) throw new UserError('The Codex CLI is not signed in. Run "codex login".');
  return `${version}, using ${/api key/i.test(status.output) ? "an API key" : "your ChatGPT login"}.${experimentalNote("Codex")}`;
}

/** Runs agents through the Codex CLI. agentx never sees or handles its login. */
export class CodexProvider implements ModelProvider {
  constructor(private readonly sandbox: SandboxPolicy) {}

  async run<T>(task: AgentTask<T>): Promise<AgentResult<T>> {
    const found = task.tools.includes("commands") ? await findContextMode(task.cwd) : undefined;
    const served = found && (await serveContextMode("codex", found, task.cwd, this.sandbox, task.signal));
    const context = found && served && { server: served.server, hook: await shortenerHook("codex", found, task.checks ?? [], this.sandbox) };
    const folder = await mkdtemp(join(tmpdir(), "agentx-codex-"));
    try {
      const schema = join(folder, "report.json");
      await writeFile(schema, JSON.stringify(reportSchema(task.output)));
      return await this.query(task, schema, context);
    } finally {
      served?.release();
      await rm(folder, { recursive: true, force: true });
    }
  }

  private async query<T>(task: AgentTask<T>, schema: string, context?: Context): Promise<AgentResult<T>> {
    let session = task.session ?? "";
    let report = "";
    let failure = "";
    let used: Usage | undefined;
    const { exitCode, output, isStalled } = await codex(await this.args(task, schema, context), {
      quiet: { limit: quietAgent },
      cwd: task.cwd,
      env: { ...withoutForgeTokens(process.env), ...this.sandbox.env },
      signal: task.signal,
      input: task.prompt,
      onLine: (line) => {
        const event = readEvent(line);
        if (event?.type === "thread.started") session = event.thread_id;
        if (event?.type === "turn.failed") failure = event.error.message;
        if (event?.type === "turn.completed") used = usageOf(task.model, event.usage);
        if (event?.type !== "item.started" && event?.type !== "item.completed") return;
        const { item } = event;
        // The last thing that the agent says is its report.
        if (item.type === "agent_message" && event.type === "item.completed") report = item.text;
        if (context && event.type === "item.completed") reportShortened(resultOf(item), task);
        const isShownAtStart = item.type === "command_execution" || item.type === "file_change" || item.type === "mcp_tool_call";
        if (isShownAtStart !== (event.type === "item.started")) return;
        for (const activity of describeItem(item, task.cwd)) task.onActivity(...activity);
      },
    });
    if (task.session && !used && /no rollout found/i.test(output)) return this.query({ ...task, session: undefined }, schema, context);
    const limit = limitIn(failure, task.model);
    if (limit) throw new LimitReached(`${describeLimit(limit)}.`, limit, session || undefined);
    if (failure) throw new UserError(`The agent failed: ${failure}`);
    if (!used && isStalled && session) throw new AgentStopped(stalled, session);
    if (!used) throw new UserError(`The Codex CLI ended with exit code ${exitCode}: ${output.trim().slice(-1000)}`);
    const parsed = task.output.safeParse(parseJson(report));
    if (!parsed.success) throw new AgentStopped(`The agent's report was not usable: ${z.prettifyError(parsed.error)}`, session, used);
    return { output: parsed.data, session, usage: used };
  }

  private async args<T>(task: AgentTask<T>, schema: string, context?: Context): Promise<string[]> {
    const { sandbox } = this;
    const can = (tool: (typeof task.tools)[number]) => task.tools.includes(tool);
    const hasCommands = can("commands");
    // Codex always starts in its own sandbox. When agentx's is off, an agent can ask to run a command outside, and Codex checks it first.
    const isChecked = hasCommands && !sandbox.enabled;
    const permissions = await permissionsFor({
      canEdit: can("edit"),
      readable: task.readable ?? [],
      unreadable: task.unreadable ?? [],
      commands: hasCommands ? sandbox : undefined,
    });
    const secrets = Object.keys(process.env).filter(isSecretVariable);
    const settings = {
      ...permissions,
      // Nobody is there to approve anything, so it is up to Codex's own review, or refused.
      ...(isChecked ? { approval_policy: "on-request", approvals_reviewer: "auto_review" } : { approval_policy: "never" }),
      developer_instructions: [
        task.instructions,
        "Use the shell command tool to read and search project files. If tools are grouped under exec, call tools.exec_command there. Read files in the working directory before answering questions about their contents.",
        ...(context ? [contextRules(task.tools, sandbox, false)] : []),
      ].join("\n\n"),
      model_reasoning_effort: task.effort,
      web_search: can("web") ? "live" : "disabled",
      ...Object.fromEntries(unused.map((feature) => [`features.${feature}`, false])),
      "agents.enabled": false,
      "skills.include_instructions": false,
      "skills.bundled.enabled": false,
      // The repository's AGENTS.md. agentx gives it to the agents itself, with the files that other tools read.
      project_doc_max_bytes: 0,
      // Codex may need these to reach its model, but the commands it runs do not.
      shell_environment_policy: { inherit: "all", exclude: secrets, set: { TMPDIR: sandbox.temp } },
      allow_login_shell: false,
      ...(context && {
        ...hookSettings(context.hook),
        "mcp_servers.context-mode": {
          ...context.server,
          enabled_tools: [...contextTools(task.tools).harmless, ...contextTools(task.tools).powerful],
          // It runs any command, and without agentx's sandbox nothing else limits that.
          default_tools_approval_mode: isChecked ? "prompt" : "approve",
          // As long as context-mode lets a command run.
          tool_timeout_sec: 600,
        },
      }),
      ...(await wayToModel()),
    };
    return [
      "exec",
      ...(task.session ? ["resume"] : []),
      "--json",
      // It has more in it than rules, such as a sandbox mode that would replace the one above. The login still works.
      "--ignore-user-config",
      // What the user's own rules forbid counts. What they allow still goes through the review, because Codex has no other way to keep the
      // folders with logins closed. The repository's rules never count, because Codex does not trust it here.
      ...(sandbox.enabled ? ["--ignore-rules"] : []),
      "--skip-git-repo-check",
      ...["--output-schema", schema],
      ...["--model", task.model],
      ...toArgs(settings),
      ...(task.session ? [task.session] : []),
      "-",
    ];
  }
}

/** What an agent gets when the user has context-mode. */
interface Context {
  server: object;
  /** The command that Codex runs before each command of the agent. */
  hook: string;
}

/**
 * Has Codex run a command before each one of the agent. Codex only runs a hook that somebody has looked at, which it knows by a checksum. This one
 * is agentx's own, so agentx vouches for it, and for nothing else: the user's hooks and the repository's stay off, as nobody has
 * approved them for this call. If a newer Codex counts in another way, the hook does not run, and the agent gets the output as it is.
 */
function hookSettings(command: string) {
  const handler = { async: false, command, timeout: 30, type: "command" };
  const trusted = createHash("sha256").update(JSON.stringify({ event_name: "pre_tool_use", hooks: [handler], matcher: "Bash" })).digest("hex");
  return {
    "features.hooks": true,
    "hooks.PreToolUse": [{ matcher: "Bash", hooks: [{ type: "command", command, timeout: 30 }] }],
    "hooks.state": { "/<session-flags>/config.toml:pre_tool_use:0:0": { trusted_hash: `sha256:${trusted}` } },
  };
}

/** What a command or a tool has returned to the agent. */
function resultOf(item: Item): string {
  if (item.type === "command_execution") return item.aggregated_output ?? "";
  return item.type === "mcp_tool_call" ? (item.result?.content ?? []).map(({ text = "" }) => text).join("\n") : "";
}

interface Limits {
  canEdit: boolean;
  readable: readonly string[];
  unreadable: readonly string[];
  /** Set for an agent that may use the machine's own tools and the network. */
  commands?: SandboxPolicy;
}

/**
 * What an agent's commands may reach. Codex has no other way to read a file, so every agent has commands. One that
 * should only read or edit gets a sandbox with nothing in it but the worktree and the system's own programs.
 */
async function permissionsFor({ canEdit, readable, unreadable, commands }: Limits) {
  const install = await installFolder();
  const allow = (paths: readonly string[], access: "read" | "write" | "deny") => Object.fromEntries(paths.map((path) => [path, access]));
  const workspace = {
    ".": canEdit || commands ? "write" : "read",
    ...allow(unreadable.map((pattern) => `**/${pattern}`), "deny"),
  };
  const filesystem = {
    // How many folders deep it looks for the files that stay closed.
    glob_scan_max_depth: 50,
    ...(commands ? { ":root": "read", ...allow(commands.allowWrite, "write"), ...allow(await closed(commands.denyRead, install), "deny") } : { ":minimal": "read" }),
    ...allow([install, ...readable], "read"),
    ":workspace_roots": workspace,
  };
  const network = commands ? { enabled: true, allow_local_binding: true, domains: allowAll(commands.allowedDomains), ...(process.platform === "darwin" && { unix_sockets: allowAll(macAccess(commands.temp).allowUnixSockets) }) } : { enabled: false };
  return {
    default_permissions: profile,
    [`permissions.${profile}`]: { filesystem, network },
    // Without it, Codex does not enforce the list of domains.
    "features.network_proxy": true,
  };
}

const allowAll = (names: string[]) => Object.fromEntries(names.map((name) => [name, "allow"]));

const codexHome = () => process.env.CODEX_HOME || join(homedir(), ".codex");

/** Codex can be installed in the folder that also holds its login. Then everything beside it is closed one by one. */
async function closed(paths: string[], install: string): Promise<string[]> {
  const lists = paths.map(async (path) => {
    const full = resolve(path.replace(/^~(?=\/|$)/, homedir()));
    const home = await realpath(full).catch(() => full);
    if (!`${install}${sep}`.startsWith(`${home}${sep}`)) return [path];
    const beside = (await readdir(home)).map((name) => join(home, name)).filter((entry) => !`${install}${sep}`.startsWith(`${entry}${sep}`));
    return [...new Set([join(home, "auth.json"), join(home, "sessions"), ...beside])];
  });
  return (await Promise.all(lists)).flat();
}

/** Where Codex itself is. Its sandbox starts a command through its own program, so that has to be readable. */
async function installFolder(): Promise<string> {
  for (const folder of (process.env.PATH ?? "").split(delimiter)) {
    const path = join(folder, "codex");
    if (!isAbsolute(path) || (await access(path, constants.X_OK).then(() => false, () => true))) continue;
    const program = await realpath(path);
    // The program for this machine is in a package next to the one with the command.
    const packages = /^(.*\/\.pnpm|.*?\/node_modules)\//.exec(program)?.[1];
    if (packages) return packages;
    const release = dirname(dirname(program));
    return existsSync(join(release, "codex-resources")) ? release : dirname(program);
  }
  throw new UserError("The Codex CLI is not installed. See https://learn.chatgpt.com/docs/codex/cli.");
}

/** The only settings of the user's own that agents get: where the login is, and which address it is for. */
async function wayToModel(): Promise<Record<string, string>> {
  const file = await readFile(join(codexHome(), "config.toml"), "utf8").catch(() => "");
  // Settings without a table are above the first one.
  const [top = ""] = file.split(/^\s*\[/m);
  const lines = top.matchAll(/^\s*(cli_auth_credentials_store|openai_base_url)\s*=\s*["']([^"']+)["']/gm);
  return Object.fromEntries([...lines].map(([, key, value]) => [key, value]));
}

/** Codex marks --config as deprecated, but it has no flags for permissions and features, and a profile would be a file in the user's own Codex folder. */
const toArgs = (settings: Record<string, unknown>) => Object.entries(settings).flatMap(([key, value]) => ["--config", `${key}=${toml(value)}`]);

function toml(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(toml).join(",")}]`;
  if (typeof value !== "object" || value === null) return JSON.stringify(value);
  return `{${Object.entries(value).map(([key, inner]) => `${JSON.stringify(key)}=${toml(inner)}`).join(",")}}`;
}

/** The report's form, as OpenAI's strict mode takes it. */
export function reportSchema(output: z.ZodType): object {
  const { $schema, ...schema } = z.toJSONSchema(output, { target: "draft-7" });
  return schema;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** Newer versions add kinds of events, so anything unknown is skipped. */
const readEvent = (line: string) => eventSchema.safeParse(parseJson(line)).data;

/** Codex counts the whole session. It has no price, and does not say how long each prompt was, so long ones are priced like the others. */
function usageOf(model: string, { input_tokens, cached_input_tokens, cache_write_input_tokens, output_tokens }: z.infer<typeof usageSchema>): Usage {
  const tokens = {
    ...noUsage,
    inputTokens: Math.max(0, input_tokens - cached_input_tokens - cache_write_input_tokens),
    outputTokens: output_tokens,
    cacheReadTokens: cached_input_tokens,
    cacheWriteTokens: cache_write_input_tokens,
  };
  return { ...tokens, costUsd: priceOf(model, { ...tokens, hourCacheWriteTokens: 0 }) };
}

/** Codex only says in words that something is used up, and until when, such as "try again at Jan 1st, 2027 3:15 PM". */
export function limitIn(failure: string, model: string, now = new Date()): Limit | undefined {
  if (!/usage limit|spend cap|quota exceeded|last status: 429/i.test(failure)) return undefined;
  const isOneModel = /usage limit for |last status: 429/i.test(failure);
  const [, day = now.toDateString(), time] = /again at (?:(\w{3} \d+\w\w, \d{4}) )?(\d+:\d\d [AP]M)/.exec(failure) ?? [];
  const until = time && new Date(`${day.replace(/(\d)[a-z]{2},/, "$1,")} ${time}`);
  return { runWith: "codex", ...(isOneModel && { model }), ...(until && { until: until.toISOString() }), says: failure };
}

type Activity = [line: string, action?: Action];

function describeItem(item: Item, cwd: string): Activity[] {
  switch (item.type) {
    case "agent_message":
      return [[typeof parseJson(item.text) === "object" ? "Writing the report" : shorten(item.text)]];
    case "reasoning":
      return [[shorten(item.text)]];
    case "command_execution":
      return describeCommand(item.command, cwd);
    case "file_change":
      return item.changes.map(({ path, kind }) => {
        const target = localPath(path, cwd);
        return [`${kind === "add" ? "Writing" : kind === "delete" ? "Deleting" : "Editing"} ${target}`, { kind: "change", target }];
      });
    case "mcp_tool_call": {
      const line = item.arguments.code?.split("\n")[0];
      return line === undefined ? [["Searching earlier output"]] : [[`Running ${line}`, { kind: "run", target: line }]];
    }
    case "web_search":
      return [[`Searching the web for ${item.query}`, { kind: "search", target: item.query }]];
  }
}

function localPath(path: string, cwd: string): string {
  const local = isAbsolute(path) ? relative(cwd, path) : path.replace(/^\.\//, "");
  return local.startsWith("..") ? basename(path) : local;
}

/** Codex reads and searches with commands. The user should see what it looks at, not how. */
export function describeCommand(shellCommand: string, cwd: string): Activity[] {
  const command = withoutShortener(unwrap(shellCommand)).trim();
  const run: Activity[] = [[`Running ${firstLine(command)}`, { kind: "run", target: firstLine(command) }]];
  // Anything with more to it than plain words is shown as it is.
  const words = command.match(/'[^']*'|"[^"$`\\]*"|[^\s'"]+/g) ?? [];
  const [program, ...rest] = words.map((word) => (/^(['"]).*\1$/s.test(word) ? word.slice(1, -1) : word));
  if (/\n|\$\(|`/.test(command) || words.some((word) => /^[^'"]*[;&|<>]/.test(word))) return run;
  const values = rest.filter((word) => !word.startsWith("-"));
  if (program === "cat" || program === "nl" || (program === "sed" && rest[0] === "-n")) {
    const files = program === "sed" ? values.slice(1) : values;
    return files.length > 0 ? files.map((file) => describeRead(localPath(file, cwd))) : run;
  }
  if ((program === "rg" || program === "grep") && values[0] && !rest.includes("--files")) {
    return [[`Searching for ${values[0]}`, { kind: "search", target: values[0] }]];
  }
  return run;
}

const describeRead = (target: string): Activity => [`Reading ${target}`, { kind: "read", target }];

/** Takes the command out of the shell call around it, such as /bin/zsh -c '...'. */
function unwrap(command: string): string {
  const inner = /^\S*sh -l?c (.*)$/s.exec(command)?.[1];
  if (inner === undefined) return command;
  if (/^'[^']*'$/.test(inner)) return inner.slice(1, -1);
  if (/^".*"$/s.test(inner)) return inner.slice(1, -1).replace(/\\(["\\$`])/g, "$1");
  return inner;
}
