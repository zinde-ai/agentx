import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Ask } from "../src/models/provider.js";
import type { Shortened } from "../src/shortener.js";
import { sandboxProblem } from "../src/shell.js";
import { generous, nested, pluginOn, requests, runAgent, secret, standIn, userSettings } from "./claude-harness.js";
import { contextModeFolder, installContextMode, longLog } from "./helpers.js";

// The hook starts the shortener with node itself, which not every supported Node can do with a .ts file.
vi.mock("../src/shortener.js", async (original) => (await import("./built-shortener.js")).shortener(original));

standIn();

describe("Claude provider, with the user's context-mode", { concurrent: false }, () => {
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
