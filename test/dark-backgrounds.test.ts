import { expect, it } from "vitest";
import { look, setBackground, softSurface } from "../src/ui/theme.js";
import { contrast, drawn, tooClose } from "./colors.js";

const soft = "#282d37";

it("keeps the soft dark background that the others are measured against", () => {
  expect(softSurface.background).toBe(soft);
});

it("lets rows, side boxes and frames stand out from a dark background, with all colours", () => {
  setBackground("dark", 3);
  const { row, panel, frame } = look;
  expect(tooClose([
    { what: "row", color: drawn(row, 3), behind: soft, least: 1.5 },
    { what: "panel", color: drawn(panel, 3), behind: soft, least: 1.3 },
    { what: "frame", color: frame, behind: soft, least: 4.5 },
  ])).toEqual([]);
});

it("keeps frames quieter than text, and unlike the active input", () => {
  setBackground("dark", 3);
  const { frame, quiet, focus } = look;
  expect(contrast(frame, soft)).toBeLessThan(contrast((quiet as { color: string }).color, soft));
  expect(frame).not.toBe(focus);
});

it("lets rows and side boxes stand out from a dark background, with 256 colours", () => {
  setBackground("dark", 2);
  const { row, panel } = look;
  expect(tooClose([
    { what: "row", color: drawn(row, 2), behind: soft, least: 1.5 },
    { what: "panel", color: drawn(panel, 2), behind: soft, least: 1.3 },
  ])).toEqual([]);
});
