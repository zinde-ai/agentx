import { changeSettings, loadConfig, withChecks, writtenSettings, type Config, type SettingsChange } from "./config.js";
import { filesMatching } from "./git.js";
import type { Section } from "./pipeline.js";
import { plainly, type Safeguards } from "./safeguards.js";
import { filesText } from "./survey.js";
import { runSizes, type RunSize } from "./types.js";

// A change to the rules of a project that somebody else than the user came up with: an agent that read what they
// typed, or a hint. The user sees exactly what will be different, and nothing is saved before they agree.

/** What to change. Everything that is left out stays as it is. */
export interface RulesChange {
  practice?: boolean;
  sizes?: RunSize[];
  /** Null means any number. */
  maxChangedLines?: number | null;
  newDependencies?: boolean;
  /** Patterns of files that always wait for the user from now on, or no longer do. */
  protect?: string[];
  unprotect?: string[];
  /** Commands that have to pass from now on, or no longer have to. */
  require?: { command: string; name?: string }[];
  drop?: string[];
  testCommand?: string;
}

/** One thing that will be different, in plain words. */
export interface Difference {
  text: string;
  /** Whether more could go through without the user than now. */
  isLooser?: boolean;
}

/** The rules as they would be with a change. */
function changed(change: RulesChange, config: Config, settings: SettingsChange): SettingsChange {
  const { autoMerge } = config;
  const { protect = [], unprotect = [], require = [], drop = [] } = change;
  const next: Safeguards = {
    mode: change.practice === undefined ? autoMerge.mode : change.practice ? "practice" : "off",
    sizes: change.sizes ? runSizes.filter((size) => change.sizes!.includes(size)) : autoMerge.sizes,
    maxChangedLines: change.maxChangedLines === undefined ? autoMerge.maxChangedLines : change.maxChangedLines,
    newDependencies: change.newDependencies ?? autoMerge.newDependencies,
    alwaysAsk: [...new Set([...autoMerge.alwaysAsk.filter((pattern) => !unprotect.includes(pattern)), ...protect])],
  };
  const kept = (settings.checks ?? []).filter(({ command }) => !drop.includes(command));
  return {
    ...(JSON.stringify(next) !== JSON.stringify(autoMerge) && { autoMerge: next }),
    ...(require.length + drop.length > 0 && { checks: withChecks(require, config, { checks: kept }) }),
    ...(change.testCommand && { testCommand: change.testCommand }),
  };
}

/** What a change would make different now. Empty when everything is like that already. */
export async function differencesOf(repoRoot: string, change: RulesChange): Promise<Difference[]> {
  const [config, settings] = await Promise.all([loadConfig(repoRoot), writtenSettings(repoRoot)]);
  const next = changed(change, config, settings);
  const was = config.autoMerge;
  const now = { ...was, ...(next.autoMerge as Safeguards | undefined) };
  const commandsIn = ({ checks = [] }: SettingsChange) => checks.map(({ command }) => command);
  const [before, after] = [commandsIn(settings), commandsIn({ checks: settings.checks, ...next })];
  const missingIn = (list: string[]) => (one: string) => !list.includes(one);
  const added = now.alwaysAsk.filter(missingIn(was.alwaysAsk));
  const files = await Promise.all(added.map((pattern) => filesMatching(repoRoot, pattern).catch(() => [])));
  const most = (lines: number | null) => lines ?? Infinity;
  return [
    ...added.map((pattern, index) => ({ text: `A change to \`${plainly(pattern)}\` always waits for you (${filesText(files[index]!.length)})` })),
    ...after.filter(missingIn(before)).map((command) => ({ text: `\`${command}\` has to pass in every run` })),
    ...(next.testCommand && next.testCommand !== config.testCommand ? [{ text: `\`${next.testCommand}\` runs your tests${config.testCommand ? `, and not \`${config.testCommand}\`` : ""}` }] : []),
    ...(now.mode !== was.mode ? [{ text: now.mode === "off" ? "Practice mode is off" : "Practice mode is on: agentx says which merges it would have made by itself" }] : []),
    ...(now.sizes.join() !== was.sizes.join() ? [{ text: `Runs that could go through without you: ${sizesText(now.sizes)}. Now: ${sizesText(was.sizes)}`, isLooser: now.sizes.some((size) => !was.sizes.includes(size)) }] : []),
    ...(now.maxChangedLines !== was.maxChangedLines
      ? [{ text: `Changed lines that could go through without you: ${linesText(now.maxChangedLines)}. Now: ${linesText(was.maxChangedLines)}`, isLooser: most(now.maxChangedLines) > most(was.maxChangedLines) }]
      : []),
    ...(now.newDependencies !== was.newDependencies ? [{ text: now.newDependencies ? "New packages could go through without you" : "New packages always wait for you", isLooser: now.newDependencies }] : []),
    ...was.alwaysAsk.filter(missingIn(now.alwaysAsk)).map((pattern) => ({ text: `A change to \`${plainly(pattern)}\` no longer waits for you`, isLooser: true })),
    ...before.filter(missingIn(after)).map((command) => ({ text: `\`${command}\` no longer has to pass`, isLooser: true })),
  ];
}

const sizesText = (sizes: RunSize[]) => (sizes.length === 0 ? "none" : sizes.length === runSizes.length ? "any size" : `only ${sizes.join(" and ")}`);
const linesText = (lines: number | null) => (lines === null ? "any number" : `at most ${lines}`);

/** Whether a change is about what could go through without the user, which only counts in practice mode. */
export async function isAsleep(repoRoot: string, change: RulesChange): Promise<boolean> {
  const { protect, unprotect, sizes, maxChangedLines, newDependencies, practice } = change;
  const isAbout = [protect?.length, unprotect?.length, sizes, newDependencies !== undefined, maxChangedLines !== undefined].some(Boolean);
  return isAbout && !practice && (await loadConfig(repoRoot)).autoMerge.mode === "off";
}

/** The differences as the user reads them before they agree. */
export function sectionsOf(differences: Difference[]): Section[] {
  const [looser, others] = [differences.filter(({ isLooser }) => isLooser), differences.filter(({ isLooser }) => !isLooser)];
  const itemsOf = (list: Difference[]) => list.map(({ text }) => text);
  return [
    ...(others.length > 0 ? [{ title: "What changes", items: itemsOf(others), tone: "good" as const }] : []),
    ...(looser.length > 0 ? [{ title: "Less careful than now", items: itemsOf(looser), tone: "bad" as const }] : []),
  ];
}

export const saveRules = (repoRoot: string, change: RulesChange): Promise<Config> => changeSettings(repoRoot, (config, settings) => changed(change, config, settings));
