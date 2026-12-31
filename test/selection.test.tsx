import { Box, Text } from "ink";
import { chmodSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { useState } from "react";
import { expect, it, vi } from "vitest";
import { ChangesView, themeFor } from "../src/changes/index.js";
import { clipboardPrograms, copyText } from "../src/clipboard.js";
import { Clickable, useMouse } from "../src/ui/mouse.js";
import { markdownLines } from "../src/ui/markdown.js";
import { card, exactLines, richLines, sideBySide } from "../src/ui/page.js";
import { Scroll, type Line } from "../src/ui/parts.js";
import { Selectable } from "../src/ui/selection.js";
import { write } from "./helpers.js";
import { show } from "./terminal.js";

it("selects text as the user reads it, without frames and line breaks that are not its own", async () => {
  const lines = card({ title: "What was built", width: 40 }, [
    ...richLines("I removed all of the `empty` folders that were not part of your repository.", 36, { mark: { text: "→ " } }),
    { text: "" },
    ...exactLines("scripts/a-very-long-command-that-does-not-fit --all", 36),
    { text: "The end" },
  ]);
  const { drag, selected, raw } = await show(<Scroll lines={lines} height={12} />);
  const { drop } = drag("removed", "The end");
  expect(raw()[1]).toContain("\u001b[");
  drop();
  expect(selected).toEqual(["removed all of the empty folders that were not part of your repository.\n\nscripts/a-very-long-command-that-does-not-fit --all\nThe end"]);
  // Backwards, and the title on its own.
  drag("your", "all of").drop();
  drag("What", "built").drop();
  expect(selected.slice(1)).toEqual(["f the empty folders that were not part of y", "What was built"]);
});

it("copies code and quotes out of a text without what is only there for the looks", async () => {
  const text = "Run this:\n```sh\nif true; then\n  npm run a-long-command -- --with --many --options\nfi\n```\n- a point with\n  > a quote that needs more than one line";
  const { drag, selected } = await show(<Scroll lines={card({ title: "Answer", width: 40 }, markdownLines(text, 36))} height={12} />);
  drag("if true", "fi").drop();
  drag("a quote", "one line").drop();
  expect(selected).toEqual(["if true; then\n  npm run a-long-command -- --with --many --options\nfi", "a quote that needs more than one line"]);
});

it("leaves out what stands beside the selected text", async () => {
  const column = (name: string): Line[] => [1, 2, 3].map((row) => ({ text: `${name} ${row}` }));
  const { drag, selected } = await show(
    <Box flexDirection="column">
      <Scroll lines={sideBySide([card({ title: "One", width: 20 }, column("left")), card({ title: "Two", width: 20 }, column("right"))], 20)} height={5} />
      <Box gap={2}>
        <Selectable width={12}>
          <Text>{"file a\nfile b"}</Text>
        </Selectable>
        <Selectable>
          <Text>{"code a\ncode b"}</Text>
        </Selectable>
      </Box>
    </Box>,
  );
  drag("right 1", "right 3").drop();
  drag("left 2", "left 3").drop();
  drag("code a", "code b").drop();
  drag("file a", "file b").drop();
  expect(selected).toEqual(["right 1\nright 2\nright 3", "left 2\nleft 3", "code a\ncode b", "file a\nfile b"]);
});

it("copies changed code without the line numbers", async () => {
  const diff = `diff --git a/a.ts b/a.ts
--- a/a.ts
+++ b/a.ts
@@ -10,2 +10,4 @@
 export function add() {
-  return 1;
+  const aLongNameThatNeedsMoreThanOneRow = "日本語";
+  return 2;
 }
`;
  const view = new ChangesView(diff, { width: 40, theme: themeFor(0, "dark") });
  const { drag, selected } = await show(<Scroll lines={view} height={12} />);
  drag("export", "}").drop();
  expect(selected).toEqual(['export function add() {\n  return 1;\n  const aLongNameThatNeedsMoreThanOneRow = "日本語";\n  return 2;\n}']);
});

it("keeps the screen still while the user selects, and shows what is new after it", async () => {
  let change: (text: string) => void = () => {};
  const scrolled = vi.fn();
  function Changing() {
    const [text, setText] = useState("before the change");
    change = setText;
    useMouse(({ kind }) => void (kind.startsWith("wheel") && scrolled()));
    return <Text>{text}</Text>;
  }
  const { drag, selected, lines, raw, report, keyboard } = await show(<Changing />);
  const { drop } = drag("before", "the");
  const marked = raw()[0];
  change("something else");
  report(64, { x: 1, y: 1 });
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(raw()[0]).toBe(marked);
  expect(scrolled).not.toHaveBeenCalled();
  drop();
  expect(selected).toEqual(["before the"]);
  expect(lines()[0]).toBe(" something else");
  // A key ends it too.
  drag("something", "else");
  keyboard.emit("data", "x");
  await vi.waitFor(() => expect(raw()[0]).not.toBe(marked));
  change("and more");
  await vi.waitFor(() => expect(lines()[0]).toBe(" and more"));
  expect(selected).toHaveLength(1);
});

it("still takes a click for a click when the hand moves a little", async () => {
  const onClick = vi.fn();
  const { report, place, selected } = await show(
    <Clickable onClick={onClick}>
      <Text>Details</Text>
    </Clickable>,
  );
  const { x, y } = place("Details");
  report(0, { x, y });
  expect(onClick).not.toHaveBeenCalled();
  report(32, { x: x + 1, y });
  report(0, { x: x + 1, y }, "m");
  expect(onClick).toHaveBeenCalledTimes(1);
  report(0, { x, y });
  report(32, { x: x + 5, y });
  report(0, { x: x + 5, y }, "m");
  expect(onClick).toHaveBeenCalledTimes(1);
  expect(selected).toEqual(["Detail"]);
});

it("writes only the lines that changed, and all of them after a resize", async () => {
  let change: (text: string) => void = () => {};
  function Changing() {
    const [text, setText] = useState("one");
    change = setText;
    return <Text>{`same\n${text}`}</Text>;
  }
  const { written, terminal, lines } = await show(<Changing />);
  written.length = 0;
  change("two");
  await vi.waitFor(() => expect(lines()[1]).toBe(" two"));
  expect(written.join("")).not.toContain("same");
  terminal.columns = 50;
  terminal.emit("resize");
  await vi.waitFor(() => expect(written.join("")).toMatch(/\u001b\[2J.*same/s));
  expect(lines().slice(0, 2)).toEqual([" same", " two"]);
});

it("uses the clipboard of this machine, and otherwise asks the terminal", async () => {
  const folder = mkdtempSync(join(tmpdir(), "agentx-clipboard-"));
  write(folder, { copy: `#!/bin/sh\ncat > "${folder}/copied"\n` });
  chmodSync(join(folder, "copy"), 0o755);
  const terminal = new PassThrough();
  expect(await copyText("Ünï 🎉", terminal, [{ command: join(folder, "missing") }, { command: join(folder, "copy") }])).toBe(true);
  expect(readFileSync(join(folder, "copied"), "utf8")).toBe("Ünï 🎉");
  expect(terminal.read()).toBeNull();
  expect(await copyText("Ünï 🎉", terminal, [{ command: "false" }])).toBe(false);
  expect(terminal.read().toString()).toBe(`\u001b]52;c;${Buffer.from("Ünï 🎉").toString("base64")}\u0007`);

  const commands = (env: NodeJS.ProcessEnv, platform: NodeJS.Platform) => clipboardPrograms(env, platform).map(({ command }) => command);
  expect(commands({}, "darwin")).toEqual(["pbcopy"]);
  expect(commands({ WAYLAND_DISPLAY: "wayland-0", DISPLAY: ":0" }, "linux")).toEqual(["wl-copy", "xclip", "xsel"]);
  expect(commands({ WSL_DISTRO_NAME: "Ubuntu", DISPLAY: ":0" }, "linux")).toEqual(["clip.exe"]);
  // The clipboard of the machine that the user is connected to is of no use.
  expect(commands({ SSH_CONNECTION: "1 2 3 4" }, "darwin")).toEqual([]);
});
