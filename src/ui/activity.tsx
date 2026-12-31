import { Box, Text, useInput } from "ink";
import { useEffect, useMemo, useState } from "react";
import { engineName } from "../limits.js";
import type { Engine } from "../models/provider.js";
import { reviews } from "../size.js";
import type { Action, Activity, Run } from "../types.js";
import type { RunView } from "../workspace.js";
import { cell, timeOf, whoLabel, workerOf } from "./format.js";
import { Clickable } from "./mouse.js";
import { clean, exactLines, fit, outputLines, richLines, toLine, wide } from "./page.js";
import { markdownLines } from "./markdown.js";
import { LineText, Outside, ScrollPage, useScroll, windowFor, type Line } from "./parts.js";
import { areasOf, Selectable } from "./selection.js";
import { look } from "./theme.js";

/** One time that somebody worked on the run. */
export interface Turn {
  id: string;
  who: string;
  title: string;
  at?: string;
  color?: string;
  isNow: boolean;
  /** The AI tool and model that it ran on. Not known for the user's own answers, or for runs from before agentx kept track. */
  on?: Engine;
  /** What came of it, in a few words. */
  about: string;
  /** All of it. Worked out only for a turn that is open, because a long run has many. */
  lines(width: number): Line[];
}

interface Group {
  entries: Activity[];
  name: string;
  isNow: boolean;
  on?: Engine;
}

/** The AI tool and model of an agent's turn. Of several turns of the same agent, the first one from when the group began. */
function engineOf(run: Run, who: string, task?: string, from?: string): Engine | undefined {
  if (who === "you" || who === "agentx") return undefined;
  const title = task ? run.tasks?.find(({ id }) => id === task)?.title : undefined;
  const turns = (run.turns ?? []).filter((turn) => turn.agent === who && turn.task === title);
  const first = from === undefined ? undefined : turns.find((turn) => turn.at >= from);
  return (first ?? turns.at(-1))?.on;
}

/** The activity of a run, with the lines of each turn together. */
function groupsOf(item: RunView): Group[] {
  const { run, activity } = item;
  const groups: Activity[][] = [];
  for (const entry of activity) {
    // Builders and reviewers that work at the same time each have a turn of their own, although their lines come mixed.
    const group = entry.task ? groups.findLast(([first]) => first!.task === entry.task && first!.who === entry.who) : groups.at(-1);
    if (group && group[0]!.who === entry.who && group[0]!.task === entry.task && entry.line !== "Starting") group.push(entry);
    else groups.push([entry]);
  }
  const reviewing = Object.keys(reviews).filter((id) => run.gates[id]?.status === "running");
  const working = new Set([...(run.tasks ?? []).filter(({ state }) => state === "working").map(({ id }) => id), ...reviewing]);
  const isWorking = workerOf(item) !== undefined;
  return groups.map((entries) => {
    const { who, task } = entries[0]!;
    const isLast = task ? working.has(task) && groups.findLast(([first]) => first!.task === task) === entries : entries.at(-1) === activity.at(-1);
    const on = engineOf(run, who, task, entries[0]!.at);
    return { entries, name: nameOf(who, task), isNow: isWorking && isLast, ...(on && { on }) };
  });
}

const nameOf = (who: string, task?: string) => (!task || (task in reviews && task !== "second-review") ? whoLabel(who) : task === "second-review" ? "Second reviewer" : `${whoLabel(who)} ${task}`);

/** Somebody who works on a run at this moment. */
export interface Worker {
  name: string;
  /** The AI tool and model that they work with, when it is known. */
  on?: Engine;
  /** What they do right now. */
  line: string;
  /** When they began. */
  since: string;
  /** When they last did something new. Not set for agentx itself, which also waits for others. */
  seen?: string;
}

/** Who works on a run right now, and on what. */
export function workersOf(item: RunView): Worker[] {
  const { run, activity } = item;
  const groups = groupsOf(item);
  const now = groups.filter(({ entries, isNow }) => isNow && entries.at(-1)!.action?.kind !== "finish");
  const titleFor = (id?: string) => run.tasks?.find((task) => task.id === id)?.title;
  const onOf = (who: string, task?: string) => engineOf(run, who, task);
  const startOf = (who: string, task?: string) => run.turns?.findLast((turn) => turn.agent === who && turn.task === titleFor(task))?.at;
  const agents = now.flatMap(({ entries, name, on }): Worker[] => {
    const { who, at, line: first, task } = entries[0]!;
    const { line, at: seen } = entries.at(-1)!;
    if (who === "agentx" || who === "you") return [];
    // Of a very long turn, the first lines go away.
    return [{ name, ...(on && { on }), line: line === "Starting" ? "Just started" : plain(line), since: (first === "Starting" ? undefined : startOf(who, task)) ?? at, seen }];
  });
  // Others can have done so much in the meantime that nothing is left of a builder that is stuck.
  const oldest = activity[0]?.at;
  const silent = (workerOf(item) ? (run.tasks ?? []) : []).flatMap(({ id, state }): Worker[] => {
    const since = startOf("builder", id);
    const isGone = state === "working" && since !== undefined && since < oldest! && !groups.some(({ entries }) => entries[0]!.task === id);
    const on = onOf("builder", id);
    return isGone ? [{ name: nameOf("builder", id), ...(on && { on }), line: "", since, seen: oldest! }] : [];
  });
  if (agents.length + silent.length > 0) return [...agents, ...silent];
  // Each line of agentx is a step of its own.
  return now.filter(({ entries }) => entries[0]!.who === "agentx").map(({ entries, name }) => ({ name, line: plain(entries.at(-1)!.line), since: entries.at(-1)!.at }));
}

export function turnsOf(item: RunView): Turn[] {
  const { run } = item;
  const turns = groupsOf(item).map(({ entries: group, name, isNow, on }): Turn => {
    const { who, at, task } = group[0]!;
    return {
      id: `${at} ${who}${task ?? ""}`,
      who: name,
      title: isNow ? `${name}, working now` : name,
      at,
      color: isNow ? look.busy : who === "you" ? look.you : who === "agentx" ? undefined : look.brand,
      isNow,
      ...(on && { on }),
      about: plain(aboutOf(group, isNow)),
      lines(width) {
        const lines = who === "you" ? answerLines(group, width) : workLines(group, width);
        return lines.length > 0 ? lines : [{ text: isNow ? "Just started." : "Stopped before it was done.", ...look.quiet }];
      },
    };
  });
  const { error } = run;
  if (!error) return turns;
  const title = "What went wrong";
  return [...turns, { id: title, who: "Problem", title, color: look.bad, isNow: false, about: plain(error.trim().split("\n")[0]!), lines: (width) => outputLines(error, width) }];
}

/** The card itself says both of these. */
const isNoise = ({ line }: Activity) => line === "Starting" || line === "Writing the report";

function aboutOf(group: Activity[], isNow: boolean): string {
  if (group[0]!.who === "you") return group.map(({ line }) => line).join(", ");
  if (isNow) return group.findLast((entry) => !isNoise(entry))?.line ?? "Just started";
  const outcome = group.findLast(({ action }) => action?.kind === "finish")?.action?.target;
  return (outcome && firstSentence(outcome)) ?? group.findLast((entry) => !isNoise(entry))?.line ?? "Stopped before it was done";
}

/** What a report says first. Its headings only say what comes below them. */
const firstSentence = (report: string) => (report.split("\n").find((line) => line.trim() && !/^\s*(#|```|[-*_]{3,}\s*$)/.test(line)) ?? report).replace(/^\s*(?:[-*+]|\d+\.)\s+/, "");

/** A text for one line, without the signs that style it. */
const plain = (text: string) => clean(text).replace(/`|\*\*/g, "");

const gap: Line = { text: "" };

const answerLines = (group: Activity[], width: number): Line[] =>
  group.flatMap(({ line, question }, index) => [
    ...(index > 0 ? [gap] : []),
    ...(question ? richLines(question, width, { style: look.quiet }) : []),
    ...richLines(line, width, { mark: { text: "› ", color: look.you } }),
  ]);

const verbs: Record<Exclude<Action["kind"], "finish">, string> = { read: "Read", change: "Changed", search: "Looked for", run: "Ran" };
const verbWidth = 12;

/** What an agent said, with the things it did summed up below it. */
function workLines(group: Activity[], width: number): Line[] {
  const blocks: { text?: string; kind?: keyof typeof verbs | "finish"; targets: string[] }[] = [];
  for (const entry of group) {
    if (isNoise(entry)) continue;
    const { line, action } = entry;
    const last = blocks.at(-1);
    if (!action) blocks.push({ text: line, targets: [] });
    else if (last?.kind !== action.kind) blocks.push({ kind: action.kind, targets: [action.target] });
    else if (!last.targets.includes(action.target)) last.targets.push(action.target);
  }
  // What came of an agent's work matters more than the way there. The steps of agentx itself keep their order, because each has an outcome.
  const isResult = ({ kind }: (typeof blocks)[number]) => kind === "finish" && group[0]!.who !== "agentx";
  const ordered = [...blocks.filter(isResult), ...blocks.filter((block) => !isResult(block))];
  return ordered.flatMap(({ text, kind, targets }, index) => {
    if (kind === "finish") return [...(index > 0 ? [gap] : []), ...targets.flatMap((target) => outcomeLines(target, width))];
    const isFirstStep = index > 0 && isResult(ordered[index - 1]!);
    if (!kind) return [...(isFirstStep ? stepsTitle() : index > 0 ? [gap] : []), ...richLines(text!, width)];
    const mark = { text: `  ${verbs[kind]}`.padEnd(verbWidth + 2), ...look.quiet };
    const steps =
      kind === "run"
        ? // Each on a line of its own, because they can contain commas. The beginning says what a command is for, and agents write very long ones.
          targets.map((target) => toLine([mark, { text: fit(clean(target), width - verbWidth - 2), ...look.quiet }]))
        : // What an agent only looked at matters less than what it did.
          exactLines(targets.join(", "), width, { mark, style: kind === "change" ? {} : look.quiet });
    return [...(isFirstStep ? stepsTitle() : []), ...steps];
  });
}

const stepsTitle = (): Line[] => [gap, { text: "How it got there", bold: true, ...look.quiet }];

/** A few words stand out as a whole. In a report, its own headings do. */
function outcomeLines(text: string, width: number): Line[] {
  const arrow = { text: "→ ", color: look.good };
  if (!text.includes("\n") && text.length <= width * 2) return richLines(text, width, { mark: arrow, style: { bold: true } });
  return [toLine([{ ...arrow, bold: true }, { text: "Result", color: look.good, bold: true }]), ...markdownLines(text, width)];
}

interface PageProps {
  turns: Turn[];
  /** The selected turn. */
  at: number;
  width: number;
  height: number;
  onSelect(index: number): void;
}

/** What happened in a run, one line for each turn. The selected one opens beside the list, or below its line on a narrow screen. */
export function ActivityPage({ item, width, height }: { item: RunView; width: number; height: number }) {
  const turns = useMemo(() => turnsOf(item), [item]);
  // Without a choice, the newest turn stays selected.
  const [chosen, setChosen] = useState<string>();
  if (turns.length === 0) return <Text {...look.quiet}>Nothing has happened yet.</Text>;
  const newest = turns.length - 1;
  // Of a very long run the oldest turns go away.
  const at = chosen === undefined ? newest : Math.max(0, turns.findIndex(({ id }) => id === chosen));
  const onSelect = (index: number) => setChosen(index >= newest ? undefined : turns[Math.max(0, index)]!.id);
  const Page = width >= wide ? Beside : Folded;
  return <Page turns={turns} at={at} width={width} height={height} onSelect={onSelect} />;
}

const between = 2;

function Beside({ turns, at, width, height, onSelect }: PageProps) {
  const listWidth = Math.floor(width * 0.4);
  useInput((_, key) => {
    if (key.upArrow) onSelect(at - 1);
    if (key.downArrow) onSelect(at + 1);
  });
  const { top, page } = windowFor(at, turns.length, height);
  const who = whoWidth(turns);
  const turn = turns[at]!;
  return (
    <Box gap={between}>
      <Selectable width={listWidth} height={height} flexShrink={0} overflow="hidden">
        {turns.slice(top, top + page).map((turn, offset) => (
          <TurnRow key={turn.id} turn={turn} who={who} width={listWidth} isSelected={top + offset === at} onClick={() => onSelect(top + offset)} />
        ))}
        <Outside above={top} below={turns.length - top - page} />
      </Selectable>
      <OpenTurn key={turn.id} turn={turn} width={width - listWidth - between} height={height} />
    </Box>
  );
}

/** Has no frame at its sides: Ink draws lines of plain letters a lot faster, and this is what the user scrolls through. */
function OpenTurn({ turn, width, height }: { turn: Turn; width: number; height: number }) {
  const { title, at, color, isNow, on } = turn;
  const inside = width - 2;
  const lines = useMemo(() => turn.lines(inside), [turn, inside]);
  const room = height - 2;
  const scroll = useScroll(lines.length, { height: room, follow: isNow, pageKeysOnly: true });
  return (
    <Box flexDirection="column" width={width} paddingX={1} alignSelf="flex-start" backgroundColor={look.panel}>
      <Box justifyContent="space-between" marginBottom={1} flexShrink={0}>
        <Text bold color={color}>
          {title}
        </Text>
        <Text {...look.quiet}>{[on && engineName(on), at && timeOf(at)].filter(Boolean).join("  ")}</Text>
      </Box>
      <ScrollPage lines={lines} height={Math.min(room, lines.length)} scroll={scroll} />
    </Box>
  );
}

function Folded({ turns, at, width, height, onSelect }: PageProps) {
  const [open, setOpen] = useState<string>();
  const opened = turns.findIndex(({ id }) => id === open);
  const turn = turns[opened];
  const inside = useMemo(() => (turn ? [...(turn.on ? [{ text: `Works with ${engineName(turn.on)}`, ...look.quiet }] : []), ...turn.lines(width - indent.length)] : []), [turn, width]);
  // The rows of the turns, with the lines of the open one between them.
  const length = turns.length + inside.length;
  const scroll = useScroll(length, { height, follow: true, pageKeysOnly: true });
  const { top, page } = scroll;
  const first = at + (opened !== -1 && at > opened ? inside.length : 0);
  const last = first + (at === opened ? inside.length : 0);

  useEffect(() => {
    if (first < top) scroll.jump(first);
    else if (last >= top + page) scroll.jump(Math.min(first, last - page + 1));
  }, [at, open]);

  const toggle = (index: number) => {
    const { id } = turns[index]!;
    setOpen(id === open ? undefined : id);
    onSelect(index);
  };
  useInput((_, key) => {
    // An open turn is read to its end before the next one is selected.
    if (key.upArrow) at === opened && first < top ? scroll.jump(top - 1) : onSelect(at - 1);
    if (key.downArrow) at === opened && last >= top + page ? scroll.jump(top + 1) : onSelect(at + 1);
    if (key.return) toggle(at);
  });

  const who = whoWidth(turns);
  const below = length - top - page;
  const shown = Array.from({ length: Math.min(page, length - top) }, (_, offset): Line | undefined => {
    const line = opened === -1 ? undefined : inside[top + offset - opened - 1];
    const areas = line && areasOf(line).map((area) => ({ ...area, from: area.from + indent.length, of: inside }));
    return line && { ...line, text: indent + line.text, parts: [{ text: indent }, ...(line.parts ?? [line])], areas };
  });
  return (
    <Selectable lines={shown.map((line) => line ?? {})} height={height} overflow="hidden">
      {shown.map((line, offset) => {
        const row = top + offset;
        if (line) return <LineText key={row} line={line} />;
        const index = opened !== -1 && row > opened ? row - inside.length : row;
        return <TurnRow key={row} turn={turns[index]!} who={who} width={width} isSelected={index === at} isOpen={index === opened} onClick={() => toggle(index)} />;
      })}
      {scroll.scrolls && <Outside above={top} below={below} />}
    </Selectable>
  );
}
const indent = "    ";

const whoWidth = (turns: Turn[]) => Math.min(20, Math.max(8, ...turns.map(({ who }) => who.length)));

interface TurnRowProps {
  turn: Turn;
  /** The width of the column for who it was. */
  who: number;
  width: number;
  isSelected: boolean;
  /** Only where a turn opens below its line. */
  isOpen?: boolean;
  onClick(): void;
}

function TurnRow({ turn, who, width, isSelected, isOpen, onClick }: TurnRowProps) {
  const mark = isOpen === undefined ? "" : isOpen ? "▾ " : "▸ ";
  return (
    <Clickable onClick={onClick} flexShrink={0} width={width} backgroundColor={isSelected ? look.row : undefined}>
      <Text wrap="truncate-end">
        <Text color={look.focus}>{isSelected ? "› " : "  "}</Text>
        <Text {...look.quiet}>{`${mark}${turn.at ? timeOf(turn.at) : "     "}  `}</Text>
        <Text color={turn.color}>
          {cell(turn.who, who)}
        </Text>
        <Text color={turn.isNow ? look.busy : undefined} bold={isSelected}>{`  ${turn.about}`}</Text>
      </Text>
    </Clickable>
  );
}
