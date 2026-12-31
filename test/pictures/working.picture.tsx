import { it } from "vitest";
import { RunScreen } from "../../src/ui/run.js";
import type { Activity } from "../../src/types.js";
import { shoot, shopRun, toShop } from "./shop.js";
import { couponTasks, emptyReport } from "./coupons.js";

const nothing = () => undefined;

it("a run at work, with what each agent does right now, what was built, and the checks so far", async () => {
  const since = (seconds: number) => new Date(Date.now() - seconds * 1000).toISOString();
  const at = (task: string, line: string, seconds: number, kind: "change" | "run" | "search", target: string): Activity => ({ at: since(seconds), who: "builder", task, line, action: { kind, target } });
  const item = shopRun("coupons", {
    title: "Let customers use coupon codes", cost: 0.26, state: "working",
    run: {
      stage: "build", tasks: couponTasks(),
      builds: [{ ...emptyReport, task: "T1", summary: "Coupons are kept with a code, a discount, and a last day." }] as never,
    },
  });
  const turn = (task: string, at: string): never => ({ agent: "builder", task: couponTasks().find(({ id }) => id === task)!.title, at, given: [], read: [], usage: {}, on: { runWith: "claude", model: "sonnet" } }) as never;
  item.run.turns = [turn("T2", since(44)), turn("T4", since(43)), turn("T5", since(43))];
  item.activity = [
    at("T2", "Starting", 44, "search", ""),
    at("T2", "Editing src/add-a-coupon-field-to-the-checkout.js", 44, "change", "src/add-a-coupon-field-to-the-checkout.js"),
    at("T4", "Starting", 43, "search", ""),
    at("T4", "Running npm test -- coupons", 43, "run", "npm test -- coupons"),
    at("T5", "Starting", 43, "search", ""),
    at("T5", "Searching for discount", 43, "search", "discount"),
  ];
  await shoot(
    "working.png",
    <RunScreen item={item} above={toShop} width={108} height={34} loadDiff={async () => ""} onAnswer={nothing} onToggle={nothing} folders={[]} onMove={nothing} onTasks={nothing} onShell={nothing} onBack={nothing} />,
    { columns: 110, rows: 34, sees: "Working now" },
  );
});
