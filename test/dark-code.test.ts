import chalk from "chalk";
import { expect, it } from "vitest";
import { ChangesView, themeFor } from "../src/changes/index.js";
import { markdownLines } from "../src/ui/markdown.js";
import { look, setBackground } from "../src/ui/theme.js";
import { readable, tooClose } from "./colors.js";

chalk.level = 3;

const code = 'const total = sum("text", 12); // why';
const kinds = { comment: "// why", string: '"text"', keyword: "const", number: "12", name: "sum" };
type Part = { text: string; color?: string; backgroundColor?: string };

/** Every kind of code has a colour of its own here, that can be read on what is behind it. */
function expectReadable(parts: Part[], behind: string) {
  const colors = Object.entries(kinds).map(([kind, text]) => {
    const part = parts.find((part) => part.text === text);
    expect(part, `${kind} in ${JSON.stringify(parts)}`).toMatchObject({ color: expect.any(String), backgroundColor: behind });
    return { what: kind, color: part!.color!, behind, least: readable };
  });
  expect(tooClose(colors)).toEqual([]);
  expect(new Set(colors.map(({ color }) => color)).size).toBe(5);
}

it("keeps code readable in a code box", () => {
  setBackground("dark", 3);
  const [line] = markdownLines(`\`\`\`ts\n${code}\n\`\`\``, 60);
  expectReadable(line!.parts!, look.panel!);
});

it("keeps code readable in added and removed lines", () => {
  const theme = themeFor(3, "dark");
  const diff = (sign: "+" | "-") => `diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1,${sign === "-" ? 2 : 1} +1,${sign === "+" ? 2 : 1} @@\n let a;\n${sign}${code}\n`;
  for (const [sign, behind] of [["+", theme.added.line], ["-", theme.removed.line]] as const) {
    const view = new ChangesView(diff(sign), { width: 80, theme });
    const row = view.slice(0, view.length).find(({ text }) => text.includes("total"));
    expectReadable(row!.parts, behind!);
  }
});
