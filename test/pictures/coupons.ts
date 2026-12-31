import type { Build, RunTask } from "../../src/types.js";
import { task } from "./shop.js";

/** What a builder's report holds when it has nothing special to say. */
export const emptyReport: Omit<Build, "task" | "summary"> = { assumptions: [], newDependencies: [], newServices: [], planProblem: "", show: [], nothingToShow: "", wrongTest: null, needsUser: null } as never;

/** The coupon idea, with its tasks as they are while three builders work. */
export const couponTasks = (): RunTask[] => [
  task("T1", "Store coupons with their rules", "done"),
  task("T2", "Add a coupon field to the checkout", "working"),
  task("T3", "Take the discount off the total", "waiting", {
    goal: "Use findCoupon to take the discount off the total. Show the discount as a line of its own.",
    doneWhen: "A 10% coupon turns 50.00 into 45.00", criteria: ["C1"], after: ["T2"], files: ["src/checkout.js", "src/totals.js"],
  }),
  task("T4", "Say why a coupon does not work", "working"),
  task("T5", "List the coupons on the admin page", "working"),
];
