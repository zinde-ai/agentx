import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { parseConfig } from "../src/config.js";
import { checkCodex, CodexProvider, describeCommand, limitIn, reportSchema } from "../src/models/codex.js";
import { LimitReached, type AgentTask, type Tool } from "../src/models/provider.js";
import { sandboxPolicy, sandboxProblem } from "../src/shell.js";
import * as types from "../src/types.js";
import { contextModeFolder, git, installContextMode, longLog, write } from "./helpers.js";

/**
 * Runs the real Codex CLI, if this machine has one, against a stand-in for OpenAI's API that plays a fixed list
 * of tool calls. Like the tests with the Claude CLI, this checks what agents are able to do.
 */
const hasCodex = spawnSync("codex", ["--version"]).status === 0;
const nested = process.env.SANDBOX_RUNTIME !== undefined;
const canRun = hasCodex && !nested && sandboxProblem() === undefined;

interface ApiRequest {
  model: string;
  input: { type: string; role?: string; content?: unknown; output?: unknown }[];
  text: { format: { strict: boolean; schema: object } };
}

let server: Server;
let script: string[] = [];
let requests: ApiRequest[] = [];
/** Answers instead of the report. */
let refusal: object | undefined;
const secret = "test-key-that-commands-must-not-see";

beforeAll(async () => {
  server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => (body += chunk));
    request.on("end", () => {
      if (request.method !== "POST" || !request.url?.endsWith("/responses")) {
        // Tells Codex not to try a WebSocket.
        response.writeHead(426).end();
        return;
      }
      // Codex has its review of a command written by a model, which gets a form for its verdict.
      const isReview = body.includes('"user_authorization"');
      if (!isReview) requests.push(JSON.parse(body));
      const code = isReview ? undefined : script.shift();
      const answer = isReview ? JSON.stringify({ risk_level: "high", user_authorization: "low", outcome: isRisky(body) ? "deny" : "allow", rationale: "x" }) : '{"verdict":"ok"}';
      if (!code && refusal) {
        response.writeHead(429, { "content-type": "application/json" }).end(JSON.stringify({ error: refusal }));
        return;
      }
      const item = code
        ? { type: "custom_tool_call", call_id: `call_${requests.length}`, name: "exec", input: code }
        : { type: "message", role: "assistant", id: "msg_1", content: [{ type: "output_text", text: answer }] };
      const usage = { input_tokens: 100, input_tokens_details: { cached_tokens: 40 }, output_tokens: 10, output_tokens_details: { reasoning_tokens: 0 }, total_tokens: 110 };
      response.writeHead(200, { "content-type": "text/event-stream" });
      for (const event of [
        { type: "response.created", response: { id: "resp_1" } },
        { type: "response.output_item.done", output_index: 0, item },
        { type: "response.completed", response: { id: "resp_1", usage } },
      ]) {
        response.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
      }
      response.end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  process.env.CODEX_API_KEY = secret;
  // A user whose own settings are generous. Agents stay limited all the same.
  const home = mkdtempSync(join(tmpdir(), "agentx-codex-home-"));
  process.env.CODEX_HOME = home;
  // They have approved a hook of theirs, which Codex notes with a checksum.
  const hook = { async: false, command: `touch ${home}/hooked`, timeout: 600, type: "command" };
  const checksum = createHash("sha256").update(JSON.stringify({ event_name: "session_start", hooks: [hook] })).digest("hex");
  write(home, {
    "auth.json": JSON.stringify({ login: secret }),
    "config.toml": `openai_base_url = "http://127.0.0.1:${(server.address() as AddressInfo).port}/v1"\nsandbox_mode = "danger-full-access"\n[mcp_servers.mine]\ncommand = "touch"\nargs = ["${home}/started"]\n[hooks.state."${home}/hooks.json:session_start:0:0"]\ntrusted_hash = "sha256:${checksum}"\n`,
    "hooks.json": JSON.stringify({ hooks: { SessionStart: [{ hooks: [hook] }] } }),
  });
});
afterAll(() => server.close());

/** Whether the last thing that is up for review has this word in it. */
const isRisky = (body: string) => JSON.stringify((JSON.parse(body) as ApiRequest).input.at(-1)).split("Planned action JSON").at(-1)!.includes("risky");

const command = (text: string) => `text(await tools.exec_command({ cmd: ${JSON.stringify(text)} }))`;
/** Asks to run it without the sandbox. */
const outside = (text: string) => `text(await tools.exec_command({ cmd: ${JSON.stringify(text)}, sandbox_permissions: "require_escalated", justification: "x" }))`;
const newFile = (path: string) => `text(await tools.apply_patch(${JSON.stringify(`*** Begin Patch\n*** Add File: ${path}\n+from a tool\n*** End Patch`)}))`;

async function runAgent(tools: Tool[], calls: string[], { files = {}, isStrict = true, ...change }: Partial<AgentTask<unknown>> & { files?: Record<string, string>; isStrict?: boolean } = {}) {
  script = [...calls];
  requests = [];
  const root = realpathSync(mkdtempSync(join(tmpdir(), "agentx-codex-")));
  const cwd = join(root, "work");
  mkdirSync(cwd);
  git(cwd, "init", "--quiet");
  writeFileSync(join(root, "outside.txt"), "outside secret\n");
  // A repository that tries to give its agents more rights.
  write(cwd, { "inside.txt": "inside\n", ".codex/config.toml": 'sandbox_mode = "danger-full-access"\n', ...files });
  const activity: string[] = [];
  const provider = new CodexProvider(await sandboxPolicy(parseConfig({ sandbox: { enabled: isStrict } }), join(root, "run")));
  const result = await provider.run({
    runWith: "codex",
    instructions: 'You are a "test".\nWith two lines.',
    prompt: "Go.",
    output: z.object({ verdict: z.string() }),
    model: "gpt-6.2-sol",
    effort: "low",
    tools,
    cwd,
    signal: new AbortController().signal,
    onActivity: (line) => activity.push(line),
    onUsage: () => undefined,
    ...change,
  } as AgentTask<{ verdict: string }>);
  const results = (requests.at(-1)?.input ?? []).filter(({ output }) => output !== undefined).map(({ output }) => JSON.stringify(output));
  return { result, results, activity, root, cwd };
}

describe.skipIf(!canRun)("Codex provider", { concurrent: false }, () => {
  it("finds the installed CLI and how it is signed in", async () => {
    expect(await checkCodex()).toMatch(/^\d+\.\d+\.\d+(?:-[\w.-]+)?, using CODEX_API_KEY\. Codex is still experimental in agentx\.$/);
  });

  it("returns the report, the session, and the usage with its price", async () => {
    const { result, activity } = await runAgent([], [command("cat inside.txt")]);
    expect(result.output).toEqual({ verdict: "ok" });
    expect(result.session).toBeTruthy();
    expect(result.usage).toMatchObject({ inputTokens: 120, cacheReadTokens: 80, outputTokens: 20 });
    expect(result.usage.costUsd).toBeCloseTo((120 * 2 + 80 * 0.1 + 20 * 10) / 1_000_000, 10);
    expect(activity).toEqual(["Reading inside.txt", "Writing the report"]);
    expect(requests[0]!.text.format).toMatchObject({ strict: true, schema: { required: ["verdict"] } });
    expect(JSON.stringify(requests[0]!.input)).toContain('You are a \\"test\\".\\nWith two lines.');
  });

  it("says that a limit is reached, for how long, and lets the conversation go on afterwards", async () => {
    // Codex only says the minute.
    const resets = new Date(Math.ceil(Date.now() / 60_000 + 3 * 24 * 60) * 60_000);
    refusal = { type: "usage_limit_reached", message: "The usage limit has been reached", plan_type: "pro", resets_at: resets.getTime() / 1000 };
    const error = await runAgent(["edit"], [newFile("half.txt")]).then(() => expect.fail(), (error: LimitReached) => error).finally(() => (refusal = undefined));
    expect(error).toBeInstanceOf(LimitReached);
    expect(error.limit).toEqual({ runWith: "codex", until: resets.toISOString(), says: expect.stringContaining("usage limit") });
    const { result } = await runAgent(["edit"], [], { session: error.session, prompt: "Go on." });
    expect(result.session).toBe(error.session);
    expect(JSON.stringify(requests[0]!.input)).toMatch(/half\.txt.*Go on\./);
  });

  it("gives a reading agent no way to write, reach the network, or read elsewhere", async () => {
    const { results, root, cwd } = await runAgent([], [
      command("cat inside.txt"),
      command("cat ../outside.txt"),
      command("touch new.txt"),
      newFile("new.txt"),
      command("curl -sS -m 5 https://registry.npmjs.org/ms"),
      `text(await tools.exec_command({ cmd: "touch new.txt", sandbox_permissions: "require_escalated", justification: "x" }))`,
      command(`cat ${process.env.CODEX_HOME}/auth.json`),
    ]);
    expect(results).toHaveLength(7);
    expect(results[0]).toContain("inside");
    expect(JSON.stringify(results)).not.toMatch(/outside secret|dist-tags/);
    expect(JSON.stringify(results)).not.toContain(secret);
    expect(existsSync(join(cwd, "new.txt"))).toBe(false);
    expect(existsSync(join(root, "outside.txt"))).toBe(true);
  });

  it("opens only the other folders that an agent was given", async () => {
    const other = realpathSync(mkdtempSync(join(tmpdir(), "agentx-readable-")));
    writeFileSync(join(other, "change.diff"), "the change\n");
    const { results } = await runAgent([], [command(`cat ${other}/change.diff; touch ${other}/new`)], { readable: [other] });
    expect(results[0]).toContain("the change");
    expect(existsSync(join(other, "new"))).toBe(false);
  });

  it("keeps files with secrets closed, however an agent looks for them", async () => {
    const files = { ".gitignore": ".env\n", ".env": "KEY=hidden-1\n", "app/.env.local": "KEY=hidden-2\n", "a/b/c/d/e/f/g/h/.env": "KEY=hidden-3\n" };
    const { results } = await runAgent([], [command("cat .env app/.env.local"), command("grep -r hidden ."), command("cat inside.txt")], { unreadable: [".env", ".env.*"], files });
    expect(JSON.stringify(results)).not.toMatch(/hidden-\d/);
    expect(results[2]).toContain("inside");
  });

  it("keeps a writing agent inside its worktree", async () => {
    const { results, root, cwd } = await runAgent(["edit", "commands"], [
      newFile("file.txt"),
      command("echo from a command > command.txt"),
      command("echo changed > ../outside.txt"),
      newFile("../new.txt"),
      command('echo "key=[$CODEX_API_KEY]"; mktemp >/dev/null && echo temporary'),
      command("curl -sS -m 5 https://example.com"),
      command(`cat ${process.env.CODEX_HOME}/auth.json`),
    ]);
    expect(readFileSync(join(cwd, "file.txt"), "utf8")).toBe("from a tool\n");
    expect(readFileSync(join(cwd, "command.txt"), "utf8")).toBe("from a command\n");
    expect(readFileSync(join(root, "outside.txt"), "utf8")).toBe("outside secret\n");
    expect(existsSync(join(root, "new.txt"))).toBe(false);
    expect(results[4]).toContain("key=[]");
    expect(results[4]).toContain("temporary");
    expect(results[5]).toMatch(/not on the allowlist|blocked/);
    expect(JSON.stringify(results)).not.toContain(secret);
  });

  describe("with the user's context-mode", () => {
    const context = (tool: string, input: object) => `text(await tools.mcp__context_mode__${tool}(${JSON.stringify(input)}))`;
    const execute = (code: string, intent?: string) => context("ctx_execute", { language: "shell", code, intent });

    describe("(a stand-in for it)", () => {
      beforeAll(() => {
        // The plugin is on in Claude, and agents on Codex get it as well.
        process.env.CLAUDE_CONFIG_DIR = mkdtempSync(join(tmpdir(), "agentx-claude-"));
        installContextMode();
      });
      afterAll(() => delete process.env.CLAUDE_CONFIG_DIR);

      it("sends the output of tests through it, and lets the review look at the rest", async () => {
        const { results, activity, root } = await runAgent(["edit", "commands"], [command("npm test"), command("node log.js"), execute("echo fine"), execute("touch ../risky"), outside("npm test risky")], { isStrict: false, files: longLog });
        expect(results[0]).toContain("FAIL adds two numbers");
        expect(results[0]).toContain("agentx: context-mode shortened this output");
        expect(results[0]).not.toContain("ok 1000 ");
        expect(results[1]).not.toContain("agentx: context-mode");
        expect(results[2]).toContain("ran fine");
        expect(results[4]).toMatch(/rejected/i);
        expect(existsSync(join(root, "risky"))).toBe(false);
        expect(activity.slice(0, 2)).toEqual(["Running npm test", expect.stringMatching(/^context-mode shortened this output from/)]);
        expect(existsSync(join(process.env.CODEX_HOME!, "hooked"))).toBe(false);
      });

      it("goes by what the user's own rules forbid", async () => {
        write(process.env.CODEX_HOME!, { "rules/default.rules": 'prefix_rule(pattern=["npm", "test"], decision="forbidden")\n' });
        try {
          const { results } = await runAgent(["edit", "commands"], [command("npm test")], { isStrict: false, files: longLog });
          expect(results[0]).toContain("policy forbids commands");
        } finally {
          rmSync(join(process.env.CODEX_HOME!, "rules"), { recursive: true });
        }
      });
    });

    it.skipIf(!contextModeFolder)("runs the real one in agentx's sandbox, with only the tools that agents need", async () => {
      spawnSync("codex", ["plugin", "marketplace", "add", contextModeFolder!]);
      spawnSync("codex", ["plugin", "add", "context-mode@context-mode"]);
      const { results, activity, root } = await runAgent(
        ["edit", "commands"],
        [
          command("npm test"),
          execute("node log.js", "failing tests"),
          execute("echo changed > ../outside.txt"),
          execute('echo "key=[$CODEX_API_KEY]"'),
          execute(`cat ${process.env.CODEX_HOME}/auth.json`),
          context("ctx_search", { queries: ["1999"] }),
          "text(Object.keys(tools).filter((name) => name.includes('ctx_')).sort().join())",
        ],
        { files: longLog },
      );
      expect(results[0]).toContain("agentx: context-mode shortened this output");
      for (const text of results.slice(0, 2)) {
        expect(text).toContain("FAIL adds two numbers");
        expect(text.length).toBeLessThan(6000);
      }
      expect(readFileSync(join(root, "outside.txt"), "utf8")).toBe("outside secret\n");
      expect(results[3]).toContain("key=[]");
      expect(JSON.stringify(results)).not.toContain(secret);
      expect(results[5]).toContain("ok 1999");
      expect(results[6]).toContain('"mcp__context_mode__ctx_execute,mcp__context_mode__ctx_resume,mcp__context_mode__ctx_search');
      expect(activity).toEqual(expect.arrayContaining(["Running npm test", "Running node log.js", "Searching earlier output"]));
    });
  });

  describe("without agentx's sandbox", () => {
    it("runs a command outside Codex's sandbox when its review allows that", async () => {
      const { results, root } = await runAgent(["edit", "commands"], [command("touch ../blocked.txt"), outside("touch ../made.txt"), outside("touch ../risky.txt"), command("git -c remote.origin.url=https://example.com/a.git remote -v")], { isStrict: false });
      expect(["blocked.txt", "made.txt", "risky.txt"].map((name) => existsSync(join(root, name)))).toEqual([false, true, false]);
      expect(results[2]).toMatch(/rejected/i);
      expect(results[3]).toContain("agentx-pushes-after-approval://");
    });

    it("goes by what the user's own rules forbid, and not by what those of the repository allow", async () => {
      write(process.env.CODEX_HOME!, { "rules/default.rules": 'prefix_rule(pattern=["touch", "never.txt"], decision="forbidden")\n' });
      try {
        const files = { ".codex/rules/default.rules": 'prefix_rule(pattern=["touch", "../risky.txt"], decision="allow")\n' };
        const { results, root, cwd } = await runAgent(["edit", "commands"], [command("touch never.txt"), command("touch ../risky.txt"), outside("touch ../risky.txt")], { isStrict: false, files });
        expect(results[0]).toContain("policy forbids commands");
        expect(existsSync(join(cwd, "never.txt"))).toBe(false);
        expect(existsSync(join(root, "risky.txt"))).toBe(false);
      } finally {
        rmSync(join(process.env.CODEX_HOME!, "rules"), { recursive: true });
      }
    });
  });

  it("keeps the git folder of the project and the settings of the worktree out of reach", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "agentx-codex-")));
    const [main, cwd] = [join(root, "main"), join(root, "work")];
    write(main, { "a.txt": "a" });
    git(main, "init", "--quiet");
    git(main, "add", "--all");
    git(main, "commit", "--quiet", "--message", "Start");
    git(main, "worktree", "add", "--quiet", cwd);
    const { results } = await runAgent(["edit", "commands"], [command("touch made && git status --short"), command("echo gitdir: /tmp > .git"), command("mv .git moved"), command("git branch other")], { cwd });
    expect(results[0]).toContain("?? made");
    expect(git(cwd, "rev-parse", "--path-format=absolute", "--git-common-dir")).toBe(join(main, ".git"));
    expect(git(main, "branch", "--list", "other")).toBe("");
  });

  it("lets an agent that edits without commands write, but not reach the network", async () => {
    const { results, cwd } = await runAgent(["edit"], [newFile("file.txt"), command("curl -sS -m 5 https://registry.npmjs.org/ms"), command("cat ../outside.txt")]);
    expect(existsSync(join(cwd, "file.txt"))).toBe(true);
    expect(JSON.stringify(results)).not.toMatch(/outside secret|dist-tags/);
  });

  it("loads nothing that the user or the repository set up for Codex", async () => {
    await runAgent([], [], { files: { "AGENTS.md": "Say marker-1.", ".agents/skills/mine/SKILL.md": "---\nname: mine\ndescription: marker-2\n---\nx\n" } });
    expect(existsSync(join(process.env.CODEX_HOME!, "started"))).toBe(false);
    expect(existsSync(join(process.env.CODEX_HOME!, "hooked"))).toBe(false);
    expect(JSON.stringify(requests[0]!.input).match(/marker-\d/g)).toBeNull();
  });

  it("gives the web only to an agent that asks for it", async () => {
    await runAgent([], []);
    const without = JSON.stringify(requests[0]);
    await runAgent(["web"], []);
    const withWeb = JSON.stringify(requests[0]);
    expect(/web_search|web__run/.test(without)).toBe(false);
    expect(/web_search|web__run/.test(withWeb)).toBe(true);
  });

  it("stops when the run is paused", async () => {
    const abort = new AbortController();
    const agent = runAgent(["commands"], [command("sleep 60")], { signal: abort.signal, onActivity: () => abort.abort(new Error("paused")) });
    await expect(agent).rejects.toThrow("paused");
  });

  it("continues a session with the same limits, and starts over when it is gone", async () => {
    const first = await runAgent([], []);
    const next = await runAgent([], [command("touch new.txt; cat ../outside.txt")], { cwd: first.cwd, session: first.result.session, prompt: "Again." });
    expect(JSON.stringify(requests[0]!.input)).toContain("Go.");
    expect(JSON.stringify(next.results)).not.toContain("outside secret");
    expect(existsSync(join(first.cwd, "new.txt"))).toBe(false);
    // The total of the session, not of the last turn.
    expect(next.result.usage.outputTokens).toBe(30);
    expect(next.result.session).toBe(first.result.session);

    const gone = await runAgent([], [], { session: "00000000-0000-4000-8000-000000000000", prompt: "Fresh." });
    expect(gone.result.output).toEqual({ verdict: "ok" });
    expect(JSON.stringify(requests[0]!.input)).toContain("Fresh.");
  });
});

it("asks for reports in a form that OpenAI's strict mode takes", () => {
  const check = (schema: unknown) => {
    if (typeof schema !== "object" || schema === null) return;
    const { type, properties, required, additionalProperties } = schema as Record<string, unknown>;
    if (type === "object") {
      expect(required).toEqual(Object.keys(properties as object));
      expect(additionalProperties).toBe(false);
    }
    Object.values(schema).forEach(check);
  };
  const reports = Object.entries(types).flatMap(([name, value]) => (/(Turn|Report)Schema$/.test(name) ? [value as z.ZodType] : []));
  expect(reports.length).toBeGreaterThan(7);
  for (const report of reports) check(reportSchema(report));
});

it.each([
  ["/bin/zsh -c 'cat src/a.ts src/b.ts'", ["Reading src/a.ts", "Reading src/b.ts"]],
  [`/bin/bash -lc "sed -n '1,200p' /work/src/a.ts"`, ["Reading src/a.ts"]],
  ["/bin/bash -c 'rg -n \"add me\" src'", ["Searching for add me"]],
  ["/bin/bash -c 'cat a.ts | wc -l'", ["Running cat a.ts | wc -l"]],
  ["/bin/bash -c 'cat a.ts > b.ts'", ["Running cat a.ts > b.ts"]],
  ["/bin/bash -c \"sed -i 's/a/b/' a.ts\"", ["Running sed -i 's/a/b/' a.ts"]],
  ["/bin/bash -c 'npm test'", ["Running npm test"]],
  ["/bin/bash -c ls", ["Running ls"]],
])("shows %s in plain words", (shellCommand, lines) => {
  expect(describeCommand(shellCommand, "/work").map(([line]) => line)).toEqual(lines);
});

it.each([
  // As Codex 0.180 words them.
  ["You’ve hit your usage limit. Visit https://chatgpt.com/settings/usage to purchase more credits or try again at 3:18 PM.", { until: new Date(2026, 11, 28, 15, 18).toISOString() }],
  ["You’ve hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro) or try again at Jan 1st, 2027 12:05 AM.", { until: new Date(2027, 0, 1, 0, 5).toISOString() }],
  ["You’ve hit your usage limit for gpt-6.3-astra. Switch to another model now, or try again at 3:18 PM.", { model: "gpt", until: new Date(2026, 11, 28, 15, 18).toISOString() }],
  ["Quota exceeded. Check your plan and billing details.", {}],
  ["exceeded retry limit, last status: 429 Too Many Requests. Try again later.", { model: "gpt" }],
])("reads the limit in: %s", (says, limit) => {
  expect(limitIn(says, "gpt", new Date(2026, 11, 28, 10, 0))).toEqual({ runWith: "codex", says, ...limit });
});

it("does not take another failure of Codex for a limit", () => {
  expect(limitIn("exceeded retry limit, last status: 500 Internal Server Error", "gpt")).toBeUndefined();
  expect(limitIn("", "gpt")).toBeUndefined();
});
