import chalk from "chalk";
import { expect, it } from "vitest";
import { look, setBackground } from "../src/ui/theme.js";
import { down, expectOnly, openFind } from "./lists.js";

chalk.level = 3;
setBackground("dark", 3);

it("puts the background of a selected row behind folders, runs and notes in Find", async () => {
  const list = openFind();
  await list.sees("Second note");
  const rows = ["▾ math", "Multiply run", "First note", "Second note", "▸ reports"];
  for (const row of rows) {
    expectOnly(list, row, rows, look.row!);
    await list.type(down);
  }
});

it("leaves out the line below a hit", async () => {
  const list = openFind();
  await list.sees("Second note");
  await list.type("rounded");
  const below = ["The result is rounded up.", "Numbers are rounded."];
  const rows = ["▾ math", "Multiply run", "First note", ...below];
  await list.sees(below[1]!);
  // The first hit is selected, which is below its folder.
  expectOnly(list, "Multiply run", rows, look.row!);
  await list.type(down);
  expectOnly(list, "First note", rows, look.row!);
  expect(list.withBackground()).toHaveLength(1);
});
