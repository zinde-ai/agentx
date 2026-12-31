import { it } from "vitest";
import { Home } from "../../src/ui/home.js";
import type { QuestionView, Reply } from "../../src/question.js";
import { noUsage } from "../../src/types.js";
import { ago, finishedRuns, shoot, shopRun } from "./shop.js";

const nothing = () => undefined;

it("the home screen, with runs in groups", async () => {
  const runs = [
    shopRun("csv", { title: "Add a CSV export to the reports page", cost: 0.18, run: { stage: "approve" }, decision: { title: "Build this?", options: [] } }),
    shopRun("login", { title: "Show login errors in plain words", cost: 0.46, state: "working", run: { stage: "test" } }),
    shopRun("search", { title: "Remember the last search", cost: 0.15, minutes: 60, run: { stage: "build" } }),
    ...finishedRuns(),
    shopRun("later1", { title: "Sell gift cards", minutes: 24, run: { isLater: true } }),
    shopRun("later2", { title: "Add a wish list", minutes: 24, run: { isLater: true } }),
  ];
  const questions: QuestionView[] = [
    { question: { id: "q1", createdAt: ago(0), updatedAt: ago(0), turns: [{ text: "How does the login work?", reply: { answer: "Answered" } as unknown as Reply }], usage: { ...noUsage, costUsd: 0.05, inputTokens: 7_840 } }, isRecent: true },
  ];
  await shoot(
    "home.png",
    <Home
      view={{ runs }} questions={questions} project="shop" isNew={false} width={108} height={28} unfolded={[]} onFold={nothing}
      hint={{ covers: [], text: "agentx is not set up for this project yet", offer: "see what it found", fix: { as: "guide" } }} onHint={nothing}
      onSelect={nothing} onOpen={nothing} onOpenQuestion={nothing} onSay={nothing} onToggle={nothing} onArchive={nothing} onDelete={nothing} onDeleteQuestion={nothing}
      onAgents={nothing} onFind={nothing} onBacklog={nothing} others={[]} onProjects={nothing} onShell={nothing} onQuit={nothing}
    />,
    { columns: 110, rows: 28, sees: "What do you want to build?" },
  );
});
