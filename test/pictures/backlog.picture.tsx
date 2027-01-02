import { it } from "vitest";
import { BacklogScreen } from "../../src/ui/backlog.js";
import { shoot, shopRun, task } from "./shop.js";

const nothing = () => undefined;

it("the backlog: an idea with its tasks, and ideas for later", async () => {
  const coupons = shopRun("coupons", {
    title: "Let customers use coupon codes", cost: 0.26, state: "working",
    run: {
      stage: "build",
      tasks: [
        task("T1", "Store coupons with their rules", "done"),
        task("T2", "Add a coupon field to the checkout", "working"),
        task("T3", "Take the discount off the total", "waiting", {
          goal: "Use findCoupon to take the discount off the total. Show the discount as a line of its own.",
          doneWhen: "A 10% coupon turns 50.00 into 45.00", criteria: ["C1"], after: ["T2"], files: ["src/checkout.js", "src/totals.js"],
        }),
        task("T4", "Say why a coupon does not work", "working"),
        task("T5", "List the coupons on the admin page", "working"),
      ],
    },
    spec: { criteria: [{ id: "C1", text: "A valid coupon takes its discount off the total" }] },
  });
  const wishes = shopRun("wishes", {
    title: "Let customers keep a wish list", minutes: 24, state: "elsewhere",
    run: { stage: "build", heldBy: "Alex", tasks: [task("T1", "Save the products of a list", "done"), task("T2", "Show the list on a page", "waiting")] },
  });
  const search = shopRun("search", { title: "Remember the last search", cost: 0.15, minutes: 60, run: { stage: "build" } });
  const later = (id: string, title: string) => shopRun(id, { title, minutes: 24, run: { isLater: true, stage: "prepare" } });
  const gift = (id: string, title: string, after: string[]) => {
    const item = shopRun(id, { title, minutes: 24, run: { isLater: true, stage: "prepare", group: { id: "sell-gift-cards-3f9a", title: "Sell gift cards", after } } });
    // An idea that is kept for later has no plan yet.
    delete item.run.spec;
    return item;
  };
  await shoot(
    "backlog.png",
    <BacklogScreen
      runs={[coupons, search, later("dark", "Add a dark mode"), gift("cards", "Store gift cards", []), gift("field", "Add a checkout field for gift cards", ["cards"]), gift("admin", "List gift cards on the admin page", ["cards"])]} shared={{ others: [wishes] }}
      above={[{ name: "Projects", go: nothing }, { name: "shop", go: nothing }]} width={108} height={28}
      selected="field" onSelect={nothing} onOpen={nothing} onToggle={nothing} onChange={nothing} onKeep={nothing} onReword={nothing}
      startsIdeas={false} autoMode={false} trustsHandover={false} onTrustsHandover={nothing} unmarked={0} onMarkOwn={nothing} onStartIdeas={nothing} onAutoMode={nothing} onWhere={nothing} onDelete={nothing} onBack={nothing}
    />,
    { columns: 110, rows: 28, sees: "Backlog" },
  );
});
