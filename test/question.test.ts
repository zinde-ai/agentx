import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { diagramPage, drawings, widthOf } from "../src/diagram.js";
import { RunStore } from "../src/store.js";
import { git, pipelineFor, questionsFor, reply, sampleRepo, ScriptedProvider, write } from "./helpers.js";

it("answers from the user's own folder, past runs, and commits, with no way to change anything", async () => {
  const sample = sampleRepo();
  const { pipeline } = await pipelineFor(sample);
  await pipeline.start();
  const provider = new ScriptedProvider();
  const questions = questionsFor(sample, provider);
  const { turns, usage, error } = await questions.settled(questions.ask("Why is there a multiply function?"));
  expect(error).toBeUndefined();
  expect(turns).toEqual([{ text: "Why is there a multiply function?", reply }]);
  expect(usage.costUsd).toBeGreaterThan(0);

  // First the small model that finds out what the user means.
  expect(provider.calls.map(({ agent }) => agent)).toEqual(["coordinator", "question"]);
  const { task } = provider.calls[1]!;
  expect(task).toMatchObject({ cwd: sample.repo, tools: [], readable: [new RunStore(sample.home).historyFolder(sample.repo)] });
  expect(task.unreadable).toContain(".env");
  expect(task.instructions).toContain("You only read.");
  expect(task.instructions).not.toContain("a copy of the user's repository");
  for (const part of ["Add a multiply function (merged", "Start", "Why is there a multiply function?"]) {
    expect(task.prompt).toContain(part);
  }
  expect(git(sample.repo, "status", "--porcelain")).toBe("");
});

it("keeps answers for the next time, each project on its own", async () => {
  const sample = sampleRepo();
  const first = questionsFor(sample);
  const id = first.ask("What is this?");
  await first.settled(id);

  const provider = new ScriptedProvider();
  const later = questionsFor(sample, provider);
  await later.load();
  expect(later.current()).toMatchObject([{ isRecent: false, question: { id, turns: [{ text: "What is this?", reply }] } }]);
  later.ask("And why?", id);
  expect((await later.settled(id)).turns).toHaveLength(2);
  expect(provider.calls[1]!.task.session).toBe("question-session");

  const other = questionsFor({ repo: sampleRepo().repo, home: sample.home });
  await other.load();
  expect(other.current()).toEqual([]);
});

it("saves an answer as a document, and never over someone's work", async () => {
  const sample = sampleRepo();
  write(sample.repo, { "docs/what-is-this.md": "Mine\n" });
  const diagram = "flowchart LR\n  A --> B";
  const questions = questionsFor(sample, new ScriptedProvider({ question: [() => ({ ...reply, diagram }), () => reply] }));
  const read = (path: string) => readFileSync(join(sample.repo, path), "utf8");
  const id = questions.ask("What is this?");
  await questions.settled(id);
  expect(await questions.saveDocument(id)).toBe("docs/what-is-this-2.md");
  expect(read("docs/what-is-this.md")).toBe("Mine\n");
  expect(read("docs/what-is-this-2.md")).toBe(`# What is this?\n\nIt adds **two** numbers.\n\n\`\`\`mermaid\n${diagram}\n\`\`\`\n\nBased on \`math.js\`.\n`);

  questions.ask("And why?", id);
  await questions.settled(id);
  expect(await questions.saveDocument(id)).toBe("docs/what-is-this-2.md");
  expect(read("docs/what-is-this-2.md")).toContain("## And why?");
  write(sample.repo, { "docs/what-is-this-2.md": "Edited\n" });
  expect(await questions.saveDocument(id)).toBe("docs/what-is-this-3.md");
  expect(read("docs/what-is-this-2.md")).toBe("Edited\n");
});

it("deletes a question for good, also while an agent works on it, and leaves the document", async () => {
  const sample = sampleRepo();
  const questions = questionsFor(sample);
  const id = questions.ask("What is this?");
  await questions.settled(id);
  const path = await questions.saveDocument(id);
  const other = questions.ask("And that?");
  const folders = [id, other].map(questions.folder);
  expect(existsSync(folders[0]!)).toBe(true);

  await questions.delete(id);
  await questions.delete(other);
  expect(questions.current()).toEqual([]);
  expect(folders.some(existsSync)).toBe(false);
  expect(existsSync(join(sample.repo, path))).toBe(true);
  const later = questionsFor(sample);
  await later.load();
  expect(later.current()).toEqual([]);
});

it("says what went wrong and can try again", async () => {
  const provider = new ScriptedProvider({ question: [() => ({}), () => reply] });
  const questions = questionsFor(sampleRepo(), provider);
  const id = questions.ask("What is this?");
  expect((await questions.settled(id)).error).toContain("Unexpected error");
  questions.retry(id);
  expect(await questions.settled(id)).toMatchObject({ turns: [{ reply }] });
  expect((await questions.settled(id)).error).toBeUndefined();
});

it("lets users change the question agent, but not give it commands", async () => {
  const { repo } = sampleRepo();
  write(repo, { ".agentx/agents/question.md": "---\nmodel: opus\ntools: [web]\n---\nAnswer in Turkish.\n" });
  expect((await loadConfig(repo)).agents.question).toMatchObject({ model: "opus", tools: ["web"], text: "Answer in Turkish." });
  write(repo, { ".agentx/agents/question.md": "---\ntools: [commands]\n---\n" });
  await expect(loadConfig(repo)).rejects.toThrow("only reads");
});

it("draws a diagram in the terminal, and a narrower one of the same", async () => {
  const [wide, narrow] = await drawings("flowchart LR\n  A[Login form] -- sends --> B[Server] --> C[(Database)]");
  expect(wide!.join("\n")).toContain("Login form");
  expect(widthOf(narrow!)).toBeLessThan(widthOf(wide!));
  expect((await drawings("flowchart LR\n  A{Right?} -- yes --> B[Done]"))[0]!.join("\n")).toContain("│Right?├");
  expect(await drawings("not a diagram")).toEqual([]);
  expect((await drawings("flowchart TD\n  A[\u001b[31mred &#27;[31m] --> B")).flat().join("")).not.toContain("\u001b");
});

it("makes a page for the browser that loads and runs nothing", async () => {
  const page = await diagramPage("<b>Why?</b>", 'flowchart TD\n  A["<script>alert(1)</script>"] --> B[End]');
  expect(page).toContain("&lt;b&gt;Why?&lt;/b&gt;");
  expect(page).not.toMatch(/<script|@import|<b>/);
  expect(page).toContain("default-src 'none'");
});
