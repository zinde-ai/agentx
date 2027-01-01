import { Box, Text, useInput } from "ink";
import { useEffect, useMemo, useState } from "react";
import { sizeText } from "../decisions.js";
import type { Answer, Decision, DecisionOption, Plan } from "../pipeline.js";
import { roughly, sizeLabels } from "../size.js";
import { runSizes, type RunSize } from "../types.js";
import { wrap } from "./format.js";
import { markdownLines, sectionCards } from "./markdown.js";
import { Clickable } from "./mouse.js";
import { LineText, Marked, markedIndent, Scroll, TextInput, type Line } from "./parts.js";
import { cardWidth, clean, exactLines, readingWidth, richLines, spread } from "./page.js";
import { PlanEditor, planLines } from "./plan.js";
import { buttonFill, look } from "./theme.js";

interface DecisionPromptProps {
  decision: Decision;
  width: number;
  height: number;
  /** Says when the keys belong to a text, or to the editor of the plan. */
  onTyping(typing: "text" | "plan" | undefined): void;
  /** The size that the run gets when the user approves the plan. Kept outside, so that reading the details does not reset it. */
  size?: RunSize;
  onSize?(size: RunSize): void;
  onAnswer(answer: Answer): void;
}

export function DecisionPrompt({ decision, width: fullWidth, height, onTyping, size, onSize, onAnswer }: DecisionPromptProps) {
  const [selected, setSelected] = useState(() => Math.max(0, decision.options.findIndex(({ id }) => id === decision.now)));
  const [typing, setTyping] = useState<"text" | "plan">();
  /** The option that goes through with the next press, because nothing brings a cancelled run back. */
  const [confirming, setConfirming] = useState<number>();
  const { options, plan } = decision;
  const width = fullWidth - markedIndent;
  const { title, body } = useMemo(() => {
    const text = Math.min(width, readingWidth);
    // Of a long question only the first sentence stands out, because much text in bold and in colour is hard to read.
    const [, asked, more] = (decision.title.length > text && /^(.+?[.?!])\s+(\p{Lu}.*)$/su.exec(decision.title)) || [undefined, decision.title, ""];
    return {
      title: [...richLines(asked!, text, { style: { bold: true, color: look.you } }), ...(more ? markdownLines(more, text) : [])],
      body: [...(decision.body ? markdownLines(decision.body, text).filter((line) => line.text) : []), ...spread(sectionCards(decision.sections ?? [], cardWidth(width)), width)],
    };
  }, [decision, width]);
  const warning = decision.asUser ? commandLines(decision.asUser, width) : plan?.commands.setup ? setupWarning(plan.commands.setup, width) : [];
  const proposed = plan?.spec.size;
  const chosen = size ?? proposed;
  const does = plan && chosen ? wrap(plan.sizes[chosen].does, width - sizeIndent) : [];
  // On a small screen the plan needs the empty line more.
  const sizeGap = height >= 26 ? 1 : 0;
  const sizeRows = does.length > 0 ? 1 + does.length + sizeGap : 0;
  const optionRoom = height - title.length - (decision.verdict ? 1 : 0) - warning.length - sizeRows - (plan ? 1 : 2) - (typing ? 3 : 0) - (confirming === undefined ? 0 : 1);
  const rows = optionRows(options, { selected, width, height: optionRoom - (body.length > 0 ? Math.min(body.length, 3) : 0) });
  const rowWidth = Math.min(width, Math.max(optionWidth, ...rows.flat().map(({ text }) => text.length)));
  const room = Math.max(3, optionRoom - rows.flat().length);

  useEffect(() => {
    onTyping(typing);
    return () => onTyping(undefined);
  }, [typing, onTyping]);

  const choose = (index: number) => {
    const option = options[index];
    if (!option) return;
    setSelected(index);
    setTyping(option.asksForText ? "text" : option.editsPlan ? "plan" : undefined);
    if (option.asksForText || option.editsPlan) return;
    if (option.id === "cancel" && confirming !== index) return setConfirming(index);
    // Says in the activity what the user approved, when that is not what was proposed.
    onAnswer({ id: option.id, text: sizeText(decision, option, chosen), size: chosen });
  };
  const resize = (by: number) => {
    if (!chosen) return;
    onSize?.(runSizes[Math.min(runSizes.length - 1, Math.max(0, runSizes.indexOf(chosen) + by))]!);
  };

  useInput(
    (input, key) => {
      const isSame = key.return || Number(input) - 1 === confirming;
      if (!isSame) setConfirming(undefined);
      // Stops at both ends, so that one press too many does not go from the first option to the last.
      if (key.upArrow) setSelected((index) => Math.max(0, index - 1));
      if (key.downArrow) setSelected((index) => Math.min(options.length - 1, index + 1));
      if (key.leftArrow) resize(-1);
      if (key.rightArrow) resize(1);
      if (key.return) choose(selected);
      if (/^[1-9]$/.test(input)) choose(Number(input) - 1);
    },
    { isActive: !typing },
  );

  if (typing === "plan" && plan) {
    return (
      <PlanEditor
        spec={plan.spec}
        width={Math.min(fullWidth, readingWidth)}
        height={height}
        onDone={(spec) => {
          setTyping(undefined);
          if (spec) onAnswer({ id: options[selected]!.id, text: "", spec, size: chosen });
        }}
      />
    );
  }
  return (
    <Box flexDirection="column">
      {plan && <PlanReader plan={plan} width={fullWidth} height={room} />}
      <Marked color={look.you}>
        {title.map((line, index) => (
          <LineText key={index} line={line} />
        ))}
        {decision.verdict && (
          <Text color={look.good} wrap="truncate-end">
            {decision.verdict}
          </Text>
        )}
        {/* Kept out of the page, where it could be scrolled out of sight. */}
        {warning.map((line, index) => (
          <LineText key={index} line={line} />
        ))}
        {body.length > 0 && (
          <Box marginTop={1}>
            <Scroll lines={body} height={Math.min(room, body.length)} pageKeysOnly />
          </Box>
        )}
        {plan && chosen && onSize && <SizeChooser sizes={plan.sizes} chosen={chosen} does={does} gap={sizeGap} onSize={onSize} />}
        <Box flexDirection="column" marginTop={plan ? 0 : 1}>
          {options.map(({ id }, index) => (
            <Clickable key={id} onClick={() => choose(index)} flexDirection="column" width={rowWidth} backgroundColor={index === selected ? look.row : undefined}>
              {rows[index]!.map((line, row) => (
                <LineText key={row} line={line} />
              ))}
            </Clickable>
          ))}
        </Box>
        {confirming !== undefined && <Text color={look.you}>◆ Press enter again to cancel the run. It cannot go on after that.</Text>}
        {typing && (
          <Box borderStyle="round" borderColor={look.focus} paddingX={1}>
            <TextInput
              placeholder="Type your answer"
              onSubmit={(text) => onAnswer({ id: options[selected]!.id, text, size: chosen })}
              onCancel={() => setTyping(undefined)}
            />
          </Box>
        )}
      </Marked>
    </Box>
  );
}

const sizeIndent = 6;
/** The selected row is at least this wide, also when the options are short. */
const optionWidth = 64;

/** Every option in full. On a screen that is too small for that, only the selected one, and the others on one line. */
function optionRows(options: DecisionOption[], { selected, width, height }: { selected: number; width: number; height: number }): Line[][] {
  const full = options.map(({ label, recommended }, index): Line[] => {
    const style = index === selected ? { color: look.focus, bold: true } : {};
    const start = `${index === selected ? "›" : " "} ${index + 1}. `;
    const indent = " ".repeat(start.length);
    const why = recommended?.why.trim();
    return [
      ...wrap(label, width - start.length).map((text, row) => ({ text: `${row === 0 ? start : indent}${text}`, ...style })),
      ...(recommended && !why ? [{ text: `${indent}Recommended`, color: look.brand }] : []),
      ...(why ? richLines(why, width, { mark: { text: `${indent}Recommended: `, color: look.brand } }) : []),
    ];
  });
  if (full.flat().length <= height) return full;
  return full.map((lines, index) => {
    if (index === selected || lines.length === 1) return lines;
    const mark = options[index]!.recommended ? " (recommended)" : "";
    const text = `  ${index + 1}. ${clean(options[index]!.label)}`;
    const space = width - mark.length;
    return [{ text: `${text.length > space ? `${text.slice(0, space - 1)}…` : text}${mark}` }];
  });
}

interface SizeChooserProps {
  sizes: Plan["sizes"];
  chosen: RunSize;
  /** What a run of the chosen size does, in lines that fit. */
  does: string[];
  /** Empty lines below. */
  gap: number;
  onSize(size: RunSize): void;
}

/** The sizes side by side, with what the chosen one does and is expected to use. */
function SizeChooser({ sizes, chosen, does, gap, onSize }: SizeChooserProps) {
  const { tokens, runs } = sizes[chosen].estimate;
  const basis = runs === 0 ? "a first guess" : `going by ${runs === 1 ? "1 earlier run" : `${runs} earlier runs`}`;
  return (
    <Box flexDirection="column" marginBottom={gap}>
      <Box height={1} overflow="hidden">
        <Box flexShrink={0} width={sizeIndent - 1}>
          <Text bold>Size</Text>
        </Box>
        <Box gap={1} flexShrink={0}>
          {runSizes.map((size) => (
            <Clickable key={size} onClick={() => onSize(size)} lights={size !== chosen} flexShrink={0}>
              <Text {...(size === chosen ? { inverse: true, bold: true, color: look.focus } : buttonFill())}>{` ${sizeLabels[size]} `}</Text>
            </Clickable>
          ))}
        </Box>
        <Text wrap="truncate-end">
          {"  "}
          {roughly(tokens)} in all<Text {...look.quiet}>, {basis}</Text>
        </Text>
      </Box>
      <Box paddingLeft={sizeIndent}>
        <Text {...look.quiet}>{does.join("\n")}</Text>
      </Box>
    </Box>
  );
}

/** A command that an agent proposed. All of it, because the user decides about exactly this. */
const commandLines = (command: string, width: number): Line[] => exactLines(command, width, { mark: { text: "  " }, style: { color: look.focus } });

function setupWarning(command: string, width: number): Line[] {
  const lines = exactLines(command, width, { mark: { text: "  " } });
  const short = `! Approving also runs this with your normal access: ${lines[0]!.text.trim()}`;
  if (lines.length === 1 && short.length <= width) return [{ text: short, color: look.you }];
  const most = 3;
  return [
    { text: "! Approving also runs this with your normal access:", color: look.you },
    ...lines.slice(0, most),
    ...(lines.length > most ? [{ text: "  This command is longer. Press d to read all of it.", color: look.you }] : []),
  ];
}

/** The plan as a page. The smaller sections unfold with a click, and the details have all of them. */
function PlanReader({ plan, width, height }: { plan: Plan; width: number; height: number }) {
  const [unfolded, setUnfolded] = useState<string[]>([]);
  const onToggle = (name: string) => setUnfolded((open) => (open.includes(name) ? open.filter((other) => other !== name) : [...open, name]));
  // The frame takes two rows, and four columns with the space inside it.
  const lines = useMemo(() => planLines({ ...plan, unfolded, onToggle }, width - 4), [plan, unfolded, width]);
  return (
    <Box flexDirection="column" width={width} borderStyle="round" borderColor={look.frame} paddingX={1} marginBottom={1}>
      <Scroll lines={lines} height={Math.max(2, Math.min(height - 2, lines.length))} pageKeysOnly />
    </Box>
  );
}
