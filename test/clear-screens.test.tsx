import { expect, it, vi } from "vitest";
import { firstLine } from "../src/models/installed.js";
import { newRun } from "../src/pipeline.js";
import type { Activity, Run } from "../src/types.js";
import { turnsOf } from "../src/ui/activity.js";
import { DecisionPrompt } from "../src/ui/decision.js";
import { DetailPage } from "../src/ui/details.js";
import { windowFor } from "../src/ui/parts.js";
import { openHome, runOf } from "./home-screen.js";
import { buildReport, sampleRepo, ScriptedProvider, workspaceFor } from "./helpers.js";
import { down, enter, openPart } from "./window.js";

const run = (more: Partial<Run> = {}): Run => ({ ...newRun({ id: "x", idea: "x", repoRoot: "/", baseBranch: "main", home: "/" }), stage: "merged", ...more });
const at = "2026-12-30T10:00:00Z";
const report = "## Summary\n\nTotals are **rounded**.\n\n- `src/money.ts` rounds";
const turn = (...activity: Omit<Activity, "at">[]) => turnsOf({ run: run(), state: "idle", activity: activity.map((entry) => ({ at, ...entry })) })[0]!;
const textOf = (lines: { text: string }[]) => lines.map(({ text }) => text.trimEnd());

it("shows an agent's report laid out, and above the way there", () => {
  const { about, lines } = turn(
    { who: "builder", line: "I look at the totals first." },
    { who: "builder", line: "Running npm test", action: { kind: "run", target: "npm test" } },
    { who: "builder", line: "Done", action: { kind: "finish", target: report } },
  );
  // In the list, a heading says nothing.
  expect(about).toBe("Totals are rounded.");
  expect(textOf(lines(80))).toEqual(["→ Result", "Summary", "Totals are rounded.", "", "  • src/money.ts rounds", "", "How it got there", "I look at the totals first.", "  Ran         npm test"]);
});

it("keeps the order of what agentx did itself", () => {
  const { lines } = turn(
    { who: "agentx", line: "Running npm test", action: { kind: "run", target: "npm test" } },
    { who: "agentx", line: "2 tests passed", action: { kind: "finish", target: "2 tests passed" } },
  );
  expect(textOf(lines(80))).toEqual(["  Ran         npm test", "", "→ 2 tests passed"]);
});

it("gives each command one line, and says when there is more of it", () => {
  const { lines } = turn({ who: "builder", line: "Running", action: { kind: "run", target: `npm test && ${"echo again && ".repeat(20)}echo end` } }, { who: "builder", line: "Running", action: { kind: "run", target: firstLine("cat > a.txt <<'EOF'\nhello\nEOF") } });
  const shown = textOf(lines(60));
  expect(shown).toHaveLength(2);
  expect(shown[0]).toMatch(/^ {2}Ran {9}npm test && .*…$/);
  expect(shown[0]!.length).toBeLessThanOrEqual(60);
  expect(shown[1]).toBe("  Ran         cat > a.txt <<'EOF' …");
  expect(firstLine("npm test\n")).toBe("npm test");
});

it("keeps the lines of a report, but nothing that steers the terminal", async () => {
  const provider = new ScriptedProvider({ builder: [() => ({ ...buildReport, summary: "Added it.\r\n\n\n\n- one\u001b[2J\n- two" })] });
  const { workspace } = workspaceFor(sampleRepo(), { provider });
  const id = await workspace.start("Add multiply to math");
  const view = () => workspace.current().runs.find(({ run }) => run.id === id)!;
  await vi.waitFor(() => expect(view().decision?.title).toBe("Build this?"), { timeout: 60_000 });
  workspace.answer(id, { id: "approve", text: "" });
  await vi.waitFor(() => expect(view().activity.some(({ who, action }) => who === "builder" && action?.kind === "finish")).toBe(true), { timeout: 60_000 });
  const { line, action } = view().activity.find(({ who, action }) => who === "builder" && action?.kind === "finish")!;
  expect(action!.target).toBe("Added it.\n\n- one [2J\n- two");
  expect(line).not.toContain("\n");
  await vi.waitFor(() => expect(view().decision).toBeDefined(), { timeout: 60_000 });
});

it("shows all of what was built at the top of the plan", async () => {
  const builds = [{ ...buildReport, summary: report }] as unknown as Run["builds"];
  const window = await openPart(<DetailPage tab="Plan" item={{ run: run({ builds }), state: "idle", activity: [] }} width={100} height={30} loadDiff={async () => ""} />, { columns: 102, rows: 30 });
  await window.sees("What was built");
  expect(window.lines()[0]).toContain("What was built");
  expect(window.lines().join("\n")).toContain("• src/money.ts rounds");
});

const cancelQuestion = { title: "Build this?", options: [{ id: "approve", label: "Approve and build" }, { id: "cancel", label: "Cancel the run" }] };

it("cancels a run only with a second press, and does not get there by going up", async () => {
  const onAnswer = vi.fn();
  const window = await openPart(<DecisionPrompt decision={cancelQuestion} width={100} height={20} onTyping={() => undefined} onAnswer={onAnswer} />, { columns: 102, rows: 20 });
  await window.sees("› 1. Approve and build");
  await window.type("\u001b[A");
  await window.sees("› 1. Approve and build");
  await window.type(down, enter);
  await window.sees("Press enter again to cancel the run");
  expect(onAnswer).not.toHaveBeenCalled();
  // Anything else calls it off.
  await window.type("\u001b[A", down, enter);
  await window.sees("Press enter again to cancel the run");
  expect(onAnswer).not.toHaveBeenCalled();
  await window.type(enter);
  await vi.waitFor(() => expect(onAnswer).toHaveBeenCalledWith(expect.objectContaining({ id: "cancel" })));
});

it("names the keys that scroll a long question, and only then", async () => {
  const open = async (lines: number) => {
    const sections = [{ title: "Long", items: Array.from({ length: lines }, (_, index) => `Line ${index + 1}`) }];
    const window = await openPart(<DecisionPrompt decision={{ ...cancelQuestion, sections }} width={100} height={20} onTyping={() => undefined} onAnswer={() => undefined} />, { columns: 102, rows: 20 });
    await window.sees("Line 1");
    return window.lines().join("\n");
  };
  expect(await open(40)).toMatch(/↓ \d+ below +j k scroll/);
  expect(await open(2)).not.toContain("scroll");
});

it("keeps the good news of a merge question in sight when its checks are below the window", async () => {
  const sections = [{ title: "What was built", items: Array.from({ length: 30 }, (_, index) => `Line ${index + 1}`) }, { title: "All checks passed", items: ["Tests: 50 tests passed"] }];
  const window = await openPart(<DecisionPrompt decision={{ ...cancelQuestion, title: "Merge into main?", verdict: "✓ All 6 checks passed", sections }} width={100} height={20} onTyping={() => undefined} onAnswer={() => undefined} />, { columns: 102, rows: 20 });
  await window.sees("Line 1");
  const lines = window.lines();
  expect(lines.join("\n")).not.toContain("Tests: 50 tests passed");
  expect(lines[lines.findIndex((line) => line.includes("Merge into main?")) + 1]).toContain("✓ All 6 checks passed");
});

it("archives a run that waits for the user only with a second press", async () => {
  const onArchive = vi.fn();
  const window = await openHome({ onArchive });
  await window.type(down, "a");
  await window.sees("Press a again to archive it");
  expect(onArchive).not.toHaveBeenCalled();
  await window.type("a");
  await vi.waitFor(() => expect(onArchive).toHaveBeenCalledTimes(1));
});

it("says how much of a list is outside the screen", async () => {
  const runs = Array.from({ length: 30 }, (_, index) => runOf(`run${index}`, `Paused run ${index}`));
  const window = await openHome({ view: { runs }, questions: [], others: [], hint: undefined }, { rows: 20 });
  await window.sees("below");
  const shown = window.lines().filter((line) => line.includes("Paused run")).length;
  expect(window.lines().join("\n")).toContain(`↓ ${30 - shown} below`);
  await window.type(...Array.from({ length: 30 }, () => down));
  await window.sees("› ○ Paused run 29");
  expect(window.lines().join("\n")).toMatch(/↑ \d+ above/);
});

it("keeps the selected row on screen, and one line for what is outside", () => {
  expect(windowFor(3, 5, 5)).toEqual({ top: 0, page: 5 });
  for (let selected = 0; selected < 30; selected++) {
    const { top, page } = windowFor(selected, 30, 10);
    expect(page).toBe(9);
    expect(selected).toBeGreaterThanOrEqual(top);
    expect(selected).toBeLessThan(top + page);
  }
});
