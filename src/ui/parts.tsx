import { Box, Text, useAnimation, useInput, usePaste, useWindowSize } from "ink";
import { Clickable, useMouse } from "./mouse.js";
import { createContext, useContext, useReducer, useRef, useState, type ReactNode } from "react";
import type { GateStatus } from "../types.js";
import { elapsed, wrap, type Step } from "./format.js";
import { Selectable, type SelectableLine } from "./selection.js";
import { buttonFill, look, onButton } from "./theme.js";

export const colorOf = (state: Step["state"] | GateStatus) =>
  ({ done: look.good, passed: look.good, active: look.busy, running: look.busy, failed: look.bad, waiting: undefined })[state];

const frames = "⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏";

export function Spinner() {
  const { frame } = useAnimation({ interval: 100 });
  return <Text color={look.busy}>{frames[frame % frames.length]}</Text>;
}

export function Elapsed({ since }: { since: string }) {
  useAnimation({ interval: 1000 });
  return <Text {...look.quiet}>{elapsed(since)}</Text>;
}

/** A line below the screen that goes with the next key. */
export interface Notice {
  tone: "good" | "bad" | "you" | "busy";
  text: string;
}
const noticeMark: Record<Notice["tone"], string> = { good: "✓", bad: "✗", you: "◆", busy: "●" };

interface ScreenProps {
  width: number;
  /** The height of the terminal that agentx has. */
  rows: number;
  message?: Notice;
  /** Gets the height that the message leaves. */
  children(height: number): ReactNode;
}

/** All that agentx shows: one screen, and below it what agentx has to say about the last key. */
export function Screen({ width, rows, message, children }: ScreenProps) {
  const lines = message ? wrap(message.text, width - 2) : [];
  return (
    <Box flexDirection="column" paddingX={1} height={rows} overflow="hidden">
      {children(rows - lines.length)}
      {message &&
        lines.map((line, index) => (
          <Text key={index} color={look[message.tone]}>
            {index === 0 ? noticeMark[message.tone] : " "} {line}
          </Text>
        ))}
    </Box>
  );
}

/** A screen above the one that is open. */
export interface Crumb {
  name: string;
  /** What a click on it does. */
  go(): void;
}

interface HeaderProps {
  /** What the screen is about. */
  title: string;
  /** The way back, from the top down. */
  above?: Crumb[];
  note?: string;
}

/** The first line of every screen: where the user is, and at the right what it cost so far. */
export function Header({ title, above = [], note }: HeaderProps) {
  return (
    <Box justifyContent="space-between" gap={2}>
      <Box gap={1}>
        <Box flexShrink={0}>
          <Text bold inverse color={look.brand}>
            {" agentx "}
          </Text>
        </Box>
        {/* The fill at each side of a name is also what sets it apart from the arrows, so there is no gap here. */}
        <Box>
          {above.map(({ name, go }, index) => (
            <Box key={index} flexShrink={0}>
              <Clickable onClick={go} isButton>
                <Text {...buttonFill()} {...onButton({ color: look.focus })}>{` ${name} `}</Text>
              </Clickable>
              <Text {...look.quiet}>›</Text>
            </Box>
          ))}
          <Text bold wrap="truncate-end">
            {above.length > 0 ? ` ${title}` : title}
          </Text>
        </Box>
      </Box>
      {note && (
        <Box flexShrink={0}>
          <Text {...look.quiet}>{note}</Text>
        </Box>
      )}
    </Box>
  );
}

/** A bar along the left side of what the user has to look at. Its colour says why. */
export function Marked({ color, children }: { color: string; children: ReactNode }) {
  return (
    <Box flexDirection="column" flexShrink={0} borderStyle="bold" borderTop={false} borderRight={false} borderBottom={false} borderColor={color} paddingLeft={1}>
      <Selectable flexShrink={0}>{children}</Selectable>
    </Box>
  );
}
/** The columns that the bar and the space beside it take. */
export const markedIndent = 2;

export interface KeyHint {
  key: string;
  does: string;
  /** What a click on it does. Left out where the key only makes sense on the keyboard. */
  act?(): void;
}

/** Keys that work on a screen without being its own. */
export const MoreKeys = createContext<KeyHint[]>([]);

/** The keys that work right now, at the bottom of a screen. The last ones are left out when there is no room for them. */
export function Keys({ keys }: { keys: KeyHint[] }) {
  const { columns } = useWindowSize();
  const isLive = useContext(HasKeys);
  const all = [...keys, ...useContext(MoreKeys)];
  const sizeOf = ({ key, does }: KeyHint) => key.length + does.length + 3;
  // The way out always has its place, also where the others do not all fit.
  const isExit = ({ key, does }: KeyHint) => key === "esc" || does === "quit";
  let end = -2 + all.filter(isExit).reduce((sum, hint) => sum + sizeOf(hint), 0);
  let isFull = false;
  const shown = all.filter((hint) => {
    if (isExit(hint)) return true;
    isFull ||= (end += sizeOf(hint)) > Math.max(40, columns - 2);
    return !isFull;
  });
  // With a space at each side of every key, and one between them. Not where that would push a key off the screen.
  const hasRoom = shown.reduce((sum, { key, does }) => sum + key.length + does.length + 4, -1) <= columns - 2;
  const space = hasRoom ? " " : "";
  return (
    <Box gap={hasRoom ? 1 : 2} height={1} overflow="hidden">
      {shown.map(({ key, does, act }) => {
        const style = <Style extends { color?: string; dimColor?: boolean }>(own: Style) => (act ? onButton(own) : own);
        return (
          <Clickable key={key} onClick={act ?? (() => undefined)} lights={act !== undefined} isButton={act !== undefined} flexShrink={0}>
            <Text {...(act && buttonFill())}>
              {space}
              <Text bold {...style(isLive ? { color: look.focus } : look.quiet)}>
                {key}
              </Text> <Text {...style(look.quiet)}>{does}</Text>
              {space}
            </Text>
          </Clickable>
        );
      })}
    </Box>
  );
}

/** Whether agentx gets the keys, and not a shell that is open beside it. */
export const HasKeys = createContext(true);

interface TextInputProps {
  isActive?: boolean;
  initial?: string;
  placeholder?: string;
  onSubmit(text: string): void;
  onCancel?(): void;
  /** Called with the text after every change. */
  onChange?(text: string): void;
}

export function TextInput({ isActive = true, initial = "", placeholder = "", onSubmit, onCancel, onChange }: TextInputProps) {
  // A ref, because several keys can arrive before the next render.
  const edit = useRef({ text: [...initial], at: [...initial].length });
  const [, redraw] = useReducer((count: number) => count + 1, 0);
  const change = (text: string[], at: number) => {
    const isNew = text.join("") !== edit.current.text.join("");
    edit.current = { text, at: Math.min(text.length, Math.max(0, at)) };
    if (isNew) onChange?.(text.join(""));
    redraw();
  };
  const insert = (input: string) => {
    const { text, at } = edit.current;
    const added = [...input.replace(/\s+/g, " ").replace(/\p{Cc}/gu, "")];
    change([...text.slice(0, at), ...added, ...text.slice(at)], at + added.length);
  };

  usePaste(insert, { isActive });
  useInput(
    (input, key) => {
      const { text, at } = edit.current;
      if (key.escape) {
        if (onCancel) return onCancel();
        return change([], 0);
      }
      if (key.return) {
        const value = text.join("").trim();
        if (value) onSubmit(value);
        return;
      }
      if (key.leftArrow) return change(text, at - 1);
      if (key.rightArrow) return change(text, at + 1);
      if (key.home || (key.ctrl && input === "a")) return change(text, 0);
      if (key.end || (key.ctrl && input === "e")) return change(text, text.length);
      if (key.ctrl && input === "u") return change(text.slice(at), 0);
      if (key.ctrl && input === "w") {
        const before = text.slice(0, at).join("").replace(/\S*\s*$/, "");
        return change([...before, ...text.slice(at)], [...before].length);
      }
      // Terminals send the backspace key as either of these.
      if (key.backspace || key.delete) return at > 0 ? change([...text.slice(0, at - 1), ...text.slice(at)], at - 1) : undefined;
      if (!key.ctrl && !key.meta && !key.tab && input) insert(input);
    },
    { isActive },
  );

  const { text, at } = edit.current;
  const hasCursor = useContext(HasKeys) && isActive;
  if (text.length === 0) {
    return (
      <Text>
        {hasCursor && <Text inverse> </Text>}
        <Text {...look.quiet}>{placeholder}</Text>
      </Text>
    );
  }
  if (!hasCursor) return <Text>{text.join("")}</Text>;
  return (
    <Text>
      {text.slice(0, at).join("")}
      <Text inverse>{text[at] ?? " "}</Text>
      {text.slice(at + 1).join("")}
    </Text>
  );
}

export interface Line extends SelectableLine {
  text: string;
  color?: string;
  backgroundColor?: string;
  bold?: boolean;
  dimColor?: boolean;
  /** The same text in pieces, for a line with more than one style. */
  parts?: Part[];
  onClick?(): void;
  /** Set when it is not a row of a list, but does one thing, as a button does. */
  isButton?: boolean;
  /** Set when only some of what stands side by side can be clicked. */
  cells?: { line: Line; width: number }[];
}
export interface Part {
  text: string;
  color?: string;
  backgroundColor?: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strikethrough?: boolean;
  dimColor?: boolean;
}

export function LineText({ line: { text, parts, onClick, isButton, cells, joins, areas, ...style } }: { line: Line }) {
  if (cells) {
    return (
      <Box>
        {cells.map(({ line, width }, index) => (
          <Box key={index} width={width} flexShrink={0}>
            <LineText line={line} />
          </Box>
        ))}
      </Box>
    );
  }
  const own = <Style extends { color?: string; dimColor?: boolean }>(style: Style) => (isButton ? onButton(style) : style);
  const space = isButton ? " " : "";
  const content = (
    <Text {...own(style)} {...(isButton && buttonFill())} wrap="truncate-end">
      {space}
      {parts ? parts.map((part, index) => <Text key={index} {...own(part)}>{part.text}</Text>) : text || " "}
      {space}
    </Text>
  );
  return onClick ? (
    <Clickable onClick={onClick} isButton={isButton}>
      {content}
    </Clickable>
  ) : (
    content
  );
}

/** A page of lines. Usually an array, but it can also work out the lines when they are needed. */
export interface Lines {
  readonly length: number;
  slice(from: number, to: number): Line[];
}

interface ScrollOptions {
  height: number;
  /** Stays at the newest line until the user scrolls up. */
  follow?: boolean;
  /** Leaves the arrow keys to something else on the screen. */
  pageKeysOnly?: boolean;
  /** The line to begin at. */
  start?: number;
  /** Set to false while the keys belong to something the user types in. */
  isActive?: boolean;
  /** A line that can be scrolled to the top, even if that leaves space below the end. */
  reach?: number;
}

/** Which lines are on screen, moved by the keys and the wheel. */
export function useScroll(length: number, options: ScrollOptions) {
  const { height, follow = false, pageKeysOnly = false, start = 0, isActive = true, reach = 0 } = options;
  const [position, setPosition] = useState<number>();
  const scrolls = length > height || reach > 0;
  // One row goes to the line that says where you are.
  const page = Math.max(1, scrolls ? height - 1 : height);
  const last = Math.max(0, length - page, reach);
  const top = Math.min(last, position ?? (follow ? last : start));
  const move = (by: number) =>
    setPosition((from) => {
      const next = Math.min(last, Math.max(0, Math.min(last, from ?? (follow ? last : start)) + by));
      return follow && next === last ? undefined : next;
    });

  useInput(
    (input, key) => {
      if (key.pageUp) move(-page);
      if (key.pageDown) move(page);
      if (input === "k" || (key.upArrow && !pageKeysOnly)) move(-1);
      if (input === "j" || (key.downArrow && !pageKeysOnly)) move(1);
    },
    { isActive },
  );

  useMouse(({ kind }) => {
    if (kind === "wheelUp") move(-3);
    if (kind === "wheelDown") move(3);
  });
  return { top, page, scrolls, keys: pageKeysOnly ? "j k" : undefined, jump: (to: number) => setPosition(to) };
}

interface OutsideProps {
  above: number;
  below: number;
  /** The keys that bring it on screen, where that is not the arrows. */
  keys?: string;
}

/** Says how much of a list or page is outside the screen, so that nobody takes a part for the whole. */
export function Outside({ above, below, keys }: OutsideProps) {
  if (above <= 0 && below <= 0) return null;
  return (
    <Text {...look.quiet} wrap="truncate-end">
      {[...(above > 0 ? [`↑ ${above} above`] : []), ...(below > 0 ? [`↓ ${below} below`] : [])].join("   ")}
      {keys && (
        <>
          {"   "}
          <Text bold color={look.focus}>{keys}</Text> scroll
        </>
      )}
    </Text>
  );
}

/** The rows of a list that are on screen around the selected one. One row goes to what is outside, if there is something. */
export function windowFor(selected: number, length: number, room: number): { top: number; page: number } {
  const page = length > room ? Math.max(1, room - 1) : room;
  return { top: Math.max(0, Math.min(selected - Math.floor(page / 2), length - page)), page };
}

/** Draws the lines that `useScroll` has on screen. */
export function ScrollPage({ lines, height, scroll: { top, page, scrolls, keys } }: { lines: Lines; height: number; scroll: ReturnType<typeof useScroll> }) {
  const below = lines.length - top - page;
  const shown = lines.slice(top, top + page);
  return (
    <Selectable lines={shown} height={height} overflow="hidden">
      {shown.map((line, index) => (
        <LineText key={index} line={line} />
      ))}
      {scrolls && <Outside above={top} below={below} keys={keys} />}
    </Selectable>
  );
}

export function Scroll({ lines, ...options }: ScrollOptions & { lines: Lines }) {
  const scroll = useScroll(lines.length, options);
  return <ScrollPage lines={lines} height={options.height} scroll={scroll} />;
}
