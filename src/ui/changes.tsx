import chalk from "chalk";
import { Box, Text, useInput } from "ink";
import { useCallback, useEffect, useMemo, useState } from "react";
import { ChangesView, themeFor, type FileSummary } from "../changes/index.js";
import { Clickable } from "./mouse.js";
import { wide } from "./page.js";
import { ScrollPage, useScroll } from "./parts.js";
import { Selectable } from "./selection.js";
import { background, look } from "./theme.js";

const listWidth = 34;

interface ChangesProps {
  loadDiff(): Promise<string>;
  /** Changes when there could be something new to read. */
  version: string;
  width: number;
  height: number;
}

/** The code comes before what agentx itself writes down about the run. */
function recordsLast(diff: string): string {
  const files = diff.split(/^(?=diff --git )/m);
  const isRecord = (file: string) => file.startsWith("diff --git a/.agentx/");
  return [...files.filter((file) => !isRecord(file)), ...files.filter(isRecord)].join("");
}

/** What a run changed in the code. */
export function Changes({ loadDiff, version, width, height }: ChangesProps) {
  const [diff, setDiff] = useState<string>();
  const load = useCallback(loadDiff, [version]);
  useEffect(() => {
    let isCurrent = true;
    void load().then((text) => isCurrent && setDiff(recordsLast(text)));
    return () => {
      isCurrent = false;
    };
  }, [load]);
  if (diff === undefined) return <Text {...look.quiet}>Reading the changes</Text>;
  if (!diff) return <Text {...look.quiet}>There are no changes to show.</Text>;
  return <Viewer diff={diff} width={width} height={height} />;
}

function Viewer({ diff, width, height }: { diff: string; width: number; height: number }) {
  const hasList = width >= wide;
  // Ink draws with chalk, so its level is how many colours there will be. Node counts them differently in tmux.
  const view = useMemo(() => new ChangesView(diff, { width: hasList ? width - listWidth - 2 : width, theme: themeFor(chalk.level, background) }), [diff, width]);
  const { files } = view;
  const room = hasList ? height : height - 1;
  const scroll = useScroll(view.length, { height: room, reach: view.startOf(files.length - 1) });
  const current = view.fileAt(scroll.top);
  const show = (file: number) => scroll.jump(view.startOf(Math.min(files.length - 1, Math.max(0, file))));

  useInput((input) => {
    if (input === "n") show(current + 1);
    // First to the beginning of this file, as with the songs on a music player.
    if (input === "N") show(scroll.top > view.startOf(current) ? current : current - 1);
  });

  const code = <ScrollPage lines={view} height={room} scroll={scroll} />;
  if (hasList) {
    return (
      <Box gap={2}>
        <FileList files={files} current={current} height={height} onShow={show} />
        <Box flexDirection="column">{code}</Box>
      </Box>
    );
  }
  return (
    <Box flexDirection="column">
      <Text wrap="truncate-start">
        <Text {...look.quiet}>
          File {current + 1} of {files.length}{" "}
        </Text>
        <Text bold color={look.focus}>
          {files[current]!.path}
        </Text>
      </Text>
      {code}
    </Box>
  );
}

/** The files by folder. Moves along with the code, so that the current file is always on screen. */
function FileList({ files, current, height, onShow }: { files: FileSummary[]; current: number; height: number; onShow(file: number): void }) {
  const rows = useMemo(() => {
    let last: string | undefined;
    return files.flatMap(({ path }, file) => {
      const folder = path.slice(0, path.lastIndexOf("/") + 1);
      const isNew = folder !== last;
      last = folder;
      return [...(isNew && folder ? [{ folder }] : []), { file, name: path.slice(folder.length) }];
    });
  }, [files]);
  const room = height - 1;
  const at = rows.findIndex((row) => "file" in row && row.file === current);
  const top = Math.max(0, Math.min(rows.length - room, at - Math.floor(room / 2)));
  const sum = (kind: "added" | "removed") => files.reduce((total, file) => total + file[kind], 0);
  return (
    <Selectable width={listWidth} height={height} flexShrink={0} overflow="hidden">
      <Counts name={files.length === 1 ? "1 file changed" : `${files.length} files changed`} added={sum("added")} removed={sum("removed")} isBold />
      {rows.slice(top, top + room).map((row) =>
        "folder" in row ? (
          <Text key={`${row.folder} before ${rows.indexOf(row)}`} {...look.quiet} wrap="truncate-start">
            {row.folder}
          </Text>
        ) : (
          <Clickable key={row.file} onClick={() => onShow(row.file!)}>
            <Counts name={`${row.file === current ? "›" : " "} ${row.name}`} {...files[row.file!]!} color={row.file === current ? look.focus : undefined} isBold={row.file === current} />
          </Clickable>
        ),
      )}
    </Selectable>
  );
}

function Counts({ name, added, removed, color, isBold }: { name: string; added: number; removed: number; color?: string; isBold: boolean }) {
  return (
    <Box width={listWidth} justifyContent="space-between" gap={1}>
      <Text wrap="truncate-end" color={color} bold={isBold}>
        {name}
      </Text>
      <Box flexShrink={0}>
        {added > 0 && <Text color={look.good}>+{added}</Text>}
        {removed > 0 && <Text color={look.bad}>{added > 0 ? " " : ""}-{removed}</Text>}
      </Box>
    </Box>
  );
}
