import { describeBackups, limitAnswer, limitQuestion, limitSetting, type IfLimitReached } from "./ai-choice.js";
import { backupsIn, changeSettings, chosenSettings, configFile, withChecks, type Config, type SettingsChange } from "./config.js";
import { labelled } from "./experimental.js";
import { filesMatching } from "./git.js";
import { hintFor } from "./hints.js";
import { toolNames } from "./models/names.js";
import { cliNames, type CliName } from "./models/provider.js";
import type { Answer, Decision } from "./pipeline.js";
import { plainly, type Safeguards } from "./safeguards.js";
import { sizeLabels } from "./size.js";
import { filesText, type FoundCommand, type Survey } from "./survey.js";
import { runSizes } from "./types.js";

// What the setup shows and asks, and what the answers mean. How it looks is in ui/setup.tsx.

/** Everything that the setup knows about a project. */
export interface SetupStart {
  survey: Survey;
  config: Config;
  /** The settings that are not at their default. */
  settings: SettingsChange;
  /** The AI tools that can be used. */
  tools: CliName[];
  /** How many files each protected pattern stands for. */
  guarded: Record<string, number>;
  /** Set while the user has not said yet whether their ideas may go to the repository. */
  isUndecided?: boolean;
}

export interface SetupChoices {
  runWith: CliName;
  /** What takes over when an AI tool is used up. Not there when agentx has to ask. */
  ifLimitReached?: IfLimitReached;
  /** Not there when each run has to find it out. */
  testCommand?: string;
  /** Commands that have to pass. */
  checks: string[];
  safeguards: Safeguards;
  /** What the user has answered about the settings that are only asked one by one. */
  others: Partial<Others>;
}

/** The settings that the screen leaves out, because the defaults suit most projects. */
interface Others extends Pick<Config, "testFirst" | "docs" | "memory" | "backlog" | "builders" | "tokenMargin" | "mergeMethod"> {
  isStrict: boolean;
}

export async function readSetup(repoRoot: string, config: Config, survey: Survey, tools: CliName[]): Promise<SetupStart> {
  const settings = await chosenSettings(repoRoot);
  const count = async (pattern: string) => [pattern, (await filesMatching(repoRoot, pattern).catch(() => [])).length] as const;
  const guarded = Object.fromEntries(await Promise.all(config.autoMerge.alwaysAsk.map(count)));
  return { survey, config, settings, tools, guarded };
}

/** What is chosen before the user says anything: what they have now, or else what agentx recommends. */
export function firstChoices({ survey, config, settings, tools }: SetupStart): SetupChoices {
  const { autoMerge } = config;
  return {
    runWith: settings.runWith?.default ?? (tools.includes("claude") ? "claude" : (tools[0] ?? "claude")),
    ifLimitReached: settings.ifLimitReached,
    testCommand: config.testCommand ?? survey.tests,
    checks: (settings.checks ?? survey.checks).map(({ command }) => command),
    safeguards: settings.autoMerge ? autoMerge : { ...autoMerge, alwaysAsk: survey.areas.map(({ pattern }) => pattern) },
    others: {},
  };
}

interface Asked {
  id: string;
}
/** One answer out of several. */
export interface ChooseQuestion extends Asked {
  kind: "choose";
  decision: Decision;
  take(answer: Answer): Partial<SetupChoices>;
}
/** Any number of answers. */
export interface TickQuestion extends Asked {
  kind: "tick";
  title: string;
  body: string;
  items: TickItem[];
  ticked: string[];
  /** What the user can add. */
  adds: { what: "command" | "area"; label: string; placeholder: string };
  take(ticked: string[]): Partial<SetupChoices>;
}
export interface TickItem {
  /** What is saved. */
  id: string;
  /** What the user sees, when that is not the same. */
  label?: string;
  note: string;
}
export type SetupQuestion = ChooseQuestion | TickQuestion;

/** One line of the setup's screen: what counts now, and the question that changes it. */
export interface SetupLine {
  id: string;
  text: string;
  question: SetupQuestion;
}

/** What the setup shows, going by the choices so far. */
export function linesOf(start: SetupStart, choices: SetupChoices): SetupLine[] {
  const { tools } = start;
  const { runWith, ifLimitReached, testCommand, checks, safeguards } = choices;
  const line = (text: string, question: SetupQuestion) => ({ id: question.id, text, question });
  return [
    line(`AI: ${toolNames[runWith]}${tools.includes(runWith) ? "" : ", once you have installed it and signed in"}`, toolQuestion(tools, runWith)),
    ...(tools.length > 1 ? [line(`At a usage limit: ${describeBackups(ifLimitReached && backupsIn(ifLimitReached))}`, limitsQuestion(start))] : []),
    line(`Tests: ${testCommand ?? "agentx looks for them in every run"}`, testQuestion(start, testCommand)),
    line(`Also has to pass: ${checks.join(", ") || "nothing else"}`, checksQuestion(start, choices)),
    line(`Practice merging: ${safeguards.mode === "practice" ? `on, for ${describeLimits(safeguards)}` : "off"}`, practiceQuestion(safeguards)),
    // The user has just answered these, so only what they changed, or what is not the default, is worth a line.
    ...otherSettings.flatMap(({ name, line: about, options }) => {
      const value = choices.others[name];
      return value === undefined || (value === options[0]!.value && value === savedOther(start, name) && !isOpen(start, name)) ? [] : [line(`${about}: ${options.find((option) => option.value === value)?.short ?? value}`, otherQuestion(start, choices, name))];
    }),
  ];
}

/** Every question of the setup, in order. What counts now is selected in each, so that enter keeps it. */
export function allQuestions(start: SetupStart, choices: SetupChoices): SetupQuestion[] {
  const { runWith, ifLimitReached, testCommand, safeguards } = choices;
  const keeping = (now: string, question: ChooseQuestion): ChooseQuestion => ({ ...question, decision: { ...question.decision, now } });
  const size = sizeChoices.find(({ sizes, maxChangedLines }) => sizes.join() === safeguards.sizes.join() && maxChangedLines === safeguards.maxChangedLines);
  return [
    keeping(runWith, toolQuestion(start.tools, runWith)),
    ...(start.tools.length > 1 ? [keeping(limitAnswer(ifLimitReached), limitsQuestion(start))] : []),
    keeping(testCommand ? `use ${testCommand}` : "none", testQuestion(start, testCommand)),
    checksQuestion(start, choices),
    ...otherSettings.map(({ name }) => otherQuestion(start, choices, name)),
    keeping(safeguards.mode, practiceQuestion(safeguards)),
    ...(safeguards.mode === "practice" ? [keeping(size?.id ?? "now", sizeQuestion(start, safeguards)), areasQuestion(start, safeguards)] : []),
  ];
}

interface OtherSetting<Name extends keyof Others = keyof Others> {
  name: Name;
  /** What it is called on the screen that shows all choices. */
  line: string;
  title: string;
  body: string;
  /** The default comes first. */
  options: { value: Others[Name]; label: string; short?: string }[];
}
const other = <Name extends keyof Others>(setting: OtherSetting<Name>) => setting as unknown as OtherSetting;
const onOrOff = (yes: string, no: string) => [
  { value: true, label: yes, short: "on" },
  { value: false, label: no, short: "off" },
];

/** The two ways to run commands. */
export const commandLevels = {
  title: "How should agents run commands in this project?",
  body: "Normal works like Claude Code does by itself. The check refuses what looks risky, but it does not look inside scripts and tests. Strict protects more, and some tools do not work in it, such as browsers on a Mac. Choose it for code that you do not trust.",
  normal: "Normal: with your tools and access, after the AI tool's safety check",
  strict: "Strict: in a sandbox that can write only in the project, and reach only package registries",
};

const otherSettings: OtherSetting[] = [
  other({
    name: "isStrict",
    line: "Commands",
    title: commandLevels.title,
    body: commandLevels.body,
    options: [
      { value: false, label: commandLevels.normal, short: "normal" },
      { value: true, label: commandLevels.strict, short: "strict" },
    ],
  }),
  other({
    name: "testFirst",
    line: "Tests before the code",
    title: "Should tests be written before the code?",
    body: "agentx then checks that they fail first, and pass after the build. The planner can still choose to build first when that suits a change better.",
    options: onOrOff("Yes, tests first unless the planner chooses otherwise", "No, always after the build. Small runs then get no new tests"),
  }),
  other({
    name: "docs",
    line: "Docs writer",
    title: "Should an agent keep your documentation up to date?",
    body: "It works in medium and large runs, if the project has documentation.",
    options: onOrOff("Yes", "No"),
  }),
  other({
    name: "memory",
    line: "Notes for later runs",
    title: "Should agentx remember decisions and lessons for later runs?",
    body: "It saves them as short notes in your repository. You see them before you merge.",
    options: onOrOff("Yes", "No"),
  }),
  other({
    name: "backlog",
    line: "Backlog",
    title: "Where should your open ideas and plans be kept?",
    body: "In the repository, agentx pushes each idea as soon as you have typed it. Everybody who can read the repository can read them too.",
    options: [
      { value: "repository", label: "In the repository, on a branch of their own", short: "in the repository" },
      { value: "local", label: "Only on this computer", short: "only on this computer" },
    ],
  }),
  other({
    name: "builders",
    line: "Builders at the same time",
    title: "How many builders may work on one run at the same time?",
    body: "More are faster when a plan has several tasks, and reach the limits of your plan sooner.",
    options: [3, 1, 2, 5, 8].map((value) => ({ value, label: value === 1 ? "1, so one task after the other" : `Up to ${value}` })),
  }),
  other({
    name: "tokenMargin",
    line: "Asks past the token estimate",
    title: "When should agentx ask you about a run that uses many tokens?",
    body: "Each plan comes with an estimate. agentx asks once a run is this far past it.",
    options: [50, 0, 25, 100, 200].map((value) => ({ value, label: value === 0 ? "As soon as it is past the estimate" : `At ${value}% over the estimate`, short: `at ${value}% over` })),
  }),
  other({
    name: "mergeMethod",
    line: "Merges",
    title: "How should a change be merged?",
    body: "You approve every merge. This is about what the history looks like afterwards.",
    options: [
      { value: "squash", label: "As one commit (squash)", short: "as one commit" },
      { value: "merge", label: "With all of its commits and a merge commit (merge)", short: "with a merge commit" },
      { value: "rebase", label: "With all of its commits in one line (rebase)", short: "by rebase" },
    ],
  }),
];

const savedOther = ({ config }: SetupStart, name: keyof Others) => (name === "isStrict" ? config.sandbox.enabled : config[name]);

/** Whether the user still has to say where their ideas are kept. Until then, they are only on this computer, whatever the settings say. */
const isOpen = ({ isUndecided }: SetupStart, name: keyof Others) => name === "backlog" && isUndecided === true;

/** Asks about one of them, with the value that counts now selected. */
function otherQuestion(start: SetupStart, { others }: SetupChoices, name: keyof Others): ChooseQuestion {
  const { title, body, options } = otherSettings.find((setting) => setting.name === name)!;
  const saved = savedOther(start, name);
  // A quick enter must not send ideas to the repository.
  const now = others[name] ?? (isOpen(start, name) ? "local" : saved);
  // The settings file can have a number that is not offered here.
  const all = options.some(({ value }) => value === saved) ? options : [...options, { value: saved, label: `${saved}, as it is now` }];
  return {
    id: name,
    kind: "choose",
    decision: { title, body, now: String(now), options: all.map(({ value, label }, index) => ({ id: String(value), label: index === 0 && !isOpen(start, name) ? `${label}. This is the default` : label })) },
    take: ({ id }) => ({ others: { ...others, [name]: all.find(({ value }) => String(value) === id)!.value } }),
  };
}

/** What to ask right after an answer, because it is no use without that. */
export const followUps = (start: SetupStart, { safeguards }: SetupChoices, answered: string): SetupQuestion[] =>
  answered === "practice" && safeguards.mode === "practice" ? [sizeQuestion(start, safeguards)] : answered === "sizes" ? [areasQuestion(start, safeguards)] : [];

function toolQuestion(tools: CliName[], current: CliName): ChooseQuestion {
  const best = tools.includes(current) ? current : tools[0]!;
  const ordered = [best, ...cliNames.filter((name) => name !== best)];
  return {
    id: "tool",
    kind: "choose",
    decision: {
      title: "Which AI should do the work?",
      options: ordered.map((name) => ({
        id: name,
        label: tools.includes(name) ? labelled(toolNames[name]) : `${labelled(toolNames[name])}, once you have installed it and signed in`,
        ...(name === best && { recommended: { why: "It is signed in on this computer." } }),
      })),
    },
    take: ({ id }) => ({ runWith: id as CliName }),
  };
}

function limitsQuestion({ config, settings, tools }: SetupStart): ChooseQuestion {
  return {
    id: "limits",
    kind: "choose",
    decision: limitQuestion(config.backups, settings.ifLimitReached !== undefined, tools),
    take: ({ id }) => ({ ifLimitReached: limitSetting(id, settings.ifLimitReached) }),
  };
}

function testQuestion({ survey, config }: SetupStart, chosen?: string): ChooseQuestion {
  const known = [...new Set([config.testCommand, survey.tests, chosen].flatMap((command) => command ?? []))];
  const why = config.testCommand ? "You use it now." : survey.tests ? "Found in your project. agentx runs it after every change." : "You named it.";
  return {
    id: "tests",
    kind: "choose",
    decision: {
      title: "How are your tests run?",
      options: [
        ...known.map((command, index) => ({ id: `use ${command}`, label: command, ...(index === 0 && { recommended: { why } }) })),
        { id: "none", label: "There are none, or I do not know", ...(known.length === 0 && { recommended: { why: "agentx found none here, and looks again in every run." } }) },
        { id: "other", label: "With another command", asksForText: true },
      ],
    },
    take: ({ id, text }) => ({ testCommand: id === "none" ? undefined : id === "other" ? text : id.slice("use ".length) }),
  };
}

function checksQuestion({ survey, settings }: SetupStart, { checks }: SetupChoices): TickQuestion {
  const known: FoundCommand[] = [...(settings.checks ?? []), ...survey.checks];
  const all = [...new Set([...known.map(({ command }) => command), ...checks])];
  return {
    id: "checks",
    kind: "tick",
    title: "What else has to pass before a merge?",
    body: "If one of them fails, the builder has to fix it first.",
    items: all.map((command) => ({ id: command, note: known.find((one) => one.command === command)?.name ?? "" })),
    ticked: checks,
    adds: { what: "command", label: "another command", placeholder: "A command, such as npm run lint" },
    take: (ticked) => ({ checks: ticked }),
  };
}

function practiceQuestion(safeguards: Safeguards): ChooseQuestion {
  return {
    id: "practice",
    kind: "choose",
    decision: {
      title: "Should agentx practise merging?",
      body: "You approve every merge, and that stays so. In practice mode, agentx also says if it would have merged a change by itself, and why.",
      options: [
        { id: "off", label: "No, only ask me", recommended: { why: "It keeps agentx simple. You can turn it on later under Safeguards." } },
        { id: "practice", label: "Yes, practise" },
      ],
    },
    take: ({ id }) => ({ safeguards: { ...safeguards, mode: id as Safeguards["mode"] } }),
  };
}

/** Larger runs change more lines, so the limit grows with them. */
const sizeChoices: (Pick<Safeguards, "sizes" | "maxChangedLines"> & { id: string; label: string })[] = [
  { id: "small", label: "Small ones, such as a text or a simple fix, up to 200 changed lines", sizes: ["small"], maxChangedLines: 200 },
  { id: "medium", label: "Small and medium ones, such as a feature, up to 500 changed lines", sizes: ["small", "medium"], maxChangedLines: 500 },
  { id: "any", label: "All of them", sizes: [...runSizes], maxChangedLines: null },
];

function sizeQuestion({ settings, config }: SetupStart, safeguards: Safeguards): ChooseQuestion {
  const now = settings.autoMerge && config.autoMerge;
  return {
    id: "sizes",
    kind: "choose",
    decision: {
      title: "Which changes could go through without you?",
      body: "Only for practice. A change with new packages, or with a check that is not clearly passed, always waits for you.",
      options: [
        ...(now ? [{ id: "now", label: `As it is now: ${describeLimits(now)}`, recommended: { why: "You chose this before." } }] : []),
        ...sizeChoices.map(({ id, label }) => ({ id, label, ...(!now && id === "small" && { recommended: { why: "Little can go wrong with these." } }) })),
      ],
    },
    take: ({ id }) => {
      const { sizes, maxChangedLines } = sizeChoices.find((choice) => choice.id === id) ?? now ?? safeguards;
      return { safeguards: { ...safeguards, sizes, maxChangedLines } };
    },
  };
}

function areasQuestion({ survey, guarded }: SetupStart, safeguards: Safeguards): TickQuestion {
  const { alwaysAsk } = safeguards;
  const found = new Map(survey.areas.map((area) => [area.pattern, area]));
  const noteOf = (pattern: string) => {
    const area = found.get(pattern);
    if (area) return `${area.about}, ${filesText(area.files)}`;
    return pattern in guarded ? filesText(guarded[pattern]!) : "";
  };
  return {
    id: "areas",
    kind: "tick",
    title: "Which files do you always want to see first?",
    body: found.size > 0 ? "agentx picked these by their names. A change to any of them waits for you." : "A change to any of them waits for you. agentx found no logins, payments, or the like by name.",
    items: [...new Set([...alwaysAsk, ...found.keys()])].map((pattern) => ({ id: pattern, label: plainly(pattern), note: noteOf(pattern) })),
    ticked: alwaysAsk,
    adds: { what: "area", label: "a folder or file", placeholder: "A folder or file, such as src/payments" },
    take: (ticked) => ({ safeguards: { ...safeguards, alwaysAsk: ticked } }),
  };
}

/** The safeguards in a few words. */
export function describeLimits({ sizes, maxChangedLines, newDependencies }: Safeguards): string {
  return [
    sizes.length === runSizes.length ? "runs of any size" : sizes.length === 0 ? "no runs" : `${sizes.map((size) => sizeLabels[size].toLowerCase()).join(" and ")} runs`,
    maxChangedLines === null ? "any number of lines" : `up to ${maxChangedLines} changed lines`,
    newDependencies ? "new packages allowed" : "no new packages",
  ].join(", ");
}

/** Writes the choices into the settings file. Everything that the setup did not ask about stays as it is. */
export function saveSetup(repoRoot: string, { survey, settings: chosen }: SetupStart, { runWith, ifLimitReached, testCommand, checks, safeguards, others }: SetupChoices): Promise<Config> {
  return changeSettings(repoRoot, (config, settings) => {
    const kept = (settings.checks ?? []).filter(({ command }) => checks.includes(command));
    const all = withChecks(checks.map((command) => ({ command, name: survey.checks.find((one) => one.command === command)?.name })), config, { checks: kept });
    const { isStrict, ...rest } = others;
    // Someone who went through all questions finds every answer in the file, also where it is the default.
    const isAsked = Object.keys(others).length > 0;
    const isPlain = runWith === "claude" && !settings.runWith && !isAsked;
    // The rules that agentx would suggest for practice mode are only shown, and saved, once it is on.
    const autoMerge = chosen.autoMerge || safeguards.mode !== "off" ? safeguards : isAsked ? config.autoMerge : undefined;
    return {
      ...rest,
      ...(isStrict !== undefined && { sandbox: { ...settings.sandbox, enabled: isStrict } }),
      ...(!isPlain && { runWith: { ...settings.runWith, default: runWith } }),
      ifLimitReached,
      testCommand,
      ...((settings.checks || all.length > 0 || isAsked) && { checks: all }),
      ...(autoMerge && { autoMerge }),
    };
  });
}

/** The hints that would only offer again what the user has just seen or left out. */
export const declinedIn = ({ survey }: SetupStart, { checks, safeguards: { mode, alwaysAsk } }: SetupChoices): string[] => [
  hintFor.setup,
  ...survey.checks.filter(({ command }) => !checks.includes(command)).map(({ command }) => hintFor.command(command)),
  ...(mode === "practice" ? survey.areas.filter(({ pattern }) => !alwaysAsk.includes(pattern)).map(({ pattern }) => hintFor.files(pattern)) : []),
];

export const savedIn = `Saved in ${configFile}. Commit it to share it with your team.`;
