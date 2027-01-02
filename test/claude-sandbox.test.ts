import { existsSync, mkdtempSync, readFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { sandboxProblem } from "../src/shell.js";
import { nested, runAgent, secret, standIn } from "./claude-harness.js";
import { git, write } from "./helpers.js";

// The hook starts the shortener with node itself, which not every supported Node can do with a .ts file.
vi.mock("../src/shortener.js", async (original) => (await import("./built-shortener.js")).shortener(original));

standIn();

// A sandbox cannot start inside another one, so these only run where it can.
describe("Claude provider, in agentx's sandbox", { concurrent: false }, () => {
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
});
