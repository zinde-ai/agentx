import { chosenSettings, loadConfig, type Config, type SettingsChange } from "./config.js";
import type { RulesChange } from "./rules.js";
import { plainly } from "./safeguards.js";
import { surveyProject, type Survey } from "./survey.js";
import type { Run } from "./types.js";

// Notices what a project lacks, with code only. An agent works on it, and costs something, once the user has agreed.

export interface Hint {
  /** What the user hides when they do not want to see it again. */
  covers: string[];
  /** What is missing, in one line. */
  text: string;
  /** What agentx can do about it, in a few words. */
  offer: string;
  fix:
    | { as: "guide" }
    /** Asked about before it is saved. */
    | { as: "rules"; title: string; about: string; change: RulesChange }
    /** Asked about before the run starts. */
    | { as: "run"; title: string; about: string; idea: string };
}

/** Names of hints, for those who know that the user does not want one. */
export const hintFor = {
  setup: "setup",
  tests: "tests",
  linter: "linter",
  files: (pattern: string) => `files ${pattern}`,
  command: (command: string) => `command ${command}`,
};

/** Below this, a project has only just begun, and does not need to hear what it lacks. */
const enoughForTests = 3;
const enoughForLinter = 10;

interface Known {
  survey: Survey;
  config: Config;
  /** What is not at its default. */
  settings: SettingsChange;
}

/** Everything that the hints go by, as it is now. */
export async function knowledgeOf(repoRoot: string): Promise<Known> {
  const [survey, config, settings] = await Promise.all([surveyProject(repoRoot), loadConfig(repoRoot), chosenSettings(repoRoot)]);
  return { survey, config, settings };
}

/** What to tell the user, the most useful first. */
export function hintsFrom({ survey, config, settings }: Known, runs: Pick<Run, "idea" | "stage">[], hidden: string[]): Hint[] {
  if (survey.code === 0) return [];
  const isShown = (name: string) => !hidden.includes(name);
  // One that is asked for already must not be offered twice. Its result may also not be on this machine yet.
  const isAskedFor = (idea: string) => runs.some((run) => run.idea === idea && run.stage !== "cancelled");
  const areas = config.autoMerge.mode === "off" ? [] : survey.areas.map(({ pattern }) => pattern).filter((pattern) => !config.autoMerge.alwaysAsk.includes(pattern) && isShown(hintFor.files(pattern)));
  const required = config.steps.flatMap((step) => ("command" in step && step.command ? [step.command] : []));
  const commands = survey.checks.filter(({ command }) => !required.includes(command) && isShown(hintFor.command(command)));
  const them = (list: unknown[]) => (list.length === 1 ? "it" : "them");
  return [
    ...(Object.keys(settings).length === 0 && isShown(hintFor.setup) ? [{ covers: [hintFor.setup], text: "agentx is not set up for this project yet", offer: "see what it found", fix: { as: "guide" as const } }] : []),
    ...(areas.length > 0
      ? [
          {
            covers: areas.map(hintFor.files),
            text: `Nothing protects ${some(areas.map(plainly))}`,
            offer: `protect ${them(areas)}`,
            fix: {
              as: "rules" as const,
              title: `Always see changes to ${areas.length === 1 ? "these files" : "these places"} first?`,
              about: `By the ${areas.length === 1 ? "name, it is" : "names, they are"} about ${some([...new Set(survey.areas.filter(({ pattern }) => areas.includes(pattern)).map(({ about }) => about))])}.`,
              change: { protect: areas },
            },
          },
        ]
      : []),
    ...(!survey.tests && !config.testCommand && survey.code >= enoughForTests && isShown(hintFor.tests) && !isAskedFor(testsIdea)
      ? [{ covers: [hintFor.tests], text: "agentx found no tests here", offer: "let agents add them", fix: { as: "run" as const, title: "Let agents add tests?", about: "Without tests, agentx cannot tell if a change breaks something.", idea: testsIdea } }]
      : []),
    ...(commands.length > 0
      ? [
          {
            covers: commands.map(({ command }) => hintFor.command(command)),
            text: `${some(commands.map(({ command }) => command))} ${commands.length === 1 ? "does" : "do"} not have to pass before a merge`,
            offer: `require ${them(commands)}`,
            fix: {
              as: "rules" as const,
              title: `Run ${commands.length === 1 ? "this command" : "these commands"} in every run?`,
              about: `Your project has ${them(commands)} already. If ${commands.length === 1 ? "it fails" : "one fails"} on the code you have now, the next run has to fix that first.`,
              change: { require: commands },
            },
          },
        ]
      : []),
    ...(survey.checks.length === 0 && required.length === 0 && survey.code >= enoughForLinter && isShown(hintFor.linter) && !isAskedFor(linterIdea)
      ? [{ covers: [hintFor.linter], text: "agentx found no linter here", offer: "let agents set one up", fix: { as: "run" as const, title: "Let agents set up a linter?", about: "A linter finds common mistakes in the code without costing tokens.", idea: linterIdea } }]
      : []),
  ];
}

const testsIdea = "Add tests to this project. Use a test framework that fits it, cover the most important behaviour first, and make one command run all tests.";
const linterIdea = "Set up a linter that fits this project, with one command that runs it, and fix what it reports now.";

/** The hints that would only offer again what a change takes away. */
export const declinedBy = ({ unprotect = [], drop = [] }: RulesChange): string[] => [...unprotect.map(hintFor.files), ...drop.map(hintFor.command)];

const some = (names: string[]) => (names.length <= 2 ? names.join(" and ") : `${names[0]} and ${names.length - 1} more`);
