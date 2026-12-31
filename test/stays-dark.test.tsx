import chalk from "chalk";
import { it, expect } from "vitest";
import { Shells } from "../src/shells.js";
import { setBackground } from "../src/ui/theme.js";
import { openHome } from "./home-screen.js";
import { ctrl, enter, expectLit, expectStaysDark, openApp } from "./window.js";

chalk.level = 3;
setBackground("dark", 3);

it("does not light up text, titles, the box for an idea, and keys without a click on the home screen", async () => {
  const window = await openHome();
  const box = window.find("What do you want to build?");
  const places = [
    window.find("shop"),
    box,
    { x: box.x, y: box.y - 1 }, // Its frame.
  ];
  for (const title of ["Needs you", "Questions", "Finished"]) places.push(window.find(title, { below: "ctrl+g" }));
  places.push(window.find("enter send"));
  for (const place of places) await expectStaysDark(window, "tab setup", place);
});

it("does not light up what is inside the user's shell, only the key in its title", async () => {
  const shells = new Shells({ shell: "/bin/sh", onBell: () => {} });
  const window = await openApp({ shells });
  await window.type(ctrl("s"));
  await window.sees("Your shell in the project repo");
  shells.take("echo some output\r");
  await window.sees("\nsome output");
  const title = window.find("Your shell");
  for (const place of [title, window.find("some output", { below: "some output" }), { x: 60, y: title.y + 10 }]) await expectStaysDark(window, "ctrl+s hide", place);
  // agentx above it still lights up.
  await window.move("tab setup");
  await expectLit(window, "tab setup");
  shells.close();
});

it("does not light up settings and safeguards that a click does nothing to", async () => {
  const window = await openApp();
  await window.type("\t");
  await window.sees("Every run goes through these steps");
  await window.sees("you approve");
  await expectStaysDark(window, "esc back", window.find("you approve"));
  await expectStaysDark(window, "esc back", window.find("Every run goes"));
  await window.type("s");
  await window.sees("Practice mode");
  for (const text of ["Could go through without you", "Tests and reviews", "A failed, skipped, or unclear check", "↑↓ choose"]) await expectStaysDark(window, "Practice mode", window.find(text));
  await window.click("Changed lines");
  await window.sees("enter save");
  // Clicks on the rows are ignored until this is typed.
  await expectStaysDark(window, "Setup", window.find("Practice mode"));
  await expectStaysDark(window, "Setup", window.find("New packages"));
});

it("does not light up folders while searching, when a click does nothing to them", async () => {
  const window = await openApp();
  await window.type("Add multiply to math", enter);
  await window.sees("Build this?");
  await window.type("\u001b", ctrl("f"));
  await window.sees("▸ math");
  await window.type("multiply");
  await window.sees("▾ math");
  await expectStaysDark(window, "Add a multiply function", window.find("▾ math"));
});

it("does not light up the question and the text of a plan", async () => {
  const window = await openApp();
  await window.type("Add multiply to math", enter);
  await window.sees("Build this?");
  for (const text of ["Build this?", "Done when", "multiply(3, 4) returns 12", "enter choose"]) await expectStaysDark(window, "2. Edit it yourself", window.find(text));
  expect(window.text()).toContain("Build this?");
});
