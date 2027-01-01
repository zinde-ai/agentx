import { it } from "vitest";
import { describePlace, partsText, type Place } from "../../src/coordinator.js";
import type { QuestionView, Reply } from "../../src/question.js";
import { noUsage } from "../../src/types.js";
import { AnswerScreen } from "../../src/ui/answer.js";
import { RunScreen } from "../../src/ui/run.js";
import { shoot, shopRun, toShop } from "./shop.js";

const nothing = () => undefined;
const now = () => new Date().toISOString();

const asked = (id: string, text: string, reply: Partial<Reply>, tokens: number, cost: number): QuestionView => ({
  question: {
    id, createdAt: now(), updatedAt: now(), turns: [{ text, reply: { diagram: null, sources: [], idea: null, ...reply } as Reply }],
    usage: { ...noUsage, costUsd: cost, inputTokens: tokens },
  },
  isRecent: true,
});

const answerScreen = (item: QuestionView, height: number, describe = () => "") => (
  <AnswerScreen
    item={item} above={toShop} width={108} height={height} onAsk={nothing} onRetry={nothing} onSave={nothing} onStop={nothing} onOpenDiagram={nothing}
    onBuild={nothing} describe={describe} onPass={nothing} onSaveRule={nothing} onLeaveRule={nothing} onDelete={nothing} onBack={nothing}
  />
);

it("a question from an agent, with a recommended answer", async () => {
  const item = shopRun("csv", {
    title: "Add a CSV export to the reports page", cost: 0.16, state: "working", run: { stage: "spec", steps: undefined },
    decision: {
      title: "What should separate the columns in the file?",
      options: [
        { id: "semicolons", label: "Semicolons, so that Excel shows the columns right away", recommended: { why: "Your reports page says that customers open these files in Excel." } },
        { id: "commas", label: "Commas, the usual choice for other programs" },
        { id: "other", label: "Something else", asksForText: true },
      ],
    },
  });
  await shoot(
    "question.png",
    <RunScreen item={item} above={toShop} width={108} height={24} loadDiff={async () => ""} onAnswer={nothing} onToggle={nothing} folders={[]} onMove={nothing} onTasks={nothing} onShell={nothing} onBack={nothing} />,
    { columns: 110, rows: 24, sees: "Something else" },
  );
});

it("a message that can go to two places, with the best one first", async () => {
  const item = asked("c1", "show prices with two digits in the export too", { answer: "You want prices in the export to have two digits." }, 2_000, 0);
  item.question.turns[0]!.reply!.pass = {
    text: "Show prices with two digits in the export",
    to: [
      { as: "change", path: "/code/shop", project: "shop", run: { id: "csv", title: "Add a CSV export to the reports page " }, why: "This run makes the export now" },
      { as: "build", path: "/code/shop", project: "shop", why: "A new run does it separately" },
      { as: "build", path: "/code/recipes", project: "another project", why: "It could be about another project" },
    ],
  } as never;
  const describe = (place: { as: string; project: string; run?: { title: string } }) =>
    place.as === "change" ? `Change "${place.run!.title}" in ${place.project} (Has a question for you)` : place.project === "another project" ? "Start a new run in another project" : `Start a new run in ${place.project}`;
  await shoot("coordinator.png", answerScreen(item, 28, describe as never), { columns: 110, rows: 28, sees: "Where should this go?" });
});

it("a big wish that is split into a group of ideas", async () => {
  const parts = [
    { title: "Store gift cards with their balance", idea: "", after: [] },
    { title: "Add a gift card field to the checkout", idea: "", after: [0] },
    { title: "List gift cards on the admin page", idea: "", after: [0] },
  ];
  const item = asked("c2", "sell gift cards, with a table for them, a checkout field, and an admin page", { answer: `You want to sell gift cards. That is several changes.\n\nThe ideas for the backlog of shop, in the order in which they can start:\n\n${partsText(parts)}` }, 9_000, 0.04);
  item.question.turns[0]!.reply!.pass = {
    text: "Sell gift cards, with a table for them, a checkout field, and an admin page",
    to: [
      { as: "split", path: "/code/shop", project: "shop", why: "It is three changes that can be merged one by one", parts, groupTitle: "Sell gift cards" },
      { as: "build", path: "/code/shop", project: "shop", why: "One run does all of it, and the change is big" },
    ],
  } as never;
  await shoot("split.png", answerScreen(item, 30, ((place: Place) => describePlace(place, undefined, true)) as never), { columns: 110, rows: 30, sees: "Where should this go?" });
});

it("a plan that the user pasted, kept as ideas", async () => {
  const parts = [
    { title: "Add a coupon field to the checkout", idea: "", after: [] },
    { title: "Show the coupon on the receipt", idea: "", after: [0] },
    { title: "Add an admin page for coupons", idea: "", after: [] },
  ];
  const item = asked("c3", "add these to the backlog: 1. a coupon field in the checkout 2. the coupon on the receipt 3. an admin page for coupons", { answer: `You want these three items in the backlog.\n\nThe ideas for the backlog of shop, in the order in which they can start:\n\n${partsText(parts)}` }, 9_000, 0.01);
  item.question.turns[0]!.reply!.pass = {
    text: "1. A coupon field in the checkout 2. The coupon on the receipt 3. An admin page for coupons",
    to: [{ as: "list", path: "/code/shop", project: "shop", why: "You gave a list, so it is kept as it is", parts, groupTitle: "Coupons" }],
  } as never;
  await shoot("list.png", answerScreen(item, 26, ((place: Place) => describePlace(place, undefined, true)) as never), { columns: 110, rows: 26, sees: "Pass this on?" });
});

it("an answer with a diagram below it", async () => {
  const answer = `You sign in with an **email address** and a password. The login lives in [the login guide](docs/login.md), and *nothing* is stored in plain text.

## What happens when you sign in

1. \`src/login.js\` looks up the account.
2. It compares the password with the stored hash:
   - the right one starts a session
   - a wrong one counts as a failed try
3. \`src/session.js\` keeps you signed in.

## How long things last

| What | How long | Where to change it |
| --- | ---: | --- |
| A session | 30 days | \`sessionDays\` in \`src/session.js\` |
| The lock after five wrong passwords | 15 minutes | \`lockMinutes\` in \`src/login.js\` |
| A reset link | 1 hour | \`src/reset.js\` |

\`\`\`js
// Five wrong passwords lock the account.
export function isLocked(account, now = Date.now()) {
  return account.failed >= 5 && now - account.lastFailed < lockMinutes * 60_000;
}
\`\`\`

The flow, as a diagram:`;
  const item = asked("q1", "How does the login work?", { answer, diagram: "flowchart LR\n  A[Email and password] --> B{Right password?}\n  B -- yes --> C[Session starts]\n  B -- no --> D[Failed try]", sources: ["src/login.js", "src/session.js"] }, 16_000, 0.05);
  await shoot("answer.png", answerScreen(item, 32), { columns: 110, rows: 32, sees: "How long things last" });
});
