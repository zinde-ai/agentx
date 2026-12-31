import chalk from "chalk";
import { expect, it } from "vitest";
import { Shells } from "../src/shells.js";
import { setBackground } from "../src/ui/theme.js";
import { ScriptedProvider, spec } from "./helpers.js";
import { openHome } from "./home-screen.js";
import { buttonColor, ctrl, enter, expectButton, expectNoButton, openApp, type Cell } from "./window.js";

chalk.level = 3;
setBackground("dark", 3);

const provider = () => new ScriptedProvider({ spec: [() => ({ spec: { ...spec, outOfScope: ["Division"] } })] });

/** The open tab and the chosen size stand out from the buttons beside them. */
const expectChosen = (cells: Cell[]) => {
  for (const { background, isBold } of cells) {
    expect(isBold).toBe(true);
    expect(background).toBeDefined();
    expect(background).not.toBe(buttonColor());
  }
};

it("fills the keys that can be clicked, the way back, and the two lines on the home screen", async () => {
  const window = await openHome();
  for (const key of ["↓ list", "ctrl+f find", "ctrl+t backlog", "tab setup", "ctrl+p projects", "ctrl+s shell", "ctrl+c quit"]) {
    expect(expectButton(window, key).text, "a button with one space at each side").toBe(` ${key} `);
  }
  expect(expectButton(window, "Projects").text).toBe(" Projects ");
  expectButton(window, "◆ recipes needs you");
  expectButton(window, "✦ agentx found no tests here   ctrl+g let agents add them");
});

it("does not fill what only works on the keyboard, titles, and other text", async () => {
  const window = await openHome();
  expectButton(window, "tab setup");
  for (const text of ["enter send", "What do you want to build?", "shop", "Needs you", "Finished", "›"]) expectNoButton(window, text, text === "Needs you" ? { below: "What do you" } : undefined);
  // Rows look as they did.
  for (const row of ["Waiting run", "Paused run", "Finished run 1", "How does it work?", "2 more finished"]) expectNoButton(window, row);
});

it("fills the sizes and the sections of a plan, apart from the chosen size", async () => {
  const window = await openApp({ provider: provider() });
  await window.type("Add multiply to math", enter);
  await window.sees("Build this?");
  expectButton(window, "Projects");
  expectButton(window, "repo");
  expectNoButton(window, "Add a multiply function");
  expectButton(window, "▸ Not included");
  expectButton(window, "▸ Chosen for you");
  expectButton(window, "Small");
  expectButton(window, "Large");
  expectNoButton(window, "Build this?");
  expectNoButton(window, "1. Approve and build");
  // These two only work on the keyboard here, unlike the one after them.
  expectNoButton(window, "enter choose");
  expectNoButton(window, "←→ size");
  expectButton(window, "d read all of it");
  expectChosen(window.under("Medium"));

  await window.click("Small");
  await window.click("▸ Not included");
  await window.sees("Division");
  expectButton(window, "▾ Not included");
  expectButton(window, "Medium");
  expectChosen(window.under("Small"));
  expectNoButton(window, "Division");
});

it("fills the tabs that are not open, and Details on a run", async () => {
  const window = await openApp();
  await window.type("Add multiply to math", enter);
  await window.sees("Build this?");
  await window.type("d");
  await window.sees("Activity");
  // The line above has the steps of the run, and some have the same names.
  const tabs = { below: "── " };
  for (const tab of ["Activity", "Checks", "Changes", "Context", "Time", "Cost"]) expect(expectButton(window, tab, tabs).text).toBe(` ${tab} `);
  expectChosen(window.under("Plan", tabs));
  await window.click("Cost");
  await window.sees("By agent");
  expectButton(window, "Plan", tabs);
  expectChosen(window.under("Cost", tabs));
  expectNoButton(window, "By agent");
  await window.click("close details");
  await window.sees("Approve and build");
  await window.type("1");
  await window.sees("Merge into main?");
  expectButton(window, "▸ Details");
});

it("fills the key in the title of the shell, and nothing else there", async () => {
  const shells = new Shells({ shell: "/bin/sh", onBell: () => {} });
  const window = await openApp({ shells });
  await window.type(ctrl("s"));
  await window.sees("Your shell in the project repo");
  expectButton(window, "ctrl+s hide", { below: "What do you want to build?" });
  const { y } = window.find("Your shell");
  expect(window.filledWith(buttonColor()).filter((piece) => piece.y >= y)).toHaveLength(1);
  shells.close();
});

it("does not fill any key while the user types a name", async () => {
  const window = await openApp();
  await window.type("\t");
  await window.sees("n new agent");
  expectButton(window, "n new agent");
  await window.type("n");
  await window.sees("enter create");
  expectNoButton(window, "enter create");
  expectNoButton(window, "esc back");
  expectNoButton(window, "Setup");
});
