import { Box, Text, useInput } from "ink";
import { useMemo, useState, type ReactNode } from "react";
import { isInTheWay } from "../checks.js";
import type { Hint } from "../hints.js";
import { outcomesDetails, outcomesLine, outcomesOf } from "../outcomes.js";
import type { ProjectsSummary } from "../projects.js";
import { isPassedOn, wantedIn, type QuestionView } from "../question.js";
import { addUsage, isFinished, titleOf, type Usage } from "../types.js";
import { isGoingOn, type RunView, type WorkspaceView } from "../workspace.js";
import { age, consumption, priceOf, rankOf, statusOf, stepMark, stepsOf, usageOf } from "./format.js";
import { Clickable } from "./mouse.js";
import { readingWidth, richLines } from "./page.js";
import { colorOf, Header, Keys, LineText, Marked, Outside, Spinner, TextInput, windowFor, type Line } from "./parts.js";
import { buttonFill, look, onButton } from "./theme.js";

interface HomeProps {
  view: WorkspaceView;
  /** Newest first. */
  questions: QuestionView[];
  project: string;
  /** Set when the folder is still empty. */
  isNew: boolean;
  width: number;
  height: number;
  /** The selected run, or nothing while the idea box is selected. */
  selected?: string;
  /** The rows that show what they stand for. */
  unfolded: string[];
  onFold(row: string): void;
  /** An idea that could not be started yet. */
  draft?: string;
  /** Something that the project lacks. */
  hint?: Hint;
  onHint(): void;
  onSelect(id: string | undefined): void;
  onOpen(id: string): void;
  /** Opens a question that was asked before. */
  onOpenQuestion(id: string): void;
  /** Gets whatever the user typed. */
  onSay(text: string): void;
  onToggle(run: RunView): void;
  /** Puts a run out of sight, or back. */
  onArchive(run: RunView): void;
  /** Asks to delete a run. The row beside it is selected once it is gone. */
  onDelete(run: RunView, beside: string | undefined): void;
  /** The same for a question. */
  onDeleteQuestion(asked: QuestionView, beside: string | undefined): void;
  onAgents(): void;
  onFind(): void;
  /** Opens the ideas and their tasks. */
  onBacklog(): void;
  /** The other projects that wait for the user. */
  others: ProjectsSummary["waiting"];
  onProjects(): void;
  onShell(): void;
  onQuit(): void;
}

/** Finished runs beyond this many stay folded. */
const finishedShown = 3;
/** Questions from before agentx was opened, and those beyond this many, stay folded. */
const recentShown = 3;
/** The rows that unfold others. */
const moreRow = "more";
const archivedRow = "archived";
const outcomesRow = "outcomes";
const questionsRow = "questions";
/** Opens the backlog. */
const laterRow = "later";
/** Sets the rows of questions apart from those of runs. */
export const questionRow = ({ question }: Pick<QuestionView, "question">) => `question:${question.id}`;

export function Home({ view, questions: said, project, isNew, width, height, selected, unfolded, onFold, draft, hint, onHint, onSelect, onOpen, onOpenQuestion, onSay, onToggle, onArchive, onDelete, onDeleteQuestion, onAgents, onFind, onBacklog, others, onProjects, onShell, onQuit }: HomeProps) {
  // What became a run is in the list as that run.
  const questions = said.filter(({ question }) => !isPassedOn(question));
  const showsArchived = unfolded.includes(archivedRow);
  const ranked = view.runs.filter(({ run }) => !run.archivedAt && !run.isLater).toSorted((a, b) => rankOf(a) - rankOf(b));
  const later = view.runs.filter(({ run }) => run.isLater && !run.archivedAt).length;
  const archived = view.runs.filter(({ run }) => run.archivedAt);
  const finished = ranked.filter(({ run, state }) => state === "idle" && isFinished(run));
  const folded = unfolded.includes(moreRow) ? [] : finished.slice(finishedShown);
  const visible = ranked.filter((item) => !folded.includes(item));
  const hidden = showsArchived ? archived : [];
  const shown = [...visible, ...hidden];
  const recent = questions.filter(({ isRecent }) => isRecent).slice(0, recentShown);
  const earlier = questions.filter((item) => !recent.includes(item));
  const showsEarlier = unfolded.includes(questionsRow);
  const outcomes = useMemo(() => outcomesOf(view.runs.map(({ run }) => run)), [view.runs]);
  const showsOutcomes = unfolded.includes(outcomesRow);
  const idsOf = (items: RunView[]) => items.map(({ run }) => run.id);
  const ranks = (rank: number) => idsOf(visible.filter((item) => rankOf(item) === rank));
  const groups: Group[] = [
    { title: "Needs you", color: look.you, rows: ranks(0) },
    { title: "Working", color: look.busy, rows: ranks(1) },
    { title: "Questions", color: look.brand, rows: recent.map(questionRow) },
    { title: "Paused", rows: ranks(2) },
    { title: "Finished", color: look.good, rows: [...ranks(3), ...(folded.length > 0 ? [moreRow] : []), ...(outcomes ? [outcomesRow] : [])], count: finished.length },
    {
      rows: [
        ...(later > 0 ? [laterRow] : []),
        ...(archived.length > 0 ? [archivedRow] : []),
        ...idsOf(hidden),
        ...(earlier.length > 0 ? [questionsRow] : []),
        ...(showsEarlier ? earlier.map(questionRow) : []),
      ],
    },
  ].filter(({ rows }) => rows.length > 0);
  const rows = groups.flatMap((group) => group.rows);
  const index = selected === undefined ? -1 : rows.indexOf(selected);
  const current = shown.find(({ run }) => run.id === rows[index]);
  const currentQuestion = questions.find((item) => questionRow(item) === rows[index]);
  const inIdea = index === -1;
  const spent = said.reduce((sum, { question }) => addUsage(sum, question.usage), usageOf(view.runs.map(({ run }) => run)));
  const failed = view.checks?.filter(isInTheWay) ?? [];
  /** The run that goes away with the next a. */
  const [archiving, setArchiving] = useState<string>();
  const isArchiving = archiving !== undefined && archiving === current?.run.id;

  const openRow = (id: string) => {
    const asked = questions.find((item) => questionRow(item) === id);
    if (asked) onOpenQuestion(asked.question.id);
    else if (id === laterRow) onBacklog();
    else if (id in foldText) onFold(id);
    else onOpen(id);
  };
  // Takes the place of a row that leaves the list, so that several can be tidied up in a row.
  const beside = rows[index + 1] ?? rows[index - 1];
  const archive = (item: RunView) => {
    // A run that is not over goes out of sight only with a second press, because somebody who types an idea can hit this key.
    const isOpen = item.state === "working" || item.decision !== undefined;
    if (isOpen && !item.run.archivedAt && archiving !== item.run.id) return setArchiving(item.run.id);
    setArchiving(undefined);
    onSelect(beside);
    onArchive(item);
  };
  const remove = current ? () => onDelete(current, beside) : currentQuestion && (() => onDeleteQuestion(currentQuestion, beside));
  const foldText: Record<string, string> = {
    [laterRow]: `▸ ${later} ${later === 1 ? "idea" : "ideas"} for later, in the backlog`,
    ...(outcomes && { [outcomesRow]: `${showsOutcomes ? "▾" : "▸"} ${outcomesLine(outcomes)}` }),
    [moreRow]: `▸ ${folded.length} more finished`,
    [archivedRow]: `${showsArchived ? "▾" : "▸"} ${archived.length} archived`,
    [questionsRow]: `${showsEarlier ? "▾" : "▸"} ${earlier.length} earlier ${earlier.length === 1 ? "question" : "questions"}`,
  };
  useInput((input, key) => {
    if (input !== "a") setArchiving(undefined);
    if (key.tab) return onAgents();
    if (input === "t" && (key.ctrl || !inIdea)) return onBacklog();
    if (key.ctrl && input === "g") return onHint();
    if ((key.ctrl && input === "f") || (input === "/" && !inIdea)) return onFind();
    if (key.downArrow) onSelect(rows[Math.min(rows.length - 1, index + 1)]);
    if (key.upArrow) onSelect(rows[index - 1]);
    if (inIdea) return;
    if (key.return || key.rightArrow) openRow(rows[index]!);
    if (input === "p" && !key.ctrl && current) onToggle(current);
    if (input === "a" && current) archive(current);
    if (input === "x") remove?.();
    if (input === "n" || key.escape) onSelect(undefined);
    if (input === "q") onQuit();
  });

  const room = Math.max(3, height - 7 - (others.length > 0 ? 2 : 0) - (hint ? 2 : 0) - (failed.length > 0 ? 1 : 0) - (isArchiving ? 1 : 0) - failed.reduce((sum, { detail }) => sum + detail.split("\n").length, 0));
  const about: Record<string, Line[]> = outcomes && showsOutcomes ? { [outcomesRow]: outcomeLines(outcomesDetails(outcomes), width) } : {};
  const spacious = linesOf(groups, true, about);
  const lines = spacious.length <= room ? spacious : linesOf(groups, false, about);
  const at = lines.findIndex((line) => line.row !== undefined && line.row === rows[index]);
  const { top, page } = windowFor(at, lines.length, room);
  // Runs of one project can have steps of their own, so the longest line of marks sets the width.
  const markCount = Math.max(0, ...visible.filter(({ run }) => !isFinished(run)).map(({ run }) => stepsOf(run).length));
  const marks = width >= wideEnough && markCount <= mostMarks ? markCount : 0;
  const toggles = current && canToggle(current);

  return (
    <Box flexDirection="column" height={height}>
      <Header above={[{ name: "Projects", go: onProjects }]} title={project} note={view.runs.length + said.length > 0 ? consumption(spent) : undefined} />
      <Clickable onClick={() => onSelect(undefined)} lights={false} marginY={1} borderStyle="round" borderColor={inIdea ? look.focus : look.frame} paddingX={1}>
        <TextInput key={draft} isActive={inIdea} initial={draft} placeholder="What do you want to build? You can also ask something." onSubmit={onSay} />
      </Clickable>
      {others.length > 0 && (
        <Clickable onClick={onProjects} isButton flexShrink={0} marginBottom={1}>
          <Text {...buttonFill()} wrap="truncate-end">
            {" "}
            <Text bold {...onButton({ color: look.you })}>
              ◆ {others.map(({ name }) => name).join(", ")} {others.length === 1 ? "needs" : "need"} you
            </Text>
            <Text {...onButton(look.quiet)}>  in another project</Text>{" "}
          </Text>
        </Clickable>
      )}
      {failed.length > 0 && (
        <Box flexDirection="column" flexShrink={0} marginBottom={1}>
          <Marked color={look.bad}>
            {failed.map(({ name, detail }) => (
              <Text key={name}>
                <Text bold color={look.bad}>
                  ✗ {name}
                </Text>{" "}
                {detail}
              </Text>
            ))}
          </Marked>
        </Box>
      )}
      {hint && (
        <Clickable onClick={onHint} isButton flexShrink={0} marginBottom={1}>
          <Text {...buttonFill()} wrap="truncate-end">
            {" "}
            <Text bold {...onButton({ color: look.brand })}>
              ✦ {hint.text}
            </Text>
            {"   "}
            <Text bold {...onButton({ color: look.focus })}>
              ctrl+g
            </Text>
            <Text> {hint.offer}</Text>{" "}
          </Text>
        </Clickable>
      )}
      {rows.length === 0 && <Welcome isNew={isNew} />}
      <Box flexDirection="column" flexGrow={1} overflow="hidden">
        {lines.slice(top, top + page).map(({ row: id, group, line }, offset) => {
          if (line) return <LineText key={`line ${top + offset}`} line={line} />;
          if (id === undefined) return <GroupTitle key={`line ${top + offset}`} group={group} />;
          const item = shown.find(({ run }) => run.id === id);
          const asked = questions.find((other) => questionRow(other) === id);
          return (
            <Clickable key={id} onClick={() => openRow(id)} flexShrink={0}>
              {item ? (
                <RunRow item={item} width={width} marks={marks} isSelected={id === rows[index]} />
              ) : asked ? (
                <QuestionRow item={asked} width={width} marks={marks} isSelected={id === rows[index]} />
              ) : (
                <Text {...(id === rows[index] ? { color: look.focus, bold: true } : look.quiet)}>
                  {id === rows[index] ? "›" : " "} {foldText[id]}
                </Text>
              )}
            </Clickable>
          );
        })}
        <Outside above={top} below={lines.length - top - page} />
      </Box>
      {isArchiving && (
        <Text color={look.you} wrap="truncate-end">
          ◆ Press a again to archive it. {current!.decision ? "It still waits for your answer." : "That also pauses it."}
        </Text>
      )}
      <Keys
        keys={
          inIdea
            ? [
                { key: "enter", does: "send" },
                ...(rows.length > 0 ? [{ key: "↓", does: "list", act: () => onSelect(rows[0]) }] : []),
                ...(view.runs.length > 0 ? [{ key: "ctrl+f", does: "find", act: onFind }] : []),
                { key: "ctrl+t", does: "backlog", act: onBacklog },
                { key: "tab", does: "setup", act: onAgents },
                { key: "ctrl+p", does: "projects", act: onProjects },
                { key: "ctrl+s", does: "shell", act: onShell },
                { key: "ctrl+c", does: "quit", act: onQuit },
              ]
            : [
                { key: "enter", does: "open", act: () => openRow(rows[index]!) },
                ...(toggles ? [{ key: "p", does: toggleName(current), act: () => onToggle(current) }] : []),
                ...(current ? [{ key: "a", does: current.run.archivedAt ? "bring back" : "archive", act: () => archive(current) }] : []),
                ...(remove ? [{ key: "x", does: "delete", act: remove }] : []),
                { key: "n", does: "new", act: () => onSelect(undefined) },
                { key: "/", does: "find", act: onFind },
                { key: "t", does: "backlog", act: onBacklog },
                { key: "tab", does: "setup", act: onAgents },
                { key: "ctrl+s", does: "shell", act: onShell },
                { key: "q", does: "quit", act: onQuit },
              ]
        }
      />
    </Box>
  );
}

/** Rows that have something in common. */
export interface Group {
  title?: string;
  color?: string;
  rows: string[];
  /** Set when some of what the title stands for is folded. */
  count?: number;
}

/** From this width on there is room for the steps of each run. */
const wideEnough = 90;
const mostMarks = 10;

/**
 * What is on each line of the list. A line without a row is a title, or empty when it has no group either.
 * @param about Text to show below a row.
 */
export const linesOf = (groups: Group[], isSpacious: boolean, about: Record<string, Line[]> = {}): { row?: string; group?: Group; line?: Line }[] =>
  groups.flatMap((group, index) => [
    ...(isSpacious && index > 0 ? [{}] : []),
    ...(group.title ? [{ group }] : []),
    ...group.rows.flatMap((row) => [{ row }, ...(about[row] ?? []).map((line) => ({ line }))]),
  ]);

/** What is behind the line about how runs finished. */
function outcomeLines(details: { label: string; text: string }[], width: number): Line[] {
  const column = Math.max(...details.map(({ label }) => label.length)) + 6;
  return details.flatMap(({ label, text }) => richLines(text, width, { mark: { text: `    ${label}`.padEnd(column), ...look.quiet } }));
}

export function GroupTitle({ group }: { group?: Group }) {
  if (!group) return <Text> </Text>;
  return (
    <Text>
      <Text bold color={group.color}>
        {group.title}
      </Text>
      <Text {...look.quiet}> {group.count ?? group.rows.length}</Text>
    </Text>
  );
}

/** What agentx does, for someone who opens it for the first time. Also shows what the colours mean. */
function Welcome({ isNew }: { isNew: boolean }) {
  const steps = [
    { who: "You", does: "describe what you want in a sentence" },
    { who: "Agents", does: "ask what is unclear, and write a plan" },
    { who: "You", does: "read the plan and approve it" },
    { who: "Agents", does: "build it, test it, and review it" },
    { who: "You", does: "decide if it is merged" },
  ];
  return (
    <Box flexDirection="column" flexShrink={0} paddingX={1}>
      {isNew && (
        <Box marginBottom={1}>
          <Text>This is an empty folder, so your idea becomes a new project here.</Text>
        </Box>
      )}
      <Text bold>How it works</Text>
      {steps.map(({ who, does }, index) => (
        <Text key={does}>
          <Text {...look.quiet}>{index + 1}  </Text>
          <Text bold color={who === "You" ? look.you : look.busy}>
            {who.padEnd(8)}
          </Text>
          {does}
        </Text>
      ))}
      <Box marginTop={1}>
        <Text {...look.quiet}>You can also ask something, such as: How does the login work?</Text>
      </Box>
    </Box>
  );
}

interface RowProps {
  mark: ReactNode;
  title: string;
  /** Beside the title, for what it belongs to. */
  aside?: string;
  status: ReactNode;
  /** Not there for what costs nothing yet, such as an idea for later. */
  usage?: Usage;
  updatedAt?: string;
  width: number;
  /** The columns for the steps of a run. None on a narrow screen. */
  marks?: number;
  steps?: ReactNode;
  isSelected: boolean;
}

/** The columns for the title of a run on a wide screen. */
export const titleWidth = (width: number) => Math.floor(width * 0.45);

export function Row({ mark, title, aside, status, usage, updatedAt, width, marks = 0, steps, isSelected }: RowProps) {
  // On a wide screen, what is said about a run stays near its title, and has room for all of its words.
  const isWide = width >= readingWidth;
  return (
    <Box width={width} gap={1} backgroundColor={isSelected ? look.row : undefined}>
      <Text color={look.focus}>{isSelected ? "›" : " "}</Text>
      {mark}
      <Box {...(isWide ? { width: titleWidth(width), flexShrink: 0 } : { flexGrow: 1, flexShrink: 1, flexBasis: 0 })} overflow="hidden">
        <Text wrap="truncate-end" bold={isSelected} color={isSelected ? look.focus : undefined}>
          {title}
          {aside && (
            <Text bold={false} {...look.quiet}>
              {"  "}
              {aside}
            </Text>
          )}
        </Text>
      </Box>
      {marks > 0 && (
        <Box width={marks + 1} flexShrink={0}>
          {steps}
        </Box>
      )}
      <Box {...(isWide ? { flexGrow: 1, flexShrink: 1, flexBasis: 0 } : { width: 25, flexShrink: 0 })} overflow="hidden">
        {status}
      </Box>
      <Box width={13} flexShrink={0} justifyContent="space-between">
        <Text {...look.quiet}>{usage ? priceOf(usage).padStart(7) : ""}</Text>
        <Text {...look.quiet}>{updatedAt && age(updatedAt)}</Text>
      </Box>
    </Box>
  );
}

export function QuestionRow({ item: { question, work }, ...rest }: { item: QuestionView; width: number; marks?: number; isSelected: boolean }) {
  const { turns, usage, updatedAt, error } = question;
  const reply = turns.at(-1)!.reply;
  const wanted = wantedIn(reply);
  const isOpen = wanted !== undefined && !wanted.sent;
  return (
    <Row
      mark={work ? <Spinner /> : <Text color={error ? look.bad : look.brand}>?</Text>}
      title={turns[0]!.text}
      status={
        <Text color={work ? look.busy : error ? look.bad : isOpen ? look.you : undefined}>
          {work ? "Looking into it" : error ? "Not answered" : isOpen ? (reply?.rules ? "Save this rule?" : "Where should it go?") : "Answered"}
        </Text>
      }
      usage={usage}
      updatedAt={updatedAt}
      {...rest}
    />
  );
}

/** @param waits The titles of the ideas that have to be merged before this one can start. */
export function RunRow({ item, waits, ...rest }: { item: RunView; waits?: string[]; aside?: string; width: number; marks?: number; isSelected: boolean }) {
  const { run } = item;
  return (
    <Row
      mark={<StateMark item={item} />}
      title={titleOf(run)}
      status={waits && run.isLater && item.state === "idle" ? <Text wrap="truncate-end" {...look.quiet}>{`After ${waits.length === 1 ? waits[0] : `${waits.length} ideas`}`}</Text> : <StatusText item={item} />}
      steps={!isFinished(run) && <StepMarks item={item} />}
      usage={usageOf([run])}
      updatedAt={run.updatedAt}
      {...rest}
    />
  );
}

/** Whether the user can pause a run or have it go on. */
export const canToggle = ({ run, state }: RunView) => !run.heldBy && (state === "working" || (state === "elsewhere" && !run.isLater) || (state === "idle" && !isFinished(run)));

/** What that does now. A run that goes on by itself can also be kept from it. */
export const toggleName = (item: RunView) => (item.state !== "idle" || isGoingOn(item) ? "pause" : item.run.isLater ? "start" : item.run.error ? "try again" : "continue");

/** The colour of the step where a run stands. It has none while the run is paused. */
export const colorHere = ({ run, state, decision }: RunView) => (decision ? look.you : isGoingOn({ run }) ? undefined : run.error ? look.bad : state === "idle" ? undefined : look.busy);

/** The steps of a run without their names. */
function StepMarks({ item }: { item: RunView }) {
  const { run } = item;
  const here = colorHere(item);
  return (
    <Text>
      {stepsOf(run).map(({ state }, index) => (
        <Text key={index} {...(state === "waiting" ? look.quiet : { color: state === "active" ? here : colorOf(state) })}>
          {stepMark[state]}
        </Text>
      ))}
    </Text>
  );
}

export function StatusText({ item }: { item: RunView }) {
  const { run, state, decision } = item;
  const color = decision ? look.you : state !== "idle" ? look.busy : run.stage === "merged" ? look.good : run.error && !isGoingOn(item) ? look.bad : undefined;
  return (
    <Text wrap="truncate-end" color={color} bold={decision !== undefined}>
      {statusOf(item)}
    </Text>
  );
}

export function StateMark({ item: { run, state, decision } }: { item: RunView }) {
  if (decision) return <Text color={look.you}>◆</Text>;
  if (state === "elsewhere") return <Text color={look.busy}>●</Text>;
  if (state !== "idle") return <Spinner />;
  if (run.stage === "merged") return <Text color={look.good}>✓</Text>;
  if (run.error && !isGoingOn({ run })) return <Text color={look.bad}>✗</Text>;
  return <Text {...look.quiet}>{run.stage === "cancelled" ? "–" : "○"}</Text>;
}
