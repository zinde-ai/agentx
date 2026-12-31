import { Box, Text, useInput } from "ink";
import { useEffect, useMemo, useState } from "react";
import { instructionsFor, labelOf } from "../agents.js";
import { agentFile, agentsFolder, changeSettings, configFile, idOf, isReserved, loadConfig, readAgentFiles, writtenSettings, type Config } from "../config.js";
import type { OwnStep, Step } from "../steps.js";
import { isBuiltIn, UserError, type BuiltInAgent } from "../types.js";
import type { Decision } from "../pipeline.js";
import { cell, columnFor, wrap } from "./format.js";
import { markdownLines } from "./markdown.js";
import { Clickable } from "./mouse.js";
import { readingWidth } from "./page.js";
import { chooseEngine, defaultEngineQuestion, describeBackups, engineQuestion, limitQuestion, limitSetting } from "../ai-choice.js";
import { toolNames } from "../models/names.js";
import { cliNames, type CliName, type Engine } from "../models/provider.js";
import { commandLevels, savedIn } from "../setup.js";
import { DecisionPrompt } from "./decision.js";
import { Header, Keys, Outside, Scroll, TextInput, windowFor, type Crumb } from "./parts.js";
import { look } from "./theme.js";

export interface SetupRow {
  label: string;
  /** Who does it, in a few words. */
  who: string;
  /** The AI tool and model that it works with. */
  ai?: string;
  note?: string;
  /** Set when the user made or changed it. */
  isOwn?: boolean;
  /** The agent's name. Left out where there is no text to read. */
  agent?: string;
  /** The file that Enter opens. Without one there is nothing to change. */
  file?: string;
  /** The screen that Enter opens instead of a file. */
  screen?: "safeguards" | "guide" | "limits" | "allowed" | "commands" | "default-ai";
}

interface Setup {
  rows: SetupRow[];
  /** Not there while something in the files is wrong. */
  config?: Config;
  /** The commands that the user always allows. */
  allowed: string[];
  problem?: string;
}

interface AgentsScreenProps {
  repoRoot: string;
  /** The way back, for the header. */
  above: Crumb[];
  width: number;
  height: number;
  /** Opens a file of the setup, and makes it first if it is not there. */
  onEdit(file: string): Promise<void>;
  /** Finds the AI tools that can be used. */
  findTools(): Promise<CliName[]>;
  /** Finds the commands that the user always allows. */
  findAllowed(): Promise<string[]>;
  onDisallow(command: string): Promise<void>;
  onSafeguards(): void;
  onGuide(): void;
  onBack(): void;
}

/** How often to look for changes made in an editor that stays open beside agentx. */
const reloadEvery = 1000;

/** The steps of a run in order, who does each one, and the way to change them. */
export function AgentsScreen({ repoRoot, above, width, height, onEdit, findTools, findAllowed, onDisallow, onSafeguards, onGuide, onBack }: AgentsScreenProps) {
  const [setup, setSetup] = useState<Setup>();
  const [selected, setSelected] = useState(0);
  const [naming, setNaming] = useState(false);
  /** The agent whose text is on screen. */
  const [reading, setReading] = useState<string>();
  const [choosing, setChoosing] = useState<{ agent: string } | "limits" | "allowed" | "commands" | "default-ai">();
  const [tools, setTools] = useState<CliName[]>();
  const [notice, setNotice] = useState<{ text: string; isBad?: boolean }>();

  const load = async () => setSetup(await readSetup(repoRoot, await findAllowed()));
  useEffect(() => {
    void load();
    void findTools().then(setTools, () => undefined);
    const timer = setInterval(() => void load(), reloadEvery);
    return () => clearInterval(timer);
  }, []);

  const rows = setup?.rows ?? [];
  const canOpen = rows.flatMap(({ file, screen }, index) => (file || screen ? [index] : []));
  const at = Math.max(0, canOpen.indexOf(selected));
  const current = canOpen[at];

  const edit = (file: string) =>
    void onEdit(file).then(load, (error: Error) => setNotice({ text: error.message, isBad: true }));
  const create = (name: string) => {
    const id = idOf(name);
    if (!id || isReserved(id)) return setNotice({ text: id ? `agentx uses the name "${id}" itself. Choose another one.` : "A name needs letters or numbers.", isBad: true });
    setNaming(false);
    edit(agentFile(id));
  };
  const open = ({ file, screen }: SetupRow) => {
    if (screen === "limits" || screen === "allowed" || screen === "commands" || screen === "default-ai") return setChoosing(screen);
    if (screen) return screen === "guide" ? onGuide() : onSafeguards();
    if (file) edit(file);
  };
  const startNaming = () => {
    setNotice(undefined);
    setNaming(true);
  };

  const agent = current === undefined ? undefined : rows[current]!.agent;
  const text = reading && setup?.config?.agents[reading] && instructionsFor(reading, setup.config);

  const config = setup?.config;
  const engine = typeof choosing === "object" ? config?.agents[choosing.agent] : undefined;
  const question = useMemo(() => {
    if (choosing === "default-ai") return config && defaultEngineQuestion(config.defaultRunWith, tools);
    if (choosing === "limits") return config && limitQuestion(config.backups, config.backups !== undefined, tools);
    if (choosing === "allowed") return allowedQuestion(setup?.allowed ?? []);
    if (choosing === "commands") return config && commandsQuestion(config.sandbox.enabled);
    return choosing && engine && engineQuestion(choosing.agent, { runWith: engine.runWith, model: engine.model }, tools);
  }, [choosing, engine?.runWith, engine?.model, describeBackups(config?.backups), config?.defaultRunWith, config?.sandbox.enabled, tools, setup?.allowed.join("\n")]);
  const answer = async (id: string) => {
    const about = choosing!;
    setChoosing(undefined);
    if (id === "now") return;
    try {
      if (about === "allowed") {
        await onDisallow(id);
        await load();
        return setNotice({ text: `agentx asks again before it runs ${id}.` });
      }
      if (about === "limits") {
        const { ifLimitReached } = await writtenSettings(repoRoot);
        await changeSettings(repoRoot, () => ({ ifLimitReached: limitSetting(id, ifLimitReached) }));
      } else if (about === "commands") {
        await changeSettings(repoRoot, (_, { sandbox }) => ({ sandbox: { ...sandbox, enabled: id === "strict" } }));
      } else if (about === "default-ai") {
        const selected = cliNames.find((name) => name === id);
        if (!selected) return;
        await changeSettings(repoRoot, (_, settings) => ({ runWith: { ...settings.runWith, default: selected } }));
      } else await chooseEngine(repoRoot, about.agent, id);
      await load();
      setNotice({ text: about === "limits" ? savedIn : "Saved. Runs that are at work use it once you pause and continue them." });
    } catch (error) {
      setNotice({ text: (error as Error).message, isBad: true });
    }
  };

  useInput(
    (input, key) => {
      if (question) return key.escape || key.tab ? setChoosing(undefined) : undefined;
      setNotice(undefined);
      if (text) return key.escape || key.tab ? setReading(undefined) : undefined;
      if (input === "r") setReading(agent);
      if (input === "a" && agent && config) setChoosing({ agent });
      if (key.upArrow) setSelected(canOpen[Math.max(0, at - 1)]!);
      if (key.downArrow) setSelected(canOpen[Math.min(canOpen.length - 1, at + 1)]!);
      if (key.return && current !== undefined) open(rows[current]!);
      if (input === "s" && !key.ctrl) onSafeguards();
      if (input === "g") onGuide();
      if (input === "n") startNaming();
      if (key.escape || key.tab) onBack();
    },
    { isActive: !naming },
  );

  const label = columnFor(rows.map((row) => row.label));
  const who = Math.min(30, Math.max(10, ...rows.map((row) => row.who.length)));
  const ai = Math.min(20, Math.max(8, ...rows.map((row) => row.ai?.length ?? 0)));
  const problem = wrap(setup?.problem ?? "", width).slice(0, 6);
  const room = Math.max(3, height - 5 - (setup?.problem ? problem.length + 1 : 0) - (naming ? 3 : 0) - (notice ? wrap(notice.text, width).length : 0));
  const { top, page } = windowFor(current ?? 0, rows.length, room);
  if (text) {
    return (
      <Box flexDirection="column" height={height} overflow="hidden">
        <Header above={[...above, { name: "Setup", go: () => setReading(undefined) }]} title={`What the ${labelOf(reading).toLowerCase()} is told`} />
        <Box marginY={1}>
          <Scroll lines={markdownLines(text, Math.min(width, readingWidth))} height={Math.max(3, height - 4)} />
        </Box>
        <Keys
          keys={[
            { key: "↑↓", does: "scroll" },
            { key: "esc", does: "back", act: () => setReading(undefined) },
          ]}
        />
      </Box>
    );
  }
  if (question) {
    return (
      <Box flexDirection="column" height={height} overflow="hidden">
        <Header above={[...above, { name: "Setup", go: () => setChoosing(undefined) }]} title={choosing === "limits" ? "Usage limits" : choosing === "allowed" ? allowedLabel : choosing === "commands" ? commandsLabel : choosing === "default-ai" ? defaultAiLabel : "Choose the AI"} />
        <Box marginTop={1} flexGrow={1} overflow="hidden">
          <DecisionPrompt decision={question} width={width} height={height - 4} onTyping={() => undefined} onAnswer={({ id }) => void answer(id)} />
        </Box>
        <Keys
          keys={[
            { key: "↑↓", does: "choose" },
            { key: "enter", does: "save" },
            { key: "esc", does: "back", act: () => setChoosing(undefined) },
          ]}
        />
      </Box>
    );
  }
  return (
    <Box flexDirection="column" height={height} overflow="hidden">
      <Header above={above} title="Setup" />
      <Text {...look.quiet}>Every run goes through these steps, from top to bottom.</Text>
      {setup?.problem && (
        <Box marginTop={1}>
          <Text color={look.bad}>{problem.join("\n")}</Text>
        </Box>
      )}
      <Box flexDirection="column" marginTop={1} flexGrow={1} overflow="hidden">
        {rows.slice(top, top + page).map((row, offset) => {
          const index = top + offset;
          const isSelected = index === current && !naming;
          return (
            <Clickable key={index} onClick={() => open(row)} lights={Boolean(row.screen || row.file)} flexShrink={0} width={width} backgroundColor={isSelected ? look.row : undefined}>
              <Text wrap="truncate-end">
                <Text bold={isSelected} color={isSelected ? look.focus : undefined}>
                  {isSelected ? "›" : " "} {cell(row.label, label)}
                </Text>
                {"   "}
                <Text {...(row.who === youApprove ? { color: look.you } : look.quiet)}>{cell(row.who, who)}</Text>
                {"   "}
                {cell(row.ai ?? "", ai)}{"  "}
                <Text {...(row.isOwn ? { color: look.good } : look.quiet)}>{row.note}</Text>
              </Text>
            </Clickable>
          );
        })}
        <Outside above={top} below={rows.length - top - page} />
      </Box>
      {naming && (
        <Box borderStyle="round" borderColor={look.focus} paddingX={1}>
          <TextInput placeholder="Name the new agent, such as Security check" onSubmit={create} onCancel={() => setNaming(false)} />
        </Box>
      )}
      {notice && <Text color={notice.isBad ? look.bad : look.good}>{wrap(notice.text, width).join("\n")}</Text>}
      <Keys
        keys={
          naming
            ? [
                { key: "enter", does: "create" },
                { key: "esc", does: "back" },
              ]
            : [
                { key: "enter", does: current !== undefined && rows[current]!.screen ? "open" : "edit", act: () => current !== undefined && open(rows[current]!) },
                ...(agent ? [{ key: "a", does: "choose its AI", act: () => setChoosing({ agent }) }, { key: "r", does: "read", act: () => setReading(agent) }] : []),
                { key: "n", does: "new agent", act: startNaming },
                { key: "s", does: "safeguards", act: onSafeguards },
                { key: "g", does: "guided setup", act: onGuide },
                { key: "esc", does: "back", act: onBack },
              ]
        }
      />
    </Box>
  );
}

const youApprove = "you approve";

const settingsRow: SetupRow = { label: "Settings", who: configFile, note: "checks, commands, and more", file: configFile };
const defaultAiLabel = "Default AI";
const defaultAiRow = ({ defaultRunWith }: Config): SetupRow => ({ label: defaultAiLabel, who: toolNames[defaultRunWith], screen: "default-ai" });

const safeguardsRow = ({ autoMerge }: Config): SetupRow => ({
  label: "Safeguards",
  who: autoMerge.mode === "practice" ? "practice mode" : "off",
  note: "what could merge without you",
  isOwn: false,
  screen: "safeguards",
});
const limitsRow = ({ backups }: Config): SetupRow => ({ label: "Usage limits", who: describeBackups(backups), note: "when one is reached", screen: "limits" });
const commandsLabel = "Commands";
const commandsRow = ({ sandbox }: Config): SetupRow => ({ label: commandsLabel, who: sandbox.enabled ? "strict, in a sandbox" : "normal, after a safety check", note: "how agents run them", screen: "commands" });
const commandsQuestion = (isStrict: boolean): Decision => {
  const normal = { id: "normal", label: commandLevels.normal };
  const strict = { id: "strict", label: commandLevels.strict };
  const [now, other] = isStrict ? [strict, normal] : [normal, strict];
  return {
    title: commandLevels.title,
    body: commandLevels.body,
    options: [{ id: "now", label: `${now.label}. As it is now` }, other],
  };
};
const allowedLabel = "Always allowed";
/** Only there when the user has allowed something. */
const allowedRows = (allowed: string[]): SetupRow[] =>
  allowed.length > 0 ? [{ label: allowedLabel, who: allowed.length === 1 ? allowed[0]! : `${allowed.length} commands`, note: "without asking you", screen: "allowed" }] : [];
const allowedQuestion = (allowed: string[]): Decision => ({
  title: "Which command should agentx ask about again?",
  body: "agentx runs these in this project without asking, with your normal access. Only you can see this list, because it is not in the repository.",
  options: [{ id: "now", label: "None, keep them all" }, ...allowed.map((command) => ({ id: command, label: command }))],
});
const guideRow: SetupRow = { label: "Guided setup", who: "what agentx found here", screen: "guide" };

async function readSetup(repoRoot: string, allowed: string[]): Promise<Setup> {
  try {
    const config = await loadConfig(repoRoot);
    return { config, allowed, rows: [...setupRows(config), defaultAiRow(config), limitsRow(config), commandsRow(config), settingsRow, safeguardsRow(config), ...allowedRows(allowed), guideRow] };
  } catch (error) {
    // The files stay within reach, so that the user can repair them here.
    const names = Object.keys(await readAgentFiles(repoRoot).catch(() => ({})));
    const files = names.map((name) => ({ label: labelOf(name), who: `${agentsFolder}/`, file: agentFile(name) }));
    return { allowed, rows: [...files, settingsRow, ...allowedRows(allowed)], problem: error instanceof UserError ? error.message : `Unexpected error: ${(error as Error).message}` };
  }
}

/** The steps in order, then the agents that are not ready to be used. */
export const setupRows = (config: Config): SetupRow[] => [
  ...config.steps.flatMap((step) => (step.id === "review" ? [rowOf(step, config), securityRow(config)] : [rowOf(step, config)])),
  plannerRow(config),
  ...(config.memory ? [memoryRow(config)] : []),
  questionRow(config),
  ...config.unfinished.map((name) => ({ label: labelOf(name), who: "agent", note: "has no text yet, so it is not used", file: agentFile(name) })),
];

/** Part of the review step, except in small runs. */
function securityRow({ agents }: Config): SetupRow {
  const name = "security-reviewer";
  const { hasFile } = agents[name]!;
  return { label: "Security review", who: labelOf(name), ai: aiOf(agents[name]!), note: hasFile ? "changed by you" : "not in small runs", isOwn: hasFile, agent: name, file: agentFile(name) };
}

/** Not a step of its own. It only works when a step has a problem. */
function plannerRow({ agents }: Config): SetupRow {
  const { hasFile } = agents.planner!;
  return { label: "Problems", who: labelOf("planner"), ai: aiOf(agents.planner!), note: hasFile ? "changed by you" : "when a step does not work", isOwn: hasFile, agent: "planner", file: agentFile("planner") };
}

/** Not a step of its own, because nothing has to pass here. It happens before the user is asked to merge. */
const memoryRow = ({ agents }: Config): SetupRow => ({
  label: "Remember",
  who: labelOf("memory"),
  ai: aiOf(agents.memory!),
  note: agents.memory!.hasFile ? "changed by you" : "",
  isOwn: agents.memory!.hasFile,
  agent: "memory",
  file: agentFile("memory"),
});

/** Not a step of a run, but an agent that can be read and changed like the others. */
function questionRow({ agents }: Config): SetupRow {
  const { hasFile } = agents.question!;
  return { label: "Questions", who: labelOf("question"), ai: aiOf(agents.question!), note: hasFile ? "changed by you" : "outside of runs", isOwn: hasFile, agent: "question", file: agentFile("question") };
}

const aiOf = ({ runWith, model }: Engine) => `${toolNames[runWith]} ${model}`;

const builtInRows: Record<string, BuiltInAgent> = { plan: "spec", "first-tests": "tester", build: "builder", test: "tester", "docs-writer": "docs-writer", review: "reviewer" };

function rowOf(step: Step | OwnStep, { agents }: Config): SetupRow {
  const { id, label, kind } = step;
  if (kind === "command") return { label, who: (step as OwnStep).command!, note: "your check", isOwn: true, file: configFile };
  const name = builtInRows[id] ?? id;
  const settings = agents[name];
  if (!settings) return { label, who: youApprove };
  const { hasFile } = settings;
  const about = isBuiltIn(name) ? { who: labelOf(name), note: hasFile ? "changed by you" : "", isOwn: hasFile } : { who: "agent", note: "your agent", isOwn: true };
  return { label, ...about, ai: aiOf(settings), agent: name, file: agentFile(name) };
}
