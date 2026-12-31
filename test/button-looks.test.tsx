import chalk from "chalk";
import { describe, expect, it, vi } from "vitest";
import { setBackground, type Background } from "../src/ui/theme.js";
import { ScriptedProvider, spec } from "./helpers.js";
import { openHome } from "./home-screen.js";
import { buttonColor, enter, expectButton, expectNoButton, hoverColor, openApp } from "./window.js";

const colors = (background: Background | undefined, level: 0 | 1 | 2 | 3) => {
  chalk.level = level;
  setBackground(background, level);
};

// One after the other, because the colours are the same for the whole program.
describe("in other terminals", { concurrent: false }, () => {
  for (const [background, level] of [["light", 3], ["light", 2], ["dark", 2]] as const) {
    it(`fills buttons and lights them up with ${background} colours, ${level === 3 ? "all" : "256"} of them`, async () => {
      colors(background, level);
      const window = await openHome();
      for (const text of ["tab setup", "Projects", "◆ recipes needs you", "✦ agentx found no tests here"]) expectButton(window, text, undefined, buttonColor(level));
      expect(window.under("enter send").every(({ background }) => background === undefined)).toBe(true);
      for (const over of ["tab setup", "Paused run"]) {
        await window.move(over);
        await vi.waitFor(() => expect(window.filledWith(hoverColor(level)).map(({ text }) => text.includes(over))).toEqual([true]));
      }
      window.close();
    });
  }

  for (const [background, level] of [[undefined, 3], ["dark", 1]] as const) {
    it(`swaps the colours of buttons and lit rows with ${background ? "few colours" : "an unknown background"}`, async () => {
      colors(background, level);
      const window = await openHome();
      const isSwapped = (text: string) => window.under(text).every(({ isInverse }) => isInverse);
      const isPlain = (text: string) => window.under(text).every(({ isInverse, background }) => !isInverse && background === undefined);
      for (const text of ["tab setup", "ctrl+c quit", "Projects", "◆ recipes needs you"]) expect(isSwapped(text), text).toBe(true);
      for (const text of ["enter send", "Paused run", "shop"]) expect(isPlain(text), text).toBe(true);
      await window.move("Paused run");
      await vi.waitFor(() => expect(isSwapped("Paused run")).toBe(true));
      expect(isPlain("Finished run 1")).toBe(true);
      await window.move("Finished run 1");
      await vi.waitFor(() => expect(isSwapped("Finished run 1")).toBe(true));
      expect(isPlain("Paused run")).toBe(true);
      window.close();
    });
  }

  it("keeps the colour of the chosen size with few colours", async () => {
    colors("dark", 1);
    const window = await openApp({ provider: new ScriptedProvider({ spec: [() => ({ spec })] }) });
    await window.type("Add multiply to math", enter);
    await window.sees("Build this?");
    const [chosen, other] = [window.under("Medium"), window.under("Small")];
    for (const cell of chosen) expect(cell).toMatchObject({ isInverse: true, isBold: true, background: "named 6" });
    for (const cell of other) {
      expect(cell).toMatchObject({ isInverse: true, isBold: false });
      expect(cell.background).not.toBe("named 6");
    }
    window.close();
  });

  it("fills nothing without colours", async () => {
    colors("dark", 0);
    const window = await openHome();
    await window.move("Paused run");
    const filled = window.lines().flatMap((_, y) => window.cells(y).filter(({ background }) => background !== undefined));
    expect(filled).toEqual([]);
    window.close();
  });
});
