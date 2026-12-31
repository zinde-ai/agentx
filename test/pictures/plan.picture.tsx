import { it } from "vitest";
import { describeSizes } from "../../src/size.js";
import { RunScreen } from "../../src/ui/run.js";
import { csvSpec, shoot, shopRun, toShop } from "./shop.js";

const nothing = () => undefined;

it("a plan with its acceptance criteria, its size, and the choices below it", async () => {
  const spec = { ...csvSpec } as Parameters<typeof shopRun>[1]["spec"] & object;
  const item = shopRun("csv", {
    title: "Add a CSV export to the reports page", cost: 0.18, state: "working", run: { stage: "approve" }, spec,
    decision: {
      title: "Build this?",
      plan: {
        spec: { ...shopRun("x", { title: "x", spec }).run.spec! },
        commands: { setup: "npm ci", test: "npm test", others: [] },
        notes: [],
        sizes: Object.fromEntries(
          (["small", "medium", "large"] as const).map((size) => [size, { does: describeSizes({ hasDocs: true, hasTests: true, isTestFirst: true, coverageTarget: 80 })[size], estimate: { tokens: size === "small" ? 40_000 : size === "medium" ? 140_000 : 320_000, runs: 5 } }]),
        ) as never,
      },
      options: [
        { id: "approve", label: "Approve and build" },
        { id: "edit", label: "Edit it yourself", editsPlan: true },
        { id: "change", label: "Ask for a change", asksForText: true },
        { id: "cancel", label: "Cancel the run" },
      ],
    },
  });
  await shoot(
    "plan.png",
    <RunScreen item={item} above={toShop} width={108} height={36} loadDiff={async () => ""} onAnswer={nothing} onToggle={nothing} folders={[]} onMove={nothing} onTasks={nothing} onShell={nothing} onBack={nothing} />,
    { columns: 110, rows: 36, sees: "Approve and build" },
  );
});
