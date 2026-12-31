import { Box, useInput, type BoxProps, type DOMElement } from "ink";
import { useContext, useLayoutEffect, useRef, type ReactNode } from "react";
import type { Display, Range } from "./display.js";
import { MouseContext, placeOf, useMouse, type Mouse } from "./mouse.js";

/** How a line goes on with the text of the one above it. */
export interface Joins {
  /** The columns in front of the text, which are only there for the looks. */
  indent: number;
  /** Whether the line was broken at a space, and not inside a word. */
  space: boolean;
}
/** The columns of a line that a selection takes. */
export interface Area {
  from: number;
  width: number;
  /** Lines with the same one are selected together. */
  of?: object;
  joins?: Joins;
}
/** What a selection has to know about a line. */
export interface SelectableLine {
  joins?: Joins;
  /** Without them, the whole line can be selected. */
  areas?: Area[];
}

export const areasOf = ({ areas, joins }: SelectableLine, width = Number.POSITIVE_INFINITY): Area[] => areas ?? [{ from: 0, width, joins }];

/** A part of a screen that is selected on its own, without what stands beside it. */
export interface Part {
  element: DOMElement;
  lines?: readonly SelectableLine[];
}

/** Marks a part of the screen as one to select on its own. With its lines, frames stay out, and broken lines are put together again. */
export function Selectable({ lines, children, ...box }: BoxProps & { lines?: readonly SelectableLine[]; children: ReactNode }) {
  const { parts } = useContext(MouseContext);
  const element = useRef<DOMElement>(null);
  useLayoutEffect(() => {
    const part = { element: element.current!, lines };
    parts.add(part);
    return () => void parts.delete(part);
  }, [parts, lines]);
  return (
    <Box ref={element} flexDirection="column" {...box}>
      {children}
    </Box>
  );
}

/** A row that belongs to a selection, or would if the user went on. */
type Slot = Range & Pick<Area, "joins">;

/** Lets the user select text with the mouse. Calls back with it when the button is let go. */
export function useSelection(display: Display | undefined, onSelect: (text: string) => void) {
  const mouse = useContext(MouseContext);
  const slots = useRef<Slot[]>(undefined);
  const stop = () => {
    slots.current = undefined;
    display?.release();
  };
  useMouse((event) => {
    if (!display) return;
    if (event.kind === "drag") {
      slots.current ??= slotsAt(mouse, event.start, display);
      display.mark(selected(slots.current, event.start, event));
    } else if (event.kind === "drop" && slots.current) {
      const text = textOf(selected(slots.current, event.start, event), display);
      stop();
      if (text.trim()) onSelect(text);
    } else stop();
  });
  useInput(stop);
}

/** Every row that can be selected together with a place on the screen. */
function slotsAt({ parts }: Mouse, { x, y }: { x: number; y: number }, { columns, rows }: Display): Slot[] {
  const [inside] = [...parts]
    .map((part) => ({ ...part, ...placeOf(part.element) }))
    .filter(({ left, top, width, height }) => x >= left && x < left + width && y >= top && y < top + height)
    .sort((a, b) => a.width * a.height - b.width * b.height);
  // Every screen has an empty column at each side.
  const { left, top, width, height, lines } = inside ?? { left: 1, top: 0, width: columns - 2, height: rows, lines: undefined };
  if (!lines) return Array.from({ length: height }, (_, row) => ({ y: top + row, from: left, to: left + width }));
  const distance = ({ from, width }: Area) => Math.max(left + from - x, x - (left + from + width - 1), 0);
  const line = lines[y - top];
  const [nearest] = line ? areasOf(line).sort((a, b) => distance(a) - distance(b)) : [];
  if (!nearest) return [];
  return lines.flatMap((line, row) =>
    areasOf(line)
      .filter((area) => area.of === nearest.of)
      .map(({ from, width: wide, joins }) => ({ y: top + row, from: left + from + (joins?.indent ?? 0), to: left + Math.min(width, from + wide), joins })),
  );
}

/** The rows between two places, as text runs: from the first place to the end of its row, and up to the second one. */
function selected(slots: Slot[], one: { x: number; y: number }, other: { x: number; y: number }): Slot[] {
  const [start, end] = one.y < other.y || (one.y === other.y && one.x <= other.x) ? [one, other] : [other, one];
  return slots
    .filter(({ y }) => y >= start.y && y <= end.y)
    .map((slot) => ({ ...slot, from: slot.y === start.y ? Math.max(slot.from, start.x) : slot.from, to: slot.y === end.y ? Math.min(slot.to, end.x + 1) : slot.to }));
}

function textOf(slots: Slot[], display: Display): string {
  const lines: string[] = [];
  for (const slot of slots) {
    const text = slot.to > slot.from ? display.read(slot) : "";
    const { joins } = slot;
    const before = joins && lines.pop();
    if (before === undefined) lines.push(text);
    // Without a space, the word goes on, and what is at the end of the row above is part of the text.
    else lines.push(joins!.space ? `${before.trimEnd()} ${text}` : before + text);
  }
  return lines.map((line) => line.trimEnd()).join("\n").trimEnd();
}
