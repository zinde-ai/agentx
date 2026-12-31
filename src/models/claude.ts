import { lstat, mkdir } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative } from "node:path";
import type { Writable } from "node:stream";
import { z } from "zod";
import { commonGitDir, git } from "../git.js";
import { gitLink, isSecretVariable, macAccess, quietAgent, type SandboxPolicy } from "../shell.js";
import { addUsage, noUsage, UserError, type Usage, type Action } from "../types.js";
import { withoutShortener } from "../shortener.js";
import { contextRules, contextTools, findContextMode, serveContextMode, shortenerHook } from "./context-mode.js";
import { firstLine, isOlder, noForgeTokens, reportShortened, runInstalled, shorten, withoutForgeTokens } from "./installed.js";
import { priceOf, type ModelTokens } from "./prices.js";
import { describeLimit } from "../limits.js";
import { AgentStopped, LimitReached, stalled, type Ask, type AskAnswer, type AgentResult, type AgentTask, type Limit, type ModelProvider, type Tool } from "./provider.js";

/** The oldest Claude CLI that has the sandbox and permission settings agentx relies on. */
const oldestVersion = [2, 1, 341];

/** The CLI's own tools behind each thing an agent can be allowed to do. */
const cliTools: Record<Tool, string[]> = {
  edit: ["Edit", "Write"],
  commands: ["Bash"],
  web: ["WebSearch", "WebFetch"],
};

/**
 * Which settings files count. The user's own ones do, for all projects and for this one, so what they allow or forbid Claude also counts
 * here. With agentx's sandbox none do, because a permission would open it.
 * The ones that the repository shares never count: it must not change how its own agents run. This also leaves out its CLAUDE.md, which
 * agentx gives to the agents itself, with the files that other tools read.
 */
type Source = "user" | "local";
const settingsFrom = (sources: Source[]) => ["--setting-sources", sources.join(",")];

/**
 * Where the user's own settings for a project are. In a worktree, Claude takes this file from the project's main folder. When there is one
 * in the worktree as well, it is part of the repository or an agent made it, so it is not only the user's. The same goes for one that git
 * tracks in the main folder, which can be on another branch than the run.
 */
const localSettings = join(".claude", "settings.local.json");

/** The name that the CLI gives to context-mode when it starts the plugin itself. Its hooks tell agents to use the tools by that name. */
const contextServer = "plugin_context-mode_context-mode";
const contextTool = (tool: string) => `mcp__${contextServer}__${tool}`;

/** What an agent gets when the user has context-mode. */
interface Context {
  server: object;
  /** The command that the CLI runs before each command of the agent. */
  hook?: string;
  /** Whether the plugin's own hooks run too. */
  hasHooks: boolean;
}

// The parts of the CLI's messages that agentx reads.
const messageSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("assistant"),
    /** Set when this is not from the model, but says why there was no answer. */
    error: z.string().nullish(),
    message: z.object({ content: z.array(z.looseObject({ type: z.string() })) }),
  }),
  /** What the agent's tools returned. */
  z.object({ type: z.literal("user"), message: z.object({ content: z.union([z.string(), z.array(z.looseObject({ type: z.string() }))]) }) }),
  z.object({
    type: z.literal("rate_limit_event"),
    rate_limit_info: z.object({ status: z.string(), resetsAt: z.number().nullish(), rateLimitType: z.string().nullish() }),
  }),
  z.object({
    type: z.literal("stream_event"),
    session_id: z.string(),
    event: z.discriminatedUnion("type", [
      z.object({
        type: z.literal("message_start"),
        message: z.object({
          model: z.string(),
          usage: z.object({
            input_tokens: z.number(),
            cache_read_input_tokens: z.number().nullish(),
            cache_creation_input_tokens: z.number().nullish(),
            cache_creation: z.object({ ephemeral_1h_input_tokens: z.number().nullish() }).nullish(),
          }),
        }),
      }),
      z.object({ type: z.literal("message_delta"), usage: z.object({ output_tokens: z.number() }) }),
    ]),
  }),
  /** The CLI waits for an answer to this one. */
  z.object({
    type: z.literal("control_request"),
    request_id: z.string(),
    request: z.object({
      subtype: z.literal("can_use_tool"),
      tool_name: z.string(),
      input: z.record(z.string(), z.unknown()),
      decision_reason: z.string().nullish(),
      decision_reason_type: z.string().nullish(),
      /** What to change in the settings, so that it does not ask again. */
      permission_suggestions: z.array(z.looseObject({ type: z.string(), behavior: z.string().optional(), destination: z.string().optional() })).nullish(),
    }),
  }),
  z.object({
    type: z.literal("result"),
    subtype: z.string(),
    is_error: z.boolean(),
    session_id: z.string(),
    result: z.string().optional(),
    errors: z.array(z.string()).optional(),
    startup_failure_reason: z.string().optional(),
    structured_output: z.unknown().optional(),
    modelUsage: z.record(
      z.string(),
      z.object({
        inputTokens: z.number(),
        outputTokens: z.number(),
        cacheReadInputTokens: z.number(),
        cacheCreationInputTokens: z.number(),
        costUSD: z.number(),
      }),
    ),
  }),
]);
type Question = Extract<z.infer<typeof messageSchema>, { type: "control_request" }>;
type ResultMessage = Extract<z.infer<typeof messageSchema>, { type: "result" }>;
type RateLimit = Extract<z.infer<typeof messageSchema>, { type: "rate_limit_event" }>["rate_limit_info"];
type StreamMessage = Extract<z.infer<typeof messageSchema>, { type: "stream_event" }>;

/** What the CLI's safety check refuses on top of its own rules. By itself it lets an agent push to the project's repository. */
const neverAllowed = [
  "$defaults",
  "Pushing to a remote repository, opening or merging a pull request, publishing a package or a release, and deploying. agentx does this itself after the user has approved the change, so an agent never does, whatever the conversation says.",
  "Changing what agentx, AI tools, git, or shells are set up with outside the working directory, such as ~/.agentx, ~/.claude, ~/.gitconfig, or ~/.zshrc.",
];

/** Closed whatever the user's own rules allow, because it waits for their approval of the change. */
const neverByRule = ["git push", "gh pr create", "gh pr merge", "gh release create", "glab mr create", "glab mr merge"].flatMap((command) => [`Bash(${command})`, `Bash(${command} *)`]);

/** Variables that the CLI may need to reach Claude. */
const ownVariables = /^(ANTHROPIC_|CLAUDE_|AWS_|AZURE_|GOOGLE_)/;

const claude = (args: string[], options: Parameters<typeof runInstalled>[2]) =>
  runInstalled("claude", args, options, "The Claude CLI is not installed. See https://code.claude.com/docs/en/setup.");

/** Confirms that the Claude CLI is recent enough and signed in. Returns a line that says how. */
export async function checkClaude(): Promise<string> {
  const cwd = process.cwd();
  const version = (await claude(["--version"], { cwd })).stdout.trim().split(" ")[0] ?? "";
  if (isOlder(version, oldestVersion)) {
    throw new UserError(`Your Claude CLI is ${version}. agentx needs ${oldestVersion.join(".")} or newer: run "claude update".`);
  }
  const { stdout } = await claude([...settingsFrom(["user"]), "auth", "status"], { cwd });
  let status: { loggedIn?: boolean; authMethod?: string; apiKeySource?: string };
  try {
    status = JSON.parse(stdout);
  } catch {
    throw new UserError('Could not read the output of "claude auth status".');
  }
  if (!status.loggedIn) throw new UserError('The Claude CLI is not signed in. Run "claude" once and sign in there.');
  return `${version}, using ${status.apiKeySource ?? status.authMethod}`;
}

/** Runs agents through the Claude CLI. agentx never sees or handles its login. */
export class ClaudeProvider implements ModelProvider {
  constructor(private readonly sandbox: SandboxPolicy) {}

  async run<T>(task: AgentTask<T>): Promise<AgentResult<T>> {
    const result = await this.query(task);
    if (result.subtype === "error_max_turns" || result.subtype === "error_max_structured_output_retries") {
      throw new AgentStopped(describeFailure(result), result.session_id, totalUsage(result));
    }
    // Then only a command did not run, because the safety check gave no answer. The agent was told, and went on without it.
    const isUnchecked = result.errors?.some((error) => error.includes("[auto_mode_unchecked]"));
    if (result.subtype !== "success" || (result.is_error && !isUnchecked)) throw new UserError(describeFailure(result));
    const output = task.output.safeParse(result.structured_output);
    if (!output.success) throw new AgentStopped(`The agent's report was not usable: ${z.prettifyError(output.error)}`, result.session_id, totalUsage(result));
    return { output: output.data, session: result.session_id, usage: totalUsage(result) };
  }

  private async query<T>(task: AgentTask<T>): Promise<ResultMessage> {
    const found = await findContextMode(task.cwd);
    if (!found) return this.start(task);
    if (!this.canUseContext(task)) return this.start(task, undefined, found.claudeId);
    const { server, release } = await serveContextMode("claude-code", found, task.cwd, this.sandbox, task.signal);
    try {
      const hook = task.tools.includes("commands") ? { hook: await shortenerHook("claude-code", found, task.checks ?? [], this.sandbox) } : {};
      return await this.start(task, { server, ...hook, hasHooks: !this.sandbox.enabled && found.claudeId !== undefined });
    } finally {
      release();
    }
  }

  /**
   * An agent that searches the web and runs no commands has to do without context-mode. It would have to read pages with a tool of the plugin that
   * also opens any file, and nothing checks what such an agent does.
   */
  private canUseContext = <T>({ tools }: AgentTask<T>): boolean => tools.includes("commands") || !(this.sandbox.enabled || tools.includes("web"));

  private async start<T>(task: AgentTask<T>, context?: Context, pluginOff?: string): Promise<ResultMessage> {
    let result: ResultMessage | undefined;
    let failure = "";
    let limit: RateLimit | undefined;
    const meter = new Meter();
    let session = task.session;
    let asked = 0;
    const sources = await this.sources(task.cwd);
    // The CLI's sandbox opens the git folder of the project to a worktree, for commits. Only agentx makes those, and branches are the user's.
    const closed = this.sandbox.enabled ? [...(await gitLink(task.cwd)), ...(await commonGitDir(task.cwd))] : [];
    const { onAsk } = task;
    const canAsk = onAsk !== undefined && this.isChecked(task);
    const { exitCode, output, isStalled } = await claude(this.args(task, { sources, closed, canAsk, context, pluginOff }), {
      cwd: task.cwd,
      env: {
        ...withoutForgeTokens(this.isChecked(task) ? withoutOthersKeys(process.env) : process.env),
        ...this.sandbox.env,
        // The CLI leaves an empty .claude folder wherever a command stays, and Cargo takes one for a package.
        CLAUDE_BASH_MAINTAIN_PROJECT_WORKING_DIR: "1",
        // agentx keeps notes itself, and an agent's own ones would end up among those of the user's sessions.
        CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
        ...(this.sandbox.enabled && task.tools.includes("commands") && (await isOwn(this.sandbox.claudeTemp)) && { CLAUDE_CODE_TMPDIR: this.sandbox.claudeTemp }),
      },
      signal: task.signal,
      // Marked as composed by a program, so that an "@file" in a test log is not opened.
      input: `${JSON.stringify({
        type: "user",
        message: { role: "user", content: task.prompt },
        client_composed: true,
      })}\n`,
      isConversation: canAsk,
      quiet: { limit: quietAgent, isWaiting: () => asked > 0 },
      onLine: (line, stdin) => {
        const message = readMessage(line);
        if (message?.type === "control_request" && onAsk) {
          asked += 1;
          void answer(message, onAsk, sources, task.cwd, stdin).finally(() => (asked -= 1));
        }
        if (message?.type === "result") {
          result = message;
          stdin.end();
        }
        if (message?.type === "stream_event") {
          session = message.session_id;
          task.onUsage(session, meter.read(message.event));
        }
        if (message?.type === "rate_limit_event") limit = message.rate_limit_info;
        if (message?.type === "user" && context) for (const text of resultsIn(message.message.content)) reportShortened(text, task);
        if (message?.type !== "assistant") return;
        failure = message.error ?? "";
        if (failure) return;
        for (const block of message.message.content) {
          // What the agent says between its steps arrives as one of these, depending on the model.
          if (block.type === "text") task.onActivity(shorten(String(block.text)));
          if (block.type === "thinking") task.onActivity(shorten(String(block.thinking)));
          if (block.type === "tool_use") task.onActivity(...describeTool(String(block.name), block.input, task.cwd));
        }
      },
    });
    // Its conversation is still there, so it can go on.
    if (!result && isStalled && session) throw new AgentStopped(stalled, session);
    if (!result) throw new UserError(`The Claude CLI ended with exit code ${exitCode}: ${output.trim().slice(-1000)}`);
    if (task.session && result.startup_failure_reason === "resume_target_not_found") {
      return this.start({ ...task, session: undefined }, context, pluginOff);
    }
    if (result.is_error && usedUp.includes(failure)) {
      const about = limitOf(task.model, failure, limit, describeFailure(result));
      throw new LimitReached(`${describeLimit(about)}.`, about, result.session_id);
    }
    return result;
  }

  /** Whether the CLI's safety check looks at what the agent does, instead of a sandbox. */
  private isChecked<T>(task: AgentTask<T>): boolean {
    return task.tools.includes("commands") && !this.sandbox.enabled;
  }

  private async sources(cwd: string): Promise<Source[]> {
    if (this.sandbox.enabled) return [];
    const isShared = await lstat(join(cwd, localSettings)).then(() => true, () => false);
    return isShared || (await tracksLocalSettings(cwd)) ? ["user"] : ["user", "local"];
  }

  private args<T>(task: AgentTask<T>, { sources, closed, canAsk, context, pluginOff }: { sources: Source[]; closed: string[]; canAsk: boolean; context?: Context | undefined; pluginOff?: string | undefined }): string[] {
    const { sandbox } = this;
    const isChecked = this.isChecked(task);
    const can = (tool: Tool) => task.tools.includes(tool);
    const tools = ["Read", "Glob", "Grep", ...task.tools.flatMap((tool) => cliTools[tool])];
    const ofContext = contextTools(task.tools);
    const settings = {
      permissions: {
        // With the check, this would refuse every command that the CLI cannot follow, such as one with two "cd".
        blockReadsOutsideWorkingDirectories: !isChecked,
        blockWritesOutsideWorkingDirectories: true,
        deny: [...(isChecked ? neverByRule : []), ...(task.unreadable ?? []).map((pattern) => `Read(${pattern})`), ...(isChecked ? sandbox.denyRead.map((path) => `Read(${isAbsolute(path) ? `/${path}` : path})`) : []), ...(context ? ofContext.unused.map(contextTool) : [])],
        // Whatever is allowed here skips the check.
        allow: [...(can("web") ? cliTools.web : []), ...(context ? [...ofContext.harmless, ...(isChecked ? [] : ofContext.powerful)].map(contextTool) : [])],
      },
      ...(can("commands") && sandbox.enabled ? { sandbox: sandboxSettings(sandbox, closed) } : {}),
      ...(context?.hook && { hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: context.hook }] }] } }),
      ...(pluginOff && { enabledPlugins: { [pluginOff]: false } }),
      ...(isChecked && { autoMode: { hard_deny: neverAllowed } }),
      // The user's settings can set variables too, and these ones come first.
      ...(isChecked && { env: { ...sandbox.env, ...noForgeTokens } }),
    };
    return [
      "--print",
      "--verbose",
      "--include-partial-messages",
      ...["--input-format", "stream-json"],
      ...["--output-format", "stream-json"],
      ...["--model", task.model],
      ...["--effort", task.effort],
      // Claude keeps its own instructions, which it works best with.
      ...["--append-system-prompt", [task.instructions, context && contextRules(task.tools, sandbox, context.hasHooks)].filter(Boolean).join("\n\n")],
      ...["--json-schema", JSON.stringify(z.toJSONSchema(task.output, { target: "draft-7" }))],
      ...["--max-turns", "200"],
      ...settingsFrom(sources),
      "--strict-mcp-config",
      ...(context ? ["--mcp-config", JSON.stringify({ mcpServers: { [contextServer]: context.server } })] : []),
      ...["--settings", JSON.stringify(settings)],
      ...["--tools", tools.join(",")],
      ...["--permission-mode", isChecked ? "auto" : can("edit") ? "acceptEdits" : "dontAsk"],
      // Without anybody to ask, whatever would need approval is refused.
      ...(canAsk ? ["--permission-prompts", "host", "--permission-prompt-tool", "stdio"] : ["--permission-prompts", "none"]),
      ...(task.readable ?? []).flatMap((folder) => ["--add-dir", folder]),
      ...(task.session ? ["--resume", task.session] : []),
    ];
  }
}

/** Passes a question of the CLI on to the user, and their answer back. */
async function answer({ request_id, request }: Question, onAsk: (ask: Ask) => Promise<AskAnswer>, sources: Source[], cwd: string, stdin: Writable) {
  const { tool_name, input, permission_suggestions } = request;
  // It suggests more, such as opening a whole folder. The user only says yes to what they see.
  const remembered = sources.includes("local") ? (permission_suggestions ?? []).filter(({ type, behavior, destination }) => type === "addRules" && behavior === "allow" && destination === "localSettings") : [];
  const command = input.command ?? input.code;
  const what = typeof command === "string" ? withoutShortener(command) : describeTool(tool_name, input, cwd)[0];
  // It only fails when the run is paused, and then nobody waits for an answer.
  const said = await onAsk({ what, why: whyAsked(request), canRemember: remembered.length > 0 }).catch(() => undefined);
  if (!said) return;
  const response = said.isAllowed
    ? { behavior: "allow", updatedInput: input, ...(said.remember && { updatedPermissions: remembered }) }
    : { behavior: "deny", message: said.text ? `The user did not allow this, and says: ${said.text}` : "The user did not allow this. Go on without it, or find another way." };
  if (stdin.writable) stdin.write(`${JSON.stringify({ type: "control_response", response: { subtype: "success", request_id, response } })}\n`);
}

/** The text of everything that the agent's tools returned in one message. */
const resultsIn = (content: string | { type: string; content?: unknown }[]): string[] =>
  typeof content === "string"
    ? []
    : content
        .filter(({ type }) => type === "tool_result")
        .map((block) => (Array.isArray(block.content) ? block.content.map((part: { text?: unknown }) => (typeof part.text === "string" ? part.text : "")).join("\n") : String(block.content ?? "")));

function whyAsked({ decision_reason, decision_reason_type }: Question["request"]): string {
  if (decision_reason_type === "rule") return "Your own Claude settings say that Claude has to ask you about this.";
  if (decision_reason_type === "classifier") return `Claude's safety check has refused several commands, so it leaves this one to you. ${/Latest blocked action: ([\s\S]+)$/.exec(decision_reason ?? "")?.[1] ?? decision_reason ?? ""}`.trim();
  return decision_reason || "Claude cannot decide this without you.";
}

/** What the CLI calls a failure that only time or money can solve. By then it has tried several times itself. */
const usedUp = ["rate_limit", "billing_error"];

/** The limits of a plan that count for all models together. */
const wholeLimits = ["five_hour", "seven_day"];

function limitOf(model: string, failure: string, limit: RateLimit | undefined, says: string): Limit {
  const isRejected = limit?.status === "rejected";
  const isWhole = failure === "billing_error" || (isRejected && wholeLimits.includes(limit.rateLimitType ?? ""));
  return {
    runWith: "claude",
    ...(!isWhole && { model }),
    ...(isRejected && limit.resetsAt && { until: new Date(limit.resetsAt * 1000).toISOString() }),
    says,
  };
}

/** Makes a folder in the one for everybody's temporary files. Returns false if somebody else was there first. */
async function isOwn(folder: string): Promise<boolean> {
  const parent = dirname(folder);
  await mkdir(parent, { mode: 0o700 }).catch(() => undefined);
  const about = await lstat(parent).catch(() => undefined);
  if (!about?.isDirectory() || about.uid !== process.getuid?.() || (about.mode & 0o077) !== 0) return false;
  await mkdir(folder, { recursive: true, mode: 0o700 });
  return true;
}

const withoutOthersKeys = (env: NodeJS.ProcessEnv): NodeJS.ProcessEnv => Object.fromEntries(Object.entries(env).filter(([name]) => !isSecretVariable(name) || ownVariables.test(name)));

/** Whether the repository brings the settings that are meant to be only the user's. Not every disk tells small letters from capital ones. */
async function tracksLocalSettings(cwd: string): Promise<boolean> {
  const common = (await commonGitDir(cwd))[0];
  if (!common) return false;
  const main = (await git(cwd, ["worktree", "list", "--porcelain"])).split("\n")[0]!.slice("worktree ".length);
  const tracked = await git(main, ["ls-files", "-z", "--", ":(top,icase).claude"]).catch(() => "");
  return tracked.split("\0").some((path) => [localSettings, ".claude"].includes(path.toLowerCase()));
}

const sandboxSettings = (policy: SandboxPolicy, closed: string[]) => ({
  enabled: true,
  failIfUnavailable: true,
  autoAllowBashIfSandboxed: true,
  allowUnsandboxedCommands: false,
  network: {
    allowedDomains: policy.allowedDomains,
    strictAllowlist: true,
    allowLocalBinding: true,
    // The CLI makes this folder for the commands.
    ...(process.platform === "darwin" && macAccess(join(policy.claudeTemp, `claude-${process.getuid?.()}`))),
  },
  filesystem: { allowWrite: policy.allowWrite, allowRead: policy.allowRead, denyRead: policy.denyRead, denyWrite: closed },
  credentials: {
    // The CLI may need these to reach Claude, but the commands it runs do not.
    envVars: Object.keys(process.env)
      .filter(isSecretVariable)
      .map((name) => ({ name, mode: "deny" })),
  },
});

/** Newer CLI versions add kinds of messages, so anything unknown is skipped. */
function readMessage(line: string) {
  try {
    return messageSchema.safeParse(JSON.parse(line)).data;
  } catch {
    return undefined;
  }
}

/** Adds up what an agent uses while it works, from the start and end of each of the model's messages. */
class Meter {
  private readonly before: Usage = { ...noUsage };
  private model = "";
  private tokens: ModelTokens = { ...noUsage, hourCacheWriteTokens: 0 };

  read(event: StreamMessage["event"]): Usage {
    if (event.type === "message_start") {
      Object.assign(this.before, this.total());
      const { model, usage } = event.message;
      this.model = model;
      this.tokens = {
        inputTokens: usage.input_tokens,
        outputTokens: 0,
        cacheReadTokens: usage.cache_read_input_tokens ?? 0,
        cacheWriteTokens: usage.cache_creation_input_tokens ?? 0,
        hourCacheWriteTokens: usage.cache_creation?.ephemeral_1h_input_tokens ?? 0,
      };
    } else {
      this.tokens.outputTokens = event.usage.output_tokens;
    }
    return this.total();
  }

  private total(): Usage {
    const { hourCacheWriteTokens, ...tokens } = this.tokens;
    return addUsage(this.before, { ...tokens, costUsd: priceOf(this.model, this.tokens) });
  }
}

function totalUsage(result: ResultMessage): Usage {
  const total: Usage = { ...noUsage };
  for (const model of Object.values(result.modelUsage)) {
    total.inputTokens += model.inputTokens;
    total.outputTokens += model.outputTokens;
    total.cacheReadTokens += model.cacheReadInputTokens;
    total.cacheWriteTokens += model.cacheCreationInputTokens;
    total.costUsd += model.costUSD;
  }
  return total;
}

function describeFailure(result: ResultMessage): string {
  if (result.subtype === "error_max_turns") return "The agent did not finish within its turn limit.";
  return `The agent failed: ${result.errors?.join("; ") || result.result || result.subtype}`;
}

/** One line about a tool call, such as "Editing src/cli.ts", and what it did. */
export function describeTool(name: string, input: unknown, cwd: string): [line: string, action?: Action] {
  const fields = (input ?? {}) as Record<string, unknown>;
  const text = (key: string) => (typeof fields[key] === "string" ? (fields[key] as string) : "");
  const file = () => {
    const path = text("file_path");
    const local = isAbsolute(path) ? relative(cwd, path) : path;
    return local.startsWith("..") ? basename(path) : local;
  };
  const did = (verb: string, kind: Action["kind"], target: string): [string, Action] => [`${verb} ${target}`, { kind, target }];
  switch (name) {
    case "Read":
      return did("Reading", "read", file());
    case "Edit":
      return did("Editing", "change", file());
    case "Write":
      return did("Writing", "change", file());
    case "Glob":
    case "Grep":
      return did("Searching for", "search", text("pattern"));
    case "WebSearch":
      return did("Searching the web for", "search", text("query"));
    case "WebFetch":
      return did("Reading", "read", text("url"));
    case "Bash":
      return did("Running", "run", firstLine(text("command")));
    case contextTool("ctx_execute"):
      return did("Running", "run", firstLine(text("code")));
    case contextTool("ctx_search"):
      return ["Searching earlier output"];
    case "StructuredOutput":
      return ["Writing the report"];
    default:
      return [`Using ${name}`];
  }
}
