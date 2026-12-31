import chalk from "chalk";
import { expect, it } from "vitest";
import { look, setBackground } from "../src/ui/theme.js";
import { down, enter, escape, expectOnly, openPlanEditor } from "./lists.js";

chalk.level = 3;
setBackground("dark", 3);

const rows = ["Better numbers", "sums", "It rounds up", "It rounds down"];

it("puts the background of a selected row behind all lines of the selected field", async () => {
  const list = openPlanEditor();
  await list.sees("Better numbers");
  expect(list.behind("sums").length).toBeGreaterThan(1);
  for (const row of rows) {
    expectOnly(list, row, rows, look.row!);
    await list.type(down);
  }
  // The place for a new line, which is the same in each section.
  expect(list.behind("+ add")).toEqual([[look.row], [undefined], [undefined]]);
});

it("takes it away while the user types in the field", async () => {
  const list = openPlanEditor();
  await list.sees("Better numbers");
  await list.type(down);
  expectOnly(list, "sums", rows, look.row!);
  await list.type(enter);
  await list.sees("leave as it was");
  expect(list.withBackground()).toEqual([]);
  await list.type(escape);
  await list.sees("edit line");
  expectOnly(list, "sums", rows, look.row!);
});
