import { readFileSync } from "node:fs";
import { dirname } from "node:path";
import { z } from "zod";
import { readAgentFile } from "./agent-file.js";
import { loadConfig, writtenSettings } from "./config.js";
import { projectFiles } from "./git.js";
import { modelFor } from "./models/names.js";
import type { AgentTask, CliName } from "./models/provider.js";
import { differencesOf, isAsleep, type Difference, type RulesChange } from "./rules.js";
import { plainly } from "./safeguards.js";
import { areaFor, surveyProject } from "./survey.js";
import { runSizes, UserError } from "./types.js";

export const rulesSchema = z.object({
  answer: z.string().describe("What you understood, in one short sentence, or why nothing can be set"),
  protect: z.array(z.string()).describe("Folders and files that always wait for the user from now on, such as src/payments. Otherwise empty."),
  unprotect: z.array(z.string()).describe("Folders and files that no longer have to wait. Otherwise empty."),
  require: z.array(z.string()).describe("Commands that have to pass in every run from now on. Otherwise empty."),
  drop: z.array(z.string()).describe("Commands that no longer have to pass. Otherwise empty."),
  testCommand: z.string().nullable().describe("The command that runs all tests, if the user names it. Otherwise null."),
  practice: z.boolean().nullable().describe("Whether practice mode is on. Null to leave it."),
  sizes: z.array(z.enum(runSizes)).nullable().describe("Every size of run that could go through without the user. Null to leave it."),
  maxChangedLines: z.number().nullable().describe("The most changed lines that could go through without the user, or 0 for any number. Null to leave it."),
  newDependencies: z.boolean().nullable().describe("Whether new packages could go through without the user. Null to leave it."),
});
export type SaidRules = z.infer<typeof rulesSchema>;

/** A change to the rules that waits for the user's yes. */
export interface Proposal {
  path: string;
  project: string;
  change: RulesChange;
  differences: Difference[];
  /** Set when the change only counts once practice mode is on. */
  isAsleep: boolean;
  /** What became of it. Not there while the user has not decided yet. */
  sent?: string;
}

const file = readAgentFile(readFileSync(new URL("../agents/fixed/rules.md", import.meta.url), "utf8"));
const settings = z.strictObject({ model: z.string(), effort: z.enum(["low", "medium", "high"]) }).parse(file.settings);

const mostFolders = 80;

/** What the agent is given that turns the user's words into settings. The lists save it most of the searching. */
export async function rulesTask(cli: CliName, repoRoot: string, text: string) {
  const [survey, config, { checks = [] }, files] = await Promise.all([surveyProject(repoRoot), loadConfig(repoRoot), writtenSettings(repoRoot), projectFiles(repoRoot)]);
  const { mode, sizes, maxChangedLines, newDependencies, alwaysAsk } = config.autoMerge;
  const folders = [...new Set(files.map((path) => dirname(path).split("/").slice(0, 3).join("/")))].filter((folder) => folder !== ".").sort();
  const list = (items: string[]) => (items.length > 0 ? items.map((item) => `- ${item}`).join("\n") : "none");
  const prompt = [
    `The rules now:
- practice: ${mode === "practice"}
- sizes: ${sizes.join(", ") || "none"}
- maxChangedLines: ${maxChangedLines ?? 0}
- newDependencies: ${newDependencies}
- protected: ${alwaysAsk.map(plainly).join(", ") || "none"}
- required commands: ${checks.map(({ command }) => command).join(", ") || "none"}
- testCommand: ${config.testCommand ?? "none"}`,
    `Delicate places, by their names:\n${list(survey.areas.map(({ pattern, about }) => `${plainly(pattern)} (${about})`))}`,
    `Commands that the project seems to have:\n${list([...(survey.tests ? [`${survey.tests} (tests)`] : []), ...survey.checks.map(({ command }) => command)])}`,
    `Folders${folders.length > mostFolders ? `, the first ${mostFolders} of ${folders.length}` : ""}:\n${list(folders.slice(0, mostFolders))}`,
    `The user says:\n${text}`,
  ];
  return {
    instructions: `# Your role: rules\n\n${file.text}`,
    prompt: prompt.join("\n\n"),
    output: rulesSchema,
    runWith: cli,
    model: modelFor(cli, settings.model),
    effort: settings.effort,
    tools: [],
    cwd: repoRoot,
  } satisfies Partial<AgentTask<SaidRules>>;
}

/** Turns what the agent said into a change that agentx can save. What it says about the project is checked here. */
export async function proposalFrom(said: SaidRules, project: { path: string; name: string }): Promise<{ answer: string; proposal?: Proposal }> {
  const { path } = project;
  const { alwaysAsk } = (await loadConfig(path)).autoMerge;
  const patternOf = async (name: string) => alwaysAsk.find((pattern) => pattern === name || plainly(pattern).replace(/\/$/, "") === name.replace(/\/$/, "")) ?? (await areaFor(path, name)).pattern;
  const given = (texts: string[]) => texts.map((text) => text.trim()).filter(Boolean);
  try {
    const change: RulesChange = {
      protect: await Promise.all(given(said.protect).map(patternOf)),
      unprotect: await Promise.all(given(said.unprotect).map(patternOf)),
      require: given(said.require).map((command) => ({ command })),
      drop: given(said.drop),
      ...(said.testCommand?.trim() && { testCommand: said.testCommand.trim() }),
      ...(said.practice !== null && { practice: said.practice }),
      ...(said.sizes && { sizes: said.sizes }),
      ...(said.maxChangedLines !== null && { maxChangedLines: Math.round(Math.max(0, said.maxChangedLines)) || null }),
      ...(said.newDependencies !== null && { newDependencies: said.newDependencies }),
    };
    const isEmpty = Object.values(change).every((value) => Array.isArray(value) && value.length === 0);
    const differences = await differencesOf(path, change);
    if (isEmpty) return { answer: said.answer.trim() || "I did not find a rule in that. Which files or commands do you mean?" };
    if (differences.length === 0) return { answer: "That is how it is set already, so there is nothing to change." };
    return { answer: said.answer, proposal: { path, project: project.name, change, differences, isAsleep: await isAsleep(path, change) } };
  } catch (error) {
    if (error instanceof UserError) return { answer: error.message };
    throw error;
  }
}
