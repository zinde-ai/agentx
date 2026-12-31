import { stripVTControlCharacters } from "node:util";
import { Chalk } from "chalk";
import stringWidth from "string-width";

type Rgb = [number, number, number];

/** What the 256 colours look like in a terminal that keeps the standard ones. The first 16 differ between terminals. */
export function standard(number: number): Rgb {
  if (number < 16) throw new Error(`Nobody knows how colour ${number} looks.`);
  if (number >= 232) return Array(3).fill(8 + 10 * (number - 232)) as Rgb;
  const steps = [0, 95, 135, 175, 215, 255];
  const at = number - 16;
  return [Math.floor(at / 36), Math.floor(at / 6) % 6, at % 6].map((step) => steps[step]!) as Rgb;
}

export const hex = (rgb: Rgb) => `#${rgb.map((part) => part.toString(16).padStart(2, "0")).join("")}`;

/** The colour that reaches the screen as a background: "#364052" or "ansi256(239)", drawn with a number of colours. */
export function drawn(color: string | undefined, level: 2 | 3): string {
  const number = /^ansi256\((\d+)\)$/.exec(color ?? "")?.[1];
  if (number) return hex(standard(Number(number)));
  if (!/^#[\da-f]{6}$/i.test(color ?? "")) throw new Error(`${color} is not a colour that can be measured`);
  return level === 3 ? color! : cellsOf(new Chalk({ level }).bgHex(color!)("x"))[0]!.background!;
}

/** How far apart two colours like "#282d37" are, as WCAG measures it. */
export function contrast(one: string, other: string) {
  const light = (color: string) => {
    if (!/^#[\da-f]{6}$/i.test(color)) throw new Error(`${color} is not a colour that can be measured`);
    const [red, green, blue] = [1, 3, 5].map((at) => {
      const part = Number.parseInt(color.slice(at, at + 2), 16) / 255;
      return part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4;
    }) as Rgb;
    return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
  };
  const [low, high] = [light(one), light(other)].sort((a, b) => a - b) as [number, number];
  return (high + 0.05) / (low + 0.05);
}

/** The columns of a line that was drawn, with the background that each one has. */
export function cellsOf(line: string): { text: string; background?: string }[] {
  const cells: { text: string; background?: string }[] = [];
  let background: string | undefined;
  for (const [piece, codes] of line.matchAll(/\u001b\[([\d;]*)m|[^\u001b]+|\u001b/g)) {
    if (codes === undefined) {
      for (const letter of stripVTControlCharacters(piece)) for (let column = 0; column < stringWidth(letter); column++) cells.push({ text: column === 0 ? letter : "", background });
      continue;
    }
    const numbers = codes.split(";").map(Number);
    for (let at = 0; at < numbers.length; at++) {
      const code = numbers[at]!;
      if (code === 38 || code === 48) {
        const isRgb = numbers[at + 1] === 2;
        if (code === 48) background = hex(isRgb ? (numbers.slice(at + 2, at + 5) as Rgb) : standard(numbers[at + 2]!));
        at += isRgb ? 4 : 2;
      } else if (code === 0 || code === 49) background = undefined;
      else if ((code >= 40 && code <= 47) || (code >= 100 && code <= 107)) background = `named ${code}`;
    }
  }
  return cells;
}

/** What does not stand out enough, or cannot be read, in words. Tests expect it to be empty. */
export const tooClose = (pairs: { what: string; color: string; behind: string; least: number }[]) =>
  pairs.flatMap(({ what, color, behind, least }) => {
    const found = contrast(color, behind);
    return found >= least ? [] : [`${what}: ${color} on ${behind} has ${found.toFixed(2)}, not ${least}`];
  });

/** WCAG asks for this much for text. The tests of the theme ask for a little more than that. */
export const readable = 4.5 + 1e-9;
