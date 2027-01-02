import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { checkClaude } from "../src/models/claude.js";
import { AgentStopped, LimitReached } from "../src/models/provider.js";
import { refuse, requests, runAgent, standIn, whileLimited } from "./claude-harness.js";

// The hook starts the shortener with node itself, which not every supported Node can do with a .ts file.
vi.mock("../src/shortener.js", async (original) => (await import("./built-shortener.js")).shortener(original));

// Each file of the Claude tests has its own stand-in and its own settings, so that the files can run side by side.
standIn();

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
      refuse({ status: 400, type, message });
      return runAgent([], []).then(() => expect.fail(), (error: Error) => error).finally(() => refuse(undefined));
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
