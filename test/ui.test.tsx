import { appendFileSync, existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Text } from "ink";
import { render } from "ink-testing-library";
import { useState } from "react";
import { expect, it, vi } from "vitest";
import type { AgentTask } from "../src/models/provider.js";
import { newRun } from "../src/pipeline.js";
import { LimitReached } from "../src/models/provider.js";
import { Projects } from "../src/projects.js";
import { RunStore } from "../src/store.js";
import { UserError, type Run } from "../src/types.js";
import { Shells, shellKey } from "../src/shells.js";
import { App } from "../src/ui/app.js";
import { DecisionPrompt } from "../src/ui/decision.js";
import { configSchema } from "../src/config.js";
import { PassThrough } from "node:stream";
import { age, wrap } from "../src/ui/format.js";
import { Clickable, Mouse, MouseContext, TerminalInput, type MouseEvent } from "../src/ui/mouse.js";
import type { Opening } from "../src/ui/project.js";
import { softSurface } from "../src/ui/theme.js";
import { acceptanceTest, asRule, buildReport, emptyFolder, git, good, look, moment, pass, questionsFor, questionsForAll, reply, rule, sampleRepo, ScriptedProvider, spec, workspaceFor, write } from "./helpers.js";

const enter = "\r";
const escape = "\u001b";
const up = "\u001b[A";
const down = "\u001b[B";
const right = "\u001b[C";
const left = "\u001b[D";
const pageUp = "\u001b[5~";
const pageDown = "\u001b[6~";
const backspace = "\u007f";
const ctrlC = "\u0003";
const ctrlG = "\u0007";
const ctrlS = "\u0013";

const soon = (check: () => void) => vi.waitFor(check, { timeout: 60_000, interval: 20 });

const question = { questions: [{ text: "Which one?", options: ["First"], why: "" }], spec: null };

async function open(options: Parameters<typeof workspaceFor>[1] = {}, sample: Parameters<typeof workspaceFor>[0] = sampleRepo(), { isFirstTime = false, seesHints = false, shells, ...opening }: Opening & { isFirstTime?: boolean; seesHints?: boolean; shells?: Shells } = {}) {
  const { workspace } = workspaceFor(sample, options);
  const home = !isFirstTime && !opening.setup;
  const projects = new Projects({
    home: sample.home,
    around: sample.root,
    store: options.store ?? new RunStore(sample.home),
    connect: () => ({ workspace, questions: questionsFor(sample, options.provider) }),
    connectQuestions: questionsForAll(sample.home, options.provider),
  });
  const start = await projects.open(sample.repo);
  if (!isFirstTime && !seesHints) await projects.sawSetup(sample.repo);
  const onAttention = vi.fn();
  const openInBrowser = vi.fn(async (_path: string) => true);
  const openEditor = vi.fn(async (_path: string) => {});
  const openShell = vi.fn(async (_folder: string, _about: string) => {});
  const mouse = new Mouse();
  const app = render(
    <MouseContext value={mouse}>
      <App
        projects={projects}
        start={start}
        opening={opening}
        openEditor={(_repoRoot, path) => openEditor(path)}
        openShell={openShell}
        shells={shells}
        startedIn={sample.root}
        openInBrowser={openInBrowser}
        onAttention={onAttention}
      />
    </MouseContext>,
  );
  const type = async (...keys: string[]) => {
    for (const key of keys) {
      app.stdin.write(key);
      await moment();
    }
  };
  const click = async (text: string) => {
    await sees(text);
    const lines = app.lastFrame()!.split("\n");
    const y = lines.findIndex((line) => line.includes(text));
    mouse.emit({ kind: "click", x: lines[y]!.indexOf(text), y });
    await moment();
  };
  const sees = async (text: string) => {
    await vi.waitFor(() => expect(app.lastFrame()).toContain(text), { timeout: 60_000, interval: 20 });
    // Ink listens for keys a moment after it draws, which only a test is fast enough to notice.
    await new Promise((resolve) => setTimeout(resolve, 20));
  };
  await sees(home ? "What do you want to build?" : "Set up agentx for repo?");
  const resize = (columns: number, rows: number) => {
    Object.defineProperty(app.stdout, "columns", { value: columns, configurable: true });
    Object.defineProperty(app.stdout, "rows", { value: rows, configurable: true });
    app.stdout.emit("resize");
  };
  return { workspace, projects, sample, type, click, sees, resize, frame: () => app.lastFrame()!, onAttention, openEditor, openShell, openInBrowser };
}

it("goes from an idea to a merge without leaving the app", async () => {
  const { type, sees, frame, onAttention } = await open();
  await type("Add multiply to math", enter);
  await sees("Build this?");
  await vi.waitFor(() => expect(onAttention).toHaveBeenCalledTimes(1));
  await type(enter);
  await sees("Merge into main?");
  expect(frame()).toContain("✓ Acceptance: 1 of 1 criteria met");
  await type("1");
  await sees("✓ Merged");
  expect(frame()).toContain("https://github.com/test/sample/pull/1");
  await type(escape);
  await sees("What do you want to build?");
  expect(frame()).toMatch(/✓ Add a multiply function +Merged +\$0\.04/);
  expect(frame()).toContain("550 tokens, est. $0.05");
});

it("shows the answers to a question in full, and which one is recommended", async () => {
  const options = [
    "In the sign-in service: add an admin permission and one permission per namespace, which someone there has to set up",
    "In the app itself: admins assign people to namespaces on a new page, and the app keeps the list in its own database",
  ];
  const why = "Everyone signs in there already, so access stays in one place.";
  const provider = new ScriptedProvider({ spec: [() => ({ questions: [{ text: "Who may do what?", options, why }], spec: null }), () => ({ spec })] });
  const { type, sees, frame } = await open({ provider });
  const words = () => frame().replace(/[\s┃›]+/g, " ");
  await type("Add access rights", enter);
  await sees("Who may do what?");
  expect(frame()).not.toContain("…");
  expect(words()).toContain(`1. ${options[0]} Recommended: ${why} 2. ${options[1]} 3. Something else`);
  await type(enter);
  await sees("Build this?");
  expect(provider.prompt("spec", 1)).toContain(`A: ${options[0]}`);
});

it("shows the selected answer in full where there is no room for all of them", async () => {
  const options = [1, 2, 3, 4].map((number) => `Answer ${number} ${"is a long one ".repeat(12)}until end ${number}`);
  const decision = { title: "Which one?", options: options.map((label, index) => ({ id: String(index), label, ...(index === 0 ? { recommended: { why: "It fits." } } : {}) })) };
  const app = render(<DecisionPrompt decision={decision} width={80} height={11} onTyping={() => {}} onAnswer={() => {}} />);
  expect(app.lastFrame()).toContain("until end 1");
  expect(app.lastFrame()).toContain("Recommended: It fits.");
  expect(app.lastFrame()).not.toContain("until end 2");
  await new Promise((resolve) => setTimeout(resolve, 50));
  app.stdin.write(down);
  await vi.waitFor(() => expect(app.lastFrame()).toContain("until end 2"));
  expect(app.lastFrame()).toMatch(/1\. Answer 1 .*… \(recommended\)/);
  expect(app.lastFrame()!.split("\n").length).toBeLessThanOrEqual(11);
  app.unmount();
});

it("shows the changed code with one key, also after the merge", async () => {
  const { type, click, sees, frame } = await open();
  await type("Add multiply to math", enter);
  await sees("Build this?");
  expect(frame()).not.toContain("see changes");
  await type("c");
  expect(frame()).toContain("Build this?");
  await type(enter);
  await sees("Merge into main?");
  await click("see changes");
  await sees("File 1 of 3 math.js");
  expect(frame()).toContain("2 + export const multiply = (a, b) => a * b;");
  await type("n");
  await sees("File 2 of 3 test/multiply.test.js");
  await type("N");
  await sees("File 1 of 3 math.js");
  await type("c");
  await sees("Merge into main?");
  await type("1");
  await sees("✓ Merged");
  await type("c");
  await sees("2 + export const multiply = (a, b) => a * b;");
});

it("answers a question without starting a run", async () => {
  const diagram = "flowchart LR\n  A[Numbers] --> B[Sum]";
  const provider = new ScriptedProvider({ coordinator: [() => look("repo")], question: [() => ({ ...reply, diagram }), () => ({ ...reply, answer: "Yes, it can.", idea: "Add subtraction" })] });
  const { type, click, sees, frame, workspace, openInBrowser } = await open({ provider });
  await type("What does add do?", enter);
  await sees("It adds two numbers.");
  await sees("│Numbers├");
  expect(frame()).toContain("From math.js");
  expect(frame()).not.toContain("build this");
  await type("d");
  await sees("Saved as docs/what-does-add-do.md");
  await type("v");
  await vi.waitFor(() => expect(openInBrowser).toHaveBeenCalledTimes(1));
  expect(readFileSync(openInBrowser.mock.calls[0]![0], "utf8")).toContain("What does add do?");

  await type(enter, "Can it also subtract, build it", enter);
  await sees("Yes, it can.");
  expect(provider.prompt("question", 1)).toContain("You: It adds **two** numbers.");
  expect(workspace.current().runs).toEqual([]);
  await click("back");
  await sees("What do you want to build?");
  expect(frame()).toMatch(/\? What does add do\? +Answered +\$0\.0\d/);
  await click("What does add do?");
  await sees("b build this");
  await type("b");
  await sees("Build this?");
  expect(workspace.current().runs[0]!.run.idea).toBe("Add subtraction");
});

it("can stop a question and ask it again", async () => {
  const provider = new ScriptedProvider({
    question: [({ signal }) => new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason))), () => reply],
  });
  const { type, sees } = await open({ provider });
  await type("Why is this here?", enter);
  await sees("Looking into it 0:0");
  await vi.waitFor(() => expect(provider.count("question")).toBe(1));
  await type("s");
  await sees("Not answered. Stopped.");
  await type("r");
  await sees("It adds two numbers.");
});

it("deletes a question after asking, from the list and from its answer", async () => {
  const sample = sampleRepo();
  const { type, click, sees, frame } = await open({}, sample);
  for (const text of ["What is this?", "And that?"]) {
    await type(text, enter);
    await sees("It adds two numbers.");
    if (text === "What is this?") {
      await type("d");
      await sees("Saved as docs/what-is-this.md");
    }
    await type(escape);
    await sees("What do you want to build?");
  }
  await type(down, "x");
  await sees("Delete this question?");
  expect(frame()).toContain("The question, its answer, and its cost");
  expect(frame()).not.toContain("Stays");
  // The first choice keeps it.
  await type(enter);
  await sees("Questions 2");
  await type("x");
  await click("Delete it for good");
  await sees("Deleted.");
  expect(frame()).not.toContain("And that?");
  expect(frame()).toContain("› ? What is this?");

  await type(enter);
  await sees("It adds two numbers.");
  await type("x");
  await sees("docs/what-is-this.md");
  await type(escape);
  await sees("It adds two numbers.");
  await type("x");
  await click("Delete it for good");
  await sees("Deleted.");
  expect(frame()).not.toContain("What is this?");
  expect(readdirSync(join(sample.home, "questions"))).toEqual([]);
  expect(existsSync(join(sample.repo, "docs/what-is-this.md"))).toBe(true);
});

it("starts a run from the words of the user when no agent could read them", async () => {
  const provider = new ScriptedProvider({ coordinator: [() => ({})] });
  const { type, sees, workspace } = await open({ provider });
  await type("Add multiply to math", enter);
  await sees("Not answered.");
  await type("b");
  await sees("Build this?");
  expect(workspace.current().runs[0]!.run.idea).toBe("Add multiply to math");
});

it("changes a run from the box, after the user agrees", async () => {
  let run = "";
  const provider = new ScriptedProvider({
    coordinator: [() => pass("Add multiply to math", { as: "build", project: "repo" }), () => pass("Call it times", { as: "change", project: "repo", run })],
  });
  const { type, sees, workspace } = await open({ provider });
  await type("Add multiply to math", enter);
  await sees("Build this?");
  run = workspace.current().runs[0]!.run.id;
  await type(escape);
  await sees("Plan ready for you");
  await type("n", "actually call it times", enter);
  await sees("Pass this on?");
  await sees('1. Change "Add a multiply function" (Plan ready for you)');
  expect(provider.count("spec")).toBe(1);
  await type(enter);
  await sees('"Add a multiply function" goes on with this.');
  await soon(() => expect(provider.count("spec")).toBe(2));
  expect(provider.prompt("spec", 1)).toContain("Call it times");
});

it("turns an idea into a new project in an empty folder", async () => {
  const { type, sees, frame } = await open({}, emptyFolder());
  expect(frame()).toContain("your idea becomes a new project here");
  await type("Make a calculator", enter);
  await sees("Build this?");
  await type(enter);
  await sees("Merge into main?");
  await type("1");
  await sees("It is in your main branch.");
  await type(escape);
  await sees("What do you want to build?");
  expect(frame()).not.toContain("empty folder");
});

it("works with the mouse alone, apart from typing the idea", async () => {
  const { type, click, sees, frame } = await open();
  await type("Add multiply to math", enter);
  await sees("Build this?");
  await click("read all of it");
  await sees("Activity");
  await click("Cost");
  await sees("By agent");
  await click("close details");
  await sees("Approve and build");
  await click("back");
  await sees("Plan ready for you");
  await click("Add a multiply function");
  await click("Approve and build");
  await sees("Merge into main?");
  await click("Merge into main?"); // Only text, so nothing happens.
  expect(frame()).toContain("Merge into main?");
  await click("1. Merge");
  await sees("✓ Merged");
});

it("answers a question with typed text, where d, p, and numbers are only letters", async () => {
  const provider = new ScriptedProvider({ spec: [() => question, () => ({ spec })] });
  const { type, sees, workspace } = await open({ provider });
  await type("Add multiply to math", enter);
  await sees("Which one?");
  await type(down, enter, "add 1", "p", "x", backspace, left, "2d");
  await sees("add 12dp");
  await type(enter);
  await sees("Build this?");
  expect(workspace.current().runs[0]!.run.interview).toEqual([{ question: "Which one?", answer: "add 12dp" }]);
});

it("shows only where a run stands while an agent works, and the rest when asked", async () => {
  let finish = () => {};
  const provider = new ScriptedProvider({
    spec: [
      async ({ onUsage, onActivity }) => {
        onActivity("Reading math.js", { kind: "read", target: "math.js" });
        onActivity("Reading index.js", { kind: "read", target: "index.js" });
        onUsage("spec-session", { inputTokens: 12_000, outputTokens: 3000, cacheReadTokens: 90_000, cacheWriteTokens: 0, costUsd: 0.13 });
        await new Promise<void>((resolve) => (finish = resolve));
        return { spec };
      },
    ],
  });
  const { type, sees, frame } = await open({ provider });
  await type("Add multiply to math", enter);
  await sees("15k tokens, est. $0.13");
  expect(frame()).toMatch(/Writing the plan 0:0\d/);
  expect(frame()).toContain("Nothing needed from you.");
  expect(frame()).not.toContain("Reading math.js");
  await type("d");
  // One line for each time that somebody worked. The rest opens with a key.
  await sees("▸ ");
  expect(frame()).toMatch(/▸ \d\d:\d\d +Spec +Reading index\.js/);
  expect(frame()).not.toContain("math.js");
  await type(enter);
  await soon(() => expect(frame()).toMatch(/Read +math\.js, index\.js/));
  await type(enter);
  await soon(() => expect(frame()).not.toContain("math.js"));
  await type(left);
  await sees("About $0.13 for 15k tokens");
  expect(frame()).toMatch(/Spec +\$0\.13 +15k tokens +█/);
  finish();
  // The question folds the details again.
  await sees("Build this?");
  await sees("110 tokens, est. $0.01");
  expect(frame()).not.toContain("Read ");
});

it("shows every detail while a decision waits", async () => {
  const shorten = ({ onShortened }: AgentTask<unknown>) => (onShortened?.({ from: 40_000, to: 3000 }), onShortened?.({ from: 5700, to: 900 }), { spec });
  const { type, click, sees, frame, resize } = await open({ provider: new ScriptedProvider({ spec: [shorten] }) });
  await type("Add multiply to math", enter);
  await sees("Build this?");
  await type(enter);
  await sees("Merge into main?");
  await type("d");
  await sees("Opening the pull request");
  await type(up);
  await soon(() => expect(frame()).toMatch(/› ▸ .* Fine/));
  expect(frame()).not.toContain("→ Fine");
  await type(enter);
  await sees("→ Fine");
  await click("Approve and build");
  await sees("› Approve and build");
  expect(frame()).not.toContain("→ Fine");
  await type(right);
  await sees("Your idea");
  await type(right);
  await sees("Shown by: ");
  await type(right);
  await sees("+ export const multiply");
  expect(frame()).toMatch(/── math\.js ─+ \+1 ──/);
  await type(right);
  await sees("What agentx gave it, in tokens");
  resize(100, 60);
  await sees("The approved plan");
  expect(frame()).toMatch(/The approved plan +about \d+/);
  expect(frame()).toContain("It shortened 2 outputs from 45.7 KB to 3.9 KB together.");
  await type(right);
  await sees("None needed, apart from the decisions that are always yours.");
  await type(right);
  await sees("By agent");
  await type(right, left, escape);
  await sees("Merge into main?");
});

it("shows all of what was built when the screen has room for it", async () => {
  const summary = Array.from({ length: 9 }, (_, index) => `Part ${index + 1} of the result.`).join("\n");
  const provider = new ScriptedProvider({ builder: [({ cwd }) => (write(cwd, { "math.js": good }), { ...buildReport, summary })] });
  const { type, sees, frame, resize } = await open({ provider });
  resize(100, 40);
  await type("Add multiply to math", enter);
  await sees("Build this?");
  await type(enter);
  await sees("Merge into main?");
  await type("1");
  await sees("✓ Merged");
  expect(frame()).toContain("Part 9 of the result.");
  expect(frame()).not.toContain("Press d to read the rest.");
});

it("uses all of a wide window", async () => {
  const { type, sees, frame, resize } = await open();
  await type("Add multiply to math", enter);
  await sees("Build this?");
  resize(200, 40);
  const lineWith = (...texts: string[]) => frame().split("\n").find((line) => texts.every((text) => line.includes(text)));
  await soon(() => expect(lineWith(spec.title, "Done when")).toBeDefined());
  await type(enter);
  await sees("Merge into main?");
  expect(lineWith("What was built", "All checks passed")).toHaveLength(199);
  await type("d");
  // The selected turn is open beside the list.
  await sees("Opening the pull request");
  await type(up);
  await sees("→ Fine");
  await type(up);
  await soon(() => expect(frame()).not.toContain("→ Fine"));
  await type(right);
  await soon(() => expect(lineWith("Done when", "╭─", "─╮ ")).toBeDefined());
});

it("pauses and continues a run from the home screen", async () => {
  const { type, sees, frame } = await open();
  await type("Add multiply to math", enter);
  await sees("Build this?");
  await type("p");
  await sees("It continues from the last finished step.");
  await type(escape);
  await sees("Paused");
  await type("p");
  await sees("Plan ready for you");
  await type(up, "q is a letter here");
  expect(frame()).toContain("q is a letter here");
});

it("shows the steps and agents, and opens their files", async () => {
  const sample = sampleRepo();
  write(sample.repo, { "agentx.config.json": JSON.stringify({ checks: [{ name: "Lint", command: "npm run lint" }] }) });
  const { type, click, sees, frame, openEditor } = await open({}, sample);
  openEditor.mockImplementation(async (path) => appendFileSync(path, "Look for leaks."));
  await type("\t");
  await soon(() => expect(frame()).toMatch(/Plan +Spec +Claude opus/));
  expect(frame()).toMatch(/Lint +npm run lint +your check/);
  await type("r");
  await sees("What the spec is told");
  expect(frame()).toContain("Rules for every agent");
  await type(escape);
  await type("n", "Security check", enter);
  await sees("Security check");
  await soon(() => expect(openEditor).toHaveBeenLastCalledWith(join(sample.repo, ".agentx/agents/security-check.md")));
  await soon(() => expect(frame()).toMatch(/Test +Tester.*\n.*Security check +agent +Claude opus +your agent/));
  expect(frame()).toMatch(/Write tests +Tester +Claude opus/);
  await type(down, down, enter);
  await soon(() => expect(frame()).toMatch(/Build +Builder +Claude sonnet +changed by you/));
  await soon(() => expect(openEditor).toHaveBeenLastCalledWith(join(sample.repo, ".agentx/agents/builder.md")));
  await type("n", "Review", enter);
  await sees('agentx uses the name "review" itself');
  await type(escape);
  // A mistake in a file is shown, with the way to repair it.
  write(sample.repo, { ".agentx/agents/builder.md": "---\nmodle: x\n---\n" });
  await sees(".agentx/agents/builder.md is not valid");
  openEditor.mockClear();
  await click("Builder");
  await soon(() => expect(openEditor).toHaveBeenLastCalledWith(join(sample.repo, ".agentx/agents/builder.md")));
  await type(escape);
  await sees("What do you want to build?");
});

it("shows the user's own steps in a run", async () => {
  const provider = new ScriptedProvider({ Security: [() => ({ passed: true, summary: "Nothing leaks", problems: [], notes: "Keep it so." })] });
  const { type, sees, frame } = await open({ provider, agentFiles: { security: "Look for leaks." } });
  await type("Add multiply to math", enter);
  await sees("Build this?");
  await type(enter);
  await sees("Merge into main?");
  expect(frame()).toContain("✓ Test ── ✓ Security ── ✓ Docs ── ✓ Review");
  expect(frame()).toContain("✓ Security: Nothing leaks");
  await type("d", right, right);
  await sees("─ ✓ Security ─");
  await type(right, right, right, right);
  await sees("By agent");
  await type(pageDown);
  await soon(() => expect(frame()).toMatch(/Security +\$0\.01 +110 tokens/));
});

it.each([
  { key: "ctrl+c", press: ctrlC, goesOn: { because: "closed" } },
  { key: "ctrl+z", press: "\u001a", goesOn: undefined },
])("asks before it quits while a run is at work, and $key decides how that is left", async ({ press, goesOn }) => {
  const { type, sees, workspace } = await open();
  await type("Add multiply to math", enter);
  await sees("Build this?");
  await type(ctrlC);
  await sees("1 run is at work");
  expect(workspace.current().runs[0]!.state).toBe("working");
  await type(press);
  await soon(() => expect(workspace.current().runs[0]!.state).toBe("idle"));
  if (goesOn) expect(workspace.current().runs[0]!.run.goesOn).toMatchObject(goesOn);
  else expect(workspace.current().runs[0]!.run.goesOn).toBeUndefined();
});

it("keeps the idea when it cannot start", async () => {
  const { type, sees, frame } = await open({ problem: "Run claude update." });
  await sees("✗ Claude CLI Run claude update.");
  await type("Add multiply to math", enter);
  await sees("Claude CLI: Run claude update.");
  expect(frame()).toContain("Add multiply to math");
});

it("does not ask a question that no AI can answer, and keeps the words in the box", async () => {
  const { type, sees, frame, workspace } = await open({ problem: "Run claude update." });
  await sees("✗ Claude CLI Run claude update.");
  await type("How does add work?", enter);
  await sees("Your words are still in the box");
  expect(frame()).toContain("How does add work?");
  expect(frame()).not.toContain("Not answered");
  expect(workspace.current().runs).toEqual([]);
});

it("shows the whole text of an error, because its end says what to do", async () => {
  const provider = new ScriptedProvider({ question: [() => { throw new Error(`The agent failed: ${"the tool could not start, ".repeat(6)}so run claude once`); }] });
  const { type, sees } = await open({ provider });
  await type("Why is this here?", enter);
  await sees("so run claude once");
});

it("lays the plan out for reading, with the smaller sections folded", async () => {
  const plan = { ...spec, summary: "Adds `multiply()`, next to **add**.", outOfScope: ["Division"], assumptions: ["Plain numbers"] };
  const { type, click, sees, frame } = await open({ provider: new ScriptedProvider({ spec: [() => ({ spec: plan })] }) });
  await type("Add multiply to math", enter);
  await sees("Build this?");
  expect(frame()).toContain("Adds multiply(), next to add.");
  expect(frame()).toContain("☐ multiply(3, 4) returns 12");
  await type(pageDown);
  await sees("▸ Not included (1)");
  expect(frame()).not.toContain("Division");
  await click("▸ Not included");
  await sees("• Division");
  expect(frame()).not.toContain("Plain numbers");
  // The details have the whole plan.
  await type("d");
  await sees("• Plain numbers");
  await type(pageDown);
  await sees("Tests: node --test");
});

it("always shows the setup command that approving starts, exactly as it runs", async () => {
  const setupCommand = "npm ci && echo `**x**`\nrm cache";
  const plan = { ...spec, summary: "Long. ".repeat(400), setupCommand };
  const { type, sees, frame } = await open({ provider: new ScriptedProvider({ spec: [() => ({ spec: plan })] }) });
  await type("Add multiply to math", enter);
  await sees("Build this?");
  expect(frame()).toContain("↓");
  expect(frame()).toContain("with your normal access: npm ci && echo `**x**`⏎rm cache");
});

it("edits the plan line by line before approving it", async () => {
  const provider = new ScriptedProvider();
  const { type, click, sees, frame, workspace } = await open({ provider });
  await type("Add multiply to math", enter);
  await click("2. Edit it yourself");
  await sees("Summary");
  // The only criterion cannot be removed.
  await type(down, down);
  expect(frame()).not.toContain("remove line");
  await type(enter, " exactly", enter);
  await sees("returns 12 exactly");
  await click("+ add");
  await sees("Type a new line");
  await type("Zero gives zero", enter);
  await sees("Zero gives zero");
  await type(up, "x", "u");
  await sees("returns 12 exactly");
  await type(escape);
  await sees("Build this?");
  expect(frame()).toContain("☐ Zero gives zero");
  expect(workspace.current().runs[0]!.run.spec!.criteria).toEqual([
    { id: "C1", text: "multiply(3, 4) returns 12 exactly" },
    { id: "C2", text: "Zero gives zero" },
  ]);
  await type("1");
  await vi.waitFor(() => expect(provider.count("builder")).toBe(1), { timeout: 60_000 });
  expect(provider.prompt("builder", 0)).toContain("C2: Zero gives zero");
});

it("groups the runs by what they need", async () => {
  const sample = sampleRepo();
  const store = new RunStore(sample.home);
  const runs = [
    ["merged", { stage: "merged" }],
    ["paused", { stage: "build" }],
    ["stopped", { stage: "review", error: "The limit is reached." }],
  ] as const;
  for (const [id, change] of runs) {
    const run = newRun({ id, idea: `Idea ${id}`, repoRoot: sample.repo, baseBranch: "main", home: sample.home });
    await store.save({ ...run, ...change });
  }
  const { workspace, type, sees, frame } = await open({}, sample);
  await sees("Paused 2");
  expect(frame()).not.toContain("How it works");
  expect(frame()).toMatch(/Paused 2\n(.*Idea (paused|stopped).*\n){2}\s*\n\s*Finished 1\n.*✓ Idea merged/);
  // The steps so far, without their names.
  expect(frame()).toMatch(/○ Idea paused +✓●○○○ +Paused/);
  await type("Add multiply to math", enter);
  await sees("Build this?");
  await type(escape);
  await sees("Needs you 1");
  // The first row is the one that needs the user.
  expect(frame().indexOf("Needs you")).toBeLessThan(frame().indexOf("Paused 2"));
});

it("sums up what a run has shown so far, without its details", async () => {
  const { type, sees, frame } = await open();
  await type("Add multiply to math", enter);
  await sees("Build this?");
  await type(enter);
  await sees("Merge into main?");
  await type("1");
  await sees("✓ Merged");
  expect(frame()).toContain("Added multiply.");
  expect(frame()).toMatch(/✓ Acceptance +1 of 1 criteria met/);
});

it("says what stopped the builder, and not that it was built", async () => {
  const needsUser = { problem: "The compiler is missing on this machine.", steps: "Run `install compiler` in a terminal.", command: "" };
  const provider = new ScriptedProvider({ builder: [() => ({ ...buildReport, summary: "I changed no code.", needsUser })] });
  const { type, sees, frame } = await open({ provider });
  await type("Add multiply to math", enter);
  await sees("Build this?");
  await type(enter);
  await sees("This needs you, because no agent can fix it");
  for (const text of ["What the builder found", "The compiler is missing", "What to do", "1. Open a shell there", "2. I have done it, go on"]) expect(frame()).toContain(text);
  await type("5");
  // Nothing brings a cancelled run back, so one key is not enough.
  await sees("Press enter again to cancel the run");
  await type(enter);
  await sees("Cancelled");
  expect(frame()).toContain("What stopped the builder");
  expect(frame()).not.toContain("What was built");
});

it("offers to run a command outside the sandbox, and shows all of it", async () => {
  const command = `echo ready ${"&& echo again ".repeat(15)}&& echo end`;
  const needsUser = { problem: "The packages are missing on this machine.", steps: "", command };
  const provider = new ScriptedProvider({ builder: [() => ({ ...buildReport, summary: "I changed no code.", needsUser }), () => ({ ...buildReport, summary: "Stopped again.", needsUser: { ...needsUser, command: "" } })] });
  const { type, sees, frame, openShell, workspace } = await open({ provider });
  await type("Add multiply to math", enter);
  await sees("Build this?");
  await type(enter);
  await sees("Run this with your normal access?");
  // The bar beside the question goes down along every line.
  expect(frame().replace(/[\s┃]+/g, "")).toContain(command.replace(/\s+/g, ""));
  for (const text of ["What the command can touch", "1. Run it, and go on"]) expect(frame()).toContain(text);
  await type("2");
  await soon(() => expect(openShell).toHaveBeenLastCalledWith(workspace.current().runs[0]!.run.worktree, "this run's copy of the project"));
  await sees("Run this with your normal access?");
  await type("1");
  await sees("This needs you, because no agent can fix it");
});

it("opens the user's shell from any screen, while runs go on", async () => {
  const { type, sees, frame, sample, workspace, openShell, onAttention } = await open();
  await type("Add multiply");
  await type(ctrlS);
  await soon(() => expect(openShell).toHaveBeenLastCalledWith(sample.repo, "the project repo"));
  // What the user was typing is still there.
  await sees("Add multiply");
  let leave = () => {};
  openShell.mockImplementationOnce(() => new Promise<void>((resolve) => (leave = resolve)));
  await type(" to math", enter);
  await sees("Merge");
  await type(ctrlS);
  await soon(() => expect(openShell).toHaveBeenCalledTimes(2));
  await soon(() => expect(onAttention).toHaveBeenCalled());
  expect(workspace.current().runs[0]!.decision?.title).toBe("Build this?");
  leave();
  await sees("Build this?");
  await type(ctrlS);
  await soon(() => expect(openShell).toHaveBeenLastCalledWith(workspace.current().runs[0]!.run.worktree, "this run's copy of the project"));
  await type(escape, escape, "\t");
  await sees("Every run goes through these steps");
  // Without ctrl, this key is for the safeguards.
  await type(ctrlS);
  await soon(() => expect(openShell).toHaveBeenLastCalledWith(sample.repo, "the project repo"));
  await sees("Every run goes through these steps");
  expect(frame()).not.toContain("Setup ›");
});

it("shows the shell below agentx, and gives the keys to the one that the user clicks", async () => {
  const shells = new Shells({ shell: "/bin/sh", onBell: () => {} });
  const { type, click, sees, frame, resize, openShell, sample } = await open({}, undefined, { shells });
  resize(100, 40);
  await type("Add multiply", ctrlS);
  await sees("Your shell in the project repo");
  // Both are on screen.
  expect(frame()).toContain("Add multiply");
  shells.take("echo here: $PWD\r");
  await sees(`here: ${sample.repo}`);
  expect(frame().split("\n")).toHaveLength(40);
  // The folder is too long for the title, which must not take a row from the shell.
  resize(60, 40);
  shells.take("clear; seq 30 60\r");
  await sees("\n60\n");
  const rows = frame().split("\n").map((row) => row.trim());
  const title = rows.findIndex((row) => row.includes("Your shell"));
  expect(rows.slice(title + 1, title + 19)).toEqual(Array.from({ length: 18 }, (_, row) => String(43 + row)));
  resize(100, 40);
  shells.take("clear; echo here: $PWD\r");
  await sees(`here: ${sample.repo}`);
  await click("Add multiply");
  await sees("ctrl+s type here");
  expect(shells.take("x")).toBe(false);
  await click("here: ");
  await sees("ctrl+s hide");
  shells.take(shellKey);
  await soon(() => expect(frame()).not.toContain("Your shell"));
  await type(ctrlS);
  await sees(`here: ${sample.repo}`);
  shells.take("exit\r");
  await soon(() => expect(frame()).not.toContain("Your shell"));
  expect(openShell).not.toHaveBeenCalled();
  shells.close();
});

it("says why a shell did not open", async () => {
  const { type, sees, openShell } = await open();
  openShell.mockRejectedValueOnce(new UserError("Your shell zsh did not start"));
  await type(ctrlS);
  await sees("✗ Your shell zsh did not start");
});

it("leaves out whole keys when not all of them fit", async () => {
  const { sees, resize, frame } = await open();
  await sees("ctrl+c quit");
  resize(70, 30);
  await soon(() => expect(frame()).not.toContain("ctrl+s"));
  // The way out stays.
  expect(frame().trimEnd()).toMatch(/ctrl\+c quit$/);
});

it("lets the user choose in Setup how strictly commands are limited", async () => {
  const sample = sampleRepo();
  write(sample.repo, { "agentx.config.json": '{ "sandbox": { "allowedDomains": ["example.com"] } }' });
  const { type, click, sees, frame } = await open({}, sample);
  await type("\t");
  await sees("normal, after a safety check");
  await click("normal, after a safety check");
  await sees("How should agents run commands in this project?");
  await type("2");
  await sees("strict, in a sandbox");
  expect(frame()).not.toContain("How should agents run commands");
  expect(JSON.parse(readFileSync(join(sample.repo, "agentx.config.json"), "utf8"))).toEqual({ sandbox: { allowedDomains: ["example.com"], enabled: true } });
});

it("lists the commands that always run in Setup, and takes one back", async () => {
  const sample = sampleRepo();
  const store = new RunStore(sample.home);
  for (const command of ["npm ci", "cargo fetch"]) await store.setAllowed(sample.repo, command, true);
  const { type, click, sees } = await open({}, sample);
  await type("\t");
  await click("Always allowed");
  await sees("Which command should agentx ask about again?");
  await sees("2. npm ci");
  await type("2");
  await sees("agentx asks again before it runs npm ci.");
  expect(await store.allowed(sample.repo)).toEqual(["cargo fetch"]);
});

it("folds older finished runs", async () => {
  const sample = sampleRepo();
  const store = new RunStore(sample.home);
  for (let index = 1; index <= 5; index += 1) {
    const run = newRun({ id: `run-${index}`, idea: `Idea ${index}`, repoRoot: sample.repo, baseBranch: "main", home: sample.home });
    await store.save({ ...run, createdAt: `2026-01-0${index}T00:00:00Z`, stage: "merged" });
  }
  const { workspace, click, sees, frame } = await open({}, sample);
  await workspace.refresh();
  await sees("▸ 2 more finished");
  expect(frame()).toContain("Idea 5");
  expect(frame()).not.toContain("Idea 2");
  await click("2 more finished");
  await sees("Idea 1");
});

it("archives a run, brings it back, and deletes it after asking", async () => {
  const sample = sampleRepo();
  const store = new RunStore(sample.home);
  for (const [index, idea] of ["Old idea", "New idea"].entries()) {
    const run = newRun({ id: `run-${index}`, idea, repoRoot: sample.repo, baseBranch: "main", home: sample.home });
    await store.save({ ...run, createdAt: `2026-01-0${index + 1}T00:00:00Z`, stage: "merged" });
  }
  const { workspace, type, click, sees, frame } = await open({}, sample);
  await workspace.refresh();
  await sees("Old idea");
  await type(down);
  await type("a");
  await sees("▸ 1 archived");
  expect(frame()).not.toContain("New idea");
  await click("1 archived");
  await sees("New idea");
  await type(down, down);
  await click("bring back");
  await sees("The run is back in your list.");
  expect(frame()).not.toContain("1 archived");
  // The first choice keeps the run.
  await type(escape, down, "x");
  await sees("Delete this run?");
  expect(frame()).toContain("already merged into main");
  await type(enter);
  await sees("What do you want to build?");
  expect(await store.list(sample.repo)).toHaveLength(2);
  await type("x");
  await click("Delete it for good");
  await sees("Deleted.");
  expect((await store.list(sample.repo)).map(({ idea }) => idea)).toEqual(["Old idea"]);
  expect(frame()).toContain("› ✓ Old idea");
});

it("finds runs and notes in their folders, and moves a run to another one", async () => {
  const sample = sampleRepo();
  const store = new RunStore(sample.home);
  for (const [id, title, category] of [["csv", "Add CSV export", "reports"], ["login", "Fix the login", "login"]] as const) {
    const run = newRun({ id, idea: `${title} please`, repoRoot: sample.repo, baseBranch: "main", home: sample.home });
    await store.save({ ...run, stage: "merged", spec: { ...spec, title, category, summary: `For ${id} customers` } });
  }
  write(sample.repo, { ".agentx/memory/reports/semicolons.md": "Excel customers need them." });
  const { workspace, type, click, sees, frame, openEditor } = await open({}, sample);
  await workspace.refresh();
  await sees("Add CSV export");
  await type("\u0006");
  await sees("▸ reports  1 run, 1 note");
  expect(frame()).not.toContain("Add CSV export");
  await click("▸ reports");
  await sees("Add CSV export");
  await sees("✎ semicolons");
  expect(frame()).not.toContain("Fix the login");

  await type("customers");
  await sees("Fix the login");
  expect(frame()).toContain("For csv customers");
  await type(" excel");
  await vi.waitFor(() => expect(frame()).not.toContain("Fix the login"));
  await type(enter);
  await soon(() => expect(openEditor).toHaveBeenLastCalledWith(join(sample.repo, ".agentx/memory/reports/semicolons.md")));

  await type(...Array(15).fill(backspace), "login", enter);
  await sees("move to folder");
  await type("m", "Sign In", enter);
  await sees("Moved.");
  await type(escape);
  // The search is still there.
  await sees("sign-in  1 run");
  expect((await store.load("login")).spec!.category).toBe("sign-in");
  await type(escape);
  await sees("What do you want to build?");
});

it("can click a part of the screen from the moment it is drawn", async () => {
  const mouse = new Mouse();
  const click = () => mouse.emit({ kind: "click", x: 0, y: 0 });
  const onClick = vi.fn();
  function Unfolding() {
    const [isOpen, setIsOpen] = useState(false);
    return (
      <Clickable key={String(isOpen)} onClick={isOpen ? onClick : () => setIsOpen(true)}>
        <Text>{isOpen ? "Cost" : "Details"}</Text>
      </Clickable>
    );
  }
  const app = render(
    <MouseContext value={mouse}>
      <Unfolding />
    </MouseContext>,
  );
  const draw = app.stdout.write;
  app.stdout.write = (frame: string) => {
    draw(frame);
    if (frame.includes("Cost") && onClick.mock.calls.length === 0) queueMicrotask(click);
  };
  click();
  await vi.waitFor(() => expect(onClick).toHaveBeenCalled());
});

it("takes mouse reports out of what is typed, also when they arrive in pieces", () => {
  const terminal = new PassThrough() as unknown as NodeJS.ReadStream;
  const output = new PassThrough();
  const mouse = new Mouse();
  const events: MouseEvent[] = [];
  mouse.listen((event) => events.push(event));
  const input = new TerminalInput(terminal, output as unknown as NodeJS.WriteStream, mouse);
  input.start();
  for (const chunk of ["a\u001b[<0;5;3M\u001b[<0;5;3mb", "\u001b[<64;", "1;1Mc", "\u001b[A"]) terminal.emit("data", chunk);
  input.stop();
  expect(input.read().toString()).toBe("abc\u001b[A");
  expect(events).toEqual([
    { kind: "click", x: 4, y: 2 },
    { kind: "wheelUp", x: 0, y: 0 },
  ]);
  // The terminal gets its own mouse back.
  expect(output.read().toString()).toMatch(/\[\?1006l\u001b\[\?1002l$/);
});

it("asks the terminal for its colours, and keeps the answers out of what is typed", async () => {
  const terminal = Object.assign(new PassThrough(), { setRawMode: vi.fn() });
  const output = new PassThrough();
  const input = new TerminalInput(terminal as unknown as NodeJS.ReadStream, output as unknown as NodeJS.WriteStream, new Mouse());
  input.start();
  const asked = input.askColors(60_000);
  expect(output.read().toString()).toContain("\u001b]10;?\u0007\u001b]11;?");
  for (const chunk of ["a\u001b]1", "0;rgb:1111/11", "11/1111\u0007\u001b]11;rgb:ffff/ff", "ff/ffff\u001b", "\\\u001b[?62;", "4cb"]) terminal.emit("data", chunk);
  expect(await asked).toEqual({ text: "rgb:1111/1111/1111", background: "rgb:ffff/ffff/ffff" });
  // A terminal that does not know the question still says what it is.
  const askedAgain = input.askColors(60_000);
  terminal.emit("data", "c\u001b[?1;2c");
  expect(await askedAgain).toEqual({});
  // One that is late has no effect.
  expect(await input.askColors(1)).toEqual({});
  terminal.emit("data", "\u001b]11;rgb:0000/0000/0000\u0007d");
  expect(input.read().toString()).toBe("abcd");
});

it("gives the terminal its own colours back, also while an editor has it", async () => {
  const terminal = Object.assign(new PassThrough(), { setRawMode: vi.fn() });
  const output = new PassThrough();
  const input = new TerminalInput(terminal as unknown as NodeJS.ReadStream, output as unknown as NodeJS.WriteStream, new Mouse());
  const written = () => output.read()?.toString() ?? "";
  const colors = (text: string, background: string) => `\u001b]10;${text}\u0007\u001b]11;${background}\u0007`;
  const soft = colors(softSurface.text, softSurface.background);
  input.start();
  // Without knowing the old colours, none are changed.
  input.setSurface(softSurface);
  input.giveBackColors();
  expect(written()).not.toContain("]11;");
  const asked = input.askColors(60_000);
  terminal.emit("data", "\u001b]10;rgb:cc/cc/cc\u0007\u001b]11;rgb:1c/1d/1f\u0007\u001b[?1;2c");
  await asked;
  written();
  input.setSurface(softSurface);
  expect(written()).toBe(soft);
  input.stop();
  expect(written()).toContain(colors("rgb:cc/cc/cc", "rgb:1c/1d/1f"));
  input.start();
  expect(written()).toContain(soft);
  input.giveBackColors();
  expect(written()).toBe(colors("rgb:cc/cc/cc", "rgb:1c/1d/1f"));
});

it("reads keys again after something else had the terminal", async () => {
  const terminal = new PassThrough();
  const input = new TerminalInput(terminal as unknown as NodeJS.ReadStream, new PassThrough() as unknown as NodeJS.WriteStream, new Mouse());
  input.start();
  input.stop();
  input.start();
  terminal.write("a");
  await vi.waitFor(() => expect(input.read()?.toString()).toBe("a"));
});

it("wraps long lines without losing words, and drops control characters", () => {
  const text = "- one two three four five";
  expect(wrap(text, 12)).toEqual(["- one two", "  three four", "  five"]);
  expect(wrap("abcdefghij", 4).join("")).toBe("abcdefghij");
  expect(wrap("a\u001b[2Jb", 20)).toEqual(["a[2Jb"]);
});

it("says how long ago in one unit", () => {
  const now = Date.parse("2026-01-02T00:00:00Z");
  expect(["2026-01-01T23:59:40Z", "2026-01-01T23:15:00Z", "2026-01-01T03:00:00Z", "2025-12-30T00:00:00Z"].map((d) => age(d, now))).toEqual([
    "now",
    "45m",
    "21h",
    "3d",
  ]);
});

it("proposes a size with an estimate, and lets the user change it with the approval", async () => {
  const met = { summary: "Fine", findings: [], criteria: [{ id: "C1", met: true, evidence: "math.js:2" }] };
  const provider = new ScriptedProvider({ reviewer: [() => met] });
  const { type, click, sees, frame, workspace } = await open({ provider });
  await type("Add multiply to math", enter);
  await sees("Build this?");
  expect(frame()).toMatch(/Size +Small +Medium +Large +about 350k tokens in all, a first guess/);
  expect(frame()).toContain("writes and runs acceptance tests");
  await type(right);
  await sees("about 1.0M tokens");
  await click("Small ");
  await sees("about 100k tokens");
  expect(frame()).toContain("no docs step");
  // Reading the details does not undo the choice.
  await type("d");
  await sees("Medium run: it needs a test of its own");
  await type("d");
  await sees("about 100k tokens");
  await type(enter);
  await sees("Merge into main?");
  expect(frame()).toContain("✓ Review: No problems found, 1 of 1 criteria met");
  expect(provider.count("tester")).toBe(0);
  const { run, activity } = workspace.current().runs[0]!;
  expect(run.spec!.size).toBe("small");
  expect(activity.some(({ line }) => line === "Approve and build, as a small run")).toBe(true);
  await type("d", left);
  await sees("Expected when you approved the plan: about 100k tokens");
});

it("goes from an idea to its tasks and back, and changes them", async () => {
  const task = (id: string, title: string, after: string[] = []) => ({ id, title, goal: `Goal of ${title}`, doneWhen: "It works", criteria: id === "T1" ? ["C1"] : [], files: [], after });
  const plan = { ...spec, tasks: [task("T1", "Write the format"), task("T2", "Add the button", ["T1"]), task("T3", "Add the menu", ["T1"])] };
  let finish = () => {};
  const held = new Promise<void>((resolve) => (finish = resolve));
  const provider = new ScriptedProvider({
    spec: [() => ({ spec: plan })],
    builder: [async ({ cwd }) => (await held, writeFileSync(join(cwd, "math.js"), good), buildReport), () => buildReport],
  });
  const { type, click, sees, frame, workspace } = await open({ provider });
  await type("Add multiply to math", enter);
  await sees("Build this?");
  await type(pageDown);
  await sees("Built in 3 tasks");
  await sees("T2 Add the button (after T1)");
  await type(enter);
  await sees("0 of 3 done");
  await sees("Building, task 1 of 3");
  await type("t");
  await sees("3 open tasks");
  expect(frame()).toMatch(/T1 Write the format +Working/);
  expect(frame()).toMatch(/T2 Add the button +After T1/);
  // What is being built stays as it is.
  await type(down);
  expect(frame()).toContain("Goal of Write the format");
  expect(frame()).not.toContain("x remove");
  await type(down, "d");
  await sees("Moved T2.");
  await type("e", enter, " now", enter, escape);
  await sees("Add the button now");
  await click("a add task");
  await sees("What else does this idea need?");
  await type("Also add a shortcut", enter);
  await sees("T4 Also add a shortcut");
  await type("x");
  await sees("Press x again");
  await type("x");
  await soon(() => expect(workspace.current().runs[0]!.run.tasks!.map(({ id }) => id)).toEqual(["T1", "T3", "T4"]));
  await type(enter);
  await sees("0 of 3 done");
  await type(escape);
  await sees("Backlog");
  finish();
  // Three builds and all the checks can take longer than one wait on a busy machine, so each step has its own.
  for (const id of ["T1", "T3", "T4"]) await soon(() => expect(frame()).toMatch(new RegExp(`✓ ${id} .* Done`)));
  await sees("Ready to merge");
  await type(escape);
  await sees("What do you want to build?");
}, 120_000);

it("keeps an idea for later and starts it from the backlog", async () => {
  const { type, click, sees, frame, workspace } = await open();
  await type("\u0014");
  await sees("Nothing here yet.");
  await type("n", "Add multiply", enter);
  await sees("Kept for later. Press p on it");
  await type("e", " to math", enter);
  await sees("Add multiply to math");
  await type(escape);
  await click("1 idea for later, in the backlog");
  await type("p");
  await sees("Plan ready for you");
  expect(frame()).not.toContain("Kept for later");
  expect(workspace.current().runs).toHaveLength(1);
  await type(enter);
  await sees("Build this?");
});

it("puts an idea in the backlog when the user says so", async () => {
  const provider = new ScriptedProvider({ coordinator: [() => pass("Add a dark mode", { as: "later", project: "repo" })] });
  const { type, sees, frame } = await open({ provider });
  await type("some day we want a dark mode, put it in the backlog", enter);
  await sees("Kept for later in the backlog of repo.");
  await sees("idea for later");
  expect(frame()).toMatch(/Add a dark mode +Kept for later/);
});

const settingsIn = (repo: string) => JSON.parse(readFileSync(join(repo, "agentx.config.json"), "utf8"));
/** What a new settings file starts with. */
const defaults = configSchema.parse({});
const lintedFiles = {
  "package.json": JSON.stringify({ type: "module", scripts: { test: "node --test", lint: "eslint ." } }),
  "math.js": "export const add = (a, b) => a + b;\n",
  "src/payments/card.js": "",
};

it("sets a project up the first time on one screen, with one enter", async () => {
  const sample = sampleRepo(lintedFiles);
  const { type, sees, frame } = await open({}, sample, { isFirstTime: true });
  for (const line of ["AI: Claude", "Tests: npm test", "Also has to pass: npm run lint", "Practice merging: off"]) expect(frame()).toContain(line);
  expect(frame()).toContain("You approve every plan and every merge.");
  expect(frame()).toContain("› 1. Save this");
  // Nothing happens before this.
  expect(existsSync(join(sample.repo, "agentx.config.json"))).toBe(false);
  await type(enter);
  await sees("Saved in agentx.config.json.");
  await sees("What do you want to build?");
  expect(settingsIn(sample.repo)).toEqual({ ...defaults, testCommand: "npm test", checks: [{ name: "Lint", command: "npm run lint" }] });
});

it("turns practice merging on in the setup, for those who want it", async () => {
  const sample = sampleRepo(lintedFiles);
  const { type, click, sees, frame } = await open({}, sample, { setup: true });
  await click("Practice merging: off");
  await sees("Should agentx practise merging?");
  await click("Yes, practise");
  await sees("Which changes could go through without you?");
  await type(enter);
  await sees("Which files do you always want to see first?");
  expect(frame()).toMatch(/✓ src\/payments\/ +payments, 1 file/);
  await type(enter);
  await sees("Practice merging: on, for small runs, up to 200 changed lines, no new packages");
  await type(enter);
  await sees("Saved in");
  expect(settingsIn(sample.repo)).toMatchObject({ autoMerge: { mode: "practice", sizes: ["small"], maxChangedLines: 200, newDependencies: false, alwaysAsk: ["src/payments/**"] } });
});

it("asks about every setting one by one, and keeps what counts now with enter", async () => {
  const sample = sampleRepo(lintedFiles);
  write(sample.repo, { "agentx.config.json": JSON.stringify({ memory: false, tokenMargin: 30 }) });
  const { type, click, sees, frame } = await open({ tools: ["claude", "codex"] }, sample, { setup: true });
  await click("Go through every setting, one by one");
  await sees("question 1 of 13");
  await type(enter);
  // Nothing goes to a second AI because of a quick enter.
  await sees("when a usage limit is reached?");
  expect(frame()).toMatch(/› 2\. agentx asks you/);
  await type(enter);
  await sees("How are your tests run?");
  await click("With another command");
  await sees("Type your answer");
  await type("make check", enter);
  await sees("What else has to pass");
  await type(escape);
  await sees("How are your tests run?");
  // What was typed before stays the answer.
  expect(frame()).toMatch(/› 2\. make check/);
  await type(enter);
  await sees("What else has to pass");
  await type(enter);
  await sees("How should agents run commands");
  expect(frame()).toMatch(/› 1\. Normal: .*/);
  await type(enter);
  await sees("Should tests be written before the code?");
  await type(enter);
  await sees("keep your documentation up to date?");
  await click("2. No");
  await sees("remember decisions and lessons");
  expect(frame()).toMatch(/› 2\. No/);
  await type(enter);
  await sees("Where should your open ideas");
  await type(enter);
  await sees("How many builders");
  await click("Up to 5");
  await sees("uses many tokens?");
  expect(frame()).toContain("› 6. 30, as it is now");
  await type(enter);
  await sees("How should a change be merged?");
  await type(enter);
  await sees("Should agentx practise merging?");
  await type(enter);
  await sees("Set up agentx for repo?");
  for (const line of ["Tests: make check", "Docs writer: off", "Notes for later runs: off", "Builders at the same time: 5", "Asks past the token estimate: 30"]) expect(frame()).toContain(line);
  expect(frame()).not.toContain("Backlog:");
  expect(settingsIn(sample.repo)).toEqual({ memory: false, tokenMargin: 30 });
  await type(enter);
  await sees("Saved in");
  expect(settingsIn(sample.repo)).toEqual({
    ...defaults,
    models: undefined,
    coverageTarget: undefined,
    memory: false,
    tokenMargin: 30,
    docs: false,
    builders: 5,
    testCommand: "make check",
    checks: [{ name: "Lint", command: "npm run lint" }],
    sandbox: { enabled: false },
  });
});

it("asks about the rules for practice mode only once it is on", async () => {
  const sample = sampleRepo(lintedFiles);
  const { type, click, sees } = await open({}, sample, { setup: true });
  await click("Go through every setting, one by one");
  for (let at = 1; at < 12; at += 1) {
    await sees(`question ${at} of 12`);
    await type(enter);
  }
  await sees("Should agentx practise merging?");
  await click("Yes, practise");
  await sees("question 13 of 14");
  await type(enter);
  await sees("question 14 of 14");
  await sees("Which files do you always want to see first?");
  await type(escape, escape);
  await sees("question 12 of 14");
  await click("No, only ask me");
  await sees("Set up agentx for repo?");
  await type(enter);
  await sees("Saved in");
  // The files that agentx would have protected are only saved with practice mode.
  expect(settingsIn(sample.repo)).toEqual({ ...defaults, testCommand: "npm test", checks: [{ name: "Lint", command: "npm run lint" }] });
});

it("still suggests what it found when the settings file only has the defaults", async () => {
  const sample = sampleRepo(lintedFiles);
  write(sample.repo, { "agentx.config.json": JSON.stringify(defaults) });
  const { type, sees, frame } = await open({ tools: ["codex"] }, sample, { seesHints: true });
  await sees("✦ agentx is not set up for this project yet");
  await type(ctrlG);
  await sees("Set up agentx for repo?");
  for (const line of ["AI: Codex", "Also has to pass: npm run lint", "Practice merging: off"]) expect(frame()).toContain(line);
  await type(enter);
  await sees("Saved in");
  expect(settingsIn(sample.repo)).toEqual({ ...defaults, runWith: { default: "codex" }, testCommand: "npm test", checks: [{ name: "Lint", command: "npm run lint" }] });
});

it("lets the user choose in the setup what happens at a usage limit when there are two AI tools", async () => {
  const { type, click, sees, frame, sample } = await open({ tools: ["claude", "codex"] }, sampleRepo(), { setup: true });
  await click("At a usage limit: agentx asks you");
  await sees("when a usage limit is reached?");
  expect(frame()).toContain("1. The other AI takes over");
  expect(frame()).toContain("both get to see the code");
  expect(frame().replace(/[\s┃]+/g, " ")).toContain("Codex is still experimental in agentx.");
  await type(enter);
  await sees("At a usage limit: the other AI takes over");
  await type(enter);
  await sees("Saved in");
  expect(settingsIn(sample.repo)).toMatchObject({ ifLimitReached: ["claude", "codex"] });
});

it("changes the AI of a step, and what happens at a usage limit", async () => {
  const { type, click, sees, frame, sample } = await open({ tools: ["claude", "codex"] });
  await type("\t");
  await soon(() => expect(frame()).toMatch(/Build +Builder +Claude sonnet/));
  await type(down, down, "a");
  await sees("Which AI should the builder work with?");
  expect(frame()).toContain("Claude (sonnet), as it is now");
  expect(frame()).toContain("Codex is still experimental in agentx.");
  await click("Codex (gpt-6.3-astra)");
  await soon(() => expect(frame()).toMatch(/Build +Builder +Codex gpt-6.3-astra/));
  expect(settingsIn(sample.repo)).toEqual({ ...defaults, runWith: { default: "claude", builder: "codex" }, models: { builder: "opus" } });
  expect(frame()).toMatch(/Usage limits +agentx asks you/);
  await click("Usage limits");
  await sees("when a usage limit is reached?");
  await type(escape);
  await sees("Every run goes through these steps");
  await click("Usage limits");
  await click("The run pauses");
  await soon(() => expect(frame()).toMatch(/Usage limits +the run pauses/));
  expect(settingsIn(sample.repo)).toMatchObject({ ifLimitReached: [] });
});

it("changes the default AI from Setup and keeps the AI chosen for individual agents", async () => {
  const sample = sampleRepo();
  write(sample.repo, { "agentx.config.json": JSON.stringify({ runWith: { reviewer: "claude" }, models: { builder: "opus" } }) });
  const { type, click, sees, frame } = await open({ tools: ["claude", "codex"] }, sample);
  await type("\t");
  await soon(() => expect(frame()).toMatch(/Default AI +Claude/));
  await click("Default AI");
  await sees("Which AI should agents use by default?");
  await click("Codex (experimental)");
  await soon(() => expect(frame()).toMatch(/Default AI +Codex/));
  expect(frame()).toMatch(/Build +Builder +Codex gpt-6.3-astra/);
  expect(frame()).toMatch(/Review +Reviewer +Claude opus/);
  expect(settingsIn(sample.repo)).toMatchObject({ runWith: { default: "codex", reviewer: "claude" }, models: { builder: "opus" } });
});

it("shows which AI took over when a usage limit is reached", async () => {
  let finish = () => {};
  const until = new Date(Date.now() + 3_600_000).toISOString();
  const usedUp = () => {
    throw new LimitReached("Used up.", { runWith: "claude", until, says: "You've hit your 5-hour limit" });
  };
  const provider = new ScriptedProvider({
    builder: [usedUp, ({ cwd }) => new Promise((resolve) => (finish = () => (write(cwd, { "math.js": good }), resolve(buildReport))))],
  });
  const { type, sees, frame } = await open({ provider });
  await type("Add multiply to math", enter);
  await sees("Build this?");
  await type(enter);
  await sees("Go on with Codex?");
  expect(frame()).toContain("What it has done so far stays.");
  await type(enter);
  await sees("The builder works with Codex (gpt-6.2-sol). The usage limit of Claude is reached until");
  finish();
  await sees("Merge into main?");
  await type("d", left);
  await sees("By AI");
  await type(pageDown);
  expect(frame()).toMatch(/Codex +\$0\.0\d/);
  await type(left, left);
  await sees("Worked with Claude (opus)");
});

it("lets the user skip the setup for good, and find it again", async () => {
  const { type, click, sees, projects, sample } = await open({}, sampleRepo(), { isFirstTime: true });
  await click("Skip it");
  await sees("What do you want to build?");
  expect(existsSync(join(sample.repo, "agentx.config.json"))).toBe(false);
  await soon(() => expect(JSON.parse(readFileSync(join(sample.home, "projects.json"), "utf8"))[0]).toMatchObject({ path: sample.repo, sawSetup: true }));
  expect((await projects.open(sample.repo)).isFirstTime).toBe(false);
  await type("\t");
  await click("Guided setup");
  await sees("Set up agentx for repo?");
});

it("takes other answers in the setup, and goes back", async () => {
  const sample = sampleRepo(lintedFiles);
  write(sample.repo, { "agentx.config.json": JSON.stringify({ docs: false, checks: [{ name: "Size", command: "npm run size", after: "test" }], runWith: { reviewer: "claude" } }) });
  const { type, click, sees, frame } = await open({ tools: ["codex"] }, sample, { setup: true });
  // The only one that is signed in.
  await click("AI: Codex");
  await sees("Which AI should do the work?");
  expect(frame()).toContain("Claude, once you have installed it");
  expect(frame()).toContain("Codex (experimental)");
  await type(escape);
  await click("Tests: npm test");
  await click("With another command");
  await sees("Type your answer");
  await type("make check", enter);
  await sees("Tests: make check");
  await click("Also has to pass: npm run size");
  await sees("What else has to pass");
  expect(frame()).toMatch(/✓ npm run size +Size/);
  expect(frame()).toMatch(/○ npm run lint +Lint/);
  await click("+ another command");
  await sees("A command, such as");
  await type("make test", enter);
  await sees("✓ make test");
  await type(enter);
  await sees("Also has to pass: npm run size, make test");
  await type(enter);
  await sees("Saved in");
  expect(settingsIn(sample.repo)).toEqual({
    docs: false,
    checks: [{ name: "Size", command: "npm run size", after: "test" }, { name: "Make test", command: "make test" }],
    runWith: { reviewer: "claude", default: "codex" },
    testCommand: "make check",
  });
});

it("changes the safeguards one by one", async () => {
  const sample = sampleRepo(lintedFiles);
  const { type, click, sees, frame } = await open({}, sample);
  await type("\t", "s");
  await sees("Practice mode");
  await type(enter);
  await soon(() => expect(frame()).toMatch(/Practice mode +on/));
  await click("Size of the run");
  await sees("only small and medium");
  await click("Changed lines");
  await sees("The most changed lines");
  await type("many", enter);
  await sees("Type a number");
  await click("Changed lines");
  await sees("The most changed lines");
  await type("50", enter);
  await sees("at most 50");
  await type("a");
  await sees("A folder or file, such as");
  await type("src/payments", enter);
  await soon(() => expect(frame()).toMatch(/› src\/payments\/ +1 file/));
  await type("a");
  await sees("A folder or file, such as");
  await type("../other", enter);
  await sees("Name a folder or a file inside the project");
  await type("a");
  await sees("A folder or file, such as");
  await type("src/later/", enter);
  await soon(() => expect(frame()).toMatch(/src\/later\/ +no files yet/));
  await type("x");
  await soon(() => expect(frame()).not.toContain("src/later"));
  await type("c");
  await sees("A command, such as");
  await type("npm run lint", enter);
  await soon(() => expect(frame()).toMatch(/› Lint +npm run lint/));
  expect(settingsIn(sample.repo)).toEqual({
    ...defaults,
    checks: [{ name: "Lint", command: "npm run lint" }],
    autoMerge: { mode: "practice", sizes: ["small", "medium"], maxChangedLines: 50, newDependencies: false, alwaysAsk: ["src/payments/**"] },
  });
  await type("x");
  await soon(() => expect(settingsIn(sample.repo).checks).toEqual([]));
  await type(escape);
  await sees("practice mode");
});

it("offers what a project lacks, and changes nothing before the user agrees", async () => {
  const sample = sampleRepo(lintedFiles);
  const autoMerge = { mode: "practice" };
  write(sample.repo, { "agentx.config.json": JSON.stringify({ autoMerge }) });
  const provider = new ScriptedProvider();
  const { type, click, sees, frame } = await open({ provider }, sample);
  await sees("✦ Nothing protects src/payments/");
  await type(ctrlG);
  await sees("Always see changes to these files first?");
  expect(frame()).toContain("✓ A change to src/payments/ always waits for you (1 file)");
  expect(settingsIn(sample.repo)).toEqual({ autoMerge });
  await type(enter);
  await sees("Saved in agentx.config.json.");
  expect(settingsIn(sample.repo).autoMerge.alwaysAsk).toEqual(["src/payments/**"]);

  await click("npm run lint does not have to pass before a merge");
  await sees("Run this command in every run?");
  await click("Do not suggest this again");
  await sees("What do you want to build?");
  await soon(() => expect(frame()).not.toContain("✦"));
  expect(settingsIn(sample.repo).checks).toBeUndefined();
  await soon(() => expect(JSON.parse(readFileSync(join(sample.home, "projects.json"), "utf8"))[0].hiddenHints).toContain("command npm run lint"));
  expect(provider.calls).toEqual([]);
});

it("has agents add tests to a project that has none, once the user agrees", async () => {
  const sample = sampleRepo({ "a.js": "", "b.js": "", "c.js": "" });
  const { type, sees, frame, workspace } = await open({}, sample);
  await sees("✦ agentx found no tests here");
  await type(ctrlG);
  await sees("Let agents add tests?");
  expect(workspace.current().runs).toEqual([]);
  await type(enter);
  await sees("Build this?");
  expect(workspace.current().runs[0]!.run.idea).toMatch(/^Add tests to this project/);
  await type(escape);
  await sees("What do you want to build?");
  await soon(() => expect(frame()).toContain("Needs you 1"));
  expect(frame()).not.toContain("✦");
});

it("leads to the guided setup from a project that never saw it", async () => {
  const sample = sampleRepo(lintedFiles);
  write(sample.repo, { "agentx.config.json": "{}" });
  const { type, sees, frame } = await open({}, sample, { seesHints: true });
  await sees("✦ agentx is not set up for this project yet");
  await type(ctrlG);
  await sees("Set up agentx for repo?");
  await type(escape);
  await sees("What do you want to build?");
  await soon(() => expect(frame()).not.toContain("not set up"));
});

it("takes a rule in the user's own words, and saves it once they agree", async () => {
  const sample = sampleRepo(lintedFiles);
  const provider = new ScriptedProvider({
    coordinator: [() => asRule("never merge payment changes without me", "repo"), () => asRule("at most 500 lines", "repo")],
    rules: [() => rule({ answer: "Payment changes should wait for you.", protect: ["src/payments"] }), () => rule({ maxChangedLines: 500 })],
  });
  const { type, sees, frame } = await open({ provider }, sample);
  await type("never merge payment changes without me", enter);
  await sees("Save this rule?");
  expect(frame()).toContain("Payment changes should wait for you.");
  expect(frame()).toContain("✓ A change to src/payments/ always waits for you (1 file)");
  expect(frame()).toContain("This counts once practice mode is on.");
  expect(existsSync(join(sample.repo, "agentx.config.json"))).toBe(false);
  await type(enter);
  await sees("Saved in agentx.config.json.");
  // The answer says so too, a moment before the home screen is back.
  await sees("What do you want to build?");
  expect(settingsIn(sample.repo).autoMerge.alwaysAsk).toEqual(["src/payments/**"]);

  await type("allow 500 lines", enter);
  await sees("Less careful than now");
  expect(frame()).toContain("at most 500. Now: at most 200");
  await type("3");
  await sees("What do you want to build?");
  expect(settingsIn(sample.repo).autoMerge.maxChangedLines).toBe(200);
});

it("shows how practice mode did, and opens what it got wrong", async () => {
  const sample = sampleRepo();
  const store = new RunStore(sample.home);
  const at = "2026-12-28T10:00:00.000Z";
  const run = newRun({ id: "add-1", idea: "Add multiply", repoRoot: sample.repo, baseBranch: "main", home: sample.home });
  await store.save({ ...run, stage: "merged", trials: [{ at, wouldMerge: true, reasons: [], decided: "change" }, { at, wouldMerge: true, reasons: [], decided: "merge" }] });
  const { type, click, sees, frame } = await open({ store }, sample);
  await type("\t", "s");
  await sees("How practice mode did so far");
  expect(frame()).toMatch(/Would have merged +2, and you merged 1 of them without a change/);
  expect(frame()).toMatch(/Would have waited +none/);
  await click("it would have merged this, but you asked for a change");
  await sees("✓ Merged");
});

it("says where the backlog is, and leaves the ideas of others alone", async () => {
  const sample = sampleRepo();
  const theirs = join(sample.root, "theirs");
  git(sample.root, "clone", "--quiet", sample.origin, theirs);
  git(theirs, "checkout", "--quiet", "--orphan", "agentx/backlog");
  writeFileSync(join(theirs, "wish-list.md"), "---\nstatus: started\nwith: Alex\n---\n# Keep a wish list\n\n## Tasks\n\n- [x] **T1** Save the list\n- [ ] **T2** Show the list (after T1)\n");
  git(theirs, "add", "--all");
  git(theirs, "commit", "--quiet", "--message", "An idea");
  git(theirs, "push", "--quiet", "origin", "agentx/backlog");
  const { type, sees, frame } = await open({ isShared: true }, sample);
  await type("\u0014");
  await sees("In your repository, on the branch agentx/backlog");
  await sees("With Alex");
  expect(frame()).toMatch(/T1 Save the list +Done/);
  expect(frame()).toMatch(/T2 Show the list +Not done yet/);
  expect(frame()).not.toContain("a add task");
  await type(enter);
  expect(frame()).toContain("With Alex");
});

const isShared = "undecided";
const isPushed = ({ origin }: { origin: string }) => git(origin, "branch", "--list", "agentx/backlog") !== "";

it("asks once where ideas are kept, before the first one leaves this computer", async () => {
  const sample = sampleRepo();
  const { type, click, sees, frame, workspace } = await open({ isShared }, sample);
  await type("Add multiply to math", enter);
  await sees("Where should agentx keep your open ideas and plans?");
  // The run does not wait for the answer, and a quick enter would push nothing.
  expect(workspace.current().runs).toHaveLength(1);
  expect(frame()).toMatch(/› 1\. Only on this computer/);
  await type(escape);
  await sees("Build this?");
  await type(escape, "\u0014");
  await sees("Only on this computer until you choose.");
  await type("n", "Dark mode", enter);
  await sees("Kept for later.");
  await workspace.share(true);
  expect(frame()).toContain("Dark mode");
  expect(isPushed(sample)).toBe(false);
  await type("w");
  await click("2. In the repository");
  await sees("In your repository, on the branch agentx/backlog");
  await soon(() => expect(isPushed(sample)).toBe(true));
  expect(frame()).not.toContain("where to keep ideas");
});

it("keeps ideas on this computer when the user wants that", async () => {
  const sample = sampleRepo();
  const { type, sees, frame, workspace } = await open({ isShared }, sample);
  await type("\u0014");
  await sees("Only on this computer until you choose.");
  await type("n", "Dark mode", enter);
  await sees("Where should agentx keep");
  await type(enter);
  await sees("Your ideas stay on this computer.");
  await soon(() => expect(frame()).not.toContain("until you choose"));
  expect(settingsIn(sample.repo)).toMatchObject({ backlog: "local" });
  await workspace.share(true);
  expect(isPushed(sample)).toBe(false);
});

it("takes the answer in the guided setup for the one it would ask for later", async () => {
  const sample = sampleRepo();
  const { type, click, sees, frame, workspace } = await open({ isShared }, sample, { setup: true });
  await soon(() => expect(workspace.current().shared?.isUndecided).toBe(true));
  await click("Go through every setting, one by one");
  while (!frame().includes("Where should your open ideas")) await type(enter);
  expect(frame()).toMatch(/› 2\. Only on this computer/);
  await click("1. In the repository");
  while (!frame().includes("Set up agentx for repo?")) await type(enter);
  expect(frame()).toContain("Backlog: in the repository");
  await type("1");
  await sees("Saved in");
  await soon(() => expect(workspace.current().shared).toEqual({ others: [] }));
});

it("shows that the new test fails before the build, and passes after it", async () => {
  let build = () => {};
  const file = "test/multiply.test.js";
  const said = { tests: [{ criteria: ["C1"], file, command: `node --test ${file}`, holdsNow: "" }], untested: [], testCommand: "node --test", needsUser: null };
  const provider = new ScriptedProvider({
    tester: [({ cwd }) => (write(cwd, { [file]: acceptanceTest }), said)],
    builder: [({ cwd }) => new Promise((resolve) => (build = () => (write(cwd, { "math.js": good }), resolve(buildReport))))],
  });
  const { type, click, sees, frame } = await open({ provider, config: { testFirst: true } });
  await type("Add multiply to math", enter);
  await sees("Build this?");
  await type(enter);
  await sees("Building");
  expect(frame()).toMatch(/✓ Plan ─+ ✓ Write tests ─+ . Build/);
  expect(frame()).toMatch(/✓ Write tests +The new test fails as expected/);
  await soon(() => expect(provider.count("builder")).toBe(1));
  build();
  await sees("Merge into main?");
  await type("d");
  await click("Checks");
  await sees("New tests that show the change");
  expect(frame()).toContain(`Shown by: ${file} failed before the change and passes now`);
});

it("says how many runs finished without help, and shows more on demand", async () => {
  const { type, click, sees, frame } = await open();
  await type("Add multiply to math", enter);
  await sees("Build this?");
  await type(enter);
  await sees("Merge into main?");
  await type("1");
  await sees("No help needed: under 1 min of work");
  await type("d");
  await click("Time");
  await sees("None needed, apart from the decisions that are always yours.");
  expect(frame()).toMatch(/Set up +under 1 min/);
  await type(escape, escape);
  await sees("▸ 1 of 1 run finished without your help");
  expect(frame()).not.toContain("Usual work");
  await click("1 of 1 run finished");
  await sees("▾ 1 of 1 run finished without your help");
  expect(frame()).toMatch(/Usual work +under 1 min: Plan under 1 min/);
  await type(enter);
  await vi.waitFor(() => expect(frame()).not.toContain("Usual work"));
});

it("turns auto mode on after a second press, and off again", async () => {
  const sample = sampleRepo();
  const { type, sees, frame } = await open({}, sample);
  await type("\u0014");
  await sees("Ideas wait until you start them.");
  await type("m");
  await sees("Press m again for auto mode");
  await type("m");
  await sees("Auto mode: ideas start by themselves");
  // Ideas start anyway, so the key for that is gone.
  expect(frame()).not.toContain("start ideas by itself");
  await soon(() => expect(JSON.parse(readFileSync(join(sample.home, "projects.json"), "utf8"))).toMatchObject([{ path: sample.repo, autoMode: true }]));
  await type("m");
  await sees("Ideas wait until you start them.");
  await soon(() => expect(JSON.parse(readFileSync(join(sample.home, "projects.json"), "utf8"))[0].autoMode).toBeUndefined());
});

it("lets auto mode trust work from Claude after a second press of c, and takes that back with auto mode", async () => {
  const sample = sampleRepo();
  const { type, sees, frame } = await open({}, sample);
  const saved = () => JSON.parse(readFileSync(join(sample.home, "projects.json"), "utf8"))[0];
  await type("\u0014");
  expect(frame()).not.toContain("trust Claude's work");
  await type("m", "m");
  await sees("Work from Claude or Codex: waits for you");
  await type("c");
  await sees("Press c again");
  await type("c");
  await sees("auto mode acts on it too");
  await soon(() => expect(saved()).toMatchObject({ path: sample.repo, autoMode: true, trustsHandover: true }));
  await type("m");
  await sees("Ideas wait until you start them.");
  await soon(() => expect(saved().trustsHandover).toBeUndefined());
  await type("m", "m");
  await sees("Work from Claude or Codex: waits for you");
});

it("marks the ideas that Claude kept as the user's own, after a second press of o", async () => {
  const sample = sampleRepo();
  const kept = new RunStore(sample.home);
  const { type, sees, frame, workspace } = await open({ store: kept }, sample);
  await type("\u0014");
  await sees("Nothing here yet.");
  // As the tool of the user keeps it: a new run in the store, which this window finds.
  const id = "add-multiply-claude";
  const newLater = (run: Partial<Parameters<typeof newRun>[0]>, more: Partial<Run>): Run => ({ ...newRun({ repoRoot: sample.repo, baseBranch: "", home: sample.home, id: "", idea: "", ...run }), isLater: true, ...more });
  // Auto mode starts an idea from Claude within two seconds, which a computer that is busy can be too slow for. So this one waits for another that is on hold.
  await kept.save(newLater({ id: "on-hold", idea: "Wait for it" }, { heldBy: "test" }));
  await kept.save(newLater({ id, idea: "Add multiply", handover: { by: "Claude", isTool: true } }, { group: { id: "parts", title: "Parts", after: ["on-hold"] } }));
  await workspace.refresh();
  // The line about it shows only while auto mode trusts Claude.
  await type("m", "m", "c", "c");
  await sees("1 idea from Claude or Codex says nothing on where it came from");
  await type("o");
  await sees("Press o again to say that the idea");
  await type("o");
  await sees("1 idea is marked as your own.");
  expect((await kept.load(id)).handover).toMatchObject({ source: "own" });
  expect(frame()).not.toContain("says nothing on where");
});
