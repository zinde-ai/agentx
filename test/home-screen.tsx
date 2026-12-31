import type { ComponentProps } from "react";
import { useState } from "react";
import { newRun } from "../src/pipeline.js";
import type { QuestionView } from "../src/question.js";
import { noUsage, type Run } from "../src/types.js";
import { Home } from "../src/ui/home.js";
import type { RunView } from "../src/workspace.js";
import { spec } from "./helpers.js";
import { openPart } from "./window.js";

export const runOf = (id: string, title: string, more: Partial<RunView> = {}, about: Partial<Run> = {}): RunView => ({
  run: { ...newRun({ id, idea: title, repoRoot: "/code/shop", baseBranch: "main", home: "/nowhere" }), spec: { ...spec, title }, ...about },
  state: "idle",
  activity: [],
  ...more,
});
const nothing = () => undefined;

/** The home screen of a project in which there is one of everything. */
export async function openHome(more: Partial<ComponentProps<typeof Home>> = {}, size: { columns?: number; rows?: number } = {}) {
  const now = new Date().toISOString();
  const questions: QuestionView[] = [{ question: { id: "q1", createdAt: now, updatedAt: now, turns: [{ text: "How does it work?" }], usage: noUsage, error: "stopped" }, isRecent: true }];
  const runs = [
    runOf("waits", "Waiting run", { decision: { title: "Build this?", options: [] } }),
    runOf("paused", "Paused run"),
    ...[1, 2, 3, 4, 5].map((number) => runOf(`done${number}`, `Finished run ${number}`, {}, { stage: "merged" })),
  ];
  function Whole() {
    const [selected, setSelected] = useState<string>();
    return (
      <Home
        view={{ runs }} questions={questions} project="shop" isNew={false} width={(size.columns ?? 140) - 2} height={size.rows ?? 40} selected={selected} onSelect={setSelected}
        unfolded={[]} onFold={nothing} others={[{ path: "/code/recipes", name: "recipes", runs: 1 }]}
        hint={{ covers: [], text: "agentx found no tests here", offer: "let agents add them", fix: { as: "guide" } }} onHint={nothing}
        onOpen={nothing} onOpenQuestion={nothing} onSay={nothing} onToggle={nothing} onArchive={nothing} onDelete={nothing} onDeleteQuestion={nothing}
        onAgents={nothing} onFind={nothing} onBacklog={nothing} onProjects={nothing} onShell={nothing} onQuit={nothing}
        {...more}
      />
    );
  }
  const window = await openPart(<Whole />, size);
  await window.sees("What do you want to build?");
  return window;
}
