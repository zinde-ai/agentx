import { relative } from "node:path";
import chalk from "chalk";
import { Box, Text, useApp, useInput } from "ink";
import { Activity, useContext, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ChangesView, themeFor } from "../changes/index.js";
import { KnownFiles, readText, shortPath, type FileText } from "../files.js";
import { isPicture } from "../result.js";
import type { Display } from "./display.js";
import { Links, type Link } from "./links.js";
import { markdownLines } from "./markdown.js";
import { Clickable, MouseContext, useMouse } from "./mouse.js";
import { readingWidth } from "./page.js";
import { Header, Keys, MoreKeys, Scroll, type Line, type Lines } from "./parts.js";
import { background, look } from "./theme.js";

type Place = Pick<Link, "file" | "line">;

/** The path as people write it: from the folder that the file is in. */
function nameOf(file: string, folders: readonly string[]): string {
  const folder = folders.find((folder) => file.startsWith(`${folder}/`));
  return folder ? relative(folder, file) : shortPath(file);
}

export interface FilesProps {
  /** Without it, no names can be found on the screen. */
  display?: Display;
  /** Where the paths on the screen begin, the best place first. Without any, the names stay plain text. */
  folders?: readonly string[];
  /** Opens a file in the user's editor. Resolves when the editor lets go of the terminal. */
  openEditor(path: string, line?: number): Promise<void>;
  /** Opens a file with the program that this machine has for it. Resolves to false when that did not work. */
  openOutside(path: string): Promise<boolean>;
  width: number;
  height: number;
  /** The screen that names the files. It stays as it is while a file is open. */
  children: ReactNode;
}

/** Lets the user open the files that a screen names, with a click or a key. */
export function WithFiles({ display, folders = [], openEditor, openOutside, width, height, children }: FilesProps) {
  const mouse = useContext(MouseContext);
  const links = useRef<Link[]>([]);
  const [hasLinks, setHasLinks] = useState(false);
  const [choices, setChoices] = useState<Place[]>();
  const [opened, setOpened] = useState<Place & { content: FileText }>();
  const isOpen = opened !== undefined || choices !== undefined;

  const finds = display !== undefined && folders.length > 0 && !isOpen;
  useLayoutEffect(() => {
    if (!finds) return;
    const found = new Links(new KnownFiles(folders, () => display.refresh()), mouse);
    display.underline((frame) => {
      links.current = found.on(frame);
      setHasLinks(links.current.length > 0);
      return links.current.flatMap(({ ranges }) => ranges);
    });
    return () => {
      links.current = [];
      display.underline(undefined);
    };
  }, [display, mouse, finds, folders.join("\n")]);

  const open = async ({ file, line }: Place) => {
    // There is nothing in it to read here.
    if (isPicture(file) && (await openOutside(file))) return;
    setOpened({ file, line, content: await readText(file) });
  };
  const openAny = () => {
    const places = [...new Map(links.current.map(({ file, line }) => [`${file}:${line}`, { file, line }])).values()];
    if (places.length === 1) void open(places[0]!);
    else if (places.length > 1) setChoices(places);
  };

  useMouse(({ kind, x, y }) => {
    if (kind !== "click") return;
    const link = links.current.find(({ ranges }) => ranges.some((range) => range.y === y && x >= range.from && x < range.to));
    if (link) void open(link);
  });
  useInput((input, key) => key.ctrl && input === "o" && openAny(), { isActive: !isOpen });
  const more = useMemo(() => (hasLinks ? [{ key: "ctrl+o", does: "open file", act: openAny }] : []), [hasLinks]);

  return (
    <>
      {/* Hidden, it keeps its place and what was typed, but gets no keys. */}
      <Activity mode={isOpen ? "hidden" : "visible"}>
        <MoreKeys value={more}>{children}</MoreKeys>
      </Activity>
      {opened ? (
        <FileScreen
          {...opened}
          name={nameOf(opened.file, folders)}
          // Only the first folder of several is another one than the user's own.
          isCopy={folders.length > 1 && opened.file.startsWith(`${folders[0]}/`)}
          width={width}
          height={height}
          onEdit={() => openEditor(opened.file, opened.line).then(() => open(opened))}
          onOutside={() => openOutside(opened.file)}
          onBack={() => setOpened(undefined)}
        />
      ) : (
        choices && <ChooseFile places={choices} folders={folders} height={height} onOpen={(place) => void open(place).then(() => setChoices(undefined))} onBack={() => setChoices(undefined)} />
      )}
    </>
  );
}

interface FileScreenProps extends Place {
  content: FileText;
  name: string;
  /** Whether it is from a run's own copy of the project. */
  isCopy: boolean;
  width: number;
  height: number;
  onEdit(): Promise<void>;
  onOutside(): Promise<boolean>;
  onBack(): void;
}

function FileScreen({ line, content, name, isCopy, width, height, onEdit, onOutside, onBack }: FileScreenProps) {
  const { suspendTerminal } = useApp();
  const [problem, setProblem] = useState<string>();
  const { lines, start } = useMemo(() => ("text" in content ? linesOf(name, content.text, line, width) : { lines: [], start: 0 }), [content, name, line, width]);
  const told = problem ?? ("problem" in content ? content.problem : undefined);
  const isText = "text" in content;
  const edit = () => void suspendTerminal(onEdit).catch((error: Error) => setProblem(`Your editor did not open: ${error.message}`));
  const openOutside = () => void onOutside().then((isOpen) => !isOpen && setProblem("This machine has no program for it."));

  useInput((input, key) => {
    if (key.escape) return onBack();
    if (key.ctrl) return;
    if (input === "e") edit();
    if (input === "v" && !isText) openOutside();
  });

  const room = height - 4 - (told ? 1 : 0);
  return (
    <Box flexDirection="column" height={height} overflow="hidden">
      <Header above={[{ name: "Back", go: onBack }]} title={line ? `${name}, line ${line}` : name} note={isCopy ? "the run's own copy" : undefined} />
      <Box flexDirection="column" marginTop={1}>
        {told && <Text color={look.bad}>{told}</Text>}
        {isText && <Scroll key={line} lines={lines} height={room} start={Math.max(0, start - Math.floor(room / 3))} />}
      </Box>
      <Box flexGrow={1} />
      <Keys
        keys={[
          ...(isText ? [{ key: "↑↓", does: "scroll" }] : [{ key: "v", does: "open outside agentx", act: openOutside }]),
          { key: "e", does: "open in your editor", act: edit },
          { key: "esc", does: "back", act: onBack },
        ]}
      />
    </Box>
  );
}

/** Lays out a file. Markdown is easier to read as a page, but then its lines have no numbers. */
function linesOf(name: string, text: string, line: number | undefined, width: number): { lines: Lines; start: number } {
  if (!line && /\.(?:md|markdown)$/i.test(name)) return { lines: markdownLines(text, Math.min(width, readingWidth)), start: 0 };
  const code = text.replace(/\r?\n$/, "");
  const all = code === "" ? [] : code.split(/\r?\n/).map((text, index) => ({ kind: "same" as const, text, number: index + 1 }));
  const view = new ChangesView([{ path: name, kind: "new", lines: all }], { width, theme: themeFor(chalk.level, background) });
  // The first row is a title, which the screen has already.
  const rows = (from: number, to: number): Line[] => view.slice(from + 1, to + 1);
  const start = line && line <= all.length ? view.rowOf(0, line - 1) - 1 : undefined;
  if (start === undefined) return { lines: { length: view.length - 1, slice: rows }, start: 0 };
  const end = line === all.length ? view.length - 1 : view.rowOf(0, line!) - 1;
  const slice = (from: number, to: number) => rows(from, to).map((row, index) => (from + index >= start && from + index < end ? found(row) : row));
  return { lines: { length: view.length - 1, slice }, start };
}

/** The line that the user came for. */
function found({ parts: [number, ...code] = [], ...row }: Line): Line {
  return { ...row, parts: [{ text: number!.text.replace(/^ (?= *\d)/, "›"), color: look.focus, bold: true, backgroundColor: look.row }, ...code.map((part) => ({ ...part, backgroundColor: look.row }))] };
}

interface ChooseFileProps {
  places: Place[];
  folders: readonly string[];
  height: number;
  onOpen(place: Place): void;
  onBack(): void;
}

/** The files that a screen names, for the keyboard. */
function ChooseFile({ places, folders, height, onOpen, onBack }: ChooseFileProps) {
  const [at, setAt] = useState(0);
  useInput((_, key) => {
    if (key.escape) onBack();
    if (key.upArrow) setAt((now) => Math.max(0, now - 1));
    if (key.downArrow) setAt((now) => Math.min(places.length - 1, now + 1));
    if (key.return) onOpen(places[at]!);
  });
  const room = Math.max(1, height - 4);
  const top = Math.max(0, Math.min(at - Math.floor(room / 2), places.length - room));
  return (
    <Box flexDirection="column" height={height} overflow="hidden">
      <Header above={[{ name: "Back", go: onBack }]} title="Open a file" />
      <Box flexDirection="column" marginTop={1}>
        {places.slice(top, top + room).map((place, offset) => {
          const isSelected = top + offset === at;
          return (
            <Clickable key={`${place.file}:${place.line}`} onClick={() => onOpen(place)} flexShrink={0} backgroundColor={isSelected ? look.row : undefined}>
              <Text wrap="truncate-middle" bold={isSelected} color={isSelected ? look.focus : undefined}>
                {isSelected ? "› " : "  "}
                {nameOf(place.file, folders)}
                {place.line ? <Text {...look.quiet}>{`  line ${place.line}`}</Text> : ""}
              </Text>
            </Clickable>
          );
        })}
      </Box>
      <Box flexGrow={1} />
      <Keys
        keys={[
          { key: "↑↓", does: "choose" },
          { key: "enter", does: "open", act: () => onOpen(places[at]!) },
          { key: "esc", does: "back", act: onBack },
        ]}
      />
    </Box>
  );
}
