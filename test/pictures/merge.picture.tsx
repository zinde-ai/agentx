import { it } from "vitest";
import { RunScreen } from "../../src/ui/run.js";
import { shoot, shopRun, toShop } from "./shop.js";

const nothing = () => undefined;

it("the question whether to merge, with what was built and the checks that passed", async () => {
  const item = shopRun("csv", {
    title: "Add a CSV export to the reports page", cost: 0.94, state: "working",
    run: { stage: "merge", builds: [{ summary: "x", task: undefined }] as never },
    decision: {
      title: "Merge into main?",
      verdict: "✓ All 6 checks passed",
      sections: [
        { title: "What was built", text: "The reports page has a **Download CSV** button. The file has the same rows as the page, with the filters that are set.\n\nhttps://github.com/acme/shop/pull/40" },
        { title: "The file for three orders in December", output: "Date;Customer;Total\n2026-12-29;Mia Berg;45.00\n2026-12-28;\"Bakery; North\";120.50\n2026-12-03;Leo Stein;9.90" },
        { title: "The reports page with the new button", items: ["Picture: ~/.agentx/runs/add-a-csv-export-page-93e0/result/2-reports-page.png"] },
        { title: "Remembered for later runs", items: ["CSV files use semicolons, because customers open them in Excel"] },
        { title: "Small remarks, not fixed", items: ["src/reports.js:41: The button has no label for screen readers"] },
        {
          title: "All checks passed", tone: "good",
          items: [
            "Tests: 50 tests passed", "Acceptance: 3 of 3 criteria met", "Docs: Updated docs/reports.md", "Result: Ran the finished change 2 times and took 1 picture",
            "Review: No problems found", "Security review: Not needed: nothing here touches logins, permissions, payments, user data, new packages, or the network",
          ],
        },
      ],
      options: [
        { id: "merge", label: "Merge" },
        { id: "change", label: "Ask for a change", asksForText: true },
        { id: "leave", label: "Leave the pull request open and finish here" },
      ],
    },
  });
  await shoot(
    "merge.png",
    <RunScreen item={item} above={toShop} width={108} height={48} loadDiff={async () => ""} onAnswer={nothing} onToggle={nothing} folders={[]} onMove={nothing} onTasks={nothing} onShell={nothing} onBack={nothing} />,
    { columns: 110, rows: 48, sees: "Leave the pull request open" },
  );
});
