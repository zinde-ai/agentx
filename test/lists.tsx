import { render } from "ink-testing-library";
import { stripVTControlCharacters } from "node:util";
import { useState, type ReactElement } from "react";
import { expect, vi } from "vitest";
import { newRun } from "../src/pipeline.js";
import type { Projects, ProjectsView } from "../src/projects.js";
import type { QuestionView } from "../src/question.js";
import { noUsage, type Spec } from "../src/types.js";
import { FindScreen, type Finding } from "../src/ui/find.js";
import { PlanEditor } from "../src/ui/plan.js";
import { ProjectsScreen } from "../src/ui/projects.js";
import { look } from "../src/ui/theme.js";
import type { RunView } from "../src/workspace.js";
import { cellsOf, drawn } from "./colors.js";
import { emptyFolder, moment, spec, write } from "./helpers.js";

/** Less than the terminal of the tests has, so that a row that is too wide shows as well. */
export const listWidth = 90;
export const down = "\u001b[B";
export const enter = "\r";
export const escape = "\u001b";

/** Draws a list, and tells which background each of its lines has. */
function open(children: ReactElement) {
  const app = render(children);
  const lines = () => app.lastFrame()!.split("\n");
  const find = (text: string) => {
    const found = lines().filter((line) => stripVTControlCharacters(line).includes(text));
    expect(found, `lines with "${text}" in\n${stripVTControlCharacters(app.lastFrame()!)}`).not.toEqual([]);
    return found.map(cellsOf);
  };
  return {
    sees: (text: string) => vi.waitFor(() => find(text), { timeout: 5_000, interval: 20 }),
    type: async (...keys: string[]) => {
      for (const key of keys) {
        app.stdin.write(key);
        await moment();
      }
    },
    /** The backgrounds behind the lines with a text, from their arrow, or the start, to the end of the list. */
    behind: (text: string) =>
      find(text).map((cells) => {
        const from = Math.max(0, cells.findIndex((cell) => cell.text === "›"));
        return [...new Set(Array.from({ length: listWidth - from }, (_, at) => cells[from + at]?.background))];
      }),
    /** The text of every line that has a background somewhere, other than the fill of a button. */
    withBackground: () =>
      lines()
        .filter((line) => cellsOf(line).some(({ background }) => background && background !== (look.button && drawn(look.button, 3))))
        .map((line) => stripVTControlCharacters(line).trim()),
    /** The line with the arrow of the selected row. */
    marked: () => stripVTControlCharacters(lines().find((line) => stripVTControlCharacters(line).trimStart().startsWith("›")) ?? ""),
    text: () => stripVTControlCharacters(app.lastFrame()!),
    close: () => app.unmount(),
  };
}
export type List = ReturnType<typeof open>;

/** Only this row is selected, and the others look like it could be them next. */
export function expectOnly(list: List, selected: string, others: string[], row: string) {
  expect(list.marked(), "the row with the arrow").toContain(selected);
  for (const line of list.behind(selected)) expect(line, `behind "${selected}"`).toEqual([row]);
  for (const other of others) if (other !== selected) for (const line of list.behind(other)) expect(line, `behind "${other}", while "${selected}" is selected`).toEqual([undefined]);
}

const runOf = (id: string, title: string, more: Partial<RunView> = {}, about: Partial<Spec> = {}): RunView => ({
  run: { ...newRun({ id, idea: title, repoRoot: "/code/shop", baseBranch: "main", home: "/nowhere" }), spec: { ...spec, title, ...about } },
  state: "idle",
  activity: [],
  ...more,
});

/** Projects with one row of each kind. */
export function openProjects() {
  const view: ProjectsView = {
    projects: [
      { path: "/code/shop", name: "shop", isMissing: false, runs: [runOf("waits", "Waiting run", { decision: { title: "Build this?", options: [] } }), runOf("works", "Working run", { state: "elsewhere" })] },
      { path: "/code/recipes", name: "recipes", isMissing: false, runs: [] },
    ],
    found: { folder: "/code", paths: ["/code/garden", "/code/kitchen"] },
  };
  const projects = { subscribe: () => () => undefined, current: () => view, search: async () => undefined } as unknown as Projects;
  const now = new Date().toISOString();
  const questions: QuestionView[] = [{ question: { id: "q1", createdAt: now, updatedAt: now, turns: [{ text: "How does it work?" }], usage: noUsage, error: "stopped" }, isRecent: false }];
  const nothing = () => undefined;
  function Whole() {
    const [selected, setSelected] = useState<string>();
    return (
      <ProjectsScreen
        projects={projects} questions={questions} width={listWidth} height={40} selected={selected} onSelect={setSelected}
        onOpen={nothing} onSay={nothing} onOpenQuestion={nothing} onDeleteQuestion={nothing} onForget={nothing} onShell={nothing} onQuit={nothing}
      />
    );
  }
  return open(<Whole />);
}

/** Two folders. The first one has a run and two notes in it. */
export function openFind() {
  const { repo } = emptyFolder();
  const note = (title: string, text: string) => `---\ntitle: ${title}\nkind: lesson\n---\n${text}\n`;
  write(repo, { ".agentx/memory/math/first.md": note("First note", "Numbers are rounded."), ".agentx/memory/math/second.md": note("Second note", "Nothing else.") });
  const runs = [runOf("one", "Multiply run", {}, { category: "math", summary: "The result is rounded up." }), runOf("two", "Report run", {}, { category: "reports" })];
  function Whole() {
    const [finding, setFinding] = useState<Finding>({ query: "", unfolded: ["math"], at: 0 });
    return <FindScreen runs={runs} repoRoot={repo} above={[]} width={listWidth} height={40} finding={finding} onChange={setFinding} onOpen={() => undefined} onEdit={async () => undefined} onBack={() => undefined} />;
  }
  return open(<Whole />);
}

/** A plan with a summary that takes several lines, all of which have the word "sums". */
export function openPlanEditor() {
  const plan: Spec = { ...spec, title: "Better numbers", summary: "sums ".repeat(50).trim(), criteria: [{ id: "C1", text: "It rounds up" }, { id: "C2", text: "It rounds down" }] };
  return open(<PlanEditor spec={plan} width={listWidth} height={60} onDone={() => undefined} />);
}
