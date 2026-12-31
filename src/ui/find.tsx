import { join } from "node:path";
import { Box, Text, useInput } from "ink";
import { useEffect, useState } from "react";
import { categoryOf } from "../category.js";
import { noteFile, readNotes, type Note } from "../memory.js";
import { searchNotes, searchRuns } from "../search.js";
import type { RunView } from "../workspace.js";
import { RunRow } from "./home.js";
import { Clickable } from "./mouse.js";
import { clean } from "./page.js";
import { Header, Keys, Outside, TextInput, type Crumb } from "./parts.js";
import { look } from "./theme.js";

/** What the user is looking for, and where they are in it. */
export interface Finding {
  query: string;
  /** The folders that show what is in them. While searching, all of them do. */
  unfolded: string[];
  at: number;
}

interface FindScreenProps {
  runs: RunView[];
  repoRoot: string;
  /** The way back, for the header. */
  above: Crumb[];
  width: number;
  height: number;
  finding: Finding;
  onChange(finding: Finding): void;
  onOpen(id: string): void;
  /** Opens a file in the user's editor. */
  onEdit(path: string): Promise<void>;
  onBack(): void;
}

type Row = { key: string; line?: string } & ({ folder: string; count: string; isOpen: boolean } | { run: RunView } | { note: Note });

const count = (number: number, one: string) => (number === 0 ? [] : [`${number} ${one}${number === 1 ? "" : "s"}`]);

/** Every run and note in its folder, and a search through all of them. */
export function FindScreen({ runs, repoRoot, above, width, height, finding, onChange, onOpen, onEdit, onBack }: FindScreenProps) {
  const { query, unfolded, at } = finding;
  const [notes, setNotes] = useState<Note[]>([]);
  const load = () => readNotes(repoRoot).then(setNotes, () => undefined);
  useEffect(() => void load(), []);

  const rows = rowsOf(runs, notes, query, unfolded);
  const index = Math.max(0, Math.min(at, rows.length - 1));
  const change = (next: Partial<Finding>) => onChange({ ...finding, ...next });
  const open = (row: Row | undefined, position: number) => {
    if (!row) return;
    if ("folder" in row) {
      // A search shows everything that it found.
      if (query.trim()) return;
      return change({ at: position, unfolded: row.isOpen ? unfolded.filter((name) => name !== row.folder) : [...unfolded, row.folder] });
    }
    change({ at: position });
    if ("run" in row) onOpen(row.run.run.id);
    else void onEdit(join(repoRoot, noteFile(row.note.name))).then(load);
  };

  useInput((_input, key) => {
    if (key.downArrow) change({ at: Math.min(rows.length - 1, index + 1) });
    if (key.upArrow) change({ at: Math.max(0, index - 1) });
    if (key.return) open(rows[index], index);
  });

  // Starts far enough down that the selected row fits, because some take two lines.
  const room = Math.max(3, height - 6);
  const linesIn = (from: number, to: number) => rows.slice(from, to).reduce((sum, { line }) => sum + (line ? 2 : 1), 0);
  // One line goes to what is outside, if there is something.
  const page = linesIn(0, rows.length) > room ? room - 1 : room;
  let top = 0;
  while (top < index && linesIn(top, index + 1) > page) top += 1;
  let end = top + 1;
  while (end < rows.length && linesIn(top, end + 1) <= page) end += 1;
  const current = rows[index];

  return (
    <Box flexDirection="column" height={height} overflow="hidden">
      <Header above={above} title="Find" />
      <Box marginY={1} borderStyle="round" borderColor={look.focus} paddingX={1}>
        <TextInput
          initial={query}
          placeholder="Search ideas, plans, answers, results, and notes"
          onChange={(text) => change({ query: text, at: text.trim() ? 1 : 0 })}
          onSubmit={() => undefined}
          onCancel={onBack}
        />
      </Box>
      <Box flexDirection="column" height={room} overflow="hidden">
        {rows.length === 0 && <Text {...look.quiet}>{query.trim() ? "Nothing has all of these words." : "There are no runs yet."}</Text>}
        {rows.slice(top, end).map((row, offset) => {
          const position = top + offset;
          return (
            <Clickable key={row.key} onClick={() => open(row, position)} lights={!("folder" in row && query.trim())} flexDirection="column" flexShrink={0}>
              <FoundRow row={row} width={width} isSelected={position === index} />
              {row.line && (
                <Text {...look.quiet} wrap="truncate-end">
                  {"        "}
                  {clean(row.line)}
                </Text>
              )}
            </Clickable>
          );
        })}
        <Outside above={top} below={rows.length - end} />
      </Box>
      <Box flexGrow={1} />
      <Keys
        keys={[
          { key: "↑↓", does: "choose" },
          ...(current && !("folder" in current && query.trim())
            ? [{ key: "enter", does: "folder" in current ? (current.isOpen ? "close folder" : "open folder") : "note" in current ? "edit note" : "open", act: () => open(current, index) }]
            : []),
          { key: "esc", does: "back", act: onBack },
        ]}
      />
    </Box>
  );
}

function FoundRow({ row, width, isSelected }: { row: Row; width: number; isSelected: boolean }) {
  const color = isSelected ? look.focus : undefined;
  if ("run" in row) {
    return (
      <Box paddingLeft={2}>
        <RunRow item={row.run} width={width - 2} isSelected={isSelected} />
      </Box>
    );
  }
  const mark = <Text color={look.focus}>{isSelected ? "›" : " "}</Text>;
  const behind = isSelected ? look.row : undefined;
  if ("folder" in row) {
    return (
      <Box width={width} backgroundColor={behind}>
        <Text wrap="truncate-end">
          {mark} <Text color={color}>{row.isOpen ? "▾" : "▸"}</Text>{" "}
          <Text bold color={color}>
            {row.folder}
          </Text>
          <Text {...look.quiet}>  {row.count}</Text>
        </Text>
      </Box>
    );
  }
  return (
    <Box width={width} backgroundColor={behind}>
      <Text wrap="truncate-end">
        {"  "}
        {mark} <Text color={look.brand}>✎</Text>{" "}
        <Text bold={isSelected} color={color}>
          {clean(row.note.title)}
        </Text>
        <Text {...look.quiet}>  {row.note.kind}</Text>
      </Text>
    </Box>
  );
}

function rowsOf(runs: RunView[], notes: Note[], query: string, unfolded: string[]): Row[] {
  const isSearching = query.trim() !== "";
  const views = new Map(runs.map((view) => [view.run.id, view]));
  const foundRuns = searchRuns(runs.map(({ run }) => run), query);
  const foundNotes = searchNotes(notes, query);
  // While searching, the folder with the best hit comes first.
  const names = [...new Set([...foundRuns.map(({ item }) => categoryOf(item)), ...foundNotes.map(({ item }) => item.category)])];
  if (!isSearching) names.sort((a, b) => a.localeCompare(b));
  return names.flatMap((folder): Row[] => {
    const runsHere = foundRuns.filter(({ item }) => categoryOf(item) === folder);
    const notesHere = foundNotes.filter(({ item }) => item.category === folder);
    const isOpen = isSearching || unfolded.includes(folder);
    return [
      { key: `folder ${folder}`, folder, count: [...count(runsHere.length, "run"), ...count(notesHere.length, "note")].join(", "), isOpen },
      ...(isOpen
        ? [
            ...runsHere.map(({ item, line }): Row => ({ key: `run ${item.id}`, line: line === folder ? undefined : line, run: views.get(item.id)! })),
            ...notesHere.map(({ item, line }): Row => ({ key: `note ${item.name}`, line, note: item })),
          ]
        : []),
    ];
  });
}
