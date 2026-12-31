import { parseDiff, type FileChange } from "./changes/index.js";
import type { Decision } from "./pipeline.js";
import { duration, howItWent, reasonLabels, reasonsOf, timesOf, totalOf } from "./outcomes.js";
import { resultSections } from "./result.js";
import { hasTester, roughly } from "./size.js";
import { gatesOf } from "./steps.js";
import { countTokens, UserError, type Activity, type OutsideCommand, type Run } from "./types.js";
import { agentsOf, priceOf, tokensOf, usageOf, whoLabel } from "./ui/format.js";
import { foldedSections } from "./ui/plan.js";
import { sectionText } from "./decisions.js";

// What the details of a run show in agentx, as text for whoever asks about it from another AI tool.

export const topics = ["plan", "checks", "code", "activity", "time and cost"] as const;
export type Topic = (typeof topics)[number];

/** About as much as an AI tool takes in one answer without cutting it. */
const mostText = 30_000;
/** Changes up to this length are shown right away. Of longer ones, the user picks a file. */
const mostAtOnce = 10_000;
const mostActivity = 40;

const list = (title: string, items: string[]) => (items.length > 0 ? sectionText({ title, items }) : "");
const together = (parts: (string | undefined)[]) => parts.filter(Boolean).join("\n\n");

/** What was planned, and what came to it later. */
export function planPage(run: Run, plan?: Decision["plan"]): string {
  const { spec, builds, interview, requests, handover, idea } = run;
  if (!spec) return "The plan is not written yet.";
  return together([
    `## ${spec.title}`,
    spec.summary,
    list("Done when", spec.criteria.map(({ text }) => text)),
    ...foldedSections({ spec, commands: plan?.commands }).map(({ name, items }) => list(name, items)),
    list("Chosen while building", [...new Set(builds.flatMap(({ assumptions }) => assumptions))]),
    `### The idea${handover ? `, from ${handover.by}` : ""}\n${idea}`,
    handover?.spec && `### What ${handover.by} added\n${handover.spec}`,
    list("The user's answers", interview.map(({ question, answer }) => `${question} **${answer}**`)),
    list("What the user asked for later", requests),
  ]);
}

const because: Record<OutsideCommand["because"], string> = { asked: "the user agreed to it", allowed: "the user always allows it here", download: "it only downloads packages" };

/** Every check with all that was found, and what the finished change does. */
export function checksPage(run: Run): string {
  const criteria = (run.spec?.criteria ?? []).map(({ id, text }) => {
    const result = run.criteria.find((criterion) => criterion.id === id);
    return `${!result ? "not checked yet" : result.met ? "met" : "NOT MET"}: ${text}${result ? ` (${result.evidence})` : ""}`;
  });
  return together([
    "## Checks",
    ...gatesOf(run).map(({ id, label, status, evidence, notes }) => {
      const review = run.reviews?.[id as keyof typeof run.reviews] ?? (id === "review" ? run.review : undefined);
      const remarks = (severity: "blocking" | "minor") => (review?.findings ?? []).filter((finding) => finding.severity === severity).map(({ location, problem }) => `- ${problem} (${location})`);
      const [blocking, minor] = [remarks("blocking"), remarks("minor")];
      const showsCriteria = id === "acceptance" || (id === "review" && !hasTester(run));
      return [
        `### ${label}: ${status}`,
        evidence,
        ...(id === "result" ? resultSections(run.result ?? { items: [] }).map(({ title, text, output }) => [`**${title}**`, text, output?.trim().replace(/^/gm, "    ")].filter(Boolean).join("\n")) : []),
        review ? review.summary : notes,
        blocking.length > 0 && `Must be fixed:\n${blocking.join("\n")}`,
        minor.length > 0 && `Small remarks, not fixed:\n${minor.join("\n")}`,
        showsCriteria && criteria.map((line) => `- ${line}`).join("\n"),
      ]
        .filter(Boolean)
        .join("\n");
    }),
    list("Commands that ran with the user's normal access", (run.outside ?? []).map(({ command, exitCode, because: why }) => `${command} (${exitCode === 0 ? "worked" : "failed"}; it could run because ${because[why]})`)),
  ]);
}

const countOf = ({ lines }: FileChange) => {
  const count = (kind: "added" | "removed") => lines.filter((line) => line.kind === kind).length;
  return `+${count("added")} -${count("removed")}`;
};

const marks = { added: "+", removed: "-", same: " " } as const;

function textOf({ path, kind, from, lines }: FileChange): string {
  const change = lines.map((line) => (line.kind === "skipped" ? `@@ ${line.count} lines left out @@ ${line.text}`.trimEnd() : `${marks[line.kind]}${line.text}`));
  return [`${path} (${kind}${from ? `, was ${from}` : ""})`, ...(change.length > 0 ? change : ["No text to show, such as in a picture."])].join("\n");
}

/** The changed code: all of a small change, and the list of files of a larger one. */
export function codePage(diff: string, file?: string, part = 1): string {
  const files = parseDiff(diff);
  if (files.length === 0) return "Nothing is changed yet, as far as it is saved.";
  const names = `## Changed files\n${files.map((one) => `- ${one.path}: ${one.kind}, ${countOf(one)}`).join("\n")}`;
  if (file === undefined) {
    const all = files.map(textOf).join("\n\n");
    return all.length <= mostAtOnce ? together([names, block(all)]) : `${names}\n\nTo see the changes in one of them, pass its name as \`file\`.`;
  }
  const found = files.find(({ path }) => path === file);
  if (!found) throw new UserError(`This run has not changed "${file}".\n${names}`);
  const parts = inParts(textOf(found));
  if (!parts[part - 1]) throw new UserError(`The changes in ${file} have only ${parts.length} ${parts.length === 1 ? "part" : "parts"}.`);
  return together([block(parts[part - 1]!), parts.length > 1 && part < parts.length ? `This is part ${part} of ${parts.length}. For the next one, pass \`part\` ${part + 1}.` : undefined]);
}

/** Code can have such a fence itself, so this one is longer. */
const block = (text: string) => `\`\`\`\`\`diff\n${text}\n\`\`\`\`\``;

function inParts(text: string): string[] {
  const parts = [""];
  for (const line of text.split("\n")) {
    if (parts.at(-1)!.length + line.length > mostText && parts.at(-1)) parts.push("");
    parts[parts.length - 1] += `${parts.at(-1) ? "\n" : ""}${line.slice(0, mostText)}`;
  }
  return parts;
}

/** The latest that happened in a run, oldest first. */
export const activityPage = (activity: Activity[]): string =>
  activity.length === 0
    ? "Nothing has happened in this run yet."
    : `## What happened lately\n${activity
        .slice(-mostActivity)
        .map(({ at, who, task, line, question }) => `- ${new Date(at).toLocaleString("sv-SE").slice(0, 16)} ${whoLabel(who)}${task ? `, ${task}` : ""}: ${question ? `${question} → ` : ""}${line}`)
        .join("\n")}`;

/** How long a run took, what it needed the user for, and what it used. */
export function costPage(run: Run): string {
  const times = timesOf(run);
  const total = totalOf(times);
  const reasons = reasonsOf(run);
  const agents = agentsOf(run)
    .map((name) => ({ label: whoLabel(name), usage: usageOf([run], name) }))
    .filter(({ usage }) => usage.costUsd > 0 || countTokens(usage) > 0);
  const all = usageOf([run]);
  return together([
    howItWent(run),
    times.length > 0 && list(`Time: ${duration(total.work)} of work, ${duration(total.wait)} of waiting for the user`, times.map(({ label, work, wait }) => `${label}: ${duration(work)}${wait >= 30_000 ? `, waited ${duration(wait)}` : ""}`)),
    reasons && (reasons.length > 0 ? list("Needed the user for", reasons.map((why) => reasonLabels[why])) : "It needed no help, apart from the decisions that are always the user's."),
    list(`Used: ${tokensOf(all)} tokens, about ${priceOf(all)} at API prices${run.estimate ? `, expected ${roughly(run.estimate.tokens)}` : ""}`, agents.map(({ label, usage }) => `${label}: ${tokensOf(usage)} tokens, ${priceOf(usage)}`)),
    "With a Claude or ChatGPT plan, tokens count towards its limits, and the price is not charged.",
  ].map((part) => part || undefined));
}
