import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { ReactNode } from "react";
import { orderSteps } from "../../src/steps.js";
import { newRun } from "../../src/pipeline.js";
import { setBackground } from "../../src/ui/theme.js";
import { noUsage, type Run, type RunTask, type Spec, type StopReason, type Usage } from "../../src/types.js";
import type { RunView } from "../../src/workspace.js";
import { spec } from "../helpers.js";
import { openPart, type Window } from "../window.js";
import { takePicture } from "./render.js";
import { pictureFile } from "./files.js";

// The made-up shop that every picture of the user guide is about. The numbers are examples.

/** A dark terminal that shows all colours, as most do. */
setBackground("dark", 3);

const minute = 60_000;
export const ago = (minutes: number) => new Date(Date.now() - minutes * minute).toISOString();
const costing = (costUsd: number, tokens = costUsd * 100_000): Usage => ({ ...noUsage, inputTokens: Math.round(tokens * 0.8), outputTokens: Math.round(tokens * 0.2), costUsd });

export interface Shown {
  title: string;
  /** What it cost, and how long ago it was last touched. */
  cost?: number;
  minutes?: number;
  state?: RunView["state"];
  decision?: RunView["decision"];
  run?: Partial<Run>;
  spec?: Partial<Spec>;
}

/** A run of the shop, as the lists show it. */
export function shopRun(id: string, { title, cost = 0, minutes = 0, state = "idle", decision, run = {}, spec: more = {} }: Shown): RunView {
  const base = newRun({ id, idea: title, repoRoot: "/code/shop", baseBranch: "main", home: "/nowhere" });
  return {
    run: { ...base, spec: { ...spec, title, category: "Shop", ...more }, steps: orderSteps([], { docs: true, testFirst: false }), createdAt: ago(minutes), updatedAt: ago(minutes), usage: cost > 0 ? { build: { ...costing(cost, cost * 156_800), agent: "builder" } } : {}, ...run },
    state,
    activity: [],
    ...(decision && { decision }),
  };
}

export const task = (id: string, title: string, state: RunTask["state"], more: Partial<RunTask> = {}): RunTask => ({
  id, title, goal: `Goal of ${title}`, doneWhen: `${title} works`, criteria: [], files: [], after: [], state, ...more,
});

/** Opens a part of a screen, and saves what it draws as the picture. */
export async function shoot(name: string, screen: ReactNode, { columns = 110, rows = 30, sees, then, sees2 }: { columns?: number; rows?: number; sees: string; /** Keys to press first, and what shows then. */ then?: (window: Window) => Promise<void>; sees2?: string }) {
  const window = await openPart(screen, { columns, rows });
  await window.sees(sees);
  if (then) {
    await then(window);
    if (sees2) await window.sees(sees2);
  }
  takePicture(window.emulator, pictureFile(name), { columns });
  window.close();
}

const min = minute;
/** What a finished run of the shop took: 39 minutes of work, and 14 of waiting for the user. */
const times = {
  plan: { work: 4 * min, wait: 9 * min },
  setup: { work: 1 * min, wait: 0 },
  build: { work: 17 * min, wait: 0 },
  test: { work: 8 * min, wait: 0 },
  "docs-writer": { work: 1 * min, wait: 0 },
  review: { work: 6 * min, wait: 0 },
  merge: { work: 2 * min, wait: 5 * min },
};

/** A merged run. It had help when it names why. */
export const mergedRun = (id: string, title: string, cost: number, minutes: number, why?: StopReason) =>
  shopRun(id, { title, cost, minutes, run: { stage: "merged", steps: orderSteps([], { docs: true, testFirst: false }), tasks: [task("T1", title, "done")], times, stops: why ? [{ at: ago(minutes), why }] : [] } });

/** The finished runs of the shop, seven of them. Five were done without help. */
export const finishedRuns = (): RunView[] => [
  mergedRun("typo", "Fix the typo on the checkout page", 0.62, 180, "permission"),
  mergedRun("round", "Round the totals in the reports", 0.89, 300),
  mergedRun("sort", "Sort products by price", 0.88, 1440),
  mergedRun("stock", "Show stock on the product page", 0.8, 2000, "limit"),
  mergedRun("email", "Send an email after an order", 0.9, 2500),
  mergedRun("sorting", "Add a search box", 0.85, 3000),
  mergedRun("pages", "Split the product list into pages", 0.74, 3500),
];

/** The way back from a run, as the header shows it. */
export const toShop = [{ name: "Projects", go: () => undefined }, { name: "shop", go: () => undefined }];

export const csvSpec: Partial<Spec> = {
  title: "Add a CSV export to the reports page",
  size: "medium",
  summary: `The reports page gets a **Download CSV** button:

1. It saves the rows that are on screen, so the filters apply to the file too.
2. Excel opens the file right away:
   - semicolons separate the columns
   - the first row has the headings

| Column | Example |
| --- | --- |
| Date | 2026-12-29 |
| Total | 45.00 |
| Customer | Ada Lovelace |
| Products | 3 |

Nothing else on the page changes.`,
  criteria: [
    { id: "C1", text: "The button saves the rows that are on screen" },
    { id: "C2", text: "Semicolons separate the columns, and the first row has the headings" },
  ],
};

/** A project of the made-up shop on disk, for the screens that read its settings and files. */
export function tempProject(name: string, { files = {}, config }: { files?: Record<string, string>; config?: object } = {}) {
  const repo = join(mkdtempSync(join(tmpdir(), "agentx-picture-")), name);
  mkdirSync(repo);
  const all: Record<string, string> = {
    "package.json": JSON.stringify({ name, scripts: { test: "node --test", lint: "eslint .", typecheck: "tsc --noEmit" } }),
    ...(config && { "agentx.config.json": JSON.stringify(config) }),
    ...files,
  };
  for (const [path, text] of Object.entries(all)) {
    mkdirSync(join(repo, dirname(path)), { recursive: true });
    writeFileSync(join(repo, path), text);
  }
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=shop", "-c", "user.email=shop@example.com", ...args], { cwd: repo, stdio: "ignore" });
  git("init", "--quiet", "--initial-branch=main");
  git("add", "--all");
  git("commit", "--quiet", "--message", "Start");
  return repo;
}
