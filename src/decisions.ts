import { createHash } from "node:crypto";
import { basename } from "node:path";
import { ownAnswer, type Answer, type Decision, type DecisionOption, type Section } from "./pipeline.js";
import { roughly, sizeLabels } from "./size.js";
import { editLines, editPlan } from "./plan-edit.js";
import type { PassedAnswer, PlanChoice } from "./store.js";
import { isSplit, tasksIn, taskText } from "./tasks.js";
import { runSizes, titleOf, UserError, type Run, type RunSize } from "./types.js";
import { foldedSections } from "./ui/plan.js";

// How the user decides through another AI tool: what they read there, and what counts as their answer to it.

/** Whether this is a question about the plan, which the user answers in their own words. */
export const isQuestion = (decision?: Decision) => decision?.options.some(({ id }) => id === ownAnswer) ?? false;

/** Stands for exactly what the user was shown. Any change to it, such as in the plan, gives another one. */
export const markOf = (decision: Decision) => createHash("sha256").update(JSON.stringify(decision)).digest("hex").slice(0, 8);

/** What the user can choose from outside agentx. A shell needs its screen. */
export const choicesOf = ({ options }: Decision): DecisionOption[] => options.filter(({ opensShell }) => !opensShell);

/** The answer that another tool passed on, if it belongs to what the run asks now. */
export function passedOn(decision: Decision, { question, text, by, choice, given }: PassedAnswer): Answer | undefined {
  if (given) return given.mark === markOf(decision) ? given.answer : undefined;
  if (!choice) return question === decision.title && isQuestion(decision) ? { id: ownAnswer, text, by } : undefined;
  const option = choicesOf(decision).find(({ id }) => id === choice.id);
  if (!option || isQuestion(decision) || choice.mark !== markOf(decision) || (option.asksForText && !text)) return undefined;
  try {
    const { spec, size } = withChoice(decision, option, choice);
    return { id: option.id, text: option.asksForText ? text : sizeText(decision, option, size), by, ...(spec && { spec }), ...(size && { size }) };
  } catch {
    return undefined; // Whoever passed it on has checked the same before.
  }
}

/** The plan and the size that the user decides about, with what they want different in it. Says what is wrong if that does not go together. */
export function withChoice({ plan }: Decision, option: DecisionOption, { size, edits = [] }: PlanChoice): Pick<Answer, "spec" | "size"> {
  if (option.editsPlan && edits.length === 0) throw new UserError("This choice needs what the user wants different, as `edits`.");
  if (edits.length === 0 && !size) return {};
  if (!plan) throw new UserError("Only a plan takes `edits` or `size`.");
  // Another choice would lose them, or have an agent write the plan anew.
  if (!option.editsPlan && option.id !== "approve") throw new UserError(`"${option.label}" does not take \`edits\` or \`size\`.`);
  return { ...(edits.length > 0 && { spec: editPlan(plan.spec, edits) }), ...(size && { size }) };
}

/** What the activity says when the user approves another size than the proposed one. Empty when the label says enough. */
export const sizeText = ({ plan }: Decision, { id, label }: DecisionOption, size: RunSize | undefined) => (plan && size && size !== plan.spec.size && id === "approve" ? `${label}, as a ${size} run` : "");

/** One line that says what a decision is about. The user sees it when they are asked to confirm, so it names whatever cannot be undone. */
export function subjectOf(run: Run, { title, body, plan, asUser }: Decision, { size = plan?.spec.size, edits = [] }: PlanChoice = {}): string {
  const setup = plan?.commands.setup;
  return [
    `${title} "${titleOf(run)}" in ${basename(run.repoRoot)}`,
    plan && size && `${sizeLabels[size]} run${size === plan.spec.size ? "" : ` in place of ${plan.spec.size}`}, ${roughly(plan.sizes[size].estimate.tokens)}`,
    plan && edits.length > 0 && `YOUR EDITS: ${editLines(plan.spec, edits).join("; ")}`,
    body,
    run.stage === "merge" && (run.pullRequest?.url ?? `goes straight into the local branch ${run.baseBranch}`),
    asUser && `Running it gives this command your normal access: ${asUser}`,
    setup && `Approving also runs this with your normal access: ${setup}`,
  ]
    .filter((part) => typeof part === "string")
    .map((part) => part.trim().replace(/\s*\n\s*/g, " ⏎ ").replace(/[\p{Cc}\p{Cf}\s]+/gu, " "))
    .join(" | ");
}

/** Everything that the user reads in agentx before they decide. What a plan is about and when it is done are on the run's page, unless all of it is wanted. */
export function decisionText({ title, body, plan, asUser, sections = [], details = [] }: Decision, isWhole = false): string {
  return [
    `## ${title}`,
    body,
    ...(plan && isWhole ? [`**${plan.spec.title}**`, plan.spec.summary, sectionText({ title: "Done when", items: plan.spec.criteria.map((criterion) => criterion.text) })] : []),
    ...(plan ? planSections(plan) : []).map(sectionText),
    asUser && sectionText({ title: "The command", output: asUser }),
    ...[...sections, ...details].map(sectionText),
  ]
    .filter(Boolean)
    .join("\n\n");
}

function planSections({ spec, commands, notes, sizes }: NonNullable<Decision["plan"]>): Section[] {
  return [
    ...foldedSections({ spec, commands }).map(({ name, items }) => ({ title: name, items })),
    { title: "Sizes", items: runSizes.map((size) => `${sizeLabels[size]}${size === spec.size ? " (proposed)" : ""}: ${sizes[size].does} ${roughly(sizes[size].estimate.tokens)}`) },
    ...(notes.length > 0 ? [{ title: "Good to know", items: notes }] : []),
  ];
}

export function sectionText({ title, text, items, output }: Section): string {
  return [`### ${title}`, text, items?.map((item) => `- ${item}`).join("\n"), output?.trim().replace(/^/gm, "    ")].filter(Boolean).join("\n");
}

/** Where each task of an approved plan stands. */
export function taskList(run: Run, decision?: Decision): string | undefined {
  if (!isSplit(run)) return undefined;
  const states = { waiting: "waiting", working: "being built", done: "done", blocked: "blocked" };
  const lines = tasksIn({ run, ...(decision && { decision }) }).map(({ task, state, note }) => `- ${task.id}, ${states[state]}${note ? ` (${note})` : ""}: ${taskText(task)}`);
  return `## Tasks now\n${lines.join("\n")}`;
}
