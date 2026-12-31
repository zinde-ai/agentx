import { z } from "zod";
import { sizeLabels } from "./size.js";
import type { NamedGate } from "./steps.js";
import { runSizes, type RunSize } from "./types.js";

// Decides whether a change could be merged without asking the user. Only code decides this, never an agent.
// Whatever is missing, unclear, or went wrong is a reason to wait for the user.

/** The setting "autoMerge". What it leaves out has the careful value. */
export const safeguardsSchema = z.strictObject({
  /** In practice mode agentx only says what it would have done. It cannot merge without the user yet. */
  mode: z.enum(["off", "practice"], { error: 'Use "off" or "practice". agentx cannot merge without you yet' }).default("off"),
  /** The sizes of runs that may go through. */
  sizes: z.array(z.enum(runSizes)).default(["small"]),
  /** Added and removed lines together. Null means any number. */
  maxChangedLines: z.int().min(1).nullable().default(200),
  /** Whether packages may be added or changed. */
  newDependencies: z.boolean().default(false),
  /** Patterns of files whose changes always wait for the user. */
  alwaysAsk: z.array(z.string().min(1)).default([]),
});
export type Safeguards = z.infer<typeof safeguardsSchema>;

/** A command that has to succeed. The id is also that of its gate. */
export interface RequiredCommand {
  id: string;
  label: string;
  command: string;
}

/** What one copy of the settings file asks for. */
export interface Rules {
  /** Not there when the file does not mention them, or only has the defaults. */
  safeguards?: Safeguards;
  commands: RequiredCommand[];
}

/** What agentx itself found out about a finished change. */
export interface ChangeFacts {
  size: RunSize;
  gates: Pick<NamedGate, "id" | "label" | "status" | "evidence" | "isUnsure">[];
  /** The commands of the user that the run has used. */
  commands: Pick<RequiredCommand, "id" | "command">[];
  lines: number;
  /** Changed files that have no lines, such as pictures. */
  uncounted: string[];
  /** Packages that were added or changed, or the files that say so. */
  packages: string[];
  /** Changed files that decide how agentx works in the project. */
  setupFiles: string[];
  /** The changed files that match a pattern. */
  matching: Record<string, string[]>;
}

export interface Verdict {
  wouldMerge: boolean;
  /** Why it waits for the user, or what speaks for the merge. */
  reasons: string[];
}

/** Every set of rules has to agree. */
export function judge(facts: ChangeFacts, rules: Rules[]): Verdict {
  const waits = [...new Set([...alwaysOn(facts), ...rules.flatMap((one) => reasonsToWait(facts, one))])];
  if (waits.length > 0) return { wouldMerge: false, reasons: waits };
  const isGuarded = rules.some(({ safeguards }) => safeguards?.alwaysAsk.length);
  return {
    wouldMerge: true,
    reasons: ["Every check clearly passed", `${sizeLabels[facts.size]} run, ${count(facts.lines, "changed line")}`, ...(isGuarded ? ["Nothing that you want to see first"] : [])],
  };
}

/** What no setting can turn off. */
function alwaysOn({ gates, setupFiles }: ChangeFacts): string[] {
  return [
    ...(gates.length === 0 ? ["Nothing was checked"] : []),
    ...gates.filter(({ status, isUnsure }) => status !== "passed" || isUnsure).map(({ label, evidence }) => `${label}: ${evidence || "has not passed"}`),
    ...(setupFiles.length > 0 ? [`It changes ${some(setupFiles)}, which decides how agentx works here`] : []),
  ];
}

function reasonsToWait(facts: ChangeFacts, { safeguards, commands }: Rules): string[] {
  const { size, gates, lines, uncounted, packages, matching } = facts;
  // The settings can have changed since the run started.
  const missing = commands.filter(({ id, command }) => !facts.commands.some((ran) => ran.id === id && ran.command === command) || !gates.some((gate) => gate.id === id));
  const reasons = missing.map(({ label, command }) => `${label}: "${command}" has to pass, but this run did not use it`);
  if (!safeguards) return reasons;
  const { sizes, maxChangedLines: most, newDependencies, alwaysAsk } = safeguards;
  if (!sizes.includes(size)) reasons.push(`It is a ${size} run. ${describeSizes(sizes)}`);
  if (most !== null && lines > most) reasons.push(`It changes ${lines} lines, and your limit is ${most}`);
  if (most !== null && uncounted.length > 0) reasons.push(`It changes ${some(uncounted)}, where lines cannot be counted`);
  if (!newDependencies && packages.length > 0) reasons.push(`It adds or changes packages: ${some(packages)}`);
  const guarded = [...new Set(alwaysAsk.flatMap((pattern) => matching[pattern] ?? []))];
  if (guarded.length > 0) reasons.push(`It changes ${some(guarded)}, which you want to see first`);
  return reasons;
}

export const describeSizes = (sizes: RunSize[]): string =>
  sizes.length === runSizes.length ? "Runs of any size may go through" : sizes.length === 0 ? "No run may go through" : `Only ${sizes.join(" and ")} runs may go through`;

/** A pattern as the user would write it: a folder as src/login/ instead of src/login/**. */
export const plainly = (pattern: string) => pattern.replace(/\/\*\*$/, "/").replace(/\\(?=[\\*?[\]])/g, "");

const some = (names: string[]) => (names.length <= 3 ? names.join(", ") : `${names.slice(0, 2).join(", ")} and ${names.length - 2} more`);
const count = (number: number, one: string) => `${number} ${one}${number === 1 ? "" : "s"}`;
