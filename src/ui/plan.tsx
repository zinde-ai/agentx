import { Box, Text, useInput } from "ink";
import { useState } from "react";
import { categoryOf } from "../category.js";
import type { Plan } from "../pipeline.js";
import { sizeLabels } from "../size.js";
import { planFields, type Field } from "../plan-edit.js";
import { taskText } from "../tasks.js";
import type { Spec } from "../types.js";
import { markdownLines } from "./markdown.js";
import { Clickable } from "./mouse.js";
import { cardWidth, exactLines, richLines, spread } from "./page.js";
import { Keys, LineText, TextInput, type Line, type Part } from "./parts.js";
import { look } from "./theme.js";

interface PlanSections {
  spec: Spec;
  commands?: Plan["commands"];
  notes?: string[];
  /** Names of the smaller sections that are unfolded. */
  unfolded: string[];
  onToggle(section: string): void;
}

/** The sections that start folded, because most plans can be judged without them. */
export function foldedSections({ spec, commands }: Pick<PlanSections, "spec" | "commands">): { name: string; items: string[] }[] {
  return [
    { name: "The tasks in detail", items: (spec.tasks ?? []).map((task) => `**${task.id}** ${taskText(task)}${task.files.length > 0 ? ` (${task.files.join(", ")})` : ""}`) },
    { name: "Not included", items: spec.outOfScope },
    { name: "Chosen for you", items: [...spec.assumptions, ...(spec.size ? [`${sizeLabels[spec.size]} run: ${spec.sizeReason}`] : []), `Kept in the folder ${categoryOf({ spec })}`] },
    { name: "Commands", items: commands ? [`Setup: ${commands.setup ?? "none"}`, `Tests: ${commands.test ?? "none"}`, ...(commands.others ?? [])] : [] },
  ].filter(({ items }) => items.length > 0);
}

/** A plan laid out for reading. On a wide screen, when it is done stands beside what it is about. */
export function planLines({ spec, commands, notes = [], unfolded, onToggle }: PlanSections, screen: number): Line[] {
  const gap: Line = { text: "" };
  const width = cardWidth(screen);
  const about = [
    ...richLines(spec.title, width, { style: { bold: true, color: look.focus } }),
    gap,
    ...markdownLines(spec.summary, width),
    gap,
  ];
  const criteria = [{ text: "Done when", bold: true }, ...spec.criteria.flatMap(({ text }) => richLines(text, width, { mark: { text: "☐ ", color: look.focus } })), gap];
  const tasks = taskLines(spec, width);
  const rest = [
    ...notes.flatMap((note) => richLines(note, width, { mark: { text: "! ", color: look.you, bold: true } })),
    ...(notes.length > 0 ? [gap] : []),
    ...foldedSections({ spec, commands }).flatMap(({ name, items }) => {
      const isOpen = unfolded.includes(name);
      // A command is shown exactly as it runs.
      const toLines = name === "Commands" ? exactLines : richLines;
      const heading = `${isOpen ? "▾" : "▸"} ${name}`;
      return [
        ...(isOpen ? [gap] : []),
        {
          text: heading,
          parts: [{ text: heading, bold: isOpen }, { text: isOpen ? "" : ` (${items.length})`, ...look.quiet }],
          onClick: () => onToggle(name),
          isButton: true,
        },
        ...(isOpen ? items.flatMap((item) => toLines(item, width, { mark: { text: "  • ", ...look.quiet } })) : []),
      ];
    }),
  ];
  return spread([about, criteria, tasks, rest].filter((block) => block.length > 0), screen);
}

/** The tasks in one line each. What they say in full is folded. */
function taskLines({ tasks = [] }: Spec, width: number): Line[] {
  if (tasks.length < 2) return [];
  return [
    { text: `Built in ${tasks.length} tasks`, bold: true },
    ...tasks.flatMap(({ id, title, after }) =>
      richLines(`${title}${after.length > 0 ? ` (after ${after.join(", ")})` : ""}`, width, { mark: { text: `${id} `, color: look.focus } }),
    ),
    { text: "" },
  ];
}

interface EditorProps<T> {
  original: T;
  fieldsOf(value: T): Field<T>[];
  width: number;
  height: number;
  /** Called with the edited version, or nothing when it did not change. */
  onDone(value: T | undefined): void;
}

/** Changes a plan line by line, so that it always stays a valid plan. */
export const PlanEditor = ({ spec, ...rest }: { spec: Spec } & Omit<EditorProps<Spec>, "original" | "fieldsOf">) => <LineEditor original={spec} fieldsOf={planFields} {...rest} />;

/** Edits something that has several parts, one part at a time. */
export function LineEditor<T>({ original, fieldsOf, width, height, onDone }: EditorProps<T>) {
  const [versions, setVersions] = useState([original]);
  const [selected, setSelected] = useState(0);
  const [typing, setTyping] = useState(false);
  const now = versions.at(-1)!;
  const fields = fieldsOf(now);
  const at = Math.min(selected, fields.length - 1);
  const field = fields[at]!;

  const change = (text: string | undefined) => setVersions([...versions, field.change(text)]);
  const undo = () => versions.length > 1 && setVersions(versions.slice(0, -1));
  const remove = () => field.canRemove && change(undefined);
  const done = () => onDone(versions.length > 1 ? now : undefined);

  useInput(
    (input, key) => {
      if (key.upArrow) setSelected(Math.max(0, at - 1));
      if (key.downArrow) setSelected(Math.min(fields.length - 1, at + 1));
      if (key.return) setTyping(true);
      if (input === "x" || key.delete || key.backspace) remove();
      if (input === "u") undo();
      if (key.escape || (input === "s" && !key.ctrl)) done();
    },
    { isActive: !typing },
  );

  const rows = fields.map(({ section, text, isNew }, index) => {
    const isFirst = fields[index - 1]?.section !== section;
    const isSelected = index === at;
    const mark: Part = { text: isSelected ? "› " : "  ", color: look.focus };
    const lines = isNew || !text ? [{ text: "", parts: [mark, { text: "+ add", ...look.quiet }] }] : richLines(text || " ", width, { mark });
    // While typing, the input takes about as many lines as the text it changes.
    return { section, isFirst, isSelected, lines, height: lines.length + (isFirst ? 2 : 0) };
  });
  // Starts far enough down that the selected field fits on the screen.
  const room = Math.max(4, height - 2);
  const upTo = (from: number) => rows.slice(from, at + 1).reduce((sum, row) => sum + row.height, 0);
  let top = 0;
  while (top < at && upTo(top) > room) top += 1;

  return (
    <Box flexDirection="column" height={height}>
      <Box flexDirection="column" height={room} overflow="hidden">
        {rows.slice(top).map(({ section, isFirst, isSelected, lines }, offset) => {
          const index = top + offset;
          return (
            <Box key={index} flexDirection="column" flexShrink={0}>
              {isFirst && (
                <Box marginTop={offset === 0 ? 0 : 1}>
                  <Text bold>{section}</Text>
                </Box>
              )}
              {isSelected && typing ? (
                <Box>
                  <Text color={look.focus}>{"› "}</Text>
                  <Box width={width - 2}>
                    <TextInput
                      initial={field.text}
                      placeholder="Type a new line"
                      onSubmit={(text) => {
                        if (text !== field.text) change(text);
                        setTyping(false);
                      }}
                      onCancel={() => setTyping(false)}
                    />
                  </Box>
                </Box>
              ) : (
                <Clickable
                  flexDirection="column"
                  width={width}
                  backgroundColor={isSelected ? look.row : undefined}
                  onClick={() => {
                    setSelected(index);
                    setTyping(true);
                  }}
                >
                  {lines.map((line, key) => (
                    <LineText key={key} line={line} />
                  ))}
                </Clickable>
              )}
            </Box>
          );
        })}
      </Box>
      <Box flexGrow={1} />
      <Keys
        keys={
          typing
            ? [
                { key: "enter", does: "keep" },
                { key: "esc", does: "leave as it was" },
              ]
            : [
                { key: "enter", does: "edit line", act: () => setTyping(true) },
                ...(field.canRemove ? [{ key: "x", does: "remove line", act: remove }] : []),
                ...(versions.length > 1 ? [{ key: "u", does: "undo", act: undo }] : []),
                { key: "esc", does: versions.length > 1 ? "save and go back" : "back", act: done },
              ]
        }
      />
    </Box>
  );
}
