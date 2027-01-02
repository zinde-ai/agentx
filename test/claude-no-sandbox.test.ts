import { existsSync, mkdtempSync, readFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Ask, AskAnswer } from "../src/models/provider.js";
import { checked, generous, runAgent, secret, standIn, userSettings } from "./claude-harness.js";
import { git, write } from "./helpers.js";

// The hook starts the shortener with node itself, which not every supported Node can do with a .ts file.
vi.mock("../src/shortener.js", async (original) => (await import("./built-shortener.js")).shortener(original));

standIn();

describe("Claude provider, without agentx's sandbox", { concurrent: false }, () => {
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
