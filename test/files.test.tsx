import chalk from "chalk";
import { Box, Text, useInput } from "ink";
import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { useState } from "react";
import { expect, it, vi } from "vitest";
import { editorArguments, KnownFiles, mentionsIn } from "../src/files.js";
import { WithFiles } from "../src/ui/files.js";
import { markdownLines } from "../src/ui/markdown.js";
import { Clickable } from "../src/ui/mouse.js";
import { card, exactLines } from "../src/ui/page.js";
import { Keys, Scroll, TextInput, type Line } from "../src/ui/parts.js";
import { write } from "./helpers.js";
import { show } from "./terminal.js";

// Without styles, nothing would be underlined.
chalk.level = 1;

const ctrlO = "\u000f";
const escape = "\u001b";

it("finds the names of files in what agents write", () => {
  const found = (text: string, folders?: string[]) => mentionsIn(text, folders).map(({ path, line }) => (line ? `${path} ${line}` : path));
  expect(found("Changed src/login.ts:12, src/a.ts:3:7 and README.md.")).toEqual(["src/login.ts 12", "src/a.ts 3", "README.md"]);
  expect(found("(src/a.ts) [b/c.ts:4] `d.ts` \"e/f\" src/g.ts#L8-L9 src/h.ts(5,2): error")).toEqual(["src/a.ts", "b/c.ts 4", "d.ts", "e/f", "src/g.ts 8", "src/h.ts 5"]);
  expect(found("src/a.ts line 12, src/b.ts, lines 3-5, src/c.ts (line 7)")).toEqual(["src/a.ts 12", "src/b.ts 3", "src/c.ts 7"]);
  expect(found("app/[id]/page.tsx app/(shop)/cart.tsx ~/.zshrc .gitignore │src/ünï.ts│")).toEqual(["app/[id]/page.tsx", "app/(shop)/cart.tsx", "~/.zshrc", ".gitignore", "src/ünï.ts"]);
  expect(found("in /Users/me/My Work/an-app (1)/src/a.ts:2 now", ["/Users/me/My Work/an-app (1)"])).toEqual(["/Users/me/My Work/an-app (1)/src/a.ts 2"]);
  expect(found("file:///tmp/a.html https://example.com/README.md costs 0.04, and more. src/log…")).toEqual(["/tmp/a.html"]);
});

it("tells the editors that can do it at which line to begin", () => {
  expect(editorArguments("code --wait", "/a b.ts", 3)).toEqual(["--goto", "/a b.ts:3"]);
  expect(editorArguments("'/Applications/Sublime Text.app/Contents/SharedSupport/bin/subl' -w", "/a.ts", 3)).toEqual(["/a.ts:3"]);
  expect(editorArguments("/usr/bin/vim", "/a.ts", 3)).toEqual(["+3", "/a.ts"]);
  expect(editorArguments("vim", "/a.ts")).toEqual(["/a.ts"]);
  expect(editorArguments("my-editor", "/a.ts", 3)).toEqual(["/a.ts"]);
});

const numbered = (count: number, name: string) => Array.from({ length: count }, (_, index) => `${name} ${index + 1}`).join("\n");

/** A run's own copy and the project, with a screen that names some of their files. */
async function open(lines: Line[]) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "agentx-files-")));
  const [copy, project] = [join(root, "copy"), join(root, "project")];
  write(copy, { "src/a.ts": numbered(50, "copy"), "docs/guide.md": "# The guide\n\nSome **bold** words", "picture.png": "\u0000" });
  write(project, { "src/a.ts": "project 1\n", "src/only-here.ts": "only here\n" });
  const onRow = vi.fn();
  const onKey = vi.fn();
  const openEditor = vi.fn(async () => {});
  const openOutside = vi.fn(async () => true);
  function Named() {
    const [typed, setTyped] = useState("");
    useInput((input) => onKey(input));
    return (
      <Box flexDirection="column">
        <Scroll lines={lines} height={8} />
        <Clickable onClick={onRow}>
          <Text>A row about src/a.ts</Text>
        </Clickable>
        <TextInput onChange={setTyped} onSubmit={() => {}} />
        <Text>{typed.length} letters</Text>
        <Keys keys={[]} />
      </Box>
    );
  }
  const screen = await show(
    (display) => (
      <WithFiles display={display} folders={[copy, project]} openEditor={openEditor} openOutside={openOutside} width={58} height={12}>
        <Named />
      </WithFiles>
    ),
  );
  const sees = (text: string) => vi.waitFor(() => expect(screen.lines().join("\n")).toContain(text), { timeout: 5000 });
  /** What is underlined, because it can be opened. */
  const links = () => screen.raw().flatMap((line) => [...(line ?? "").matchAll(/\u001b\[4m(.*?)\u001b\[(?:0|24)m/g)].map(([, text]) => text!.replace(/\u001b\[[\d;]*m/g, "")));
  const press = async (key: string) => {
    // Ink listens for keys a moment after it draws.
    await new Promise((resolve) => setTimeout(resolve, 50));
    screen.keyboard.emit("data", key);
  };
  return { ...screen, copy, project, sees, links, press, onRow, onKey, openEditor, openOutside };
}

it("opens a file at its line with a click, and goes back to where the user was", async () => {
  const { click, sees, lines, links, press, onKey, copy, openEditor } = await open(markdownLines("Look at `src/a.ts:30`", 56));
  await press("hey");
  await sees("3 letters");
  await vi.waitFor(() => expect(links()).toEqual(["src/a.ts:30"]));
  click("src/a.ts:30");
  await sees("copy 30");
  expect(lines()[0]).toMatch(/src\/a\.ts, line 30 +the run's own copy/);
  expect(lines().join("\n")).toMatch(/›30 +copy 30/);
  onKey.mockClear();
  await press("e");
  await vi.waitFor(() => expect(openEditor).toHaveBeenCalledWith(join(copy, "src/a.ts"), 30));
  await press(escape);
  await sees("3 letters");
  // What is below gets no keys meanwhile.
  expect(onKey).not.toHaveBeenCalled();
});

it("leaves alone what cannot be opened, and what does something else", async () => {
  const { click, links, onRow, lines } = await open([{ text: "nope.ts, src/ and src/only-here.ts" }]);
  await vi.waitFor(() => expect(links()).toEqual(["src/only-here.ts"]));
  click("A row about src");
  expect(onRow).toHaveBeenCalledTimes(1);
  click("nope.ts");
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(lines().join("\n")).toContain("A row about");
});

it("opens a name that goes on in the next row, from both of its parts", async () => {
  const { click, sees, press, links } = await open(card({ title: "Problem", width: 24 }, exactLines("It is in src/only-here.ts:1 now", 20)));
  for (const part of ["src/only-he", "re.ts:1"]) {
    await vi.waitFor(() => expect(links()).toEqual(["src/only-he", "re.ts:1"]));
    click(part);
    await sees("only-here.ts, line 1");
    await press(escape);
    await sees("A row about");
  }
});

it("opens files with the keyboard too, and lets the user choose between several", async () => {
  const { press, sees, lines, copy, openOutside } = await open([{ text: "docs/guide.md, src/a.ts:2 and picture.png" }]);
  await sees("ctrl+o open file");
  await press(ctrlO);
  await sees("› docs/guide.md");
  expect(lines().join("\n")).toMatch(/src\/a\.ts +line 2\n +picture\.png/);
  await press("\r");
  await sees("Some bold words");
  expect(lines().join("\n")).not.toContain("# The guide");
  await press(escape);
  await sees("A row about");
  await press(ctrlO);
  await sees("› docs/guide.md");
  await press("\u001b[B");
  await press("\u001b[B");
  await sees("› picture.png");
  // This machine has no program for pictures at first.
  openOutside.mockResolvedValueOnce(false);
  await press("\r");
  await sees("This file is not text.");
  await press("v");
  await vi.waitFor(() => expect(openOutside).toHaveBeenCalledTimes(2));
});

it("opens a picture right away in the program that this machine has for it", async () => {
  const { sees, lines, links, click, copy, openOutside } = await open([{ text: "Picture: picture.png" }]);
  await vi.waitFor(() => expect(links()).toEqual(["picture.png"]));
  click("picture.png");
  await vi.waitFor(() => expect(openOutside).toHaveBeenCalledWith(join(copy, "picture.png")));
  await sees("A row about");
  expect(lines().join("\n")).not.toContain("This file is not text.");
});

it("finds a file in the project when the run's own copy is gone", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "agentx-files-")));
  write(root, { "project/a.ts": "" });
  const [gone, project] = [join(root, "gone"), join(root, "project")];
  const files = new KnownFiles([gone, project], () => {});
  files.find(join(gone, "a.ts"));
  await vi.waitFor(() => expect(files.find(join(gone, "a.ts"))).toBe(join(project, "a.ts")));
});
