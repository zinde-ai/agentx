import { expect, it } from "vitest";
import type { Activity, Run } from "../src/types.js";
import { workersOf } from "../src/ui/activity.js";
import { RunScreen } from "../src/ui/run.js";
import type { RunView } from "../src/workspace.js";
import { runOf } from "./home-screen.js";
import { openPart } from "./window.js";

const ago = (seconds: number) => new Date(Date.now() - seconds * 1000).toISOString();
const did = (who: string, line: string, seconds: number, more: Partial<Activity> = {}): Activity => ({ who, line, at: ago(seconds), ...more });
const task = (id: string, title: string, state: "waiting" | "working" | "done") => ({ id, title, state, text: title, covers: [], files: [], after: [] }) as unknown as NonNullable<Run["tasks"]>[number];
const tasks = [task("T1", "Store coupons", "done"), task("T2", "Add a coupon field", "working"), task("T3", "List the coupons", "working")];

const working = (activity: Activity[], about: Partial<Run> = {}) => runOf("x", "Use coupons", { state: "working", activity }, { stage: "build", ...about });
const together = (about: Partial<Run> = {}) =>
  working(
    [
      did("builder", "Starting", 400, { task: "T1" }),
      did("builder", "Done", 260, { task: "T1", action: { kind: "finish", target: "Coupons are kept" } }),
      did("builder", "Starting", 252, { task: "T2" }),
      did("builder", "Starting", 250, { task: "T3" }),
      did("builder", "Running npm install", 245, { task: "T3", action: { kind: "run", target: "npm install" } }),
      did("builder", "Editing src/checkout.ts", 5, { task: "T2", action: { kind: "change", target: "src/checkout.ts" } }),
    ],
    { tasks, ...about },
  );

const nothing = () => undefined;
const open = async (item: RunView, columns = 104, rows = 30) => {
  const window = await openPart(
    <RunScreen item={item} above={[]} width={columns - 2} height={rows} loadDiff={async () => ""} onAnswer={nothing} onToggle={nothing} folders={[]} onMove={nothing} onTasks={nothing} onShell={nothing} onBack={nothing} />,
    { columns, rows },
  );
  await window.sees("Building");
  return window;
};

it("has one line for each agent at work, with what it does and for how long", async () => {
  const { text } = await open(together());
  expect(text()).toMatch(/Working now/);
  expect(text()).toMatch(/● Builder T2 +Editing src\/checkout\.ts +4:1\d │/);
  // The one that is done is not at work.
  expect(text()).not.toContain("Builder T1");
});

it("says when an agent has done nothing new for some minutes", async () => {
  const { text } = await open(together());
  expect(text()).toMatch(/● Builder T3 +Nothing new for 4 min\. Last: Running npm install +4:1\d │/);
});

it("still shows a stuck builder when the others have pushed its lines out", () => {
  const turns = [
    { agent: "builder", task: "Add a coupon field", at: ago(900) },
    { agent: "builder", task: "List the coupons", at: ago(890) },
  ] as Run["turns"];
  const item = working([did("builder", "Reading a.ts", 600, { task: "T2" }), did("builder", "Reading b.ts", 5, { task: "T2" })], { tasks, turns });
  const found = workersOf(item);
  expect(found.map(({ name, line }) => [name, line])).toEqual([["Builder T2", "Reading b.ts"], ["Builder T3", ""]]);
  // Both began before the oldest line that is left.
  expect(found.map(({ since }) => since)).toEqual(turns!.map(({ at }) => at));
});

it("shows what agentx does itself, and does not call that stuck", async () => {
  const item = working([did("builder", "Done", 700, { action: { kind: "finish", target: "Built" } }), did("agentx", "Running npm test", 600, { action: { kind: "run", target: "npm test" } })]);
  const { text } = await open(item);
  expect(text()).toMatch(/● agentx +Running npm test +10:0\d │/);
  expect(text()).not.toContain("Nothing new");
});

it("goes away when nobody works", () => {
  const item = together();
  expect(workersOf(item)).toHaveLength(2);
  expect(workersOf({ ...item, state: "idle" })).toEqual([]);
  expect(workersOf({ ...item, decision: { title: "Go on?", options: [] } })).toEqual([]);
});

it("fits a small window, where the tasks matter more than what the run is about", async () => {
  const { text } = await open(together(), 80, 24);
  expect(text()).toContain("Working now");
  expect(text()).toContain("1 of 3 done");
  expect(text().split("\n").every((line) => line.length <= 80)).toBe(true);
  expect(text()).toMatch(/esc +back/);
});
