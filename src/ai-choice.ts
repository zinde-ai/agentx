import { backupsIn, changeAgent, changeSettings, readAgentFiles, type Config, type SettingsChange } from "./config.js";
import { readAgentFile } from "./agent-file.js";
import { labelOf } from "./agents.js";
import { experimentalNote, labelled } from "./experimental.js";
import { engineName, type Backup } from "./limits.js";
import { modelFor, strengths, toolNames, type Strength } from "./models/names.js";
import { cliNames, type CliName, type Engine } from "./models/provider.js";
import type { Decision } from "./pipeline.js";
import { isBuiltIn } from "./types.js";

// Which AI does which work: the questions about it, and what the answers change. The screens only show them.

const notReady = (name: CliName, ready?: CliName[]) => (ready && !ready.includes(name) ? ", once you have installed it and signed in" : "");

export function defaultEngineQuestion(current: CliName, ready?: CliName[]): Decision {
  return {
    title: "Which AI should agents use by default?",
    body: "A choice for an individual agent takes precedence.",
    options: [
      { id: "now", label: `${labelled(toolNames[current])}, as it is now` },
      ...cliNames.filter((name) => name !== current).map((name) => ({
        id: name,
        label: `${labelled(toolNames[name])}${notReady(name, ready)}`,
      })),
    ],
  };
}

const engines = cliNames.flatMap((runWith) => (Object.keys(strengths) as Strength[]).map((strength) => ({ runWith, strength, model: modelFor(runWith, strength) })));

/** Asks which AI one agent works with. The tools that can be used are not known right away. */
export function engineQuestion(agent: string, now: Engine, ready?: CliName[]): Decision {
  const isNow = (engine: Engine) => engine.runWith === now.runWith && engine.model === now.model;
  const others = engines.filter((engine) => !isNow(engine));
  const same = engines.find(isNow);
  return {
    title: `Which AI should the ${labelOf(agent).toLowerCase()} work with?`,
    body: experimentalNote(...Object.values(toolNames)).trim(),
    options: [
      { id: "now", label: `${engineName(now)}, as it is now${same ? `. This is ${strengths[same.strength]}` : ""}` },
      ...others.map(({ runWith, strength, model }) => ({ id: `${runWith} ${strength}`, label: `${engineName({ runWith, model })}, ${strengths[strength]}${notReady(runWith, ready)}` })),
    ],
  };
}

/** Saves the answer to that. It goes into the agent's own file when that decides about it, and into the settings otherwise. */
export async function chooseEngine(repoRoot: string, agent: string, answer: string): Promise<void> {
  const chosen = engines.find(({ runWith, strength }) => answer === `${runWith} ${strength}`);
  if (!chosen) return;
  const { runWith, strength: model } = chosen;
  const file = (await readAgentFiles(repoRoot))[agent];
  const header = (file === undefined ? {} : readAgentFile(file).settings) as Partial<Engine>;
  if (!isBuiltIn(agent) || header.runWith || header.model) return changeAgent(repoRoot, agent, { runWith, model });
  await changeSettings(repoRoot, (_, settings) => ({
    runWith: { ...settings.runWith, [agent]: runWith },
    models: { ...settings.models, [agent]: model },
  }));
}

export type IfLimitReached = SettingsChange["ifLimitReached"];

/** Every tool can take over from every other one, because an agent leaves out the one that it runs on. */
const anyOther: IfLimitReached = [...cliNames];

/** What happens when a usage limit is reached, in a few words. */
export function describeBackups(backups: Backup[] | undefined): string {
  if (!backups) return "agentx asks you";
  if (backups.length === 0) return "the run pauses";
  const isAny = backups.every(({ model }) => !model) && cliNames.every((name) => backups.some(({ runWith }) => runWith === name));
  if (isAny) return "the other AI takes over";
  return `${backups.map(({ runWith, model }) => (model ? engineName({ runWith, model }) : toolNames[runWith])).join(", then ")}`;
}

/** Asks what happens when a usage limit is reached. */
export function limitQuestion(now: Config["backups"], isSet: boolean, ready?: CliName[]): Decision {
  const names = cliNames.map((name) => toolNames[name]).join(" and ");
  const missing = cliNames.filter((name) => notReady(name, ready));
  const choices = [
    { id: "switch", label: `The other AI takes over${missing.length > 0 ? `, once you have installed ${missing.map((name) => toolNames[name]).join(" and ")} and signed in` : ""}`, is: "the other AI takes over", why: "A run then does not have to wait." },
    { id: "ask", label: "agentx asks you", is: "agentx asks you", why: "" },
    { id: "pause", label: "The run pauses, and you go on with it later", is: "the run pauses", why: "" },
  ];
  const current = isSet ? describeBackups(now) : undefined;
  const first = current === undefined ? choices[0]! : (choices.find(({ is }) => is === current) ?? { id: "now", label: `As it is now: ${current}`, why: "" });
  return {
    title: "What should happen when a usage limit is reached?",
    body: `This is about the limits of your plans with ${names}. What an agent has done so far always stays. If the other AI takes over, both get to see the code of this project.${experimentalNote(...Object.values(toolNames))}`,
    options: [
      { id: first.id, label: first.label, recommended: { why: current === undefined ? first.why : "You chose this before." } },
      ...choices.filter(({ id }) => id !== first.id).map(({ id, label }) => ({ id, label })),
    ],
  };
}

/** The answer that stands for a setting. "now" is one that the user wrote in another way. */
export const limitAnswer = (setting: IfLimitReached): string => (!setting ? "ask" : setting.length === 0 ? "pause" : describeBackups(backupsIn(setting)) === describeBackups(backupsIn(anyOther!)) ? "switch" : "now");

/** The setting for an answer to that. */
export const limitSetting = (answer: string, now: IfLimitReached): IfLimitReached => (answer === "now" ? now : answer === "ask" ? undefined : answer === "pause" ? [] : anyOther);
