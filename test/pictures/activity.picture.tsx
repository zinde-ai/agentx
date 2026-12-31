import { it } from "vitest";
import type { Engine } from "../../src/models/provider.js";
import type { Activity } from "../../src/types.js";
import { RunScreen } from "../../src/ui/run.js";
import { mergedRun, shoot, toShop } from "./shop.js";

const nothing = () => undefined;
const up = "\u001b[A";

it("the activity of a run, with one entry open beside the list", async () => {
  const day = new Date();
  const at = (time: string) => {
    const [hours, minutes] = time.split(":").map(Number);
    return new Date(day.getFullYear(), day.getMonth(), day.getDate(), hours, minutes).toISOString();
  };
  const entry = (time: string, who: string, line: string, action?: Activity["action"]): Activity => ({ at: at(time), who, line, ...(action && { action }) });
  const result = `Totals in the reports are rounded to two digits. The amounts that filters compare stay exact.

## What changed

- \`src/money.js\` has one function that rounds, and the page and the monthly summary both use it.
- \`src/reports.js\` rounds only where a total is shown.

## Good to know

Half a cent is rounded up. Two tests expected the old numbers, so they are updated.`;
  const item = mergedRun("round", "Round the totals in the reports", 0.89, 300);
  const claude = (model: string): Engine => ({ runWith: "claude", model });
  const turn = (agent: string, time: string, on: Engine) => ({ agent, at: at(time), given: [], read: [], usage: {}, on }) as never;
  item.run.turns = [
    turn("spec", "10:15", claude("opus")),
    turn("builder", "10:18", claude("sonnet")),
    turn("builder", "10:48", claude("sonnet")),
    turn("tester", "10:56", { runWith: "codex", model: "gpt-6.2-sol" }),
    turn("docs-writer", "11:09", claude("haiku")),
    turn("reviewer", "11:12", claude("opus")),
    turn("security-reviewer", "11:18", claude("opus")),
  ];
  item.activity = [
    entry("10:14", "agentx", "Making a separate copy of main"),
    entry("10:15", "spec", "Wrote the plan: Round the totals in the reports"),
    entry("10:18", "you", "Build this as a medium run"),
    entry("10:18", "agentx", "45 tests passed"),
    entry("10:18", "builder", "I'll read how the totals are made first, because the page and the monthly summary both use them and they have to stay the same."),
    entry("10:18", "builder", "Reading src/reports.js", { kind: "read", target: "src/reports.js" }),
    entry("10:18", "builder", "Reading src/filters.js", { kind: "read", target: "src/filters.js" }),
    entry("10:18", "builder", "Reading src/money.js", { kind: "read", target: "src/money.js" }),
    entry("10:18", "builder", "Reading test/reports.test.js", { kind: "read", target: "test/reports.test.js" }),
    entry("10:18", "builder", "Editing src/reports.js", { kind: "change", target: "src/reports.js" }),
    entry("10:18", "builder", "Running a test", { kind: "run", target: "for i in 1 2 3 4 5 6; do node --test test/reports.test.js --test-name-pattern totals; done" }),
    entry("10:18", "builder", "Totals in the reports are rounded", { kind: "finish", target: result }),
    entry("10:48", "agentx", "2 of 45 tests failed"),
    entry("10:48", "builder", "Fixed the two totals that were wrong in the monthly summary", { kind: "finish", target: "Fixed the two totals that were wrong in the monthly summary." }),
    entry("10:56", "agentx", "45 tests passed"),
    entry("10:56", "tester", "3 of 3 criteria met, with 4 new tests", { kind: "finish", target: "3 of 3 criteria met, with 4 new tests." }),
    entry("11:09", "docs-writer", "Explained the rounding in the reports guide", { kind: "finish", target: "Explained the rounding in the reports guide." }),
    entry("11:12", "reviewer", "No blocking problems, 1 small remark", { kind: "finish", target: "No blocking problems, 1 small remark." }),
    entry("11:18", "security-reviewer", "No problems", { kind: "finish", target: "No problems." }),
    entry("11:22", "agentx", "Opening the pull request"),
    entry("11:22", "you", "Merge"),
    entry("11:22", "agentx", "Merged into main"),
  ];
  await shoot(
    "activity.png",
    <RunScreen item={item} above={toShop} width={148} height={34} loadDiff={async () => ""} onAnswer={nothing} onToggle={nothing} folders={[]} onMove={nothing} onTasks={nothing} onShell={nothing} onBack={nothing} />,
    {
      columns: 150, rows: 34, sees: "Round the totals in the reports",
      then: async (window) => {
        await window.type("d");
        await window.sees("Activity");
        await window.type(...Array(10).fill(up));
      },
      sees2: "What changed",
    },
  );
});
