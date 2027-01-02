import { Box, Text, useInput } from "ink";
import { useMemo, useState } from "react";
import { countDone, isSplit, takesChanges, tasksIn, waitsFor, type TaskChange, type TaskView } from "../tasks.js";
import { countTokens, isFinished, titleOf, type Run } from "../types.js";
import { backlogBranch } from "../backlog.js";
import { waitsOn } from "../groups.js";
import { mostAutoStarted, nextIdea, type RunView, type SharedView } from "../workspace.js";
import { rankOf, tokensOf } from "./format.js";
import { canToggle, RunRow, titleWidth, toggleName } from "./home.js";
import { markdownLines } from "./markdown.js";
import { Clickable } from "./mouse.js";
import { card, cardWidth, insideCard, readingWidth, richLines } from "./page.js";
import { Header, Keys, LineText, Outside, Spinner, TextInput, windowFor, type Crumb, type KeyHint, type Line } from "./parts.js";
import { taskFields } from "../plan-edit.js";
import { LineEditor } from "./plan.js";
import { look } from "./theme.js";

interface BacklogScreenProps {
  runs: RunView[];
  /** What the repository has. Not there when the backlog is only on this machine. */
  shared?: SharedView;
  /** The way back, for the header. */
  above: Crumb[];
  width: number;
  height: number;
  /** The selected row: the id of a run, or that and the id of one of its tasks. */
  selected?: string;
  onSelect(row: string): void;
  /** Opens a run. */
  onOpen(id: string): void;
  /** Starts, pauses, or continues a run. */
  onToggle(run: RunView): void;
  onChange(id: string, change: TaskChange): void;
  /** Keeps an idea without starting it. */
  onKeep(idea: string): void;
  onReword(id: string, idea: string): void;
  /** Whether ideas start by themselves. */
  startsIdeas: boolean;
  /** Whether auto mode is on: ideas start by themselves, and plans are reviewed and approved by agentx. */
  autoMode: boolean;
  /** Whether auto mode also acts on work that Claude or Codex handed over. */
  trustsHandover: boolean;
  /** Why that did not work the last time. */
  startProblem?: string;
  onStartIdeas(isOn: boolean): void;
  onAutoMode(isOn: boolean): void;
  onTrustsHandover(isOn: boolean): void;
  /** How many ideas that Claude or Codex kept for later have no word on where they came from. */
  unmarked: number;
  /** The user says that those ideas are their own. */
  onMarkOwn(): void;
  /** Asks the user where their ideas are kept. */
  onWhere(): void;
  /** Asks to delete an idea that has not started. */
  onDelete(run: RunView): void;
  onBack(): void;
}

interface Entry {
  key: string;
  item: RunView;
  /** Not there on the row of the idea itself. */
  view?: TaskView;
  /** Only on the row of an idea that is part of a group. */
  group?: { title: string; place: number; of: number; /** The titles of the ideas that have to be merged first. */ waits: string[] };
}

/** The ideas of one group next to each other, each after the ones that it waits for. The group is where its first idea was. */
function grouped(items: RunView[]): RunView[] {
  const done = new Set<RunView>();
  return items.flatMap((item) => {
    const id = item.run.group?.id;
    if (done.has(item)) return [];
    if (!id) return [item];
    const members = items.filter(({ run }) => run.group?.id === id);
    const ordered: RunView[] = [];
    while (ordered.length < members.length) {
      const left = members.filter((member) => !ordered.includes(member));
      // Ideas that wait for each other could never start, so the first of them goes on.
      ordered.push(left.find((member) => !(member.run.group?.after ?? []).some((other) => left.some(({ run }) => run.id === other && run !== member.run))) ?? left[0]!);
    }
    for (const member of ordered) done.add(member);
    return ordered;
  });
}

/** What the user types at the moment. */
type Typing = { what: "idea" } | { what: "task" | "words"; id: string } | { what: "edit"; id: string; view: TaskView };

/** The rows of the backlog: each idea that is not finished, with its tasks below it. */
export function backlogOf(runs: RunView[]): Entry[] {
  const known: Run[] = runs.map(({ run }) => run);
  const open = grouped(runs.filter(({ run }) => !run.archivedAt && !isFinished(run)).toSorted((a, b) => rankOf(a) - rankOf(b)));
  return open.flatMap((item): Entry[] => {
    const tasks = tasksIn(item);
    const { id, group } = item.run;
    const members = group ? open.filter(({ run }) => run.group?.id === group.id) : [];
    const entry: Entry = {
      key: id,
      item,
      ...(group && { group: { title: group.title, place: members.indexOf(item) + 1, of: members.length, waits: waitsOn(item.run, known).map(titleOf) } }),
    };
    // An idea that was not split is its own task.
    return [entry, ...(tasks.length > 1 ? tasks.map((view) => ({ key: `${id} ${view.task.id}`, item, view })) : [])];
  });
}

/** Every idea that is not finished, with the tasks it is built in. */
export function BacklogScreen({ runs, shared, above, width, height, selected, onSelect, onOpen, onToggle, onChange, onKeep, onReword, startsIdeas, autoMode, trustsHandover, startProblem, onStartIdeas, onAutoMode, onTrustsHandover, unmarked, onMarkOwn, onWhere, onDelete, onBack }: BacklogScreenProps) {
  const [typing, setTyping] = useState<Typing>();
  /** The task that goes away with the next x. */
  const [removing, setRemoving] = useState<string>();
  /** Set until the user has pressed s once more, because it uses their plan. */
  const [turningOn, setTurningOn] = useState<false | "ideas" | "auto" | "trust" | "own">(false);
  const rows = useMemo(() => backlogOf([...runs, ...(shared?.others ?? [])]), [runs, shared?.others]);
  const index = Math.max(0, rows.findIndex(({ key }) => key === selected));
  const current = rows[index];
  const { item, view } = current ?? {};
  const id = item?.run.id ?? "";
  /** It is on another machine, so there is nothing more to see or to do here. */
  const isHeld = item?.run.heldBy !== undefined;
  const isLater = Boolean(item?.run.isLater) && !isHeld;
  const canAdd = item !== undefined && !isHeld && takesChanges(item.run);
  const open = () => item && !isHeld && onOpen(id);
  const canChange = view !== undefined && canAdd && item.run.tasks!.find((task) => task.id === view.task.id)?.state === "waiting";
  // What is selected opens beside the list, or below it on a narrow screen.
  const isBeside = cardWidth(width) < width;
  const listWidth = isBeside ? Math.floor(width * 0.6) : width;
  const detailsWidth = isBeside ? width - listWidth - 2 : width;
  const about = useMemo(() => (current ? aboutLines(current, insideCard(detailsWidth)) : []), [current, detailsWidth]);

  const select = (at: number) => {
    setRemoving(undefined);
    setTurningOn(false);
    const row = rows[Math.min(rows.length - 1, Math.max(0, at))];
    if (row) onSelect(row.key);
  };
  const remove = () => {
    if (!view) return isLater && onDelete(item!);
    if (removing !== current!.key) return setRemoving(current!.key);
    setRemoving(undefined);
    // The next one takes its place.
    onSelect((rows[index + 1] ?? rows[index - 1])!.key);
    onChange(id, { do: "remove", id: view.task.id });
  };
  const edit = () => {
    if (view && canChange) setTyping({ what: "edit", id, view });
    else if (!view && isLater) setTyping({ what: "words", id });
  };
  const startIdeas = () => {
    // In auto mode ideas start anyway, and only turning off auto mode stops that.
    if (autoMode) return;
    if (!startsIdeas && turningOn !== "ideas") return setTurningOn("ideas");
    setTurningOn(false);
    onStartIdeas(!startsIdeas);
  };
  const switchAutoMode = () => {
    if (!autoMode && turningOn !== "auto") return setTurningOn("auto");
    setTurningOn(false);
    onAutoMode(!autoMode);
  };
  const switchTrust = () => {
    if (!autoMode) return;
    if (!trustsHandover && turningOn !== "trust") return setTurningOn("trust");
    setTurningOn(false);
    onTrustsHandover(!trustsHandover);
  };
  const markOwn = () => {
    if (unmarked === 0) return;
    if (turningOn !== "own") return setTurningOn("own");
    setTurningOn(false);
    onMarkOwn();
  };
  const next = startsIdeas ? nextIdea(runs, shared?.others)?.id : undefined;
  const move = (by: -1 | 1) => canChange && onChange(id, { do: "move", id: view.task.id, by });
  const add = () => canAdd && setTyping({ what: "task", id });
  const toggles = item && !view && canToggle(item);

  useInput(
    (input, key) => {
      if (key.escape) return onBack();
      if (key.downArrow) return select(index + 1);
      if (key.upArrow) return select(index - 1);
      if (key.ctrl) return;
      if (input === "s") return startIdeas();
      if (input === "m") return switchAutoMode();
      if (input === "c" && autoMode) return switchTrust();
      if (input === "o") return markOwn();
      if (input === "w" && shared?.isUndecided) return onWhere();
      if (turningOn) setTurningOn(false);
      if (input === "n") return setTyping({ what: "idea" });
      if (!item) return;
      if (key.return || key.rightArrow) return open();
      if (input === "p" && toggles) return onToggle(item);
      if (input === "a") return add();
      if (input === "e") return edit();
      if (input === "u") return move(-1);
      if (input === "d") return move(1);
      if (input === "x") return remove();
    },
    { isActive: !typing },
  );

  if (typing?.what === "edit") {
    const { task } = typing.view;
    return (
      <Box flexDirection="column" height={height} overflow="hidden">
        <Header above={above} title={`Backlog, ${task.id}`} />
        <Box marginTop={1}>
          <LineEditor
            original={{ title: task.title, goal: task.goal, doneWhen: task.doneWhen }}
            fieldsOf={taskFields}
            width={Math.min(width, readingWidth)}
            height={height - 2}
            onDone={(to) => {
              setTyping(undefined);
              if (to) onChange(typing.id, { do: "edit", id: task.id, to });
            }}
          />
        </Box>
      </Box>
    );
  }

  // The list needs the space more than what is below it.
  const free = height - 4 - (typing ? 3 : 0) - (shared ? 1 : 0) - 1;
  const most = Math.max(0, (isBeside ? free : Math.min(Math.floor(free / 2), free - 3)) - 2);
  const shown = about.length > most ? [...about.slice(0, most - 1), { text: "…", ...look.quiet }] : about;
  const opened = most > 1 && shown.length > 0 ? card({ title: view ? `${view.task.id} ${view.task.title}` : "The idea", width: detailsWidth }, shown) : [];
  const details = (
    <Box flexDirection="column" flexShrink={0}>
      {opened.map((line, at) => (
        <LineText key={at} line={line} />
      ))}
    </Box>
  );
  const room = Math.max(3, isBeside ? free : free - opened.length);
  const { top, page } = windowFor(index, rows.length, room);
  const keys: KeyHint[] = typing
    ? [
        { key: "enter", does: typing.what === "idea" ? "keep for later" : typing.what === "task" ? "add" : "save" },
        { key: "esc", does: "back" },
      ]
    : [
        ...(item && !isHeld ? [{ key: "enter", does: "open", act: open }] : []),
        ...(toggles ? [{ key: "p", does: toggleName(item), act: () => onToggle(item) }] : []),
        ...(canAdd ? [{ key: "a", does: "add task", act: add }] : []),
        ...(canChange || (!view && isLater) ? [{ key: "e", does: "edit", act: edit }] : []),
        ...(canChange
          ? [
              { key: "u", does: "up", act: () => move(-1) },
              { key: "d", does: "down", act: () => move(1) },
            ]
          : []),
        ...(canChange || (!view && isLater) ? [{ key: "x", does: view ? "remove" : "delete", act: remove }] : []),
        { key: "n", does: "idea for later", act: () => setTyping({ what: "idea" }) },
        ...(autoMode ? [] : [{ key: "s", does: startsIdeas ? "stop starting ideas" : "start ideas by itself", act: startIdeas }]),
        { key: "m", does: autoMode ? "stop auto mode" : "auto mode", act: switchAutoMode },
        ...(unmarked > 0 ? [{ key: "o", does: "mark Claude's ideas as mine", act: markOwn }] : []),
        ...(autoMode ? [{ key: "c", does: trustsHandover ? "stop trusting Claude's work" : "trust Claude's work", act: switchTrust }] : []),
        ...(shared?.isUndecided ? [{ key: "w", does: "where to keep ideas", act: onWhere }] : []),
        { key: "esc", does: "back", act: onBack },
      ];

  return (
    <Box flexDirection="column" height={height} overflow="hidden">
      <Header above={above} title="Backlog" note={noteOf(rows)} />
      {shared && (
        <Text wrap="truncate-end" {...(shared.problem ? { color: look.bad } : look.quiet)}>
          {shared.problem ? `✗ Not saved in the repository yet, agentx tries again: ${shared.problem.replace(/\s+/g, " ")}` : shared.isUndecided ? "Only on this computer until you choose. Press w to say where your ideas are kept." : `In your repository, on the branch ${backlogBranch}`}
        </Text>
      )}
      <Text wrap="truncate-end" {...(startsIdeas && startProblem ? { color: look.bad } : look.quiet)}>
        {!startsIdeas
          ? "Ideas wait until you start them. Press s to start them by themselves, or m for auto mode."
          : autoMode && startProblem
            ? `✗ Could not start the next idea, agentx tries again: ${startProblem.replace(/\s+/g, " ")}`
            : autoMode
              ? `Auto mode: ideas start by themselves, and a plan reviewer approves each plan, and a plain change merges by itself. ${next ? "The next idea starts in a moment." : `At most ${mostAutoStarted} are open at a time.`}`
          : startProblem
            ? `✗ Could not start the next idea, agentx tries again: ${startProblem.replace(/\s+/g, " ")}`
            : `Your ideas start by themselves, one after the other. ${next ? "The next one starts in a moment." : `At most ${mostAutoStarted} are open at a time.`}`}
      </Text>
      {autoMode && (
        <Text wrap="truncate-end" {...look.quiet}>
          {trustsHandover ? "Work from Claude or Codex: auto mode acts on it too. Press c to stop that." : "Work from Claude or Codex: waits for you. Press c to let auto mode act on it too."}
        </Text>
      )}
      {autoMode && trustsHandover && unmarked > 0 && (
        <Text wrap="truncate-end" color={look.you}>
          {unmarked === 1 ? "1 idea" : `${unmarked} ideas`} from Claude or Codex say{unmarked === 1 ? "s" : ""} nothing on where {unmarked === 1 ? "it" : "they"} came from, so you still approve {unmarked === 1 ? "its plan" : "their plans"}. Press o to mark {unmarked === 1 ? "it" : "them"} as yours.
        </Text>
      )}
      {typing && (
        <Box borderStyle="round" borderColor={look.focus} paddingX={1} flexShrink={0}>
          <TextInput
            placeholder={typing.what === "task" ? "What else does this idea need?" : "An idea to keep for later"}
            initial={typing.what === "words" ? item?.run.idea : undefined}
            onSubmit={(text) => {
              setTyping(undefined);
              if (typing.what === "idea") onKeep(text);
              else if (typing.what === "task") onChange(typing.id, { do: "add", text });
              else onReword(typing.id, text);
            }}
            onCancel={() => setTyping(undefined)}
          />
        </Box>
      )}
      <Box marginTop={1} gap={2} flexGrow={1} overflow="hidden">
        <Box flexDirection="column" width={listWidth} flexShrink={0} overflow="hidden">
          {rows.length === 0 && <Text {...look.quiet}>Nothing here yet. Press n to keep an idea for later. What you start on the home screen shows up here too, with its tasks.</Text>}
          {rows.slice(top, top + page).map((row, offset) => {
            const isSelected = top + offset === index;
            return (
              <Clickable key={row.key} onClick={() => (isSelected ? open() : select(top + offset))} lights={!(isSelected && isHeld)} flexShrink={0}>
                {row.view ? (
                  <TaskRow view={row.view} isPlanned={!row.item.run.tasks} isHeld={row.item.run.heldBy !== undefined} width={listWidth} isSelected={isSelected} />
                ) : (
                  <RunRow item={row.item} width={listWidth} isSelected={isSelected} {...(row.group && { aside: `${row.group.title} ${row.group.place}/${row.group.of}` })} {...(row.group?.waits.length && { waits: row.group.waits })} />
                )}
              </Clickable>
            );
          })}
          <Outside above={top} below={rows.length - top - page} />
        </Box>
        {isBeside && details}
      </Box>
      {turningOn === "auto" ? (
        <Text color={look.you}>◆ Press m again for auto mode. agentx starts your ideas by itself, answers the plan's questions with its own recommendation, and approves each plan after a plan reviewer has read it, and merges a change when nothing in it needs you. You are asked about what is critical. This uses tokens.</Text>
      ) : turningOn === "own" ? (
        <Text color={look.you}>◆ Press o again to say that the {unmarked === 1 ? "idea" : `${unmarked} ideas`} that Claude or Codex kept for you {unmarked === 1 ? "is" : "are"} your own. With auto mode trusting Claude, they then skip your approval of the plan. Only do this when no ticket from others shaped them.</Text>
      ) : turningOn === "trust" ? (
        <Text color={look.you}>◆ Press c again, and auto mode also acts on work that Claude or Codex hand over. If Claude says it is your own idea, a plan reviewer approves it. If it is from a ticket, you approve the plan once. Then agentx merges by itself when nothing needs you.</Text>
      ) : turningOn ? (
        <Text color={look.you}>◆ Press s again, and agentx starts your ideas by itself, the oldest first. It plans up to {mostAutoStarted}, and you approve each plan. This uses tokens.</Text>
      ) : removing && removing === current?.key ? (
        <Text color={look.you}>◆ Press x again to remove {view?.task.id} from the plan. The rest is built without it.</Text>
      ) : (
        !isBeside && details
      )}
      <Keys keys={keys} />
    </Box>
  );
}

function noteOf(rows: Entry[]): string {
  const later = rows.filter(({ item, view }) => !view && item.run.isLater).length;
  const open = rows.filter(({ view }) => view && view.state !== "done").length;
  return [...(open > 0 ? [`${open} open ${open === 1 ? "task" : "tasks"}`] : []), ...(later > 0 ? [`${later} for later`] : [])].join(", ");
}

const words: Record<TaskView["state"], string> = { waiting: "Ready", working: "Working", blocked: "Blocked", done: "Done" };

export const taskColor = (state: TaskView["state"], note: string) =>
  state === "done" ? look.good : state === "working" ? look.busy : state === "blocked" ? (note === "Needs your answer" ? look.you : look.bad) : undefined;
export const taskMark: Record<TaskView["state"], string> = { waiting: "○", working: "●", blocked: "✗", done: "✓" };

function TaskRow({ view: { task, state, note }, isPlanned, isHeld, width, isSelected }: { view: TaskView; isPlanned: boolean; isHeld: boolean; width: number; isSelected: boolean }) {
  const color = taskColor(state, note);
  return (
    <Box width={width} gap={1} backgroundColor={isSelected ? look.row : undefined}>
      <Text color={look.focus}>{isSelected ? "›" : " "}</Text>
      <Text> </Text>
      {state === "working" ? <Spinner /> : <Text {...(color ? { color } : look.quiet)}>{taskMark[state]}</Text>}
      <Text {...look.quiet}>{task.id}</Text>
      <Box flexGrow={1} flexShrink={1} flexBasis={0} overflow="hidden">
        <Text wrap="truncate-end" bold={isSelected} color={isSelected ? look.focus : undefined}>
          {task.title}
        </Text>
      </Box>
      <Box width={width >= readingWidth ? width - titleWidth(width) - 5 : width < 80 ? Math.floor(width / 3) : 39} flexShrink={0}>
        <Text wrap="truncate-end" {...(color ? { color } : look.quiet)}>
          {isPlanned ? "Part of the plan" : state === "blocked" ? note : note || (isHeld && state === "waiting" ? "Not done yet" : words[state])}
        </Text>
      </Box>
    </Box>
  );
}

/** What is known about the selected row. */
function aboutLines({ item: { run }, view, group }: Entry, width: number): Line[] {
  if (!view) {
    const part = (name: string, text: string) => richLines(text, width, { mark: { text: `${name}: `, ...look.quiet } });
    return [
      ...richLines(run.idea, width),
      ...(group ? [{ text: "" }, ...part("Group", `${group.title}, idea ${group.place} of ${group.of}`), ...(group.waits.length > 0 ? part("Waits for", `${group.waits.join(", ")} to be merged. Ideas that start by themselves wait for that.`) : [])] : []),
      ...(run.spec ? [{ text: "" }, ...markdownLines(run.spec.summary, width)] : []),
      ...(isSplit(run) ? [{ text: "" }, { text: `${countDone(run)} of ${run.tasks!.length} tasks are done.`, ...look.quiet }] : []),
    ];
  }
  const { task, state, note } = view;
  const point = (name: string, text: string, style = {}) => (text ? richLines(text, width, { mark: { text: `${name}: `, ...look.quiet }, style }) : []);
  const known = run.tasks?.find(({ id }) => id === task.id);
  const used = known?.session && run.usage[known.session];
  const criteria = (run.spec?.criteria ?? []).filter(({ id }) => task.criteria.includes(id));
  return [
    ...(state === "blocked" ? richLines(note, width, { mark: { text: "✗ ", color: look.bad } }) : []),
    ...(state === "done" ? point("Built", run.builds.findLast((build) => build.task === task.id)?.summary ?? "") : []),
    ...(task.goal ? richLines(task.goal, width) : []),
    ...point("Done when", task.doneWhen),
    ...criteria.flatMap(({ text }) => richLines(text, width, { mark: { text: "☐ ", color: look.focus } })),
    ...point("Waits for", waitsFor(task, run.tasks ?? []).join(", ")),
    ...point("Files", task.files.join(", ")),
    ...(used && countTokens(used) > 0 ? point("Used", `${tokensOf(used)} tokens`) : []),
  ];
}
