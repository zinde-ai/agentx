import { Box, Text, useInput } from "ink";
import { useEffect, useState } from "react";
import { isInTheWay, type Check } from "../checks.js";
import { loadConfig } from "../config.js";
import type { CliName } from "../models/provider.js";
import type { Decision } from "../pipeline.js";
import { plainly } from "../safeguards.js";
import { allQuestions, declinedIn, firstChoices, followUps, linesOf, readSetup, savedIn, saveSetup, type SetupChoices, type SetupLine, type SetupQuestion, type SetupStart, type TickItem, type TickQuestion } from "../setup.js";
import { areaFor, filesText, surveyProject } from "../survey.js";
import { UserError } from "../types.js";
import { DecisionPrompt } from "./decision.js";
import { cell, wrap } from "./format.js";
import { Clickable } from "./mouse.js";
import { Header, Keys, Marked, markedIndent, Outside, Spinner, TextInput, windowFor, type Crumb } from "./parts.js";
import { look } from "./theme.js";

interface SetupScreenProps {
  repoRoot: string;
  project: string;
  /** The way back, for the header. */
  above: Crumb[];
  width: number;
  height: number;
  /** Not there until the first checks are done. */
  checks?: Check[];
  onCheck(): void;
  findTools(): Promise<CliName[]>;
  /** With what to tell the user, when something was saved, and the hints that would only offer again what they left out. */
  onDone(saved?: string, declined?: string[]): void;
  /** Set while the user has not said yet whether their ideas may go to the repository. */
  isUndecided: boolean;
  /** Called when the user has said here that their ideas go to the repository. */
  onAgreeToShare(): Promise<void>;
}

/** Shows what agentx found in a project, on one screen. Enter saves it, choosing a line changes it, and all settings can be asked one by one. Nothing is saved before that. */
export function SetupScreen({ repoRoot, project, above, width, height, checks, onCheck, findTools, onDone, isUndecided, onAgreeToShare }: SetupScreenProps) {
  const [found, setFound] = useState<SetupStart>();
  const [choices, setChoices] = useState<SetupChoices>();
  /** What the user is asked now. Not there while they see the whole screen. */
  const [picked, setQuestion] = useState<SetupQuestion>();
  /** How far the user is while they go through all questions. */
  const [step, setStep] = useState<number>();
  const [isTyping, setIsTyping] = useState(false);
  const [problem, setProblem] = useState<string>();
  const [isSaving, setIsSaving] = useState(false);

  const fail = (error: Error) => setProblem(error instanceof UserError ? error.message : `Unexpected error: ${error.message}`);
  useEffect(() => {
    onCheck();
    const load = async () => {
      const [config, survey, tools] = await Promise.all([loadConfig(repoRoot), surveyProject(repoRoot), findTools()]);
      const found = await readSetup(repoRoot, config, survey, tools);
      setFound(found);
      setChoices(firstChoices(found));
    };
    load().catch(fail);
  }, []);

  const start = found && { ...found, isUndecided };
  // Made anew after each answer, because one can lead to more questions.
  const all = step !== undefined && start && choices ? allQuestions(start, choices) : [];
  const question = step === undefined ? picked : all[step];

  const back = () => {
    if (step !== undefined) return setStep(step > 0 ? step - 1 : undefined);
    return question ? setQuestion(undefined) : onDone();
  };
  const answer = (change: Partial<SetupChoices>) => {
    const next = { ...choices!, ...change };
    setChoices(next);
    setProblem(undefined);
    if (step !== undefined) return setStep(step + 1 < allQuestions(start!, next).length ? step + 1 : undefined);
    setQuestion(followUps(start!, next, question!.id)[0]);
  };
  const save = () => {
    if (isSaving) return;
    setIsSaving(true);
    const saved = saveSetup(repoRoot, start!, choices!).then(() => (choices!.others.backlog === "repository" ? onAgreeToShare() : undefined));
    saved.then(() => onDone(savedIn, declinedIn(start!, choices!)), (error: Error) => {
      setIsSaving(false);
      fail(error);
    });
  };

  useInput((_, key) => {
    if (key.escape) back();
  }, { isActive: !isTyping });

  const problemLines = problem ? wrap(problem, width - markedIndent) : [];
  const room = height - 4 - (problem ? problemLines.length + 1 : 0);
  const ask = (decision: Decision, onAnswer: Parameters<typeof DecisionPrompt>[0]["onAnswer"]) => (
    <DecisionPrompt key={question?.id ?? "all"} decision={decision} width={width} height={room} onTyping={(typing) => setIsTyping(typing !== undefined)} onAnswer={onAnswer} />
  );
  const lines = start && choices ? linesOf(start, choices) : [];
  return (
    <Box flexDirection="column" height={height} overflow="hidden">
      <Header above={above} title={step === undefined ? "Guided setup" : `Guided setup, question ${step + 1} of ${all.length}`} />
      <Box flexDirection="column" marginTop={1} flexGrow={1} overflow="hidden">
        {problem && (
          <Box marginBottom={1} flexShrink={0}>
            <Marked color={look.bad}>
              <Text color={look.bad}>{problemLines.join("\n")}</Text>
            </Marked>
          </Box>
        )}
        {!start || !choices || !checks ? (
          !problem && (
            <Box gap={1}>
              <Spinner />
              <Text {...look.quiet}>Looking at your project</Text>
            </Box>
          )
        ) : !question ? (
          ask(overview(project, lines, checks), ({ id }) => (id === "save" ? save() : id === "skip" ? onDone() : id === "all" ? setStep(0) : setQuestion(lines.find((line) => line.id === id)!.question)))
        ) : question.kind === "choose" ? (
          ask(question.decision, (said) => answer(question.take(said)))
        ) : (
          <TickPrompt key={question.id} question={question} repoRoot={repoRoot} width={width} height={room} onTyping={setIsTyping} onDone={(ticked) => answer(question.take(ticked))} />
        )}
      </Box>
      <Keys
        keys={
          isTyping
            ? [
                { key: "enter", does: "add" },
                { key: "esc", does: "back" },
              ]
            : [
                { key: "↑↓", does: "choose" },
                ...(question?.kind === "tick" ? [{ key: "space", does: "on or off" }] : []),
                { key: "enter", does: "go on" },
                { key: "esc", does: question ? "back" : "skip", act: back },
              ]
        }
      />
    </Box>
  );
}

function overview(project: string, lines: SetupLine[], checks: Check[]): Decision {
  const failed = checks.filter(isInTheWay);
  return {
    title: `Set up agentx for ${project}?`,
    body: "This is what agentx found. Save it, or choose a line to change it.\n\nYou approve every plan and every merge.",
    sections: failed.length > 0 ? [{ title: "Needed before the first run", items: failed.map(({ name, detail }) => `**${name}**: ${detail}`), tone: "bad" as const }] : [],
    options: [
      { id: "save", label: "Save this" },
      { id: "all", label: "Go through every setting, one by one" },
      ...lines.map(({ id, text }) => ({ id, label: text })),
      { id: "skip", label: "Skip it. You find it again with tab on the home screen" },
    ],
  };
}

interface TickPromptProps {
  question: TickQuestion;
  repoRoot: string;
  width: number;
  height: number;
  onTyping(isTyping: boolean): void;
  onDone(ticked: string[]): void;
}

/** A question with any number of answers. Starts at "Continue", because the suggested ones are ticked already. */
function TickPrompt({ question, repoRoot, width: fullWidth, height, onTyping, onDone }: TickPromptProps) {
  const { adds } = question;
  const [items, setItems] = useState<TickItem[]>(question.items);
  const [ticked, setTicked] = useState(question.ticked);
  const [selected, setSelected] = useState(items.length + 1);
  const [adding, setAdding] = useState(false);
  const [problem, setProblem] = useState<string>();
  const addRow = items.length;
  const lastRow = items.length + 1;

  const type = (on: boolean) => {
    setAdding(on);
    onTyping(on);
  };
  const toggle = (id: string) => setTicked((now) => (now.includes(id) ? now.filter((other) => other !== id) : [...now, id]));
  const act = (row: number) => {
    setSelected(row);
    setProblem(undefined);
    if (row === lastRow) onDone(items.map(({ id }) => id).filter((id) => ticked.includes(id)));
    else if (row === addRow) type(true);
    else toggle(items[row]!.id);
  };
  const add = async (text: string) => {
    type(false);
    try {
      const item = adds.what === "area" ? await areaFor(repoRoot, text).then(({ pattern, files }) => ({ id: pattern, label: plainly(pattern), note: filesText(files) })) : { id: text, note: "" };
      const isKnown = items.some(({ id }) => id === item.id);
      if (!isKnown) setItems([...items, item]);
      setTicked((now) => [...new Set([...now, item.id])]);
      setSelected(isKnown ? lastRow : lastRow + 1);
    } catch (error) {
      setProblem((error as Error).message);
    }
  };

  useInput(
    (input, key) => {
      if (key.upArrow) setSelected((row) => Math.max(0, row - 1));
      if (key.downArrow) setSelected((row) => Math.min(lastRow, row + 1));
      if (key.return) act(selected);
      if (input === " " && selected < addRow) act(selected);
    },
    { isActive: !adding },
  );

  const width = fullWidth - markedIndent;
  const body = wrap(question.body, width);
  const column = Math.min(Math.floor(width * 0.6), Math.max(0, ...items.map(({ id, label = id }) => label.length)));
  const rows = [
    ...items.map(({ id, label = id, note }) => ({ mark: ticked.includes(id) ? "✓" : "○", isOn: ticked.includes(id), text: cell(label, column), note })),
    { mark: "+", isOn: false, text: adds.label, note: "" },
    { mark: "", isOn: false, text: "Continue", note: "" },
  ];
  const room = Math.max(3, height - body.length - 3 - (adding ? 3 : 0) - (problem ? 1 : 0));
  const { top, page } = windowFor(selected, rows.length, room);
  return (
    <Marked color={look.you}>
      <Text bold color={look.you}>
        {question.title}
      </Text>
      <Text>{body.join("\n")}</Text>
      <Box flexDirection="column" marginTop={1}>
        {rows.slice(top, top + page).map(({ mark, isOn, text, note }, offset) => {
          const row = top + offset;
          const isSelected = row === selected && !adding;
          return (
            <Clickable key={row} onClick={() => act(row)} width={width} backgroundColor={isSelected ? look.row : undefined}>
              <Text wrap="truncate-end">
                <Text color={look.focus}>{isSelected ? "› " : "  "}</Text>
                {mark && <Text {...(isOn ? { color: look.good } : look.quiet)}>{mark} </Text>}
                <Text bold={isSelected} color={isSelected ? look.focus : undefined}>
                  {text}
                </Text>
                <Text {...look.quiet}>  {note}</Text>
              </Text>
            </Clickable>
          );
        })}
        <Outside above={top} below={rows.length - top - page} />
      </Box>
      {adding && (
        <Box borderStyle="round" borderColor={look.focus} paddingX={1}>
          <TextInput placeholder={adds.placeholder} onSubmit={(text) => void add(text)} onCancel={() => type(false)} />
        </Box>
      )}
      {problem && <Text color={look.bad}>{problem}</Text>}
    </Marked>
  );
}
