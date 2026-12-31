import { Box, Text, usePaste } from "ink";
import { useContext, useEffect, useLayoutEffect } from "react";
import { shortPath } from "../files.js";
import type { Shells, ShellView } from "../shells.js";
import { Clickable, MouseContext } from "./mouse.js";
import { Selectable } from "./selection.js";
import { buttonFill, look, onButton } from "./theme.js";

/** The rows that a shell takes from the bottom of the screen, with its title. Half of them, or more where that would be too few. */
export const shellHeight = (rows: number) => Math.max(Math.floor(rows / 2), Math.min(14, rows - 3));

interface ShellPanelProps {
  shells: Shells;
  view: ShellView;
  width: number;
  /** The row that it begins at. */
  top: number;
  height: number;
}

/** The user's own shell, below the screen of agentx. */
export function ShellPanel({ shells, view, width, top, height }: ShellPanelProps) {
  const { folder, about, lines, isFocused, above } = view;
  const mouse = useContext(MouseContext);
  // The terminal then says where a pasted text begins and ends, and the shell does not run its lines one by one.
  usePaste(() => undefined, { isActive: isFocused });
  useEffect(() => shells.fit(width, height - 1), [shells, width, height]);
  useLayoutEffect(
    () =>
      mouse.askFirst(({ kind, x, y }) => {
        const at = { x, y: y - top - 1 };
        if (kind === "click" && y < top) shells.focus(false);
        if (at.y < 0) return false;
        if (kind === "click") shells.click(at);
        else if (kind === "wheelUp" || kind === "wheelDown") shells.scroll(kind === "wheelUp" ? -3 : 3, at);
        else return false; // Text can be selected as everywhere else.
        return true;
      }),
    [mouse, shells, top],
  );

  const color = isFocused ? look.focus : look.frame;
  return (
    // Clicks are for the program in the shell, so the names of files in here do not open anything.
    <Clickable onClick={() => undefined} lights={false} flexDirection="column" height={height} flexShrink={0} overflow="hidden">
      <Box width={width} height={1} flexShrink={0} gap={1} overflow="hidden">
        <Text wrap="truncate-end">
          <Text bold color={color}>
            ━━ Your shell
          </Text>{" "}
          in {about} <Text {...look.quiet}>{shortPath(folder)}</Text>
        </Text>
        <Box flexGrow={1} flexShrink={1} flexBasis={0} height={1} overflow="hidden">
          <Text color={color}>{"━".repeat(width)}</Text>
        </Box>
        {above > 0 && (
          <Box flexShrink={0}>
            <Text {...look.quiet}>↓ {above} below</Text>
          </Box>
        )}
        <Clickable onClick={() => (isFocused ? shells.hide() : shells.focus(true))} isButton flexShrink={0}>
          <Text {...buttonFill()}>
            {" "}
            <Text bold {...onButton({ color: look.focus })}>
              ctrl+s
            </Text>{" "}
            <Text {...onButton(look.quiet)}>{isFocused ? "hide" : "type here"}</Text>{" "}
          </Text>
        </Clickable>
        <Text color={color}>━━</Text>
      </Box>
      <Selectable lines={lines} width={width} height={height - 1} flexShrink={0} overflow="hidden">
        {lines.slice(0, height - 1).map(({ text }, index) => (
          <Text key={index} wrap="truncate-end">
            {text || " "}
          </Text>
        ))}
      </Selectable>
    </Clickable>
  );
}
