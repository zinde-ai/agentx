import stringWidth from "string-width";

const plain = /^[ -~]*$/;
/** Control characters could steer the terminal. The others are invisible, or make a line read in another order than it runs. */
const unsafe = /[\p{Cc}\u061c\u200b\u200e\u200f\u2028\u2029\u202a-\u202e\u2060\u2066-\u2069\ufeff]/gu;

export function safe(text: string): string {
  return plain.test(text) ? text : text.replaceAll("\t", "  ").replace(unsafe, "�");
}

export const widthOf = (text: string) => (plain.test(text) ? text.length : stringWidth(text));

const letters = new Intl.Segmenter();

/** Where to cut a text so that each piece fits, after a space if there is one near. The first piece starts at 0. */
export function cuts(text: string, width: number): number[] {
  // No letter is wider than two columns for each of its units.
  if (text.length * 2 <= width) return [0];
  const starts = [0];
  if (plain.test(text)) {
    for (let start = 0; text.length - start > width; starts.push(start)) start = afterSpace(text, start, start + width);
    return starts;
  }
  let used = 0;
  for (const { segment, index } of letters.segment(text)) {
    const size = stringWidth(segment);
    if (used + size > width) {
      const start = afterSpace(text, starts.at(-1)!, index);
      starts.push(start);
      used = stringWidth(text.slice(start, index));
    }
    used += size;
  }
  return starts;
}

/** The last place after a space, if a cut there leaves no more than a quarter of the row empty. */
function afterSpace(text: string, start: number, end: number): number {
  const from = start + Math.floor((end - start) * 0.75);
  const space = text.slice(from, end).lastIndexOf(" ");
  return space === -1 ? end : from + space + 1;
}

/** Shortens a path from the left, because its end says the most. */
export function fitPath(path: string, width: number): string {
  if (widthOf(path) <= width) return path;
  const units = [...letters.segment(path)].map(({ segment }) => segment);
  while (units.length > 0 && widthOf(units.join("")) > width - 1) units.shift();
  return `…${units.join("")}`;
}
