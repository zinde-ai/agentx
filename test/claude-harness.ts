import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll } from "vitest";
import { z } from "zod";
import { parseConfig } from "../src/config.js";
import { ClaudeProvider } from "../src/models/claude.js";
import type { AgentTask, Tool } from "../src/models/provider.js";
import { sandboxPolicy } from "../src/shell.js";
import type { Usage } from "../src/types.js";
import { write } from "./helpers.js";

/**
 * Runs the real Claude CLI against a stand-in for the Claude API, which plays a fixed list of
 * tool calls. This checks what agents are able to do, not what a model would choose to do.
 */
export interface ToolCall {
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
export let requests: ApiRequest[] = [];
/** What the CLI's safety check was asked. The stand-in refuses what has the word "risky" in it, and has no answer to "unclear". */
export let checked: string[] = [];
/** Answers instead of the script, once it has nothing left before the report. */
let refusal: { status: number; headers?: Record<string, string>; type: string; message: string } | undefined;
export const secret = "test-key-that-commands-must-not-see";

/** Starts the stand-in and a home for the CLI, for the tests of the file that calls it. Each file has its own, so files can run side by side. */
export function standIn() {
  beforeAll(start);
  afterAll(() => server.close());
}

/** Has the API refuse the next requests, or answer as usual again. */
export const refuse = (next: typeof refusal) => {
  refusal = next;
};

/** A sandbox cannot start inside another one, as when agentx runs these tests on itself. Both agentx's sandbox and Claude Code's set this variable for the commands they run. */
export const nested = process.env.SANDBOX_RUNTIME !== undefined;

async function start() {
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
}

export const generous = { permissions: { allow: ["Bash", "Read(//**)", "Edit(//**)"] } };
/** The plugin is installed. Whether it is on is in the same file. */
export const pluginOn = { enabledPlugins: { "context-mode@context-mode": true } };
export const userSettings = (settings: object) => writeFileSync(join(process.env.CLAUDE_CONFIG_DIR!, "settings.json"), JSON.stringify(settings));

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
export const report = { name: "StructuredOutput", input: { verdict: "ok" } };

export async function runAgent(tools: Tool[], calls: ToolCall[], { last = [report], files = {}, isStrict = true, ...change }: Partial<AgentTask<unknown>> & { files?: Record<string, string>; last?: ToolCall[]; isStrict?: boolean } = {}) {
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
export async function whileLimited<T>(claim: string, act: (resets: Date) => Promise<T>): Promise<T> {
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
