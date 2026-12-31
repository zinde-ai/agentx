import chalk from "chalk";
import { expect, it } from "vitest";
import { look, setBackground } from "../src/ui/theme.js";
import { down, expectOnly, openProjects } from "./lists.js";

chalk.level = 3;
setBackground("dark", 3);

it("puts the background of a selected row behind every kind of row in Projects", async () => {
  const list = openProjects();
  // A folder that was found shows its path too. A project does as well.
  const rows = ["Waiting run", "How does it work?", "Working run", "/code/shop", "/code/recipes", "/code/garden", "/code/kitchen"];
  await list.sees("/code/kitchen");
  for (const row of rows) {
    expectOnly(list, row, rows, look.row!);
    await list.type(down);
  }
});

it("puts it behind the row that tells agentx something", async () => {
  const list = openProjects();
  await list.type("shop");
  await list.sees("Tell agentx: shop");
  const rows = ["Waiting run", "Working run", "/code/shop", "Tell agentx: shop"];
  expectOnly(list, "Waiting run", rows, look.row!);
  await list.type(down, down, down);
  expectOnly(list, "Tell agentx: shop", rows, look.row!);
});

it("puts it behind a folder that the user typed", async () => {
  const list = openProjects();
  // Part of the path of what is in the list, so that there are other rows below it.
  await list.type("/code/");
  await list.sees("Open /code");
  const rows = ["Open /code", "/code/recipes", "/code/garden"];
  expectOnly(list, "Open /code", rows, look.row!);
  await list.type(down, down, down, down);
  expect(list.behind("Open /code")).toEqual([[undefined]]);
  expectOnly(list, "/code/recipes", rows, look.row!);
});
