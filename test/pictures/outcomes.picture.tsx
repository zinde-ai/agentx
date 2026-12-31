import { it } from "vitest";
import { Home } from "../../src/ui/home.js";
import { finishedRuns, shoot, shopRun } from "./shop.js";

const nothing = () => undefined;

it("the finished runs, with what they needed help for and how long they usually take", async () => {
  const runs = [
    shopRun("search", { title: "Remember the last search", cost: 0.15, minutes: 60, run: { stage: "build" } }),
    ...finishedRuns(),
    shopRun("later1", { title: "Sell gift cards", minutes: 24, run: { isLater: true } }),
    shopRun("later2", { title: "Add a wish list", minutes: 24, run: { isLater: true } }),
  ];
  await shoot(
    "outcomes.png",
    <Home
      view={{ runs }} questions={[]} project="shop" isNew={false} width={108} height={28} selected="outcomes" unfolded={["outcomes"]} onFold={nothing}
      hint={{ covers: [], text: "agentx is not set up for this project yet", offer: "see what it found", fix: { as: "guide" } }} onHint={nothing}
      onSelect={nothing} onOpen={nothing} onOpenQuestion={nothing} onSay={nothing} onToggle={nothing} onArchive={nothing} onDelete={nothing} onDeleteQuestion={nothing}
      onAgents={nothing} onFind={nothing} onBacklog={nothing} others={[]} onProjects={nothing} onShell={nothing} onQuit={nothing}
    />,
    { columns: 110, rows: 28, sees: "without your help" },
  );
});
