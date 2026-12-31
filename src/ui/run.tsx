import { Box, Text, useAnimation, useInput } from "ink";
import { useEffect, useMemo, useState } from "react";
import stringWidth from "string-width";
import { categoryOf } from "../category.js";
import { engineName } from "../limits.js";
import { howItWent } from "../outcomes.js";
import type { Answer, Decision } from "../pipeline.js";
import { gatesOf } from "../steps.js";
import { builtText, countDone, isSplit, tasksIn } from "../tasks.js";
import { isFinished, titleOf, type RunSize } from "../types.js";
import { isGoingOn, type RunView } from "../workspace.js";
import { workersOf, type Worker } from "./activity.js";
import { taskColor, taskMark } from "./backlog.js";
import { DecisionPrompt } from "./decision.js";
import { DetailPage, tabsFor, type Tab } from "./details.js";
import { cell, columnFor, consumption, elapsed, gateMark, insteadOf, isAtWork, resultOf, standsBy, stepMark, stepsOf, stepStart, usageOf, wrap } from "./format.js";
import { canToggle, colorHere, StateMark, StatusText, toggleName } from "./home.js";
import { markdownLines } from "./markdown.js";
import { Clickable } from "./mouse.js";
import { colorOf, Elapsed, Header, Keys, LineText, TextInput, type KeyHint, type Line, type Crumb } from "./parts.js";
import { card, cardWidth, clean, fit, insideCard, richLines, spread, toLine, wide } from "./page.js";
import { Selectable } from "./selection.js";
import { buttonFill, look, onButton } from "./theme.js";

interface RunScreenProps {
  item: RunView;
  /** The way back, for the header. */
  above: Crumb[];
  width: number;
  height: number;
  /** Reads the run's changes so far, for the optional view of the code. */
  loadDiff(): Promise<string>;
  onAnswer(answer: Answer): void;
  onToggle(): void;
  /** The folders that a run can be moved to by name. */
  folders: string[];
  onMove(folder: string): void;
  /** Goes to the tasks of the run. */
  onTasks(): void;
  onShell(): void;
  onBack(): void;
}

/** One run. Shows where it stands and what it needs. Everything else is folded into the details. */
export function RunScreen({ item, above, width, height, loadDiff, onAnswer, onToggle, folders, onMove, onTasks, onShell, onBack }: RunScreenProps) {
  const { run, state, decision } = item;
  const [typing, setTyping] = useState<"text" | "plan">();
  const [moving, setMoving] = useState(false);
  /** Set while the text about the run is cut. The details then open where all of it is. */
  const [isCut, setIsCut] = useState(false);
  const [opened, setOpened] = useState<{ tab: Tab; during?: Decision }>();
  const [resized, setResized] = useState<{ size: RunSize; during?: Decision }>();
  // A new decision folds the details, so that it is never missed.
  const tab = opened && (opened.during === decision || !decision) ? opened.tab : undefined;
  const tabs = tabsFor(decision);
  const current = tab && (tabs.includes(tab) ? tab : tabs[0]!);

  const open = (next: Tab) => setOpened({ tab: next, during: decision });
  const fold = () => setOpened(undefined);
  const move = (by: number) => current && open(tabs[(tabs.indexOf(current) + by + tabs.length) % tabs.length]!);
  const openDetails = () => open(isCut ? "Plan" : tabs[0]!);
  const toggles = canToggle(item);

  const hasChanges = run.builds.length > 0 || run.stage === "build";
  const toggleChanges = () => (current === "Changes" ? fold() : open("Changes"));

  // An idea that was not split can still get more tasks once its plan is approved.
  const hasTasks = !isFinished(run) && (run.tasks !== undefined || tasksIn(item).length > 1);
  const canMove = state === "idle" && run.spec !== undefined && !current;

  useInput(
    (input, key) => {
      if (key.escape) return current ? fold() : onBack();
      if (input === "d") return current ? fold() : openDetails();
      if (input === "t" && hasTasks) return onTasks();
      if (input === "p" && !key.ctrl && toggles) return onToggle();
      if (input === "c" && !key.ctrl && hasChanges) return toggleChanges();
      if (input === "m" && canMove) return setMoving(true);
      if (key.rightArrow || (key.tab && !key.shift)) move(1);
      else if (key.leftArrow || key.tab) move(-1);
    },
    { isActive: !typing && !moving },
  );

  // Where there is room for it, an empty line sets the keys apart.
  const room = Math.max(5, height - (height >= 30 ? 6 : 5));
  const isEditing = typing === "plan" && !current;
  const pause: KeyHint[] = toggles
    ? [{ key: "p", does: toggleName(item), act: onToggle }]
    : [];
  const typingKeys: KeyHint[] = [
    { key: "enter", does: "send" },
    { key: "esc", does: "back" },
  ];
  const detailKeys: KeyHint[] = [
    { key: "esc", does: "close details", act: fold },
    { key: "←→", does: "switch", act: () => move(1) },
    ...(current !== "Activity"
      ? [{ key: "↑↓", does: "scroll" }]
      : [{ key: "↑↓", does: "choose" }, ...(width >= wide ? [] : [{ key: "enter", does: "open or close" }])]),
    ...(current === "Changes" && hasChanges ? [{ key: "n", does: "next file" }] : []),
    ...pause,
  ];
  const statusKeys: KeyHint[] = [
    ...(decision ? [{ key: "enter", does: "choose" }] : []),
    ...(decision?.plan ? [{ key: "←→", does: "size" }] : []),
    { key: "d", does: decision?.plan ? "read all of it" : "details", act: openDetails },
    ...(hasChanges ? [{ key: "c", does: "see changes", act: toggleChanges }] : []),
    ...(hasTasks ? [{ key: "t", does: "tasks", act: onTasks }] : []),
    ...pause,
    ...(canMove ? [{ key: "m", does: "move to folder", act: () => setMoving(true) }] : []),
    { key: "esc", does: "back", act: onBack },
    { key: "ctrl+s", does: "shell", act: onShell },
  ];
  return (
    <Box flexDirection="column" height={height} overflow="hidden">
      <Header above={above} title={titleOf(run)} note={consumption(usageOf([run]))} />
      <Steps item={item} width={width} />
      <Box flexDirection="column" height={isEditing ? height - 4 : room} overflow="hidden">
        {current ? (
          <Details item={item} tabs={tabs} current={current} width={width} height={room} loadDiff={loadDiff} onOpen={open} />
        ) : (
          <>
            {decision ? (
              <DecisionPrompt
                key={decision.title}
                decision={decision}
                width={width}
                height={isEditing ? height - 4 : decision.plan ? room : room - 2}
                onTyping={setTyping}
                size={resized?.during === decision ? resized?.size : undefined}
                onSize={(size) => setResized({ size, during: decision })}
                onAnswer={onAnswer}
              />
            ) : (
              <Standing item={item} width={width} height={moving ? 4 : room - 2} onCut={setIsCut} />
            )}
            {moving && canMove && (
              <Box flexDirection="column" marginTop={1}>
                <Text {...look.quiet}>
                  It is in the folder {categoryOf(run)}.{folders.length > 0 ? ` Your folders: ${folders.join(", ")}` : ""}
                </Text>
                <Box borderStyle="round" borderColor={look.focus} paddingX={1}>
                  <TextInput
                    placeholder="Name of the folder, new or not"
                    onSubmit={(folder) => {
                      setMoving(false);
                      onMove(folder);
                    }}
                    onCancel={() => setMoving(false)}
                  />
                </Box>
              </Box>
            )}
            {!decision?.plan && (
              <Clickable onClick={openDetails} isButton marginTop={1}>
                <Text {...buttonFill()} {...onButton(look.quiet)}>{" ▸ Details "}</Text>
              </Clickable>
            )}
          </>
        )}
      </Box>
      <Box flexGrow={1} />
      {/* The plan's editor shows its own keys. */}
      {!isEditing && <Keys keys={typing || (moving && canMove) ? typingKeys : current ? detailKeys : statusKeys} />}
    </Box>
  );
}

function Steps({ item, width }: { item: RunView; width: number }) {
  const steps = stepsOf(item.run);
  const here = colorHere(item);
  // When not all names fit, only the current step keeps its name.
  const fits = steps.reduce((sum, { label }) => sum + label.length + 6, -4) <= width;
  return (
    <Box marginY={1} gap={1} height={1} overflow="hidden">
      {steps.map(({ label, state }, index) => (
        <Box key={index} gap={1} flexShrink={0}>
          {index > 0 && <Text color={state === "waiting" ? look.frame : look.good}>{fits ? "──" : "─"}</Text>}
          <Text {...(state === "waiting" ? look.quiet : { color: state === "active" ? here : colorOf(state) })} bold={state === "active"}>
            {stepMark[state]}
            {fits || state === "active" ? ` ${label}` : ""}
          </Text>
        </Box>
      ))}
    </Box>
  );
}

/** Where a run stands while it does not need the user. */
function Standing({ item, width, height, onCut }: { item: RunView; width: number; height: number; onCut(isCut: boolean): void }) {
  const { run, state } = item;
  const since = stepStart(item);
  const about =
    state === "working"
      ? [insteadOf(item), "Nothing needed from you."].filter(Boolean).join("\n")
      : state === "elsewhere"
        ? "Nothing needed from you. It goes on outside this window."
        : state !== "idle"
        ? ""
        : isFinished(run)
          ? resultOf(run)
          : run.isLater
            ? "Nothing has started yet. Press p to start it, and agentx writes a plan for you to approve."
            : isGoingOn(item)
            ? [run.error, `${standsBy(run)} Press p if you do not want that.`].filter(Boolean).join("\n")
            : run.error
            ? `${run.error.split("\n")[0]}\nPress p to try again.`
            : "It continues from the last finished step. Press p to go on.";
  const lines = wrap(about, width - 2).slice(0, 4);
  const went = howItWent(run);
  const above = 1 + lines.length + (went ? 1 : 0);
  const workers = useMemo(() => workersOf(item), [item]);
  const { cards, isCut } = useMemo(() => summaryCards(item, width, height - above, workers.length), [item, width, height, above, workers.length]);
  useAnimation({ interval: 1000, isActive: workers.length > 0 });
  const all = workers.length > 0 ? [workersCard(workers, cardWidth(width)), ...cards] : cards;
  const shown = all.length > 0 ? [{ text: "" }, ...spread(all, width)] : [];
  useEffect(() => {
    onCut(isCut);
    return () => onCut(false);
  }, [isCut, onCut]);
  return (
    <Box flexDirection="column">
      <Box gap={1}>
        <StateMark item={item} />
        <StatusText item={item} />
        {isAtWork(state) && since && <Elapsed since={since} />}
      </Box>
      {about && (
        <Box paddingLeft={2}>
          <Text {...(run.error && !isGoingOn(item) ? {} : isFinished(run) ? { color: look.focus } : look.quiet)}>{lines.join("\n")}</Text>
        </Box>
      )}
      {went && (
        <Box paddingLeft={2}>
          <Text {...look.quiet} wrap="truncate-end">
            {went}
          </Text>
        </Box>
      )}
      <Selectable lines={shown}>
        {shown.map((line, index) => (
          <LineText key={index} line={line} />
        ))}
      </Selectable>
    </Box>
  );
}

/** After this time without anything new, the user should know, because the agent may be stuck. */
const quietAfter = 3 * 60_000;

/** One line for everybody who works on the run right now. */
function workersCard(workers: Worker[], width: number, now = Date.now()): Line[] {
  const inside = insideCard(width);
  // Names of the user's own agents can be long.
  const column = Math.min(24, Math.max(...workers.map(({ name }) => name.length)));
  // Which AI works on it, as far as that is known. It stays when the line of what they do is long, because that is what the user looks for.
  const names = workers.map(({ on }) => (on ? engineName(on) : ""));
  const aiColumn = Math.max(...names.map(({ length }) => length));
  return card(
    { title: "Working now", width },
    workers.map(({ name, line, since, seen }, index) => {
      const time = elapsed(since, now);
      const quietFor = seen ? now - Date.parse(seen) : 0;
      const isQuiet = quietFor >= quietAfter;
      const color = isQuiet ? look.you : look.busy;
      const warning = isQuiet ? `Nothing new for ${Math.floor(quietFor / 60_000)} min` : "";
      const ai = aiColumn > 0 ? aiColumn + 2 : 0;
      const room = inside - column - ai - time.length - 6 - warning.length;
      const text = fit(!isQuiet ? line : line && `. Last: ${line}`, Math.max(1, room));
      const used = warning.length + stringWidth(text);
      return toLine([
        { text: "● ", color, bold: true },
        { text: `${cell(name, column)}  ` },
        ...(ai > 0 ? [{ text: `${names[index]!.padEnd(aiColumn)}  `, ...look.quiet }] : []),
        ...(isQuiet ? [{ text: warning, color }] : []),
        { text, ...(isQuiet ? look.quiet : {}) },
        { text: " ".repeat(Math.max(2, inside - column - ai - 4 - used - time.length)) },
        { text: time, ...look.quiet },
      ]);
    }),
  );
}

/**
 * What the run is about and what it has shown so far, as far as it fits. The details have all of it.
 * @param workers How many work on it now. Each takes a line of the card above.
 */
function summaryCards(item: RunView, screen: number, height: number, workers: number): { cards: Line[][]; isCut: boolean } {
  const { run } = item;
  const width = cardWidth(screen);
  const inside = insideCard(width);
  const tasks = run.tasks && isSplit(run) ? tasksIn(item) : [];
  const last = run.builds.at(-1);
  const couldNot = last !== undefined && Boolean(last.isUnchanged || last.needsUser || last.planProblem);
  // Once the run has gone on, what is built matters again.
  const isStopped = couldNot && ["solve", "build", "cancelled"].includes(run.stage);
  const built = isStopped ? last.summary : builtText(run);
  const about = built ?? run.spec?.summary;
  const gates = gatesOf(run).filter(({ status }) => status !== "waiting");
  const column = columnFor(gates.map(({ label }) => label)) + 2;
  const aboutLines = about ? markdownLines(about.trim(), inside) : [];
  // The frames, the empty line above, and the line that says there is more.
  const working: Line[][] = workers > 0 ? [Array.from({ length: workers + 2 }, () => ({ text: "" }))] : [];
  const below = width === screen ? (gates.length > 0 ? gates.length + 2 : 0) + (workers > 0 ? workers + 2 : 0) : 0;
  const mostAbout = Math.max(leastAbout, height - below - 4);
  /** @param most Lines for each check. */
  const checkLines = (most: number) =>
    gates.flatMap(({ label, status, evidence }) => {
      const room = inside - column - 2;
      const text = clean(evidence || "checking now");
      const all = richLines(text, room, { style: look.quiet });
      const shown = all.length > most ? richLines(fit(text, room), room, { style: look.quiet }).slice(0, 1) : all;
      return shown.map(({ parts = [] }, index) =>
        toLine([...(index === 0 ? [{ text: `${gateMark[status]} `, color: colorOf(status), bold: true }, { text: cell(label, column) }] : [{ text: " ".repeat(column + 2) }]), ...parts]),
      );
    });
  const cardsWith = (most: number) => [
    about
      ? card({ title: isStopped ? "What stopped the builder" : built ? "What was built" : "What it will do", width }, [
          ...aboutLines.slice(0, mostAbout),
          ...(aboutLines.length > mostAbout ? [{ text: "Press d to read the rest.", ...look.quiet }] : []),
        ])
      : [],
    tasks.length > 0
      ? card(
          { title: "Tasks", note: `${countDone(run)} of ${tasks.length} done`, width },
          tasks.map(({ task, state, note }) => {
            const color = taskColor(state, note);
            const words = [{ text: `${taskMark[state]} `, ...(color ? { color } : look.quiet), bold: true }, { text: cell(task.id, 4), ...look.quiet }];
            const aside = note ? `  ${note}` : "";
            return toLine([...words, { text: cell(task.title, inside - 6 - aside.length).trimEnd() }, { text: aside, ...(color ? { color } : look.quiet) }]);
          }),
        )
      : [],
    gates.length > 0
      ? card({ title: "Checks", width }, checkLines(most))
      : [],
  ];
  const fitsAll = (cards: Line[][]) => spread([...working, ...cards.filter(({ length }) => length > 0)], screen).length < height;
  const roomy = cardsWith(3);
  const cards = fitsAll(roomy) ? roomy : cardsWith(1);
  // A cut card looks broken, so one that does not fit is left out. While somebody works, how far they are matters more than what the run is about.
  const [aboutCard, ...others] = cards;
  const kept = new Set<Line[]>();
  for (const one of workers > 0 ? [...others, aboutCard!] : cards) {
    if (one.length > 0 && fitsAll(cards.filter((other) => other === one || kept.has(other)))) kept.add(one);
  }
  return { cards: cards.filter((one) => kept.has(one)), isCut: aboutLines.length > mostAbout };
}
/** Lines of the text about the run that are shown, however small the screen is. */
const leastAbout = 5;

interface DetailsProps {
  item: RunView;
  tabs: Tab[];
  current: Tab;
  width: number;
  height: number;
  loadDiff(): Promise<string>;
  onOpen(tab: Tab): void;
}

function Details({ item, tabs, current, width, height, loadDiff, onOpen }: DetailsProps) {
  return (
    <Box flexDirection="column">
      <Box gap={1}>
        {tabs.map((tab) => (
          <Clickable key={tab} onClick={() => onOpen(tab)} lights={tab !== current}>
            <Text {...(tab === current ? { inverse: true, bold: true, color: look.focus } : { ...buttonFill(), ...onButton(look.quiet) })}>
              {` ${tab} `}
            </Text>
          </Clickable>
        ))}
      </Box>
      <Text color={look.frame}>{"─".repeat(width)}</Text>
      <DetailPage tab={current} item={item} width={width} height={height - 2} loadDiff={loadDiff} />
    </Box>
  );
}
