import { agentFile, configFile, trySetup, type Config, type SetupChange } from "./config.js";
import { labelOf } from "./agents.js";
import { labelled } from "./experimental.js";
import { engineName } from "./limits.js";
import { toolNames } from "./models/names.js";
import type { CliName } from "./models/provider.js";
import { plainly } from "./safeguards.js";
import { isBuiltIn, UserError } from "./types.js";

// A change to the setup of a project that comes in through another AI tool. The user reads what it does before they agree,
// and what makes agentx less careful is said in words, because a value alone does not show that.

export interface Proposal {
  /** What will be different, in one line for the user to confirm. */
  about: string;
  save(): Promise<void>;
}

/** A change to what agentx keeps about a project on this computer, and not in the project's own files. */
export interface OwnChange {
  /** What it does, in a few words. */
  difference: string;
  /** What it lets through that was not so before. */
  less?: string;
  save(): Promise<void>;
}

/** Finds out what a change would do. Nothing is saved yet. */
export async function propose(repoRoot: string, project: string, change: SetupChange, own: OwnChange[] = []): Promise<Proposal> {
  const { before, after, save } = await trySetup(repoRoot, change);
  const names = [...new Set([...Object.keys(before.written), ...Object.keys(after.written)])];
  const differences = names.flatMap((name) => {
    const [was, now] = [before.written[name], after.written[name]].map((value) => (value === undefined ? "not set" : JSON.stringify(value)));
    return was === now ? [] : [`${name}: ${was} → ${now}`];
  });
  const { agent } = change;
  if (agent && before.files[agent.name] !== agent.file) {
    const did = agent.file === null ? "removed" : agent.name in before.files ? "changed" : "new";
    differences.push(`${agentFile(agent.name)}: ${did}${agent.file === null ? "" : ", with the text given as agentFile"}`);
  }
  differences.push(...own.map(({ difference }) => difference));
  if (differences.length === 0) throw new UserError("Everything is like that already.");
  const less = [...new Set([...own.flatMap(({ less = [] }) => less), ...lessCareful(before.config, after.config)])];
  return {
    about: [`Setup of ${project}`, ...differences, ...(less.length > 0 ? [`LESS CAREFUL THAN NOW: ${less.join("; ")}`] : [])].map(oneLine).join(" | "),
    save: async () => {
      // One that lets agentx into the project has to come after its settings.
      await save();
      for (const one of own) await one.save();
    },
  };
}

const oneLine = (text: string) => text.replace(/\s*\n\s*/g, " ⏎ ").replace(/[\p{Cc}\p{Cf}\s]+/gu, " ").trim();

export const everybodyReads = "everybody who can read the repository can read your ideas and plans";

/** What a change lets agents do, lets through, or gives to others, that was not so before. */
export function lessCareful(was: Config, now: Config): string[] {
  const added = <T>(before: readonly T[], after: readonly T[]) => after.filter((one) => !before.includes(one));
  const [before, after] = [was.autoMerge, now.autoMerge];
  const most = (lines: number | null) => lines ?? Infinity;
  const steps = (config: Config) => config.steps.map(({ id }) => id);
  const kept = now.steps.filter(({ id }) => steps(was).includes(id));
  const commandOf = (config: Config, id: string) => config.steps.flatMap((step) => (step.id === id && "command" in step && step.command ? [step.command] : []))[0];
  const see = (config: Config): CliName[] => [...Object.values(config.agents).map(({ runWith }) => runWith), ...(config.backups ?? []).map(({ runWith }) => runWith)];
  const agents = Object.entries(now.agents);
  return [
    ...(was.sandbox.enabled && !now.sandbox.enabled ? ["commands run with your normal access and not in the sandbox. Only a safety check of the AI tool looks at those of agents first"] : []),
    ...added(was.sandbox.allowedDomains, now.sandbox.allowedDomains).map((domain) => `the commands of agents can reach ${domain}`),
    ...added(was.sandbox.allowWrite, now.sandbox.allowWrite).map((folder) => `the commands of agents can write to ${folder}`),
    ...added(was.sandbox.allowRead, now.sandbox.allowRead).map((folder) => `the commands of agents can read ${folder}`),
    ...(now.setupCommand && now.setupCommand !== was.setupCommand ? [`the setup command runs with your normal access: ${now.setupCommand}`] : []),
    ...(now.testCommand && now.testCommand !== was.testCommand ? [`your tests count as passed when this succeeds: ${now.testCommand}`] : []),
    ...now.steps.flatMap(({ id, label }) => (!steps(was).includes(id) && commandOf(now, id) ? [`a new check, ${label}, runs this command: ${commandOf(now, id)}`] : [])),
    ...(now.coverageCommand && now.coverageCommand !== was.coverageCommand ? [`large runs measure your tests with this command: ${now.coverageCommand}`] : []),
    ...agents.flatMap(([name, { tools }]) => added(was.agents[name]?.tools ?? [], tools).map((tool) => `${labelOf(name)} can ${tool === "web" ? "read the web" : "run commands"}`)),
    ...now.steps.flatMap((step) => {
      const old = was.steps.find(({ id }) => id === step.id);
      return "changes" in step ? added(old && "changes" in old ? old.changes : [], step.changes).map((pattern) => `${step.label} can change ${pattern}`) : [];
    }),
    ...agents.filter(([name, { replaceRole }]) => isBuiltIn(name) && replaceRole && !was.agents[name]?.replaceRole).map(([name]) => `the job that agentx gives the ${labelOf(name).toLowerCase()} is replaced`),
    // Nothing here can tell whether the new text is as strict as the old one.
    ...agents.filter(([name, { text, replaceRole }]) => was.agents[name] && was.agents[name].text !== text && (!replaceRole || was.agents[name].replaceRole)).map(([name]) => `${labelOf(name)} follows other instructions than now`),
    ...was.steps.filter(({ id }) => !steps(now).includes(id)).map(({ label }) => `the step ${label} is gone`),
    ...kept.flatMap(({ id, label }) => (commandOf(was, id) !== commandOf(now, id) ? [`${label} runs another command: ${commandOf(now, id) ?? "none"}`] : [])),
    ...(now.coverageTarget < was.coverageTarget ? [`tests have to run only ${now.coverageTarget}% of the new lines`] : []),
    ...(now.tokenMargin > was.tokenMargin ? [`a run can go ${now.tokenMargin}% past its estimate before you are asked`] : []),
    ...added(before.sizes, after.sizes).map((size) => `${size} runs could go through without you`),
    ...(most(after.maxChangedLines) > most(before.maxChangedLines) ? [`${after.maxChangedLines === null ? "any number of" : `up to ${after.maxChangedLines}`} changed lines could go through without you`] : []),
    ...(after.newDependencies && !before.newDependencies ? ["new packages could go through without you"] : []),
    ...added(after.alwaysAsk, before.alwaysAsk).map((pattern) => `a change to ${plainly(pattern)} no longer waits for you`),
    ...(was.backlog === "local" && now.backlog === "repository" ? [everybodyReads] : []),
    ...[...new Set(added(see(was), see(now)))].map((name) => `${labelled(toolNames[name])} gets to see the code`),
  ];
}

/** The setup of a project, as the user would look it up. */
export async function setupText(repoRoot: string, agent?: string): Promise<string> {
  const { before } = await trySetup(repoRoot, {});
  const { config, written, files } = before;
  if (agent !== undefined) {
    const settings = config.agents[agent];
    if (!settings && !(agent in files)) throw new UserError(`There is no agent called "${agent}". There are: ${Object.keys(config.agents).join(", ")}.`);
    const file = files[agent];
    return [settings && `${labelOf(agent)} works with ${engineName(settings)}, effort ${settings.effort}.`, file === undefined ? `It has no file ${agentFile(agent)} yet.` : `${agentFile(agent)}:\n${file.replace(/^/gm, "    ")}`].filter(Boolean).join("\n");
  }
  const { agents, steps, unfinished, backups, ...rest } = config;
  return [
    `${configFile}, as it is written:\n${JSON.stringify(written, null, 2)}`,
    `All settings with their defaults:\n${JSON.stringify(rest, null, 2)}`,
    `If a usage limit is reached: ${backups === undefined ? "agentx asks" : backups.length === 0 ? "the run pauses" : backups.map(({ runWith, model }) => [runWith, model].filter(Boolean).join(" ")).join(", then ")} (ifLimitReached)`,
    `Steps: ${steps.map(({ label }) => label).join(", ")}`,
    `Agents:\n${Object.entries(agents).map(([name, settings]) => `- ${name}: ${engineName(settings)}${settings.hasFile ? `, has ${agentFile(name)}` : ""}`).join("\n")}`,
    ...(unfinished.length > 0 ? [`Left out because they have no text yet: ${unfinished.join(", ")}`] : []),
  ].join("\n\n");
}

/** What can be set, for an AI that changes the setup for the user. */
export const setupHelp = `What each setting in ${configFile} is:
- checks: commands that have to pass, as [{"name": "Lint", "command": "npm run lint", "after": "build"}]
- setupCommand, testCommand, coverageCommand: in place of what agentx finds. The last one writes LCOV to agentx-coverage.lcov
- coverageTarget: percent of the new lines that tests have to run in a large run
- tokenMargin: percent a run may go past its estimate before agentx asks
- builders: how many work on the tasks of a run at the same time, 1 to 8
- baseBranch, mergeMethod (squash, merge, rebase), gitlabServer
- backlog: "repository" keeps open ideas on the branch agentx/backlog, "local" only on this machine. Nothing goes to the branch before the user has agreed to that once
- memory, docs: true or false
- testFirst: true writes the tests before the code unless the planner chooses to build first for a change, and agentx checks that they fail first and pass afterwards. false turns that off for every run
- runWith and models: by agent, such as {"default": "claude", "reviewer": "codex"} and {"builder": "opus"}. Models can be opus, sonnet, haiku, or a full name
- ifLimitReached: what takes over at a usage limit, such as ["codex", {"runWith": "claude", "model": "sonnet"}]. [] pauses, and without it agentx asks
- sandbox: {"enabled": false, "allowedDomains": [], "allowWrite": [], "allowRead": []}. Off, commands run normally and the AI tool's safety check looks at those of agents first. On, they are strictly limited to the project, and the lists open more
- autoMerge: the safeguards, as {"mode": "off" or "practice", "sizes": ["small"], "maxChangedLines": 200 or null, "newDependencies": false, "alwaysAsk": ["src/login/**"]}. agentx cannot merge without the user yet. Practice mode says what it would have done

An agent has the file ${agentFile("<name>")}. The name of a built-in agent changes that one, and any other name adds one. It is markdown that says in plain words what the agent does or has to follow, below optional settings:
---
after: test            # for an added agent: the step it follows
model: opus
runWith: claude        # or codex
effort: medium         # low, medium, high
tools: []              # commands, web
changes: ["docs/**"]   # for an added agent: files it may change. Without this it only reads
replaceRole: false     # for a built-in agent: the text replaces its job
---`;
