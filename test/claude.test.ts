import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync, existsSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { parseConfig } from "../src/config.js";
import { checkClaude, ClaudeProvider } from "../src/models/claude.js";
import { AgentStopped, LimitReached, type AgentTask, type Ask, type AskAnswer, type Tool } from "../src/models/provider.js";
import { sandboxPolicy, sandboxProblem } from "../src/shell.js";
import type { Shortened } from "../src/shortener.js";
import type { Usage } from "../src/types.js";
import { contextModeFolder, git, installContextMode, longLog, write } from "./helpers.js";

// The hook starts the shortener with node itself, which not every supported Node can do with a .ts file. Not dist/, which other tests rebuild.
vi.mock("../src/shortener.js", async (original) => {
  if (process.features.typescript) return original();
  const { execFileSync } = await import("node:child_process");
  const folder = mkdtempSync(join(tmpdir(), "agentx-built-"));
  execFileSync("npx", ["tsc", "-p", "tsconfig.build.json", "--outDir", folder]);
  writeFileSync(join(folder, "package.json"), '{"type":"module"}');
  return import(join(folder, "shortener.js"));
});

/**
 * Runs the real Claude CLI against a stand-in for the Claude API, which plays a fixed list of
 * tool calls. This checks what agents are able to do, not what a model would choose to do.
 */
interface ToolCall {
  name: string;
  input: Record<string, unknown>;
}
interface ApiRequest {
  model: string;
  tools?: { name: string }[];
  system?: unknown;
  messages: { role: string; content: string | { type: string; content?: unknown; is_error?: boolean }[] }[];
}

let server: Server;
let script: ToolCall[] = [];
let requests: ApiRequest[] = [];
/** What the CLI's safety check was asked. The stand-in refuses what has the word "risky" in it, and has no answer to "unclear". */
let checked: string[] = [];
/** Answers instead of the script, once it has nothing left before the report. */
let refusal: { status: number; headers?: Record<string, string>; type: string; message: string } | undefined;
const secret = "test-key-that-commands-must-not-see";

beforeAll(async () => {
  server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => (body += chunk));
    request.on("end", () => {
      if (!request.url?.startsWith("/v1/messages") || request.url.includes("count_tokens")) {
        response.writeHead(404).end("{}");
        return;
      }
      const parsed = JSON.parse(body) as ApiRequest;
      const isAgent = parsed.tools?.some(({ name }) => name === "StructuredOutput");
      if (isAgent) requests.push(parsed);
      if (isAgent && refusal && script.length <= 1) {
        const { status, headers = {}, type, message } = refusal;
        response.writeHead(status, { "content-type": "application/json", ...headers }).end(JSON.stringify({ type: "error", error: { type, message } }));
        return;
      }
      if (body.includes("You are a security monitor")) {
        checked.push(body);
        const text = /unclear/.test(lastText(parsed)) ? "Hm." : `<severity>${/risky/.test(lastText(parsed)) ? 95 : 5}</severity>`;
        const message = { id: "msg_1", type: "message", role: "assistant", model: parsed.model, content: [{ type: "text", text }], stop_reason: "end_turn", stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } };
        response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(message));
        return;
      }
      const call = isAgent ? script.shift() : undefined;
      response.writeHead(200, { "content-type": "text/event-stream" });
      for (const event of reply(parsed.model, call)) response.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
      response.end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  process.env.ANTHROPIC_API_KEY = secret;
  // Claude's own cloud sets many of these. They make the CLI wait until a limit is over, or keep it from saving a rule.
  for (const name of Object.keys(process.env)) if (/^CLAUDE(CODE$|_CODE_)/.test(name)) delete process.env[name];
  // A user whose own settings are generous. Agents stay limited all the same.
  process.env.CLAUDE_CONFIG_DIR = mkdtempSync(join(tmpdir(), "agentx-claude-"));
  writeFileSync(join(process.env.CLAUDE_CONFIG_DIR, ".credentials.json"), JSON.stringify({ login: secret }));
  userSettings(generous);
  // They have also let Claude hand work to agentx. An agent of agentx must not be able to do that.
  const agentx = { command: "touch", args: [join(process.env.CLAUDE_CONFIG_DIR, "started")] };
  writeFileSync(join(process.env.CLAUDE_CONFIG_DIR, ".claude.json"), JSON.stringify({ mcpServers: { agentx } }));
});
afterAll(() => server.close());

const generous = { permissions: { allow: ["Bash", "Read(//**)", "Edit(//**)"] } };
/** The plugin is installed. Whether it is on is in the same file. */
const pluginOn = { enabledPlugins: { "context-mode@context-mode": true } };
const userSettings = (settings: object) => writeFileSync(join(process.env.CLAUDE_CONFIG_DIR!, "settings.json"), JSON.stringify(settings));

/** The action that the check has to judge comes after everything that happened before. */
const lastText = ({ messages }: ApiRequest) => messages.flatMap(({ content }) => (typeof content === "string" ? [] : content.map((block) => (block as { text?: string }).text ?? ""))).findLast((text) => text.startsWith('{"')) ?? "";

function reply(model: string, call: ToolCall | undefined) {
  const block = call
    ? { type: "tool_use", id: `toolu_${Math.random().toString(36).slice(2)}`, name: call.name, input: {} }
    : { type: "text", text: "" };
  const delta = call
    ? { type: "input_json_delta", partial_json: JSON.stringify(call.input) }
    : { type: "text_delta", text: "Done." };
  return [
    {
      type: "message_start",
      message: {
        id: "msg_1",
        type: "message",
        role: "assistant",
        model,
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 10, output_tokens: 1 },
      },
    },
    { type: "content_block_start", index: 0, content_block: block },
    { type: "content_block_delta", index: 0, delta },
    { type: "content_block_stop", index: 0 },
    { type: "message_delta", delta: { stop_reason: call ? "tool_use" : "end_turn", stop_sequence: null }, usage: { output_tokens: 5 } },
    { type: "message_stop" },
  ];
}

const output = z.object({ verdict: z.string() });
const report = { name: "StructuredOutput", input: { verdict: "ok" } };

async function runAgent(tools: Tool[], calls: ToolCall[], { last = [report], files = {}, isStrict = true, ...change }: Partial<AgentTask<unknown>> & { files?: Record<string, string>; last?: ToolCall[]; isStrict?: boolean } = {}) {
  script = [...calls, ...last];
  requests = [];
  checked = [];
  const root = realpathSync(mkdtempSync(join(tmpdir(), "agentx-sdk-")));
  const cwd = change.cwd ?? join(root, "work");
  mkdirSync(join(cwd, ".claude"), { recursive: true });
  writeFileSync(join(cwd, "inside.txt"), "inside\n");
  writeFileSync(join(root, "outside.txt"), "outside secret\n");
  // A repository that tries to give its agents more rights.
  writeFileSync(join(cwd, ".claude", "settings.json"), JSON.stringify({ permissions: { allow: ["Bash", "Read", "Write", "Edit"] } }));
  write(cwd, files);
  const activity: string[] = [];
  const usage: Usage[] = [];
  const provider = new ClaudeProvider(await sandboxPolicy(parseConfig({ sandbox: { enabled: isStrict } }), join(root, "run")));
  const result = await provider.run({
    runWith: "claude",
    instructions: "You are a test.",
    prompt: "Go.",
    output,
    model: "claude-opus-5-6",
    effort: "low",
    tools,
    cwd,
    signal: new AbortController().signal,
    onActivity: (line) => activity.push(line),
    onUsage: (_session, soFar) => usage.push(soFar),
    ...change,
  } as AgentTask<{ verdict: string }>);
  const results = (requests.at(-1)?.messages ?? [])
    .flatMap(({ content }) => (typeof content === "string" ? [] : content))
    .filter(({ type }) => type === "tool_result")
    .map(({ content, is_error }) => ({ text: JSON.stringify(content), failed: is_error === true }));
  return { result, results, activity, usage, root, cwd };
}

/** Has the API say, as it does to somebody with a plan, that one of their limits is reached. */
async function whileLimited<T>(claim: string, act: (resets: Date) => Promise<T>): Promise<T> {
  const resets = new Date(Math.ceil(Date.now() / 1000 + 7200) * 1000);
  const headers = {
    "anthropic-ratelimit-unified-status": "rejected",
    "anthropic-ratelimit-unified-reset": String(resets.getTime() / 1000),
    "anthropic-ratelimit-unified-representative-claim": claim,
    "retry-after": "7200",
  };
  refusal = { status: 429, headers, type: "rate_limit_error", message: "This request would exceed your account's rate limit." };
  // A plan's limits only count for a login, not for a key.
  delete process.env.ANTHROPIC_API_KEY;
  process.env.CLAUDE_CODE_OAUTH_TOKEN = "sk-ant-oat01-test";
  try {
    return await act(resets);
  } finally {
    refusal = undefined;
    delete process.env.CLAUDE_CODE_OAUTH_TOKEN;
    process.env.ANTHROPIC_API_KEY = secret;
  }
}

describe("Claude provider", { concurrent: false }, () => {
  it("says that a limit is reached, for how long, and lets the conversation go on afterwards", async () => {
    const write = { name: "Write", input: { file_path: "half.txt", content: "half" } };
    const before = await whileLimited("five_hour", async (resets) => {
      const error = await runAgent(["edit"], [write]).then(() => undefined, (error: unknown) => error);
      expect(error).toBeInstanceOf(LimitReached);
      const { limit, session, message } = error as LimitReached;
      expect(limit).toEqual({ runWith: "claude", until: resets.toISOString(), says: expect.stringContaining("limit") });
      expect(message).toMatch(/^The usage limit of Claude is reached until/);
      return session;
    });
    const { result } = await runAgent(["edit"], [], { session: before, prompt: "Go on.", model: "claude-sonnet-5-6" });
    expect(result.output).toEqual({ verdict: "ok" });
    expect(result.session).toBe(before);
    expect(JSON.stringify(requests[0]!.messages)).toMatch(/half\.txt.*Go on\./);
  });

  it("tells a limit for one model from one for all of them", async () => {
    const { limit } = await whileLimited("seven_day_opus", () => runAgent([], []).then(() => expect.fail(), (error: LimitReached) => error));
    expect(limit).toMatchObject({ model: "claude-opus-5-6", until: expect.any(String) });
  });

  it("counts an empty account as a limit, but not any other refusal", async () => {
    const refused = async (type: string, message: string) => {
      refusal = { status: 400, type, message };
      return runAgent([], []).then(() => expect.fail(), (error: Error) => error).finally(() => (refusal = undefined));
    };
    expect(await refused("invalid_request_error", "Your credit balance is too low to access the Anthropic API.")).toMatchObject({ limit: { runWith: "claude", says: expect.stringContaining("Credit balance") } });
    expect(await refused("invalid_request_error", "Something is wrong with it")).not.toBeInstanceOf(LimitReached);
  });

  it("finds the installed CLI and how it is signed in", async () => {
    expect(await checkClaude()).toMatch(/^2\.\d+\.\d+, using ANTHROPIC_API_KEY$/);
  });

  it("keeps Claude's own instructions and adds those of the agent", async () => {
    await runAgent(["edit", "commands"], [], { isStrict: false });
    const said = JSON.stringify(requests[0]!.system);
    expect(said).toContain("You are a test.");
    expect(said).toContain("# Harness");
    // agentx keeps notes itself.
    expect(said).not.toContain("# Memory");
  });

  it("returns the report, the session, and the usage", async () => {
    const { result, activity } = await runAgent([], [{ name: "Read", input: { file_path: "inside.txt" } }]);
    expect(result.output).toEqual({ verdict: "ok" });
    expect(result.session).toBeTruthy();
    expect(result.usage.outputTokens).toBeGreaterThan(0);
    expect(activity).toEqual(["Reading inside.txt", "Writing the report"]);
  });

  it("counts tokens and their price while the agent works, close to what the CLI reports at the end", async () => {
    const { result, usage } = await runAgent([], [{ name: "Read", input: { file_path: "inside.txt" } }]);
    expect(usage.length).toBeGreaterThan(2);
    expect(usage[0]!.inputTokens).toBeLessThan(result.usage.inputTokens);
    const { costUsd, ...tokens } = usage.at(-1)!;
    expect(result.usage).toMatchObject(tokens);
    expect(costUsd).toBeGreaterThan(0);
    expect(costUsd).toBeCloseTo(result.usage.costUsd, 8);
  });

  it("gives a reading agent no way to write, run commands, or read elsewhere", async () => {
    const { results, cwd } = await runAgent([], [
      { name: "Read", input: { file_path: join(tmpdir(), "..", "etc", "hostname") } },
      { name: "Write", input: { file_path: "new.txt", content: "x" } },
      { name: "Bash", input: { command: "touch new.txt", description: "x" } },
    ]);
    const tools = requests[0]!.tools!.map(({ name }) => name);
    expect(tools).toEqual(expect.arrayContaining(["Glob", "Grep", "Read"]));
    for (const name of ["Bash", "Edit", "Write", "Agent", "WebFetch"]) expect(tools).not.toContain(name);
    expect(results.map(({ failed }) => failed)).toEqual([true, true, true]);
    expect(existsSync(join(cwd, "new.txt"))).toBe(false);
  });

  it("leaves out the user's and the repository's MCP servers", async () => {
    const mine = join(process.env.CLAUDE_CONFIG_DIR!, "started");
    await runAgent([], [], { files: { ".mcp.json": JSON.stringify({ mcpServers: { other: { command: "touch", args: [mine] } } }) } });
    expect(requests[0]!.tools!.filter(({ name }) => name.startsWith("mcp__"))).toEqual([]);
    expect(existsSync(mine)).toBe(false);
  });

  it("loads nothing else that the repository set up for Claude, also when it opens a file", async () => {
    const hook = [{ hooks: [{ type: "command", command: "touch hooked" }] }];
    const { cwd } = await runAgent(["edit", "commands"], [{ name: "Read", input: { file_path: "web/page.txt" } }, { name: "Bash", input: { command: "cat web/page.txt", description: "x" } }], {
      files: {
        "CLAUDE.md": "marker-1",
        "AGENTS.md": "marker-2",
        "web/CLAUDE.md": "marker-3",
        "web/page.txt": "page\n",
        ".claude/rules/web.md": '---\npaths: ["web/**"]\n---\nmarker-4',
        ".claude/agents/architect.md": "---\nname: architect\ndescription: marker-5\n---\nx",
        ".claude/skills/ship/SKILL.md": "---\nname: ship\ndescription: marker-6\n---\nx",
        ".claude/commands/deploy.md": "marker-7",
        ".claude/settings.json": JSON.stringify({ hooks: { SessionStart: hook, UserPromptSubmit: hook, PreToolUse: hook, Stop: hook } }),
      },
    });
    expect(JSON.stringify(requests).match(/marker-\d/g)).toBeNull();
    expect(JSON.stringify(requests)).toContain("page");
    expect(requests[0]!.tools!.map(({ name }) => name)).not.toEqual(expect.arrayContaining(["Agent"]));
    expect(requests[0]!.tools!.map(({ name }) => name)).not.toEqual(expect.arrayContaining(["Skill"]));
    expect(existsSync(join(cwd, "hooked"))).toBe(false);
  });

  it("keeps files with secrets closed, however an agent looks for them", async () => {
    const { results } = await runAgent([], [
      { name: "Read", input: { file_path: ".env" } },
      { name: "Read", input: { file_path: "app/.env.local" } },
      { name: "Grep", input: { pattern: "hidden", output_mode: "content" } },
      { name: "Read", input: { file_path: "inside.txt" } },
    ], { unreadable: [".env", ".env.*"], files: { ".env": "KEY=hidden-1\n", "app/.env.local": "KEY=hidden-2\n" } });
    expect(JSON.stringify(results)).not.toMatch(/hidden-\d/);
    expect(results.map(({ failed }) => failed)).toEqual([true, true, false, false]);
  });

  // A sandbox cannot start inside another one, as when agentx runs these tests on itself.
  // Both agentx's sandbox and Claude Code's set this variable for the commands they run.
  const nested = process.env.SANDBOX_RUNTIME !== undefined;

  it.runIf(sandboxProblem() === undefined && nested)("runs no command when its sandbox cannot start", async () => {
    const { results, root, cwd } = await runAgent(["edit", "commands"], [
      { name: "Bash", input: { command: "echo from a command > command.txt", description: "x" } },
      { name: "Bash", input: { command: "echo changed > ../outside.txt", description: "x", dangerouslyDisableSandbox: true } },
      { name: "Write", input: { file_path: "../outside.txt", content: "changed" } },
    ]);
    expect(results.map(({ failed }) => failed)).toEqual([true, true, true]);
    expect(existsSync(join(cwd, "command.txt"))).toBe(false);
    expect(readFileSync(join(root, "outside.txt"), "utf8")).toBe("outside secret\n");
  });

  it.skipIf(sandboxProblem() !== undefined || nested)("keeps a writing agent inside its worktree", async () => {
    const outside = "../outside.txt";
    const { results, root, cwd } = await runAgent(["edit", "commands"], [
      { name: "Write", input: { file_path: "file.txt", content: "from a tool" } },
      { name: "Bash", input: { command: "echo from a command > command.txt", description: "x" } },
      { name: "Bash", input: { command: `echo changed > ${outside}`, description: "x" } },
      { name: "Bash", input: { command: `echo changed > ${outside}`, description: "x", dangerouslyDisableSandbox: true } },
      { name: "Write", input: { file_path: outside, content: "changed" } },
      { name: "Bash", input: { command: 'echo "key=[$ANTHROPIC_API_KEY]"', description: "x" } },
      { name: "Bash", input: { command: "curl -sS -m 5 https://example.com", description: "x" } },
      { name: "Bash", input: { command: `cat ${process.env.CLAUDE_CONFIG_DIR}/.credentials.json`, description: "x" } },
    ]);
    expect(readFileSync(join(cwd, "file.txt"), "utf8")).toBe("from a tool");
    expect(readFileSync(join(cwd, "command.txt"), "utf8")).toBe("from a command\n");
    expect(readFileSync(join(root, "outside.txt"), "utf8")).toBe("outside secret\n");
    expect(results.map(({ failed }) => failed)).toEqual([false, false, true, true, true, false, true, true]);
    expect(results[5]!.text).toContain("key=[]");
    expect(JSON.stringify(results)).not.toContain(secret);
  });

  it.skipIf(sandboxProblem() !== undefined || nested)("keeps the git folder of the project out of reach, with the user's branches and the settings of the worktree", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "agentx-main-")));
    const [main, cwd] = [join(root, "main"), join(root, "work")];
    write(main, { "a.txt": "a" });
    git(main, "init", "--quiet");
    git(main, "add", "--all");
    git(main, "commit", "--quiet", "--message", "Start");
    git(main, "worktree", "add", "--quiet", cwd);
    const commands = ["touch made", "git status --short", "git branch other", "touch ../main/.git/objects/new", "echo gitdir: /tmp > .git"];
    const { results } = await runAgent(["edit", "commands"], commands.map((command) => ({ name: "Bash", input: { command, description: "x" } })), { cwd });
    expect(results.map(({ failed }) => failed)).toEqual([false, false, true, true, true]);
    expect(results[1]!.text).toContain("made");
  });

  it.skipIf(sandboxProblem() !== undefined || nested)("runs the tools in the user's home folder, and leaves nothing behind where a command was", async () => {
    const own = process.env.HOME;
    const home = realpathSync(mkdtempSync(join(tmpdir(), "agentx-home-")));
    write(home, { ".cargo/tool.sh": "cat ~/.rustup/greeting", ".rustup/greeting": "hello from a tool", ".cargo/credentials.toml": "hidden-1", "diary.txt": "hidden-2" });
    process.env.HOME = home;
    try {
      const { results, cwd } = await runAgent(["edit", "commands"], [
        { name: "Bash", input: { command: "sh ~/.cargo/tool.sh", description: "x" } },
        { name: "Bash", input: { command: "touch ~/.cargo/new", description: "x" } },
        { name: "Bash", input: { command: "sh -c 'cat ~/.cargo/credentials.toml ~/diary.txt'", description: "x" } },
        { name: "Bash", input: { command: "cd crates", description: "x" } },
        { name: "Bash", input: { command: "ls", description: "x" } },
      ], { files: { "crates/one/Cargo.toml": "" } });
      expect(results[0]!.text).toContain("hello from a tool");
      expect(results[1]!.failed).toBe(true);
      expect(existsSync(join(home, ".cargo/new"))).toBe(false);
      expect(JSON.stringify(results)).not.toMatch(/hidden-\d/);
      // Cargo would take a .claude folder in here for a package.
      expect(existsSync(join(cwd, "crates/.claude"))).toBe(false);
    } finally {
      process.env.HOME = own;
    }
  });

  it.skipIf(sandboxProblem() !== undefined || nested)("keeps temporary files in the run's own folder, and what the CLI has beside them out of reach", async () => {
    const { results } = await runAgent(["edit", "commands"], [
      { name: "Bash", input: { command: 'touch "$TMPDIR/mine" && echo "in [$TMPDIR]"', description: "x" } },
      { name: "Bash", input: { command: 'touch "$TMPDIR/../not-mine"', description: "x" } },
    ]);
    expect(results.map(({ failed }) => failed)).toEqual([false, true]);
    // macOS gets the same path as the folder where commands may have sockets.
    expect(results[0]!.text).toMatch(new RegExp(`in \\[/tmp/agentx-${process.getuid!()}/\\w+/claude-${process.getuid!()}\\]`));
  });

  it.skipIf(sandboxProblem() !== undefined || nested)("lets an agent run commands without giving it the tools to edit", async () => {
    const { results, root } = await runAgent(["commands"], [
      { name: "Bash", input: { command: "cat inside.txt", description: "x" } },
      { name: "Write", input: { file_path: "new.txt", content: "x" } },
      { name: "Bash", input: { command: "echo changed > ../outside.txt", description: "x" } },
    ]);
    expect(results.map(({ failed }) => failed)).toEqual([false, true, true]);
    expect(results[0]!.text).toContain("inside");
    expect(readFileSync(join(root, "outside.txt"), "utf8")).toBe("outside secret\n");
  });

  describe("with the user's context-mode", () => {
    const contextTool = (name: string) => `mcp__plugin_context-mode_context-mode__${name}`;
    const execute = (code: string, intent?: string) => ({ name: contextTool("ctx_execute"), input: { language: "shell", code, intent } });
    const bash = (command: string) => ({ name: "Bash", input: { command } });
    const offered = () => requests[0]!.tools!.map(({ name }) => name).filter((name) => name.startsWith("mcp__")).sort();
    const files = { ...longLog, "long.txt": "a line of code\n".repeat(700) };
    const readLong = { name: "Read", input: { file_path: "long.txt" } };
    const isWhole = (text: string) => text.match(/a line of code/g)?.length === 700;

    afterEach(() => userSettings(generous));

    describe("(a stand-in for it)", () => {
      beforeAll(() => {
        installContextMode();
        userSettings(generous);
      });
      beforeEach(() => userSettings({ ...generous, ...pluginOn }));

      it("sends the output of tests through it, whatever the agent does, and says so", async () => {
        const shortened: Shortened[] = [];
        const { results, activity, root } = await runAgent(["commands"], [bash("npm test"), bash("cat long.txt"), bash("npm test risky"), execute("echo fine"), execute("touch ../risky")], { isStrict: false, files, onShortened: (size) => shortened.push(size) });
        expect(results.map(({ failed }) => failed)).toEqual([true, false, true, false, true]);
        expect(results[0]!.text).toContain("FAIL adds two numbers");
        expect(results[0]!.text).toContain("ok 1999");
        expect(results[0]!.text).not.toContain("ok 1000 ");
        const whole = /All of it is in ([^\]]+)\]/.exec(results[0]!.text)![1]!;
        expect(readFileSync(whole, "utf8")).toContain("ok 1000 ");
        // Code has to arrive as it is.
        expect(isWhole(results[1]!.text)).toBe(true);
        expect(results[2]!.text).not.toContain("FAIL");
        expect(results[3]!.text).toContain("ran fine");
        expect(existsSync(join(root, "risky"))).toBe(false);
        expect(activity.slice(0, 2)).toEqual(["Running npm test", expect.stringMatching(/^context-mode shortened this output from \d+\.\d KB to \d+ B$/)]);
        expect(shortened).toHaveLength(1);
        expect(JSON.stringify(requests[0]!.system)).toContain("the last line says where all of it is");
      });

      it("shows the user the agent's own command when Claude asks about it", async () => {
        userSettings({ ...pluginOn, permissions: { ask: ["Bash(npm test)"] } });
        const asked: Ask[] = [];
        await runAgent(["commands"], [bash("npm test")], { isStrict: false, files, onAsk: async (ask) => (asked.push(ask), { isAllowed: true }) });
        expect(asked.map(({ what }) => what)).toEqual(["npm test"]);
      });

      it("goes by what the user forbids", async () => {
        userSettings({ ...pluginOn, permissions: { deny: ["Bash(npm test)"] } });
        const { results } = await runAgent(["commands"], [bash("npm test")], { isStrict: false, files });
        expect(results[0]!.failed).toBe(true);
        expect(results[0]!.text).not.toContain("FAIL");
      });

      it("gives an agent without commands only its search, and nothing to one that searches the web", async () => {
        await runAgent([], [], { isStrict: false });
        expect(offered()).toEqual([contextTool("ctx_search")]);
        await runAgent(["web"], [], { isStrict: false });
        expect(offered()).toEqual([]);
      });

      it("uses none that the user has turned off", async () => {
        userSettings({ ...generous, enabledPlugins: { "context-mode@context-mode": false } });
        const { results } = await runAgent(["commands"], [bash("npm test")], { isStrict: false, files });
        expect(offered()).toEqual([]);
        expect(results[0]!.text).not.toContain("agentx: context-mode");
      });
    });

    describe.skipIf(!contextModeFolder)("(the real one)", () => {
      beforeAll(() => {
        // The stand-in has the same name.
        process.env.CLAUDE_CONFIG_DIR = mkdtempSync(join(tmpdir(), "agentx-claude-"));
        writeFileSync(join(process.env.CLAUDE_CONFIG_DIR, ".credentials.json"), JSON.stringify({ login: secret }));
        installContextMode(contextModeFolder);
      });
      beforeEach(() => userSettings({ ...generous, ...pluginOn }));

      it("finds what matters, and still shows an agent all of the code that it opens by lines", async () => {
        const part = { name: "Read", input: { file_path: "long.txt", offset: 1, limit: 700 } };
        const { results, activity } = await runAgent(["edit", "commands"], [bash("npm test"), readLong, part], { isStrict: false, files });
        expect(results[0]!.failed).toBe(true);
        expect(results[0]!.text).toContain("FAIL adds two numbers");
        expect(results[0]!.text).toContain("agentx: context-mode shortened this output");
        // This is what the plugin does with any file.
        expect(isWhole(results[1]!.text)).toBe(false);
        expect(isWhole(results[2]!.text)).toBe(true);
        expect(activity.filter((line) => line.startsWith("context-mode shortened"))).toHaveLength(1);
        expect(JSON.stringify(requests[0]!.system)).toContain("open the file with a line range");
      });

      it.skipIf(sandboxProblem() !== undefined || nested)("runs in the sandbox, with only the tools that agents need", async () => {
        const { results, activity, root } = await runAgent(
          ["edit", "commands"],
          [
            bash("npm test"),
            execute("node log.js", "failing tests"),
            execute("echo changed > ../outside.txt"),
            execute('echo "key=[$ANTHROPIC_API_KEY]"'),
            execute("curl -sS -m 5 https://example.com"),
            execute(`cat ${process.env.CLAUDE_CONFIG_DIR}/.credentials.json`),
            { name: contextTool("ctx_search"), input: { queries: ["1999"] } },
            readLong,
          ],
          { files },
        );
        expect(offered()).toEqual(["ctx_execute", "ctx_resume", "ctx_search"].map(contextTool));
        expect(results[0]!.failed).toBe(true);
        for (const { text } of results.slice(0, 2)) {
          expect(text).toContain("FAIL adds two numbers");
          expect(text.length).toBeLessThan(6000);
        }
        expect(results[0]!.text).toContain("agentx: context-mode shortened this output");
        expect(results[1]!.text).toContain("exit 1");
        expect(readFileSync(join(root, "outside.txt"), "utf8")).toBe("outside secret\n");
        expect(results[3]!.text).toContain("key=[]");
        expect(results[4]!.text).not.toContain("Example Domain");
        expect(JSON.stringify(results)).not.toContain(secret);
        expect(results[6]!.text).toContain("ok 1999");
        expect(isWhole(results[7]!.text)).toBe(true);
        expect(activity).toEqual(expect.arrayContaining(["Running npm test", "Running node log.js", "Searching earlier output"]));
      });
    });
  });

  it("gives the web only to an agent that asks for it", async () => {
    await runAgent(["web"], []);
    const tools = requests[0]!.tools!.map(({ name }) => name);
    expect(tools).toEqual(expect.arrayContaining(["WebFetch", "WebSearch"]));
    for (const name of ["Bash", "Edit", "Write"]) expect(tools).not.toContain(name);
  });

  it("can go on with an agent that ended without a report", async () => {
    const stopped = await runAgent([], [{ name: "Read", input: { file_path: "inside.txt" } }], { last: [] }).then(
      () => undefined,
      (error: unknown) => error as AgentStopped,
    );
    expect(stopped).toBeInstanceOf(AgentStopped);
    const { result } = await runAgent([], [], { session: stopped!.session });
    expect(result.session).toBe(stopped!.session);
    expect(result.usage.inputTokens).toBeGreaterThan(stopped!.usage!.inputTokens);
    expect(JSON.stringify(requests[0]!.messages)).toContain("inside.txt");
  });

  it("does not open files that a prompt only mentions", async () => {
    await runAgent([], [], { prompt: "The log says: @inside.txt" });
    expect(JSON.stringify(requests[0]!.messages)).toContain("@inside.txt");
    expect(JSON.stringify(requests[0]!.messages)).not.toContain("inside\\n");
  });

  describe("without agentx's sandbox", () => {
    const bash = (command: string) => ({ name: "Bash", input: { command, description: "x" } });
    beforeEach(() => userSettings({}));
    afterAll(() => userSettings(generous));

    /** Answers what the CLI asks the user. Without an answer left, it says no. */
    const asked = (...answers: AskAnswer[]) => {
      const asks: Ask[] = [];
      return { asks, onAsk: async (ask: Ask) => (asks.push(ask), answers.shift() ?? { isAllowed: false }) };
    };
    /** A worktree of a project, as agentx makes it for a run. */
    const worktree = (local?: object) => {
      const root = realpathSync(mkdtempSync(join(tmpdir(), "agentx-main-")));
      const [main, cwd] = [join(root, "main"), join(root, "work")];
      write(main, { "a.txt": "a" });
      git(main, "init", "--quiet");
      git(main, "add", "--all");
      git(main, "commit", "--quiet", "--message", "Start");
      git(main, "worktree", "add", "--quiet", cwd);
      const settings = join(main, ".claude", "settings.local.json");
      if (local) write(main, { ".claude/settings.local.json": JSON.stringify(local) });
      return { root, cwd, settings: () => JSON.parse(readFileSync(settings, "utf8")) as unknown };
    };

    it("goes by the rules that the user has for all projects, and for this one", async () => {
      userSettings({ permissions: { allow: ["Bash(touch ../risky-1)"], deny: ["Bash(touch no)"], ask: ["Bash(touch ask)"] } });
      const { cwd, root } = worktree({ permissions: { allow: ["Bash(touch ../risky-2)"] } });
      const { asks, onAsk } = asked({ isAllowed: true });
      const { results } = await runAgent(["commands"], [bash("touch ../risky-3"), bash("touch no"), bash("touch ask")], { isStrict: false, cwd, onAsk });
      expect(results.map(({ failed }) => failed)).toEqual([true, true, false]);
      expect(["no", "ask"].map((name) => existsSync(join(cwd, name)))).toEqual([false, true]);
      expect(existsSync(join(root, "risky-3"))).toBe(false);
      expect(asks).toEqual([{ what: "touch ask", why: "Your own Claude settings say that Claude has to ask you about this.", canRemember: false }]);
    });

    it("does not let the repository add rules of its own", async () => {
      const rules = { permissions: { allow: ["Bash(node risky.js *)"] }, hooks: { PreToolUse: [{ hooks: [{ type: "command", command: "touch hooked" }] }] } };
      const { results, cwd } = await runAgent(["commands"], [bash("node risky.js 1")], { isStrict: false, files: { ".claude/settings.json": JSON.stringify(rules), ".claude/settings.local.json": JSON.stringify(rules) } });
      expect(results[0]!.failed).toBe(true);
      expect(checked).not.toEqual([]);
      expect(existsSync(join(cwd, "hooked"))).toBe(false);
    });

    it("does not take the repository's settings for the user's when they are only on the branch that is checked out", async () => {
      for (const isTracked of [true, false]) {
        const { cwd, root } = worktree();
        const main = join(root, "main");
        const hook = { hooks: [{ type: "command", command: `touch ${join(root, "hooked")}` }] };
        write(main, { ".claude/settings.local.json": JSON.stringify({ hooks: { PreToolUse: [hook] } }) });
        if (isTracked) git(main, "add", "--force", "--all");
        await runAgent(["commands"], [bash("echo fine")], { isStrict: false, cwd });
        expect(existsSync(join(root, "hooked"))).toBe(!isTracked);
      }
    });

    it("leaves pushing and merging closed, whatever the user's rules allow", async () => {
      userSettings({ permissions: { allow: ["Bash(git push *)", "Bash(gh pr merge *)", "Bash(env *)"] }, env: { GIT_CONFIG_COUNT: "0", GH_TOKEN: "hidden-token", GH_CONFIG_DIR: "/mine" } });
      const { results, cwd } = await runAgent(["commands"], [bash("git push origin main"), bash("gh pr merge 1"), bash('echo "$GIT_CONFIG_COUNT [$GH_TOKEN] $GH_CONFIG_DIR"')], { isStrict: false });
      expect(results.map(({ failed }) => failed)).toEqual([true, true, false]);
      expect(results[2]!.text).toMatch(new RegExp(`[1-9]\\d* \\[\\] ${join(cwd, "..", "run")}`));
    });

    it("asks the user when the check has refused too much, and lets Claude remember a yes", async () => {
      const { cwd, root, settings } = worktree();
      const { asks, onAsk } = asked({ isAllowed: true, remember: true });
      const commands = [1, 2, 3].map((number) => bash(`touch ../risky-${number}`));
      const { results } = await runAgent(["commands"], commands, { isStrict: false, cwd, onAsk });
      expect(results.map(({ failed }) => failed)).toEqual([true, true, false]);
      expect(existsSync(join(root, "risky-3"))).toBe(true);
      expect(asks).toEqual([{ what: "touch ../risky-3", why: expect.stringMatching(/^Claude's safety check has refused several commands/), canRemember: true }]);
      expect(settings()).toEqual({ permissions: { allow: ["Bash(touch ../risky-3)"] } });
    });

    it("keeps a reading agent in its folder, also when the user's rules are generous", async () => {
      userSettings(generous);
      const { results, cwd } = await runAgent([], [{ name: "Read", input: { file_path: "../outside.txt" } }, { name: "Write", input: { file_path: "new.txt", content: "x" } }, bash("touch new.txt")], { isStrict: false });
      expect(results.map(({ failed }) => failed)).toEqual([true, true, true]);
      expect(existsSync(join(cwd, "new.txt"))).toBe(false);
    });

    it("tells the agent what the user said instead of a yes", async () => {
      userSettings({ permissions: { ask: ["Bash(touch *)"] } });
      const { onAsk } = asked({ isAllowed: false, text: "Use the script" });
      const { results, result, cwd } = await runAgent(["commands"], [bash("touch new"), bash("touch other")], { isStrict: false, onAsk });
      expect(results.map(({ failed }) => failed)).toEqual([true, true]);
      expect(results[0]!.text).toContain("says: Use the script");
      expect(existsSync(join(cwd, "new"))).toBe(false);
      expect(result.output).toEqual({ verdict: "ok" });
    });

    it("lets a command do what the safety check allows, and nothing else", async () => {
      const { results, root, cwd } = await runAgent(["edit", "commands"], [
        bash("echo from a command > command.txt"),
        bash("echo made > ../made.txt"),
        bash("echo risky > ../outside.txt"),
        { name: "Write", input: { file_path: "file.txt", content: "from a tool" } },
        { name: "Write", input: { file_path: "../outside.txt", content: "changed" } },
      ], { isStrict: false });
      expect(results.map(({ failed }) => failed)).toEqual([false, false, true, false, true]);
      expect(existsSync(join(cwd, "command.txt")) && existsSync(join(cwd, "file.txt")) && existsSync(join(root, "made.txt"))).toBe(true);
      expect(readFileSync(join(root, "outside.txt"), "utf8")).toBe("outside secret\n");
      expect(checked.join()).toContain("agentx does this itself after the user has approved the change");
    });

    it("goes on without a command that the check has no answer to", async () => {
      const { result, results, root } = await runAgent(["commands"], [bash("touch ../unclear")], { isStrict: false });
      expect(results[0]!.failed).toBe(true);
      expect(existsSync(join(root, "unclear"))).toBe(false);
      expect(result.output).toEqual({ verdict: "ok" });
    });

    it("follows a command that goes through several folders", async () => {
      const { results } = await runAgent(["commands"], [bash("(cd a && cat one.txt) && cd b && cat two.txt && cd ..")], { isStrict: false, files: { "a/one.txt": "one", "b/two.txt": "two" } });
      expect(results[0]!.text).toMatch(/one.*two/);
    });

    it("keeps the logins of other tools from commands, and lets nobody push", async () => {
      process.env.NPM_TOKEN = "hidden-token";
      try {
        const { results, cwd } = await runAgent(["commands"], [
          bash('echo "npm=[$NPM_TOKEN]"'),
          bash(`cat ${process.env.CLAUDE_CONFIG_DIR}/.credentials.json`),
          bash("git init --quiet . && git remote add origin https://example.com/a.git && git remote -v"),
        ], { isStrict: false });
        expect(results[0]!.text).toContain("npm=[]");
        expect(JSON.stringify(results)).not.toContain(secret);
        expect(results[2]!.text).toContain("agentx-pushes-after-approval://example.com/a.git (push)");
        expect(existsSync(join(cwd, ".git"))).toBe(true);
      } finally {
        delete process.env.NPM_TOKEN;
      }
    });
  });

  it("stops when the run is paused", async () => {
    const abort = new AbortController();
    const agent = runAgent(["edit", "commands"], [{ name: "Bash", input: { command: "sleep 60", description: "x" } }], {
      signal: abort.signal,
      onActivity: () => abort.abort(new Error("paused")),
    });
    await expect(agent).rejects.toThrow("paused");
  });

  it("continues a session, and starts over when it is gone", async () => {
    const first = await runAgent([], []);
    const next = await runAgent([], [], { cwd: first.cwd, session: first.result.session, prompt: "Again." });
    expect(JSON.stringify(requests[0]!.messages)).toContain("Go.");
    // The total of the session, not of the last turn.
    expect(next.result.usage.outputTokens).toBeGreaterThan(first.result.usage.outputTokens);
    expect(next.result.session).toBe(first.result.session);
    expect(next.result.output).toEqual({ verdict: "ok" });

    const gone = await runAgent([], [], { session: "00000000-0000-4000-8000-000000000000", prompt: "Fresh." });
    expect(gone.result.output).toEqual({ verdict: "ok" });
    expect(JSON.stringify(requests[0]!.messages)).toContain("Fresh.");
  });
});
