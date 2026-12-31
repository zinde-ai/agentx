import { createHash } from "node:crypto";
import { chmod, mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir, userInfo } from "node:os";
import { dirname, join } from "node:path";
import { z } from "zod";
import { readAgentFile, withSettings } from "./agent-file.js";
import { builtIns, labelOf } from "./agents.js";
import type { Backup } from "./limits.js";
import { modelFor } from "./models/names.js";
import { cliNames, type CliName, type Effort, type Tool } from "./models/provider.js";
import { safeguardsSchema, type Rules } from "./safeguards.js";
import { orderSteps, type OwnStep, type Step } from "./steps.js";
import { builtInAgents, isBuiltIn, UserError, type BuiltInAgent } from "./types.js";

export const configFile = "agentx.config.json";
/** One markdown file per agent. A built-in agent's name changes that agent, and any other name adds one. */
export const agentsFolder = ".agentx/agents";

/** Whether a file in the repository decides how agentx works there. */
export const isSetupFile = (path: string) => path === configFile || path.startsWith(".agentx/");

/** One optional setting for each built-in agent. */
const forEachAgent = <T extends z.ZodType>(setting: T) =>
  ({
    spec: setting,
    "plan-reviewer": setting,
    planner: setting,
    builder: setting,
    tester: setting,
    "docs-writer": setting,
    reviewer: setting,
    "security-reviewer": setting,
    memory: setting,
    question: setting,
  }) satisfies Record<BuiltInAgent, T>;

const cliSchema = z.enum(cliNames);

export const configSchema = z.strictObject({
  /** Branch that runs start from and merge into. Defaults to the branch you are on. */
  baseBranch: z.string().optional(),
  /** Overrides for the commands that the spec agent finds. */
  setupCommand: z.string().optional(),
  testCommand: z.string().optional(),
  /** Runs the tests and writes a coverage report. Large runs use it in place of the tester's own command. */
  coverageCommand: z.string().optional(),
  /** How many percent of the new lines the tests have to run in a large run. */
  coverageTarget: z.number().min(0).max(100).default(80),
  /** How many percent a run may go past its token estimate before agentx asks. */
  tokenMargin: z.number().min(0).default(50),
  /** How many builders may work on the tasks of one run at the same time. */
  builders: z.number().int().min(1).max(8).default(3),
  mergeMethod: z.enum(["squash", "merge", "rebase"]).default("squash"),
  /** The user's own GitLab server, by its name on the web. Only needed when the address of origin does not show it. */
  gitlabServer: z
    .string()
    .regex(/^\w[\w.-]*$/, "Write only the server's name, such as git.example.com")
    .optional(),
  /** Where the open ideas with their plans and tasks are kept: on a branch of the repository, or only on this machine. */
  backlog: z.enum(["repository", "local"]).default("repository"),
  /** Whether runs leave notes in the repository for later ones, and read them. */
  memory: z.boolean().default(true),
  /** Whether a docs writer updates the documentation in every run. */
  docs: z.boolean().default(true),
  /** Whether tests are written before the code, when the planner finds that order right for the run. agentx then checks that they fail first, and pass after the build. False turns it off for every run. */
  testFirst: z.boolean().default(true),
  sandbox: z
    .strictObject({
      /** Whether commands run in the sandbox. Without it, the AI tool's own safety check looks at each command of an agent. */
      enabled: z.boolean().default(false),
      /** Hosts that agents' commands may reach, on top of the package registries. */
      allowedDomains: z.array(z.string()).default([]),
      /** Folders outside the run's worktree that agents' commands may write to. */
      allowWrite: z.array(z.string()).default([]),
      /** Folders in the home folder that agents' commands may read, on top of the ones with the user's tools. */
      allowRead: z.array(z.string()).default([]),
    })
    .prefault({}),
  /** Which installed AI tool runs each agent. The default also counts for the user's own agents. */
  runWith: z.strictObject({ default: cliSchema.default("claude"), ...forEachAgent(cliSchema.optional()) }).prefault({}),
  /** Short names such as "opus" mean the newest model of that kind. With Codex they mean the OpenAI model that comes closest. */
  models: z.strictObject(forEachAgent(z.string().optional())).prefault({}),
  /**
   * What takes over when an agent's AI tool is used up, in the order in which it is tried. Each one gets to see the code.
   * Without this, agentx asks. With an empty list, the run pauses.
   */
  ifLimitReached: z.array(z.union([cliSchema, z.strictObject({ runWith: cliSchema, model: z.string().optional() })])).optional(),
  /** Commands that must succeed before a change is merged, such as a linter. */
  checks: z
    .array(z.strictObject({ name: z.string().min(1), command: z.string().min(1), after: z.string().default("build") }))
    .default([]),
  /** What has to be true before a change could be merged without asking the user. */
  autoMerge: safeguardsSchema.prefault({}),
});

type Written = z.input<typeof configSchema>;

/** What a new settings file has in it, so that the user sees what they can change. Settings without a default are not in it. */
const defaults = configSchema.parse({});

/** Whether a setting says something else than its default, so that somebody must have chosen it. */
const isChosen = (settings: z.infer<typeof configSchema>, name: string) => JSON.stringify(settings[name as keyof Written]) !== JSON.stringify(defaults[name as keyof Written]);

// The settings at the top of an agent's file.
const agentSchema = z.strictObject({
  runWith: cliSchema.optional(),
  model: z.string().optional(),
  effort: z.enum(["low", "medium", "high"]).optional(),
  tools: z.array(z.enum(["commands", "web"])).default([]),
});
const builtInSchema = agentSchema.extend({
  /** Uses the text in place of the built-in role, instead of adding to it. */
  replaceRole: z.boolean().default(false),
});
/** It works in the user's own folder, where a command could change something. */
const questionSchema = builtInSchema.extend({
  tools: z.array(z.enum(["web"], { error: "The question agent only reads, so it can have no tool other than web" })).default([]),
});
const ownSchema = agentSchema.extend({
  after: z.string().default("test"),
  /** Patterns of the files it may change. */
  changes: z.array(z.string().min(1)).default([]),
});

export interface AgentSettings {
  /** The AI tool it runs on. */
  runWith: CliName;
  model: string;
  effort: Effort;
  /** On top of the tools that its job gives it. */
  tools: Tool[];
  /** What the user wrote about its job. */
  text: string;
  /** Whether that text stands in for a built-in agent's role. */
  replaceRole: boolean;
  /** Whether the user has a file for it. */
  hasFile: boolean;
}

export interface Config extends Omit<z.infer<typeof configSchema>, "models" | "runWith" | "checks" | "ifLimitReached"> {
  defaultRunWith: CliName;
  /** What takes over when an AI tool is used up. Not there when the user wants to be asked. */
  backups?: Backup[];
  /** By name, the built-in ones first. */
  agents: Record<string, AgentSettings>;
  /** Every step of a run, in order. */
  steps: (Step | OwnStep)[];
  /** The user's agents without any text yet. They are left out of runs. */
  unfinished: string[];
}

/** Puts the settings together. Agent files are given as their text, by the agent's name. */
export function parseConfig(value: unknown, files: Record<string, string> = {}): Config {
  const { models, runWith: clis, checks, ifLimitReached, ...settings } = parseWith(configSchema, value, configFile);
  const agents: Config["agents"] = {};
  for (const name of builtInAgents) {
    const file = files[name];
    const { text, settings: header } = readFileOf(name, file ?? "");
    const parsed = parseWith(name === "question" ? questionSchema : builtInSchema, header, agentFile(name));
    const { model = models[name] ?? builtIns[name].model, effort = builtIns[name].effort, runWith = clis[name] ?? clis.default, ...rest } = parsed;
    if (rest.replaceRole && !text) throw new UserError(`${agentFile(name)} replaces the role of this agent, but has no text.`);
    agents[name] = { runWith, model: modelFor(runWith, model), effort, ...rest, text, hasFile: file !== undefined };
  }

  const own: OwnStep[] = checks.map(({ name, command, after }) => ({ id: checkId(name), label: name, kind: "command", after, command, changes: [] }));
  const unfinished: string[] = [];
  for (const name of Object.keys(files).filter((name) => !isBuiltIn(name)).sort()) {
    if (name !== idOf(name)) throw new UserError(`Rename ${agentFile(name)}: use only small letters, numbers, and dashes, such as ${idOf(name) || "my-agent"}.md.`);
    const { text, settings: header } = readFileOf(name, files[name]!);
    const { after, changes, model = "opus", effort = "medium", runWith = clis.default, tools } = parseWith(ownSchema, header, agentFile(name));
    if (!text) {
      unfinished.push(name);
      continue;
    }
    agents[name] = { runWith, model: modelFor(runWith, model), effort, tools, text, replaceRole: false, hasFile: true };
    own.push({ id: name, label: labelOf(name), kind: "agent", after, changes });
  }
  for (const [index, { id, label }] of own.entries()) {
    if (isReserved(id) || isBuiltIn(id)) throw new UserError(`"${label}" is a name that agentx uses itself. Choose another one.`);
    if (own.findIndex((other) => other.id === id) !== index) throw new UserError(`Two steps are called "${label}". Give one another name.`);
  }
  const backups = ifLimitReached && backupsIn(ifLimitReached);
  return { ...settings, defaultRunWith: clis.default, ...(backups && { backups }), agents, steps: orderSteps(own, settings), unfinished };
}

/** Both ways to write what takes over mean the same. */
export const backupsIn = (list: NonNullable<z.infer<typeof configSchema>["ifLimitReached"]>): Backup[] => list.map((one) => (typeof one === "string" ? { runWith: one } : one));

function checkId(name: string): string {
  const id = idOf(name);
  if (!id) throw new UserError(`${configFile} has a check called "${name}". A name needs letters or numbers.`);
  return id;
}

/** What a copy of the settings file asks for before a merge. Throws when that is not clear. */
export function rulesIn(text: string): Rules {
  const value = readJson(text);
  const settings = parseWith(configSchema, value, configFile);
  const { checks, autoMerge } = settings;
  return {
    // A new file has the defaults in it, and nobody has asked for those.
    ...(isChosen(settings, "autoMerge") && { safeguards: autoMerge }),
    commands: checks.map(({ name, command }) => ({ id: checkId(name), label: name, command })),
  };
}

/** Names of steps, gates, and speakers. A built-in agent's name is not one of these, because its file can be edited. */
export const isReserved = (id: string) => ["agentx", "you", "plan", "first-tests", "build", "test", "tests", "acceptance", "coverage-target", "review", "second-review", "merge"].includes(id);

/** The AI tools that the agents run on. */
export const clisOf = ({ agents }: Pick<Config, "agents">): CliName[] => cliNames.filter((name) => Object.values(agents).some(({ runWith }) => runWith === name));

/** Turns a name into one that works in a file name, such as security-check. */
export const idOf = (name: string) => (name.toLowerCase().match(/[a-z0-9]+/g) ?? []).join("-");

export const agentFile = (name: string) => `${agentsFolder}/${name}.md`;

function parseWith<T>(schema: z.ZodType<T>, value: unknown, file: string): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new UserError(`${file} is not valid:\n${z.prettifyError(result.error)}`);
  return result.data;
}

function readFileOf(name: string, file: string) {
  try {
    return readAgentFile(file);
  } catch (error) {
    throw new UserError(`The settings at the top of ${agentFile(name)} are not valid: ${(error as Error).message.trim()}`);
  }
}

export async function loadConfig(repoRoot: string): Promise<Config> {
  return parseConfig(readJson(await readSettings(repoRoot)), await readAgentFiles(repoRoot));
}

/** The settings file as it is on the disk. Empty settings when there is none. */
export const readSettings = async (repoRoot: string) => (await readOptional(join(repoRoot, configFile))) ?? "{}";

const textOf = (settings: Record<string, unknown>, indent: string | number = 2) => `${JSON.stringify(settings, null, indent)}\n`;

/** Saves settings in the way that the file is written already. */
const writeSettings = (repoRoot: string, settings: Record<string, unknown>, before = "") => replaceFile(join(repoRoot, configFile), textOf(settings, /^\t/m.test(before) ? "\t" : 2));

function readJson(text: string): Record<string, unknown> {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    throw new UserError(`${configFile} is not valid JSON: ${(error as Error).message}`);
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new UserError(`${configFile} has to hold settings between { and }.`);
  // Not a setting any more. agentx once wrote it into new files, and those still have to work.
  const { contextMode, ...settings } = value as Record<string, unknown>;
  return settings;
}

/** A name for a new check that no step has yet, such as "Lint" for "npm run lint". */
function nameForCheck(command: string, taken: string[]): string {
  const words = command.match(/[\w-]+/g) ?? [];
  const script = /\brun\s+([\w-]+)/.exec(command)?.[1] ?? words.slice(0, 2).join(" ");
  const name = labelOf(idOf(script) || "check");
  const isFree = (name: string) => !isReserved(idOf(name)) && !isBuiltIn(idOf(name)) && !taken.some((other) => idOf(other) === idOf(name));
  if (isFree(name)) return name;
  for (let number = 1; ; number++) if (isFree(`Check ${name}${number > 1 ? ` ${number}` : ""}`)) return `Check ${name}${number > 1 ? ` ${number}` : ""}`;
}

/** Adds commands that have to pass to those that the user has. Each gets a name that no step has yet. */
export function withChecks(commands: { command: string; name?: string }[], { steps }: Pick<Config, "steps">, { checks = [] }: SettingsChange): NonNullable<SettingsChange["checks"]> {
  const all = [...checks];
  for (const { command, name } of commands) {
    if (all.some((check) => check.command === command)) continue;
    const taken = [...all.map(({ name }) => name), ...steps.map(({ id }) => id)];
    const isFree = name !== undefined && !taken.some((other) => idOf(other) === idOf(name));
    all.push({ name: isFree ? name : nameForCheck(command, taken), command });
  }
  return all;
}

/** The settings that agentx changes for the user. Everything else in the file stays as it is. */
export type SettingsChange = Partial<Written>;

/** The settings as the user wrote them, without what agentx fills in. */
export const writtenSettings = async (repoRoot: string) => readJson(await readSettings(repoRoot)) as SettingsChange;

/** Only the settings that are not at their default. */
export async function chosenSettings(repoRoot: string): Promise<SettingsChange> {
  const written = await writtenSettings(repoRoot);
  const settings = parseWith(configSchema, written, configFile);
  return Object.fromEntries(Object.entries(written).filter(([name]) => isChosen(settings, name)));
}

/** Changes some of the settings, and leaves the file alone if that would break it. A new file also gets the defaults. */
export async function changeSettings(repoRoot: string, how: (config: Config, value: SettingsChange) => SettingsChange): Promise<Config> {
  const text = await readOptional(join(repoRoot, configFile));
  const value = text === undefined ? { ...defaults } : readJson(text);
  const files = await readAgentFiles(repoRoot);
  const next = { ...value, ...how(parseConfig(value, files), value as SettingsChange) };
  const config = parseConfig(next, files);
  await writeSettings(repoRoot, next, text);
  return config;
}

/** Changes settings in an agent's own file, and leaves it alone if that would break it. */
export async function changeAgent(repoRoot: string, name: string, change: Record<string, string>): Promise<void> {
  const files = await readAgentFiles(repoRoot);
  const text = withSettings(files[name] ?? "", change);
  parseConfig(readJson(await readSettings(repoRoot)), { ...files, [name]: text });
  await replaceFile(join(repoRoot, agentFile(name)), text);
}

/** A change to the settings file, to the file of one agent, or to both. */
export interface SetupChange {
  /** Each one takes the place of the setting with this name. Null takes it out, so that the default counts. */
  settings?: Record<string, unknown>;
  /** The whole text of the agent's file. Null removes it. */
  agent?: { name: string; file: string | null };
}

/** The setup as it is, and as it would be with a change. Throws when that would not work. */
export async function trySetup(repoRoot: string, { settings = {}, agent }: SetupChange) {
  const text = await readOptional(join(repoRoot, configFile));
  const files = await readAgentFiles(repoRoot);
  const written = readJson(text ?? "{}");
  const next = Object.fromEntries(Object.entries({ ...written, ...settings }).filter(([, value]) => value !== null));
  const nextFiles = { ...files };
  if (agent) {
    if (agent.name !== idOf(agent.name)) throw new UserError(`Use only small letters, numbers, and dashes in the name of an agent, such as ${idOf(agent.name) || "my-agent"}.`);
    if (agent.file !== null) nextFiles[agent.name] = agent.file;
    else if (agent.name in files) delete nextFiles[agent.name];
    else throw new UserError(`There is no file ${agentFile(agent.name)}.`);
  }
  return {
    before: { written, files, config: parseConfig(written, files) },
    after: { written: next, files: nextFiles, config: parseConfig(next, nextFiles) },
    save: async () => {
      if (Object.keys(settings).length > 0) await writeSettings(repoRoot, text === undefined ? { ...defaults, ...next } : next, text);
      if (!agent) return;
      const path = join(repoRoot, agentFile(agent.name));
      if (agent.file === null) return rm(path);
      await mkdir(dirname(path), { recursive: true });
      await replaceFile(path, agent.file);
    },
  };
}

/** Write then rename, so a crash never leaves half a file. */
async function replaceFile(path: string, text: string) {
  await writeFile(`${path}.tmp`, text);
  await rename(`${path}.tmp`, path);
}

export async function readAgentFiles(repoRoot: string): Promise<Record<string, string>> {
  const folder = join(repoRoot, agentsFolder);
  const names = (await readdir(folder).catch(() => [])).filter((file) => file.endsWith(".md"));
  return Object.fromEntries(await Promise.all(names.map(async (file) => [file.slice(0, -3), await readFile(join(folder, file), "utf8")])));
}

async function readOptional(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

/** Makes sure that a file of the setup is there for the user to edit. Returns its full path. */
export async function prepareSetupFile(repoRoot: string, file: string): Promise<string> {
  const path = join(repoRoot, file);
  await mkdir(dirname(path), { recursive: true });
  const start = file === configFile ? textOf(defaults) : agentTemplate(file.slice(agentsFolder.length + 1, -".md".length));
  await writeFile(path, start, { flag: "wx" }).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "EEXIST") throw error;
  });
  return path;
}

function agentTemplate(name: string): string {
  if (isBuiltIn(name)) {
    return `---
# Remove the # in front of a setting to use it.
# model: opus
# runWith: codex        # the AI tool it runs on: claude, or codex (experimental)
# effort: high          # low, medium, or high
# tools: [web]          # lets this agent search and read the web
# replaceRole: true     # your text replaces the job below, instead of adding to it
---
<!--
Write your rules for the ${labelOf(name).toLowerCase()} below this comment, in plain words.
agentx ignores comments like this one. The job it has now:

${builtIns[name].role}
-->

`;
  }
  return `---
after: test             # the step it follows: plan, build, test, review, or one of your own
model: opus
# runWith: codex        # the AI tool it runs on: claude, or codex (experimental)
# effort: high          # low, medium, or high
# tools: [commands]     # commands: run commands. web: search and read the web
# changes: ["docs/**"]  # the files it may change. Without this it can only read
---
<!--
Write what ${labelOf(name)} does below this comment, in plain words. For example:

Check that every page works with the keyboard alone, and that images have a description.

agentx ignores comments like this one, and leaves this agent out until it has text.
-->

`;
}

/** Runs and worktrees live here, outside the repository, so they never show up in it. */
export const agentxHome = () => process.env.AGENTX_HOME ?? join(homedir(), ".agentx");

/** Makes that folder, and closes it to other people on this computer. It has the code, the plans, and what programs printed. */
export async function openHome(): Promise<void> {
  await mkdir(agentxHome(), { recursive: true, mode: 0o700 });
  // One that the user has chosen can be shared on purpose.
  if (!process.env.AGENTX_HOME) await chmod(agentxHome(), 0o700).catch(() => undefined);
}

/**
 * Where a run's commands keep temporary files, which include sockets. A socket's path can have about 100 characters on macOS, and
 * the run's own folder can take most of them. The Claude CLI keeps things of its own beside those files, so it gets another folder,
 * and only the part for commands is open to them. With more than 44 characters it would quietly take another one, and a home folder
 * can already have half of that.
 */
export function tempFolders(runDir: string) {
  const name = createHash("sha256").update(runDir).digest("hex").slice(0, 10);
  return { temp: join(agentxHome(), "tmp", name), claudeTemp: join("/tmp", `agentx-${userInfo().uid}`, name) };
}
