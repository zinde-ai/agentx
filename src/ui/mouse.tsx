import { Box, useStdout, type BoxProps, type DOMElement } from "ink";
import { PassThrough } from "node:stream";
import { createContext, useContext, useLayoutEffect, useRef, type ReactNode } from "react";
import { shellKey } from "../shells.js";
import { Display, type Lit } from "./display.js";
import type { Part } from "./selection.js";
import type { Surface } from "./theme.js";

/** Counted from 0, from the top left of the screen. */
interface Position {
  x: number;
  y: number;
}
/** While the user holds the button down and moves, there are drags, and a drop at the end. */
export type MouseEvent = Position & ({ kind: "click" | "wheelUp" | "wheelDown" } | { kind: "drag" | "drop"; start: Position });
type Listener = (event: MouseEvent) => void;

/** Sends what the mouse does to whatever is on screen. */
export class Mouse {
  private readonly listeners = new Set<Listener>();
  /** The parts of the screen whose text is selected on its own. */
  readonly parts = new Set<Part>();
  /** The parts of the screen that do something when they are clicked. */
  readonly clickables = new Set<DOMElement>();
  /** How each of them lights up under the mouse. One that is not in here stays dark. */
  readonly lights = new WeakMap<DOMElement, { isButton: boolean }>();
  /** Where the mouse is, while no button is held. */
  private pointer?: Position;
  /** Draws what is lit. */
  display?: Display;
  point(at: Position | undefined) {
    this.pointer = at;
    this.display?.light(at && (() => this.lit()));
  }
  /** What is under the mouse, if it lights up. Of parts inside each other, only the innermost one counts. */
  private lit(): Lit | undefined {
    const { x, y } = this.pointer!;
    const [under] = [...this.clickables]
      .map((element) => ({ element, ...seenPlaceOf(element) }))
      .filter(({ left, top, width, height }) => x >= left && x < left + width && y >= top && y < top + height)
      .sort((a, b) => a.width * a.height - b.width * b.height);
    const light = under && this.lights.get(under.element);
    if (!light) return undefined;
    const { left, top, width, height } = under;
    return { ...light, ranges: Array.from({ length: height }, (_, row) => ({ y: top + row, from: left, to: left + width })) };
  }
  listen(listener: Listener) {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  }
  private first?: (event: MouseEvent) => boolean;
  /** Has something see every event before the rest does, which only gets the ones that it returns false for. */
  askFirst(first: (event: MouseEvent) => boolean) {
    this.first = first;
    return () => void (this.first = this.first === first ? undefined : this.first);
  }
  emit(event: MouseEvent) {
    if (this.first?.(event)) return;
    // A copy, because a click can change what is on screen.
    for (const listener of [...this.listeners]) listener(event);
  }
}

export const MouseContext = createContext(new Mouse());

/** Calls back for every mouse event, wherever it happens. */
export function useMouse(listener: Listener) {
  const mouse = useContext(MouseContext);
  const latest = useRef(listener);
  latest.current = listener;
  // A layout effect, so that a part can be clicked from the moment it is on screen.
  useLayoutEffect(() => mouse.listen((event) => latest.current(event)), [mouse]);
}

interface ClickableProps extends BoxProps {
  onClick(): void;
  /** Set to false where a click does nothing, so that it does not light up under the mouse. */
  lights?: boolean;
  /** A button takes only the room of its text. */
  isButton?: boolean;
  children: ReactNode;
}

/** A part of the screen that can be clicked. Each one also has a key that does the same. */
export function Clickable({ onClick, lights = true, isButton = false, children, ...box }: ClickableProps) {
  const element = useRef<DOMElement>(null);
  const mouse = useContext(MouseContext);
  const { stdout } = useStdout();
  useLayoutEffect(() => {
    const own = element.current!;
    mouse.clickables.add(own);
    return () => void mouse.clickables.delete(own);
  }, [mouse]);
  useLayoutEffect(() => {
    if (stdout instanceof Display) mouse.display = stdout;
    if (lights) mouse.lights.set(element.current!, { isButton });
    else mouse.lights.delete(element.current!);
  });
  useMouse(({ kind, x, y }) => {
    if (kind !== "click" || !element.current) return;
    const { left, top, width, height } = placeOf(element.current);
    if (x >= left && x < left + width && y >= top && y < top + height) onClick();
  });
  return (
    <Box ref={element} {...(isButton && { alignSelf: "flex-start" })} {...box}>
      {children}
    </Box>
  );
}

/** Where a part of the screen is, and how big. */
export function placeOf(element: DOMElement) {
  let left = 0;
  let top = 0;
  for (let node: DOMElement | undefined = element; node; node = node.parentNode) {
    left += node.yogaNode?.getComputedLeft() ?? 0;
    top += node.yogaNode?.getComputedTop() ?? 0;
  }
  return { left, top, width: element.yogaNode?.getComputedWidth() ?? 0, height: element.yogaNode?.getComputedHeight() ?? 0 };
}

/** The part of it that can be seen, because a box can cut off what is in it. */
function seenPlaceOf(element: DOMElement) {
  let { left, top, width, height } = placeOf(element);
  let right = left + width;
  let bottom = top + height;
  for (let node = element.parentNode; node; node = node.parentNode) {
    const { overflow, overflowX, overflowY } = node.style;
    if (![overflow, overflowX, overflowY].includes("hidden")) continue;
    const around = placeOf(node);
    left = Math.max(left, around.left);
    top = Math.max(top, around.top);
    right = Math.min(right, around.left + around.width);
    bottom = Math.min(bottom, around.top + around.height);
  }
  return { left, top, width: Math.max(0, right - left), height: Math.max(0, bottom - top) };
}

const aroundShellKey = new RegExp(`(${shellKey})`);
const reports = /\u001b\[<(\d+);(\d+);(\d+)([Mm])/g;
/** What a terminal answers when it is asked for its colours for text (10) and the background (11), and then for its type. */
const answers = /\u001b\](1[01]);([^\u0007\u001b]*)(?:\u0007|\u001b\\)|\u001b\[\?[\d;]*c/g;
const unfinished = /\u001b(?:\[<[\d;]*|\]1[01]?(?:;[^\u0007\u001b]*\u001b?)?|\[\?[\d;]*)$/;

/** Stands between the terminal and Ink, which does not know about the mouse: takes the mouse's part out of the input. */
export class TerminalInput extends PassThrough {
  readonly isTTY = true;
  private rest = "";
  /** What the user typed that still has to reach the shell or Ink. */
  private readonly keys: string[] = [];
  /** Where the button went down, while it is held. */
  private pressed?: Position & { isDragged: boolean };
  private answered: Partial<Surface> = {};
  private onAnswered?: () => void;
  private surface?: Surface;

  constructor(
    private readonly terminal: NodeJS.ReadStream,
    private readonly output: NodeJS.WriteStream,
    private readonly mouse: Mouse,
    /** Gets the keys first, and says if it took them. The key for the shell always comes on its own. */
    private readonly takes = (_keys: string) => false,
  ) {
    super();
  }

  start() {
    this.terminal.setEncoding("utf8");
    this.terminal.on("data", this.receive);
    // Needed after a stop, which happens while an editor has the terminal.
    this.terminal.resume();
    // Report clicks, the wheel, and moves, with positions as plain numbers. A terminal that cannot report moves
    // without a button (1003) still does the rest (1002). It then no longer selects text itself, so agentx does.
    this.output.write("\u001b[?1002h\u001b[?1003h\u001b[?1006h");
    if (this.surface) this.draw(this.surface);
  }

  stop() {
    this.output.write("\u001b[?1003l\u001b[?1006l\u001b[?1002l");
    // Where the mouse is after that is unknown.
    this.mouse.point(undefined);
    this.giveBackColors();
    this.terminal.off("data", this.receive);
    this.terminal.pause();
  }

  /**
   * Asks the terminal for its colours, which it gives as "rgb:1e1e/1e1e/2e2e". Not every terminal answers.
   * All of them say what type they are, so with that question behind it there is no need to wait long.
   */
  async askColors(patience = 300): Promise<Partial<Surface>> {
    this.terminal.setRawMode(true); // Otherwise the answers would show up on the screen.
    this.answered = {};
    await new Promise<void>((resolve) => {
      this.onAnswered = resolve;
      setTimeout(resolve, patience);
      this.output.write("\u001b]10;?\u0007\u001b]11;?\u0007\u001b[c");
    });
    // A late answer still has to be taken out of the input, but nobody waits for it.
    this.onAnswered = undefined;
    return this.answered;
  }

  /** Changes the terminal's own colours until it is stopped. That costs nothing while drawing, and reaches the edges of the window too. */
  setSurface(surface: Surface) {
    // Without knowing the old ones, they could not be given back.
    if (!this.answered.background || !this.answered.text) return;
    this.surface = surface;
    this.draw(surface);
  }

  /** Also for when agentx ends without a stop. */
  giveBackColors() {
    const { background, text } = this.answered;
    if (this.surface && background && text) this.draw({ background, text });
  }

  private draw({ background, text }: Surface) {
    this.output.write(`\u001b]10;${text}\u0007\u001b]11;${background}\u0007`);
  }

  private receive = (chunk: string | Buffer) => {
    const text = (this.rest + chunk.toString()).replace(reports, (_, button: string, x: string, y: string, end: string) => {
      this.report(Number(button), { x: Number(x) - 1, y: Number(y) - 1 }, end === "M");
      return "";
    }).replace(answers, (_, which?: string, color?: string) => {
      if (!which) this.onAnswered?.();
      else if (this.onAnswered) this.answered[which === "10" ? "text" : "background"] = color;
      return "";
    });
    this.rest = unfinished.exec(text)?.[0] ?? "";
    const isIdle = this.keys.length === 0;
    this.keys.push(...text.slice(0, text.length - this.rest.length).split(aroundShellKey).filter(Boolean));
    if (isIdle) this.handOn();
  };

  /** One piece at a time, because the key for the shell changes where the ones after it go. */
  private handOn = () => {
    const [keys] = this.keys;
    if (keys === undefined) return;
    if (!this.takes(keys)) this.write(keys);
    this.keys.shift();
    if (this.keys.length > 0) setImmediate(this.handOn);
  };

  private report(button: number, at: Position, isDown: boolean) {
    const { pressed } = this;
    // A move without a button: 32 says that it moved, and the lowest two bits that no button is held. Other bits are keys.
    if ((button & 99) === 35) return this.mouse.point(at);
    const wheel = ({ 64: "wheelUp", 65: "wheelDown" } as const)[button];
    if (wheel && !pressed?.isDragged) return this.mouse.emit({ kind: wheel, ...at });
    if (button === 0 && isDown) return void (this.pressed = { ...at, isDragged: false });
    // The lowest two bits are the button. The others say that it moved, or that a key is held.
    if (!pressed || wheel || (button & 3) !== 0) return;
    const start = { x: pressed.x, y: pressed.y };
    // A hand is not steady enough to click without ever moving by a column.
    if (at.y !== start.y || Math.abs(at.x - start.x) > 1) pressed.isDragged = true;
    if (!isDown) this.pressed = undefined;
    // While text is selected, nothing is lit.
    if (pressed.isDragged) {
      this.mouse.point(undefined);
      this.mouse.emit({ kind: isDown ? "drag" : "drop", ...at, start });
    } else if (!isDown) this.mouse.emit({ kind: "click", ...start });
  }

  // Ink switches these on and off as it needs input.
  setRawMode(on: boolean) {
    this.terminal.setRawMode(on);
    return this;
  }
  ref() {
    this.terminal.ref();
    return this;
  }
  unref() {
    this.terminal.unref();
    return this;
  }
}
