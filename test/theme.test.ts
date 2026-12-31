import { expect, it } from "vitest";
import { backgroundFrom, backgroundOf, look, setBackground, softSurface, surfaceFor } from "../src/ui/theme.js";

it("tells a light background from a dark one", () => {
  expect(["rgb:ffff/ffff/ffff", "rgb:fd/f6/e3", "rgb:1e1e/1e1e/2e2e", "rgba:0000/2b2b/3636/ffff", "", "rgb:"].map(backgroundOf)).toEqual(["light", "light", "dark", "dark", undefined, undefined]);
  expect(["0;15", "0;default;7", "15;0", "15;default", undefined].map(backgroundFrom)).toEqual(["light", "light", "dark", undefined, undefined]);
});

/** How far apart two colours are, as WCAG measures it. */
function contrast(one: string, other: string) {
  const light = (color: string) => {
    const [red, green, blue] = [1, 3, 5].map((at) => {
      const part = Number.parseInt(color.slice(at, at + 2), 16) / 255;
      return part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4;
    }) as [number, number, number];
    return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
  };
  const [low, high] = [light(one), light(other)].sort((a, b) => a - b) as [number, number];
  return (high + 0.05) / (low + 0.05);
}

it("softens only a background that is darker than its own", () => {
  const softened = ["rgb:0000/0000/0000", "rgb:1c1c/1d1d/1f1f", "rgb:0000/2b2b/3636", "rgb:4444/4747/5a5a", "rgb:ffff/ffff/ffff", ""].map((own) => surfaceFor(own, 3) !== undefined);
  expect(softened).toEqual([true, true, true, false, false, false]);
  // With few colours, the terminal's own fit its own background best.
  expect(surfaceFor("rgb:0000/0000/0000", 1)).toBeUndefined();
});

it("keeps every text readable on common backgrounds, also in the selected row", () => {
  const backgrounds = { dark: [softSurface.background, "#000000", "#1e1e1e", "#282c34", "#002b36"], light: ["#ffffff", "#fdf6e3"] } as const;
  for (const [background, screens] of Object.entries(backgrounds)) {
    setBackground(background as keyof typeof backgrounds, 3);
    const { brand, focus, you, busy, good, bad, quiet, row, panel, selection } = look;
    for (const color of [brand, focus, you, busy, good, bad, (quiet as { color: string }).color]) {
      for (const screen of [...screens, row!, panel!, selection!]) expect(contrast(color, screen), `${color} on ${screen}`).toBeGreaterThan(4.5);
    }
  }
  // Nothing is known here, so the terminal's own colours are used.
  setBackground(undefined, 3);
  expect(look.you).toBe("yellow");
  setBackground("light", 1);
  expect(look.you).toBe("yellow");
});
