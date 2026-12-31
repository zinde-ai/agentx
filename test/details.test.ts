import { expect, it } from "vitest";
import { card, cardWidth, exactLines, outputLines, richLines, sideBySide, spread } from "../src/ui/page.js";
import stringWidth from "string-width";

it("keeps the frame of a card straight, whatever is inside", () => {
  const long = "Ünïcode 日本語のテキスト 🎉 `code`, and a-very-long-word-without-any-space-in-it, **bold**";
  const width = 30;
  const lines = card({ title: `${long} ${long}`, note: "passed", width }, [
    ...richLines(long, width - 4, { mark: { text: "• " } }),
    ...exactLines(long, width - 4),
    ...outputLines("\u001b[31mred\u001b[0m\r\n\tnext \u0007", width - 4),
  ]);
  expect(new Set(lines.map(({ text }) => stringWidth(text)))).toEqual(new Set([width]));
  const text = lines.map((line) => line.text).join("\n");
  expect(text).not.toMatch(/[\u0000-\u0009\u000b-\u001f]/);
  expect(text).toContain("│ red ");
});

it("keeps the frame straight when its title is too long", () => {
  expect(card({ title: "A title that does not fit", width: 20 }, []).map(({ text }) => stringWidth(text))).toEqual([20, 20]);
});

it("spreads cards over the whole width, in the order in which they are read", () => {
  const cards = (width: number) => ["one", "two", "three"].map((title, index) => card({ title, width: cardWidth(width) }, richLines("日本語 `code` ".repeat(index === 0 ? 40 : 1), cardWidth(width) - 4)));
  for (const width of [40, 145, 146, 223, 299, 300, 400]) {
    const lines = spread(cards(width), width).map(({ text }) => text);
    expect(Math.max(...lines.map((line) => stringWidth(line)))).toBeGreaterThan(width - 3);
    expect(Math.max(...lines.map((line) => stringWidth(line)))).toBeLessThanOrEqual(width);
    // Frames stay straight beside a card that is longer or shorter.
    expect(new Set(lines.filter((line) => line.startsWith("│") || line.startsWith("╭")).map((line) => stringWidth(line.split(/(?<=[│╮]) {2}/)[0]!)))).toEqual(new Set([cardWidth(width)]));
  }
  expect(spread(cards(223), 223)[0]!.text).toMatch(/ one .* two /);
});

it("leaves a click to the one side that it is meant for", () => {
  const onClick = () => {};
  const [first, second] = sideBySide([[{ text: "a", onClick }, { text: "b" }], [{ text: "c" }]], 10);
  expect(first!.cells?.map(({ line }) => line.onClick)).toEqual([onClick, undefined]);
  expect(second!.cells).toBeUndefined();
});
