import stringWidth from "string-width";
import { describe, expect, it } from "vitest";
import { card } from "../src/ui/page.js";
import { markdownLines } from "../src/ui/markdown.js";
import { look, setBackground } from "../src/ui/theme.js";

const textOf = (source: string, width = 60) => markdownLines(source, width).map(({ text }) => text.trimEnd());
const partOf = (source: string, text: string) => markdownLines(source, 60).flatMap(({ parts = [] }) => parts).find((part) => part.text === text);

describe("markdown", () => {
  it("shows lists in lists, numbers, and tasks", () => {
    expect(textOf("Do this:\n1. First\n   - one\n     - two\n2. Second\n\n* [x] done\n* [ ] open")).toEqual([
      "Do this:",
      "  1. First",
      "     ◦ one",
      "       ▪ two",
      "  2. Second",
      "",
      "  ✓ done",
      "  ☐ open",
    ]);
    expect(textOf("9. nine\n10. ten")).toEqual(["   9. nine", "  10. ten"]);
    expect(textOf(`- ${"word ".repeat(12)}`, 30).slice(1).every((line) => line.startsWith("    word"))).toBe(true);
  });

  it("puts a heading right above its text, and space before it", () => {
    expect(textOf("# One\n\ntext\n## Two\n- a")).toEqual(["One", "text", "", "Two", "  • a"]);
  });

  it("keeps the line breaks of the author", () => {
    expect(textOf("One\nTwo\n\nThree")).toEqual(["One", "Two", "", "Three"]);
  });

  it("styles words, also inside each other", () => {
    expect(partOf("a **bold `code`** b", "code")).toMatchObject({ bold: true, color: look.focus });
    expect(partOf("an *important* word", "important")).toMatchObject({ italic: true });
    expect(partOf("~~old~~ new", "old")).toMatchObject({ strikethrough: true });
  });

  it("says where a link goes, unless its text does", () => {
    expect(textOf("[the guide](docs/guide.md), [src/a.ts](src/a.ts), https://example.com")).toEqual(["the guide (docs/guide.md), src/a.ts, https://example.com"]);
  });

  it("does not take the signs out of paths and tags", () => {
    const text = "src/*.ts and test/*.ts, **/*.md, __init__.py, ~5 or ~6, Array<string>, a_b_c, 2 * 3 * 4";
    expect(textOf(text, 120)).toEqual([text]);
  });

  it("draws a table in columns", () => {
    expect(textOf("| Name | Size |\n| --- | ---: |\n| `a` | 1 |\n| long | 200 |")).toEqual(["Name │ Size", "─────┼─────", "a    │    1", "long │  200"]);
  });

  it("breaks the cells of a wide table, and shows rows as blocks when nothing else fits", () => {
    const table = `| Name | What it does | Where |\n| --- | --- | --- |\n| one | ${"many words ".repeat(5)} | here |\n| two | few | ${"there ".repeat(6)} |`;
    const lines = markdownLines(table, 50);
    expect(Math.max(...lines.map(({ text }) => stringWidth(text)))).toBeLessThanOrEqual(50);
    expect(lines.filter(({ text }) => text.includes("─┼─"))).toHaveLength(2);
    expect(textOf(table, 24).slice(0, 2)).toEqual(["one", "  What it does: many"]);
  });

  it("shows settings at the top of a file as code, and never loses a tag", () => {
    expect(textOf("---\nname: a\nstatus: open\n---\n# Title")).toEqual(["  name: a", "  status: open", "", "Title"]);
    expect(textOf("<details>\nmore\n</details>")).toEqual(["<details>", "more", "</details>"]);
  });

  it("keeps control characters away from the terminal", () => {
    const text = textOf("a\u001b[31mred\u0007\n\n```sh\necho \u001b]0;x\u0007\u202e\n```\n\n| \u001b[2J |\n| - |").join("\n");
    expect(text).not.toMatch(/[\u0000-\u0009\u000b-\u001f\u202e]/);
  });

  it("puts code on a background as wide as the text", () => {
    setBackground("dark", 3);
    const { panel } = look;
    const lines = markdownLines("```ts\nconst a = 1;\n\nrun(a);\n```", 30);
    setBackground(undefined);
    expect(lines.map(({ text }) => text.length)).toEqual([30, 30, 30]);
    expect(lines.flatMap(({ parts }) => parts!).every(({ backgroundColor }) => backgroundColor === panel)).toBe(true);
  });

  const everything = "# 日本語 🎉 title\n\ntext **bold** [link](https://example.com/a/very/long/address/that/does/not/fit)\n\n> quote\n> - in a list\n>   ```js\n>   const text = \"日本語のテキスト\"; // and more than fits\n>   ```\n\n1. a\n   1. b\n      1. c\n         1. d\n            1. e\n\n| 日本語 | b |\n| - | - |\n| a-very-long-word-that-does-not-fit-into-the-column | `x` 🎉 |\n\n---\n";
  it.each([24, 40, 80, 200])("keeps the frame of a card of %i columns straight", (width) => {
    const lines = card({ title: "Answer", width }, markdownLines(everything, width - 4));
    expect(new Set(lines.map(({ text }) => stringWidth(text)))).toEqual(new Set([width]));
  });
});

