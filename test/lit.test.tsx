import chalk from "chalk";
import { expect, it } from "vitest";
import { newRun } from "../src/pipeline.js";
import { RunStore } from "../src/store.js";
import { look, setBackground } from "../src/ui/theme.js";
import { moment, reply, sampleRepo, ScriptedProvider, spec, write } from "./helpers.js";
import { openHome } from "./home-screen.js";
import { ctrl, down, enter, expectLightsUp, expectLit, leave, openApp, type Window } from "./window.js";

chalk.level = 3;
setBackground("dark", 3);

/** A project with a finished run and a note, which are both in a folder. */
async function withHistory() {
  const sample = sampleRepo();
  const run = newRun({ id: "csv", idea: "Add CSV export please", repoRoot: sample.repo, baseBranch: "main", home: sample.home });
  await new RunStore(sample.home).save({ ...run, stage: "merged", spec: { ...spec, title: "Add CSV export", category: "reports", summary: "For csv customers" } });
  write(sample.repo, { ".agentx/memory/reports/semicolons.md": "Excel customers need them." });
  return sample;
}
const askToBuild = async (window: Window) => {
  await window.type("Add multiply to math", enter);
  await window.sees("Build this?");
};

it("lights up rows and buttons on the home screen, one at a time", async () => {
  const window = await openHome();
  for (const [row, status] of [["Waiting run", "Build this?"], ["Paused run", "Paused"], ["Finished run 1", "Merged"], ["How does it work?", "Not answered"]] as const) {
    await window.move(row);
    await expectLit(window, row);
    // All of the row, and not only its name.
    const { y } = window.find(row);
    if (window.lines()[y]!.includes(status)) await expectLit(window, `${window.lines()[y]!.trim().slice(2)}`);
  }
  for (const over of ["Paused run", "2 more finished", "ctrl+f find", "Projects", "◆ recipes needs you", "✦ agentx found no tests here"]) await expectLightsUp(window, over);
});

it("lights up the selected row too, which keeps its mark and gets its own background back", async () => {
  const window = await openHome();
  await window.type(down, down);
  const y = window.lines().findIndex((line) => line.trimStart().startsWith("›"));
  const before = window.cells(y);
  expect(before.some(({ background }) => background === look.row)).toBe(true);
  const name = ["Waiting run", "Paused run", "How does it work?"].find((name) => window.lines()[y]!.includes(name))!;
  await expectLightsUp(window, name);
  await window.move(name);
  await expectLit(window, name);
  expect(window.lines()[y]).toContain("›");
  // On to another row: the selection stays where it was.
  await window.move("Finished run 1");
  await expectLit(window, "Finished run 1");
  expect(window.cells(y)).toEqual(before);
});

it("only draws again when something else is lit", async () => {
  const window = await openHome();
  await window.move("Paused run");
  await expectLit(window, "Paused run");
  const { x, y } = window.find("Paused run");
  const writes = window.writes();
  for (let by = 1; by < 8; by++) await window.moveTo({ x: x + by, y });
  expect(window.writes()).toBe(writes);
});

it("lights up the answers, sizes, sections and lines of a plan", async () => {
  const window = await openApp({ provider: new ScriptedProvider({ spec: [() => ({ spec: { ...spec, outOfScope: ["Division"] } })] }) });
  await askToBuild(window);
  // The first answer is the selected one.
  for (const over of ["1. Approve and build", "2. Edit it yourself", "Large", "▸ Not included", "d read all of it", "repo"]) await expectLightsUp(window, over);
  await window.click("2. Edit it yourself");
  await window.sees("edit line");
  for (const line of ["Add a multiply function", "math.js gets a multiply function.", "multiply(3, 4) returns 12"]) await expectLightsUp(window, line, { below: "Title" });
});

it("lights up all lines of an answer that takes more than one", async () => {
  const question = { questions: [{ text: "Which one?", options: ["First way", "Second way"], why: "It is simple." }], spec: null };
  const window = await openApp({ provider: new ScriptedProvider({ spec: [() => question] }) });
  await window.type("Add multiply to math", enter);
  await window.sees("Which one?");
  await expectLightsUp(window, "1. First way", { with: ["Recommended: It is simple."] });
  await expectLightsUp(window, "2. Second way");
});

it("lights up activity, tabs, and changed files", async () => {
  const window = await openApp();
  await askToBuild(window);
  await window.type("1");
  await window.sees("Merge into main?");
  await expectLightsUp(window, "▸ Details");
  await window.click("▸ Details");
  await window.sees("Builder");
  await expectLightsUp(window, "Cost");
  await expectLightsUp(window, "Builder");
  // The newest one is selected.
  const selected = window.lines().findIndex((line) => line.trimStart().startsWith("›"));
  await expectLightsUp(window, window.lines()[selected]!.trimStart().slice(2, 7), { below: window.lines()[selected - 1]!.trim() });
  await window.click("Changes");
  await window.sees("files changed");
  // With its mark, because the code beside the list has the name as well.
  await expectLightsUp(window, "› math.js");
  await expectLightsUp(window, "multiply.test.js");
});

it("lights up search results, the backlog, settings, and safeguards", async () => {
  const window = await openApp({ sample: await withHistory() });
  await askToBuild(window);
  await window.type("\u001b", ctrl("f"));
  await window.sees("▸ reports");
  await expectLightsUp(window, "▸ reports");
  await window.type("customers");
  await window.sees("Add CSV export");
  await window.sees("semicolons");
  await expectLightsUp(window, "Add CSV export", { with: ["For csv customers"] });
  await expectLightsUp(window, "✎ semicolons", window.text().includes("Excel customers") ? { with: ["Excel customers need them."] } : {});
  await window.type("\u001b");
  await window.sees("What do you want to build?");

  await window.type(ctrl("t"));
  await window.sees("Ideas wait until you start them.");
  await window.type("n", "Export to PDF", enter);
  await window.sees("Kept for later.");
  await expectLightsUp(window, "Add a multiply function");
  await window.type("\u001b");
  await window.sees("tab setup");

  await window.type("\t");
  await window.sees("Every run goes through these steps");
  await expectLightsUp(window, "Usage limits");
  await window.type("s");
  await window.sees("Practice mode");
  await expectLightsUp(window, "Practice mode");
  await expectLightsUp(window, "Changed lines");
});

it("lights up projects, and the files that a screen names", async () => {
  const provider = new ScriptedProvider({ question: [() => ({ ...reply, answer: "It is in `math.js` and in `test/math.test.js`." })] });
  const window = await openApp({ provider });
  await window.type("Where is add?", enter);
  await window.sees("It is in");
  await window.sees("ctrl+o open file");
  await window.type(ctrl("o"));
  await window.sees("Open a file");
  await expectLightsUp(window, "math.js");
  await expectLightsUp(window, "test/math.test.js");
  await window.type("\u001b", "\u001b");
  await window.sees("What do you want to build?");
  await expectLightsUp(window, "Where is add?");
  await window.type(ctrl("p"));
  await window.sees("find a project");
  await moment();
  await expectLightsUp(window, "repo", { below: "find a project" });
  await leave(window);
});
