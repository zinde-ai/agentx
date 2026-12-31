import { it } from "vitest";
import type { QuestionView, Reply } from "../../src/question.js";
import { orderSteps } from "../../src/steps.js";
import { noUsage } from "../../src/types.js";
import { AgentsScreen } from "../../src/ui/agents.js";
import { AnswerScreen } from "../../src/ui/answer.js";
import { Home } from "../../src/ui/home.js";
import { askToSave } from "../../src/ui/rules.js";
import { RunScreen } from "../../src/ui/run.js";
import { SafeguardsScreen } from "../../src/ui/safeguards.js";
import { shoot, shopRun, tempProject, toShop } from "./shop.js";

const nothing = () => undefined;
const down = "\u001b[B";
const above = [...toShop, { name: "Setup", go: nothing }];

const agents = (repo: string, height: number) => (
  <AgentsScreen
    repoRoot={repo} above={toShop} width={108} height={height} onEdit={async () => undefined} findTools={async () => ["claude", "codex"]}
    findAllowed={async () => []} onDisallow={async () => undefined} onSafeguards={nothing} onGuide={nothing} onBack={nothing}
  />
);

it("the steps of a run and the agent of each one", async () => {
  await shoot("agents.png", agents(tempProject("shop"), 27), { columns: 110, rows: 27, sees: "Guided setup" });
});

it("choosing the AI of the builder", async () => {
  await shoot("choose-ai.png", agents(tempProject("shop"), 22), {
    columns: 110, rows: 22, sees: "Every run goes through these steps",
    then: async (window) => {
      // Plan, Write tests, Build.
      await window.type(down, down, "a");
    },
    sees2: "Which AI should the builder work with?",
  });
});

it("the safeguards of a project", async () => {
  const repo = tempProject("shop", {
    files: { "src/login.js": "export const login = () => {};\n", "src/session.js": "export const session = () => {};\n" },
    config: { autoMerge: { mode: "practice", sizes: ["small"], maxChangedLines: 200, newDependencies: false, alwaysAsk: ["src/login.js", "src/session.js"] } },
  });
  const record = { merged: { all: 10, agreed: 9 }, waited: { all: 10, agreed: 5 }, misses: [{ run: "round", title: "Round the totals in the reports", decided: "change" as const }] };
  await shoot(
    "safeguards.png",
    <SafeguardsScreen repoRoot={repo} above={above} width={108} height={33} record={record} onOpen={nothing} onHide={nothing} onBack={nothing} />,
    { columns: 110, rows: 33, sees: "Practice mode" },
  );
});

it("the question whether to merge, with what agentx would have done", async () => {
  const steps = orderSteps(
    [
      { id: "lint", label: "Lint", kind: "command", after: "build", command: "npm run lint", changes: [] },
      { id: "types", label: "Types", kind: "command", after: "lint", command: "npm run typecheck", changes: [] },
    ],
    { docs: false, testFirst: false },
  );
  const item = shopRun("typo", {
    title: "Fix the typo on the checkout page", cost: 0.6, state: "working", run: { stage: "merge", steps: steps as never },
    decision: {
      title: "Merge into main?",
      sections: [
        { title: "What was built", text: "The checkout page says **Address** instead of **Adress**.\n\nhttps://github.com/acme/shop/pull/39" },
        {
          title: "All checks passed", tone: "good",
          items: ['Lint: "npm run lint" passed', 'Types: "npm run typecheck" passed', "Tests: 45 tests passed", "Result: Nothing to show: Only a text changes", "Review: No problems found, 1 of 1 criteria met"],
        },
        { title: "Practice: agentx would have merged this", tone: "good", items: ["Every check clearly passed", "Small run, 1 changed line", "Nothing that you want to see first"] },
      ],
      options: [
        { id: "merge", label: "Merge" },
        { id: "change", label: "Ask for a change", asksForText: true },
        { id: "leave", label: "Leave the pull request open and finish here" },
      ],
    },
  });
  await shoot(
    "practice.png",
    <RunScreen item={item} above={toShop} width={108} height={34} loadDiff={async () => ""} onAnswer={nothing} onToggle={nothing} folders={[]} onMove={nothing} onTasks={nothing} onShell={nothing} onBack={nothing} />,
    { columns: 110, rows: 34, sees: "Leave the pull request open" },
  );
});

it("a rule that agentx found in the user's words, before it is saved", async () => {
  const proposal = {
    path: "/code/shop", project: "shop", change: {}, isAsleep: false,
    differences: [
      { text: "A change to `src/payments/` always waits for you (2 files)" },
      { text: "`npm run lint` has to pass in every run" },
    ],
  };
  const item: QuestionView = {
    question: {
      id: "r1", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
      turns: [{ text: "never merge payment changes without me, and the linter has to pass", reply: { answer: "Changes to your payment code should always wait for you, and the linter has to pass.", diagram: null, sources: [], idea: null, rules: proposal } as unknown as Reply }],
      usage: { ...noUsage, costUsd: 0.01, inputTokens: 4_000 },
    },
    isRecent: true,
  };
  void askToSave;
  await shoot(
    "rule.png",
    <AnswerScreen
      item={item} above={toShop} width={108} height={24} onAsk={nothing} onRetry={nothing} onSave={nothing} onStop={nothing} onOpenDiagram={nothing} onBuild={nothing}
      describe={() => ""} onPass={nothing} onSaveRule={nothing} onLeaveRule={nothing} onDelete={nothing} onBack={nothing}
    />,
    { columns: 110, rows: 24, sees: "Save this rule?" },
  );
});

it("the home screen with a suggestion below the box", async () => {
  await shoot(
    "hint.png",
    <Home
      view={{ runs: [] }} questions={[]} project="shop" isNew={false} width={108} height={24} unfolded={[]} onFold={nothing}
      hint={{ covers: [], text: "Nothing protects src/payments/ and db/migrations/", offer: "protect them", fix: { as: "guide" } }} onHint={nothing}
      onSelect={nothing} onOpen={nothing} onOpenQuestion={nothing} onSay={nothing} onToggle={nothing} onArchive={nothing} onDelete={nothing} onDeleteQuestion={nothing}
      onAgents={nothing} onFind={nothing} onBacklog={nothing} others={[]} onProjects={nothing} onShell={nothing} onQuit={nothing}
    />,
    { columns: 110, rows: 24, sees: "How it works" },
  );
  void down;
});
