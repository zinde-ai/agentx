import { useMemo } from "react";
import type { Decision, Plan } from "../pipeline.js";
import { engineName } from "../limits.js";
import { toolNames } from "../models/names.js";
import { cliNames } from "../models/provider.js";
import { resultSections } from "../result.js";
import { describeSize } from "../shortener.js";
import { duration, reasonLabels, reasonsOf, timesOf, totalOf } from "../outcomes.js";
import { notNeeded } from "../risk.js";
import { compact, hasTester, roughly } from "../size.js";
import { gatesOf } from "../steps.js";
import { builtText } from "../tasks.js";
import { addUsage, countTokens, noUsage, isFinished, type GateStatus, type OutsideCommand, type ReviewReport, type Run, type Usage } from "../types.js";
import type { RunView } from "../workspace.js";
import { ActivityPage } from "./activity.js";
import { Changes } from "./changes.js";
import { agentsOf, cell, columnFor, gateMark, priceOf, timeOf, tokensOf, usageOf, whoLabel } from "./format.js";
import { markdownLines, sectionCards } from "./markdown.js";
import { bullet, card, cardWidth, exactLines, insideCard, outputLines, richLines, spread, toLine } from "./page.js";
import { colorOf, Scroll, type Line, type Part } from "./parts.js";
import { foldedSections } from "./plan.js";
import { look } from "./theme.js";

export type Tab = "More" | "Activity" | "Plan" | "Checks" | "Changes" | "Context" | "Time" | "Cost";

export const tabsFor = (decision?: Decision): Tab[] =>
  decision?.plan
    ? ["Plan", "Activity", "Checks", "Changes", "Context", "Time", "Cost"]
    : [...(decision?.details ? (["More"] as const) : []), "Activity", "Plan", "Checks", "Changes", "Context", "Time", "Cost"];

interface DetailPageProps {
  tab: Tab;
  item: RunView;
  width: number;
  height: number;
  loadDiff(): Promise<string>;
}

/** One page of the details. Everything on it is in cards, so that it is clear what belongs together. */
export function DetailPage({ tab, item, width, height, loadDiff }: DetailPageProps) {
  // Laying out a long run takes longer than drawing the screen, and the app draws again whenever any run changes.
  const lines = useMemo(() => (tab === "Changes" || tab === "Activity" ? [] : linesOf(tab, item, width)), [tab, item, width]);
  if (tab === "Changes") return <Changes loadDiff={loadDiff} version={item.run.updatedAt} width={width} height={height} />;
  if (tab === "Activity") return <ActivityPage item={item} width={width} height={height} />;
  return <Scroll key={tab} lines={lines} height={height} />;
}

function linesOf(tab: Exclude<Tab, "Changes" | "Activity">, item: RunView, width: number): Line[] {
  const { run, decision } = item;
  const column = cardWidth(width);
  switch (tab) {
    case "More":
      // What a program printed can have long lines, so it gets all of the width.
      return sectionCards(decision?.details ?? [], width).flat();
    case "Plan":
      return spread(planCards(run, column, decision?.plan), width);
    case "Checks":
      return spread([...checkCards(run, column), ...outsideCard(run, column)], width);
    case "Context":
      return spread(contextCards(run, column), width);
    case "Time":
      return spread(timeCards(run, column), width);
    case "Cost":
      return spread(costCards(run, column), width);
  }
}

const gap: Line = { text: "" };

/** The whole plan, and what was said around it. */
function planCards(run: Run, width: number, plan?: Plan): Line[][] {
  const { spec, builds, interview, requests } = run;
  const inside = insideCard(width);
  const list = (title: string, items: string[]) =>
    items.length > 0 ? [card({ title, width }, items.flatMap((item) => richLines(item, inside, { mark: bullet() })))] : [];
  const built = builtText(run);
  return [
    // Once there is something, it matters more than what was planned.
    ...(built ? [card({ title: "What was built", color: look.good, width }, markdownLines(built, inside))] : []),
    ...(spec
      ? [card({ title: spec.title, color: look.focus, width }, markdownLines(spec.summary, inside)), criteriaCard(run, width)]
      : [card({ title: "Plan", width }, [{ text: "The plan is not written yet.", ...look.quiet }])]),
    ...(plan && plan.notes.length > 0 ? [card({ title: "Good to know", color: look.you, width }, spaced(plan.notes.map((note) => richLines(note, inside))))] : []),
    ...(spec ? foldedSections({ spec, commands: plan?.commands }) : []).flatMap(({ name, items }) =>
      name === "Commands"
        ? [card({ title: name, width }, items.flatMap((item) => exactLines(item, inside)))]
        : list(name, items),
    ),
    ...list("Chosen while building", [...new Set(builds.flatMap(({ assumptions }) => assumptions))]),
    card({ title: run.handover ? `Your idea, from ${run.handover.by}` : "Your idea", width }, richLines(run.idea, inside)),
    ...(run.handover?.spec ? [card({ title: `What ${run.handover.by} added`, width }, markdownLines(run.handover.spec, inside))] : []),
    ...(interview.length > 0
      ? [
          card(
            { title: "Your answers", width },
            spaced(
              interview.map(({ question, answer }) => [
                ...richLines(question, inside, { style: look.quiet }),
                ...richLines(answer, inside, { mark: { text: "› ", color: look.you } }),
              ]),
            ),
          ),
        ]
      : []),
    ...list("What you asked for later", requests),
  ];
}

const gateTitles: Record<string, string> = { "first-tests": "New tests that show the change", tests: "Tests", acceptance: "Does what the plan says", review: "Code review", "second-review": "Second code review", "coverage-target": "How much of the change the tests run", result: "What the change does now" };
const statusNotes: Record<GateStatus, string> = { passed: "passed", failed: "not passed", running: "checking now", waiting: "not checked yet" };

function checkCards(run: Run, width: number): Line[][] {
  const inside = insideCard(width);
  return gatesOf(run).map(({ id, label, status, evidence, notes }) => {
    const review = run.reviews?.[id] ?? (id === "review" ? run.review : undefined);
    const about: Line[] = evidence ? richLines(evidence, inside) : [];
    const more =
      id === "result" ? resultLines(run, inside) : id === "acceptance" ? criteriaLines(run, inside) : review ? [...reviewLines(review, inside), ...(hasTester(run) ? [] : [gap, ...criteriaLines(run, inside)])] : notes ? markdownLines(notes, inside) : [];
    const lines = [...about, ...(about.length > 0 && more.length > 0 ? [gap] : []), ...more];
    return card(
      { title: `${gateMark[status]} ${gateTitles[id] ?? label}`, note: evidence.startsWith(notNeeded) ? "not needed" : statusNotes[status], color: colorOf(status), width },
      lines.length > 0 ? lines : [{ text: status === "running" ? "This is being checked." : "This is checked later in the run.", ...look.quiet }],
    );
  });
}

/** Everything that agentx saw when it ran the finished change. */
const resultLines = ({ result }: Run, width: number): Line[] =>
  spaced(
    resultSections(result ?? { items: [] }).map(({ title, text = "", output = "", tone }) => [
      { text: title, bold: true, ...(tone && { color: look[tone] }) },
      ...markdownLines(text, width),
      ...(output ? outputLines(output, width) : []),
    ]),
  );

const reasons: Record<OutsideCommand["because"], string> = { asked: "you agreed to it", allowed: "you always allow it here", download: "it only downloads packages" };

/** What ran with the user's normal access because an agent proposed it. */
function outsideCard({ outside = [] }: Run, width: number): Line[][] {
  const inside = insideCard(width);
  if (outside.length === 0) return [];
  return [
    card(
      { title: "Commands outside the agents' limits", width },
      outside.flatMap(({ command, exitCode, because }) => [
        ...exactLines(command, inside, { mark: bullet() }),
        ...richLines(`${exitCode === 0 ? "Worked" : "Failed"}. It could run because ${reasons[because]}.`, inside, { mark: { text: "  " }, style: look.quiet }),
      ]),
    ),
  ];
}

function criteriaCard(run: Run, width: number): Line[] {
  const met = run.criteria.filter((result) => result.met).length;
  const note = run.criteria.length > 0 ? `${met} of ${run.criteria.length} met` : "";
  return card({ title: "Done when", note, width }, criteriaLines(run, insideCard(width)));
}

const criteriaLines = ({ spec, criteria }: Run, width: number): Line[] =>
  spaced(
    (spec?.criteria ?? []).map(({ id, text }) => {
      const result = criteria.find((criterion) => criterion.id === id);
      const mark: Part = !result
        ? { text: "☐ ", color: look.focus }
        : result.met
          ? { text: `${gateMark.passed} `, color: look.good }
          : { text: `${gateMark.failed} `, color: look.bad };
      return [
        ...richLines(text, width, { mark }),
        ...(result
          ? richLines(result.evidence, width, { mark: { text: result.met ? "  Shown by: " : "  Problem: ", ...look.quiet }, style: look.quiet })
          : []),
      ];
    }),
  );

function reviewLines({ summary, findings }: ReviewReport, width: number): Line[] {
  const list = (title: string, color: string | undefined, severity: "blocking" | "minor") => {
    const items = findings.filter((finding) => finding.severity === severity);
    if (items.length === 0) return [];
    return [
      gap,
      { text: title, bold: true, ...(color && { color }) },
      ...spaced(
        items.map(({ location, problem }) => [
          ...richLines(problem, width, { mark: bullet() }),
          ...richLines(placeOf(location), width, { mark: { text: "  in " , ...look.quiet }, style: look.quiet }),
        ]),
      ),
    ];
  };
  return [...markdownLines(summary, width), ...list("Must be fixed", look.bad, "blocking"), ...list("Small remarks, not fixed", undefined, "minor")];
}

/** Turns "src/a.ts:12" into words. */
const placeOf = (location: string) =>
  location.replace(/:(\d+)(?:-(\d+))?(?::\d+)?$/, (_, from: string, to?: string) => (to ? `, lines ${from} to ${to}` : `, line ${from}`));

/** Puts an empty line between blocks. */
const spaced = (blocks: Line[][]): Line[] => blocks.flatMap((block, index) => (index > 0 ? [gap, ...block] : block));

/** What each agent was given, one card for each time that one of them worked. */
function contextCards(run: Run, width: number): Line[][] {
  const inside = insideCard(width);
  const turns = run.turns ?? [];
  if (turns.length === 0) return [richLines("No agent has worked on this run yet, or it is from before agentx kept track of this.", width, { style: look.quiet })];
  const tries = new Map<string, number>();
  return turns.map(({ agent, at, given, read, usage, on, because, shortened }) => {
    const nth = (tries.get(agent) ?? 0) + 1;
    tries.set(agent, nth);
    const total = given.reduce((sum, { tokens }) => sum + tokens, 0);
    const size = (tokens: number) => `about ${compact(tokens)}`.padStart(11);
    const row = (label: string, tokens: number, style = {}) =>
      toLine([{ text: cell(label, inside - 11), ...style }, { text: size(tokens), ...look.quiet }]);
    return card(
      {
        title: nth > 1 ? `${whoLabel(agent)}, time ${nth}` : whoLabel(agent),
        note: `${timeOf(at)}, ${tokensOf(usage)} tokens, est. ${priceOf(usage)}`,
        width,
      },
      [
        ...(on ? [...richLines(`Worked with ${engineName(on)}${because ? `. ${because}` : ""}`, inside), gap] : []),
        { text: "What agentx gave it, in tokens", bold: true },
        ...given.flatMap(({ label, tokens, items = [] }) => [
          row(label, tokens),
          ...items.flatMap((item) => richLines(item, inside, { mark: { text: "  • ", ...look.quiet }, style: look.quiet })),
        ]),
        row("Together", total, { bold: true }),
        ...(read.length > 0
          ? [gap, { text: `What it opened itself: ${read.length} ${read.length === 1 ? "file" : "files"}`, bold: true }, ...exactLines(read.join(", "), inside, { style: look.quiet })]
          : []),
        ...(shortened
          ? [gap, { text: "What context-mode kept from it", bold: true }, ...richLines(`It shortened ${shortened.times} ${shortened.times === 1 ? "output" : "outputs"} from ${describeSize(shortened.from)} to ${describeSize(shortened.to)}${shortened.times === 1 ? "" : " together"}.`, inside)]
          : []),
      ],
    );
  });
}

/** How long each step took, and what the run needed the user for. */
function timeCards(run: Run, width: number): Line[][] {
  const inside = insideCard(width);
  const reasons = reasonsOf(run);
  if (!reasons) return [richLines("This run started before agentx measured the time of its steps.", width, { style: look.quiet })];
  const times = timesOf(run);
  const total = totalOf(times);
  const column = columnFor(times.map(({ label }) => label)) + 1;
  // What the name and both times leave, up to a limit.
  const barWidth = Math.min(48, Math.max(8, inside - column - 38));
  const most = Math.max(...times.map(({ work }) => work));
  return [
    card({ title: "Time", width }, [
      ...richLines(`**${duration(total.work)}** of work, and **${duration(total.wait)}** waiting for you${isFinished(run) ? "" : " so far"}`, inside),
      gap,
      ...times.map(({ label, work, wait }) =>
        toLine([
          { text: cell(label, column) },
          { text: duration(work).padStart(11), bold: true },
          { text: "  " },
          { text: "█".repeat(most > 0 ? Math.ceil((work / most) * barWidth) : 0).padEnd(barWidth), color: look.busy },
          ...(wait >= noticeable ? [{ text: `  waited ${duration(wait)}`, color: look.you }] : []),
        ]),
      ),
      gap,
      ...richLines("Time in which the run is paused or agentx is closed does not count. While one agent asks you and others go on, that is work.", inside, { style: look.quiet }),
    ]),
    card(
      { title: "Your help", width },
      reasons.length > 0
        ? [{ text: "It needed you for:" }, ...reasons.flatMap((why) => richLines(reasonLabels[why], inside, { mark: bullet() }))]
        : richLines("None needed, apart from the decisions that are always yours.", inside),
    ),
  ];
}
/** A shorter wait is not worth a mention. */
const noticeable = 30_000;

function costCards(run: Run, width: number): Line[][] {
  const inside = insideCard(width);
  const total = usageOf([run]);
  const agents = agentsOf(run)
    .map((name) => ({ label: whoLabel(name), usage: usageOf([run], name) }))
    .filter(({ usage }) => usage.costUsd > 0 || countTokens(usage) > 0);
  if (agents.length === 0) return [[{ text: "No agent has used anything yet.", ...look.quiet }]];
  const most = Math.max(...agents.map(({ usage }) => usage.costUsd));
  const column = columnFor(agents.map(({ label }) => label)) + 1;
  // What the name, the price, and the tokens leave, up to a limit.
  const barWidth = Math.min(48, Math.max(8, inside - column - 25));
  const byTool = cliNames
    .map((name) => ({ name, usage: Object.values(run.usage).filter(({ runWith }) => runWith === name).reduce<Usage>(addUsage, noUsage) }))
    .filter(({ usage }) => countTokens(usage) > 0);
  const row = (cells: string[]) => cells.map((text, index) => (index === 0 ? cell(text, column) : text.padStart(13))).join("");
  const cells = (label: string, usage: Usage) => [
    label,
    ...[usage.inputTokens, usage.outputTokens, usage.cacheWriteTokens, usage.cacheReadTokens].map(compact),
  ];
  return [
    card({ title: "This run", width }, [
      toLine([{ text: `About ${priceOf(total)}`, bold: true }, { text: ` for ${tokensOf(total)} tokens` }]),
      ...(run.estimate ? [{ text: `Expected when you approved the plan: ${roughly(run.estimate.tokens)}`, ...look.quiet }] : []),
      ...(run.tokenLimit !== undefined && !isFinished(run) ? [{ text: `If it uses more than ${roughly(run.tokenLimit)}, agentx asks you at the next step`, ...look.quiet }] : []),
      gap,
      ...richLines(
        "The price is an estimate at API prices. With a Claude or ChatGPT plan you do not pay by the token: a run counts towards your plan's limits instead.",
        inside,
        { style: look.quiet },
      ),
    ]),
    card(
      { title: "By agent", width },
      agents.map(({ label, usage }) =>
        toLine([
          { text: cell(label, column) },
          { text: priceOf(usage).padStart(7), bold: true },
          { text: `${tokensOf(usage).padStart(8)} tokens   `, ...look.quiet },
          { text: "█".repeat(most > 0 ? Math.ceil((usage.costUsd / most) * barWidth) : 0), color: look.busy },
        ]),
      ),
    ),
    ...(byTool.length > 1
      ? [
          card(
            { title: "By AI", width },
            byTool.map(({ name, usage }) => toLine([{ text: cell(toolNames[name], column) }, { text: priceOf(usage).padStart(7), bold: true }, { text: `${tokensOf(usage).padStart(8)} tokens`, ...look.quiet }])),
          ),
        ]
      : []),
    card({ title: "Kinds of tokens", width }, [
      { text: row(["", "Read", "Written", "Saved", "Read again"]), ...look.quiet },
      ...agents.map(({ label, usage }) => ({ text: row(cells(label, usage)) })),
      { text: row(cells("Total", total)), bold: true },
      gap,
      ...richLines(
        "Agents save what they have read, and read it again cheaply at every step. The token counts above leave out what was read again, but the price includes it.",
        inside,
        { style: look.quiet },
      ),
    ]),
  ];
}
