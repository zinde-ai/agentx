import { Box, Text, useInput } from "ink";
import { useEffect, useMemo, useState } from "react";
import stringWidth from "string-width";
import type { Pass, Place } from "../coordinator.js";
import { drawings, widthOf } from "../diagram.js";
import { wantedIn, type Question, type Questions, type QuestionView } from "../question.js";
import { DecisionPrompt } from "./decision.js";
import { consumption } from "./format.js";
import { markdownLines } from "./markdown.js";
import { card, clean, insideCard, readingWidth, richLines, sideBySide, wide } from "./page.js";
import { Elapsed, Header, Keys, Scroll, Spinner, TextInput, type KeyHint, type Line, type Crumb, type Notice } from "./parts.js";
import { askToSave } from "./rules.js";
import { look } from "./theme.js";

interface AnswerScreenProps {
  item: QuestionView;
  /** The way back, for the header. */
  above: Crumb[];
  width: number;
  height: number;
  /** Asks a follow-up. */
  onAsk(text: string): void;
  onRetry(): void;
  /** Saves the answers as a document. Not there when the question is about all projects. */
  onSave?(): void;
  onStop(): void;
  /** Opens the diagram of a turn in the browser. */
  onOpenDiagram(turn: number): void;
  /** Starts a run, when the question turned out to be a wish. */
  onBuild(idea: string): void;
  /** Says what choosing a place does. */
  describe(place: Place): string;
  /** Sends work to the place that the user chose. */
  onPass(place: Place, pass: Pass): void;
  /** Saves the rule that the user has agreed to. */
  onSaveRule(): void;
  /** Leaves the rules as they are. */
  onLeaveRule(): void;
  /** Lets the user pick a project from the list. Not there inside a project. */
  onElsewhere?(text: string): void;
  /** Asks to delete the question. */
  onDelete(): void;
  onBack(): void;
}

/** Opens the diagram of a turn in the browser. Resolves to what the user has to be told, if anything. */
export async function openDiagram(questions: Questions, id: string, turn: number, openInBrowser: (path: string) => Promise<boolean>): Promise<Notice | undefined> {
  const path = await questions.page(id, turn);
  return (await openInBrowser(path)) ? undefined : { tone: "you", text: `Open this file in your browser:\n${path}` };
}

/** A question, its answer, and what was asked after that. */
export function AnswerScreen({ item, above, width, height, onAsk, onRetry, onSave, onStop, onOpenDiagram, onBuild, describe, onPass, onSaveRule, onLeaveRule, onElsewhere, onDelete, onBack }: AnswerScreenProps) {
  const { question, work } = item;
  const { turns } = question;
  const [isTyping, setTyping] = useState(false);
  /** Set while the keys belong to a text that the user types about the places. */
  const [isChoosing, setChoosing] = useState(false);
  const drawn = useDrawings(question);

  const latest = turns.findLast(({ reply }) => reply)?.reply;
  const pictured = turns.findLastIndex((turn, index) => turn.reply?.diagram && drawn[index]?.length);
  const { pass, rules } = turns.at(-1)!.reply ?? {};
  /** Work that still needs a place. The user then chooses one, or says it differently. */
  const open = !work && pass && !pass.sent ? pass : undefined;
  /** A rule that still waits for the user's yes. */
  const proposed = !work && rules && !rules.sent ? rules : undefined;
  const canAsk = !work && !open && !proposed;
  /** What was said is not lost when no agent could make sense of it. */
  const failed = canAsk && question.error ? turns.at(-1)!.text : undefined;

  useInput(
    (input, key) => {
      if (key.escape) return onBack();
      if (input === "s" && !key.ctrl && work) return onStop();
      if (input === "x") return onDelete();
      if (input === "v" && pictured !== -1) return onOpenDiagram(pictured);
      if (!canAsk) return;
      if (key.return) setTyping(true);
      if (input === "r" && question.error) onRetry();
      if (input === "d" && latest && !wantedIn(latest)) onSave?.();
      if (input === "b" && (failed ?? latest?.idea)) onBuild((failed ?? latest?.idea)!);
    },
    { isActive: !isTyping && !isChoosing },
  );

  const isAsking = open !== undefined || proposed !== undefined;
  const choices = open ? open.to.length + (onElsewhere ? 2 : 1) : 0;
  // The question, what is passed on, and the reason for the first place. Typing needs three more.
  const choiceRows = proposed ? height - 9 : Math.min(height - 8, choices + 6 + (isChoosing ? 3 : 0));
  const blocks = useMemo(() => turns.map((turn, index) => turnLines(turn, drawn[index], width)), [turns, drawn, width]);
  const lines = blocks.flat();
  const start = lines.length - (blocks.at(-1)?.length ?? 0);

  const keys: KeyHint[] = isTyping || isChoosing
    ? [
        { key: "enter", does: "send" },
        { key: "esc", does: "back" },
      ]
    : [
        ...(work ? [{ key: "s", does: "stop", act: onStop }] : []),
        ...(canAsk && question.error ? [{ key: "r", does: "try again", act: onRetry }] : []),
        ...(canAsk ? [{ key: "enter", does: "ask more", act: () => setTyping(true) }] : []),
        ...(isAsking ? [{ key: "enter", does: "choose" }] : []),
        ...(failed ? [{ key: "b", does: "start a run with it", act: () => onBuild(failed) }] : canAsk && latest?.idea ? [{ key: "b", does: "build this", act: () => onBuild(latest.idea!) }] : []),
        ...(canAsk && latest && !wantedIn(latest) && onSave ? [{ key: "d", does: "save to docs", act: onSave }] : []),
        ...(pictured !== -1 ? [{ key: "v", does: "diagram in browser", act: () => onOpenDiagram(pictured) }] : []),
        { key: "x", does: "delete", act: onDelete },
        { key: "esc", does: "back", act: onBack },
      ];
  return (
    <Box flexDirection="column" height={height} overflow="hidden">
      <Header above={above} title={clean(turns[0]!.text)} note={consumption(question.usage)} />
      <Box marginTop={1} flexDirection="column" flexShrink={0}>
        {/* A new answer is read from its beginning. */}
        <Scroll key={`${turns.length} ${drawn.length} ${!work}`} lines={lines} start={start} height={roomFor(lines, height - 4 - (isAsking ? choiceRows : isTyping || work || question.error ? 3 : 0))} isActive={!isTyping && !isAsking} />
      </Box>
      {open && (
        <DecisionPrompt
          key={turns.length}
          decision={{
            title: open.to.length === 1 ? "Pass this on?" : "Where should this go?",
            body: `"${clean(open.text)}"`,
            options: [
              ...open.to.map((place, index) => ({ id: String(index), label: describe(place), ...(index === 0 && (place.why.trim() || open.to.length > 1) ? { recommended: { why: clean(place.why) } } : {}) })),
              ...(onElsewhere ? [{ id: "elsewhere", label: "Start a new run in another project" }] : []),
              { id: "say", label: "Something else: say what you mean", asksForText: true },
            ],
          }}
          width={width}
          height={choiceRows}
          onTyping={(typing) => setChoosing(typing !== undefined)}
          onAnswer={({ id, text }) => {
            if (id === "say") onAsk(text);
            else if (id === "elsewhere") onElsewhere?.(open.text);
            else onPass(open.to[Number(id)]!, open);
          }}
        />
      )}
      {proposed && (
        <DecisionPrompt
          key={`rule ${turns.length}`}
          decision={askToSave(proposed, onElsewhere === undefined)}
          width={width}
          height={choiceRows}
          onTyping={(typing) => setChoosing(typing !== undefined)}
          onAnswer={({ id, text }) => (id === "say" ? onAsk(text) : id === "save" ? onSaveRule() : onLeaveRule())}
        />
      )}
      {work && (
        <Box gap={1}>
          <Spinner />
          <Text color={look.busy}>Looking into it</Text>
          <Elapsed since={work.since} />
          <Text {...look.quiet} wrap="truncate-end">
            {clean(work.doing)}
          </Text>
        </Box>
      )}
      {question.error && !work && !isTyping && (
        // The useful part of an error is often at its end, so it wraps over the three rows that are kept for it.
        <Box height={3} overflow="hidden" flexShrink={0}>
          <Text color={look.bad}>Not answered. {clean(question.error)}</Text>
        </Box>
      )}
      {isTyping && (
        <Box borderStyle="round" borderColor={look.focus} paddingX={1} flexShrink={0}>
          <TextInput
            placeholder="Ask more about this"
            onSubmit={(text) => {
              setTyping(false);
              onAsk(text);
            }}
            onCancel={() => setTyping(false)}
          />
        </Box>
      )}
      <Box flexGrow={1} />
      <Keys keys={keys} />
    </Box>
  );
}

const roomFor = (lines: Line[], most: number) => Math.min(lines.length, Math.max(3, most));

/** The diagrams of all turns, drawn. Not there until they are ready. */
function useDrawings({ turns }: Question): string[][][] {
  const [drawn, setDrawn] = useState<string[][][]>([]);
  useEffect(() => {
    let isCurrent = true;
    void Promise.all(turns.map(({ reply }) => (reply?.diagram ? drawings(reply.diagram) : []))).then((all) => {
      if (isCurrent) setDrawn(all);
    });
    return () => void (isCurrent = false);
  }, [turns]);
  return drawn;
}

function turnLines({ text, reply }: Question["turns"][number], drawn: string[][] = [], width: number): Line[] {
  const asked = richLines(text, Math.min(width, readingWidth), { mark: { text: "› ", color: look.focus }, style: { bold: true } });
  if (!reply) return [...asked, { text: "" }];
  const wanted = wantedIn(reply);
  const diagram = diagramLines(drawn, width);
  const beside = width - Math.max(0, ...diagram.map(({ text }) => stringWidth(text))) - 2;
  const isBeside = width >= wide && diagram.length > 0 && beside >= leastBeside;
  const column = Math.min(isBeside ? beside : width, readingWidth);
  const from = reply.sources.length > 0 ? richLines(`From ${reply.sources.join(", ")}`, insideCard(column), { style: { ...look.quiet } }) : [];
  const answer =
    reply.answer.trim() || !wanted
      ? card({ title: wanted ? "agentx" : "Answer", color: look.brand, width: column }, [
          ...markdownLines(reply.answer.trim(), insideCard(column)),
          ...(from.length > 0 ? [{ text: "" }, ...from] : []),
        ])
      : [];
  return [
    ...asked,
    ...(isBeside ? sideBySide([answer, diagram], column) : answer),
    ...(wanted?.sent ? richLines(wanted.sent, column, { mark: { text: "✓ ", color: look.good } }) : []),
    ...(isBeside ? [] : diagram),
    { text: "" },
  ];
}
/** An answer beside its diagram is at least this wide. */
const leastBeside = 60;

/** The first drawing that fits. A cut one would be misleading. */
function diagramLines(drawn: string[][], width: number): Line[] {
  if (drawn.length === 0) return [];
  const drawing = drawn.find((lines) => widthOf(lines) <= insideCard(width));
  if (drawing) return card({ title: "Diagram", width: Math.max(24, widthOf(drawing) + 4) }, drawing.map((text) => ({ text })));
  const column = Math.min(width, readingWidth);
  return card({ title: "Diagram", width: column }, richLines("It is too wide for this window. Press `v` to see it in the browser.", insideCard(column)));
}
