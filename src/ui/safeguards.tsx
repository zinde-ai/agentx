import { Box, Text, useInput } from "ink";
import { useEffect, useRef, useState } from "react";
import { changeSettings, configFile, loadConfig, withChecks, writtenSettings, type Config, type SettingsChange } from "../config.js";
import { filesMatching } from "../git.js";
import { hintFor } from "../hints.js";
import { plainly, type Safeguards } from "../safeguards.js";
import type { PracticeRecord } from "../practice.js";
import { savedIn } from "../setup.js";
import { areaFor, filesText } from "../survey.js";
import { runSizes, UserError } from "../types.js";
import { cell, wrap } from "./format.js";
import { Clickable } from "./mouse.js";
import { Header, Keys, Outside, TextInput, windowFor, type Crumb } from "./parts.js";
import { look } from "./theme.js";

interface SafeguardsScreenProps {
  repoRoot: string;
  /** The way back, for the header. */
  above: Crumb[];
  width: number;
  height: number;
  /** How practice mode did so far. */
  record?: PracticeRecord;
  /** Opens a run. */
  onOpen(run: string): void;
  /** Called with the hints that would only offer again what the user has taken away. */
  onHide(hints: string[]): void;
  onBack(): void;
}

/** What the user types something for. */
interface Typing {
  placeholder: string;
  initial?: string;
  onText(text: string): void;
}

/** A line that says something, or that can be changed. */
interface Row {
  key: string;
  label: string;
  value?: string;
  /** Whether the value stands out as something that is on. */
  isOn?: boolean;
  isTitle?: boolean;
  /** What enter does, for the line of keys. */
  does?: string;
  act?(): void;
  remove?(): void;
}

interface Loaded {
  config: Config;
  checks: NonNullable<SettingsChange["checks"]>;
  /** How many files each pattern stands for. */
  files: Record<string, number>;
}

const sizeSteps: Safeguards["sizes"][] = [["small"], ["small", "medium"], [...runSizes]];

/** The rules for changes that could be merged without the user. Every change is saved right away. */
export function SafeguardsScreen({ repoRoot, above, width, height, record, onOpen, onHide, onBack }: SafeguardsScreenProps) {
  const [loaded, setLoaded] = useState<Loaded>();
  const [selected, setSelected] = useState<string>();
  const [typing, setTyping] = useState<Typing>();
  const [notice, setNotice] = useState<{ text: string; isBad?: boolean }>();

  const load = async () => {
    const config = await loadConfig(repoRoot);
    const { checks = [] } = await writtenSettings(repoRoot);
    const count = async (pattern: string) => [pattern, (await filesMatching(repoRoot, pattern).catch(() => [])).length] as const;
    setLoaded({ config, checks, files: Object.fromEntries(await Promise.all(config.autoMerge.alwaysAsk.map(count))) });
  };
  const fail = (error: Error) => setNotice({ text: error instanceof UserError ? error.message : `Unexpected error: ${error.message}`, isBad: true });
  useEffect(() => void load().catch(fail), []);

  /** One after the other, so that quick keys do not overwrite each other. */
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const save = (how: (config: Config, settings: SettingsChange) => SettingsChange | Promise<SettingsChange>) => {
    queue.current = queue.current.then(async () => {
      try {
        // What needs to look something up does that first.
        const change = await how(await loadConfig(repoRoot), await writtenSettings(repoRoot));
        await changeSettings(repoRoot, () => change);
        await load();
        setNotice({ text: savedIn });
      } catch (error) {
        fail(error as Error);
      }
    });
  };
  const guard = (how: (safeguards: Safeguards) => Partial<Safeguards>) => save(({ autoMerge }) => ({ autoMerge: { ...autoMerge, ...how(autoMerge) } }));
  const type = (what: Typing) => {
    setNotice(undefined);
    setTyping(what);
  };
  const addArea = () =>
    type({
      placeholder: "A folder or file, such as src/payments",
      onText: (text) =>
        save(async ({ autoMerge }) => {
          const { pattern } = await areaFor(repoRoot, text);
          setSelected(`area ${pattern}`);
          return { autoMerge: { ...autoMerge, alwaysAsk: [...new Set([...autoMerge.alwaysAsk, pattern])] } };
        }),
    });
  const addCheck = () =>
    type({
      placeholder: "A command, such as npm run lint",
      onText: (command) =>
        save((config, settings) => {
          setSelected(`check ${command}`);
          return { checks: withChecks([{ command }], config, settings) };
        }),
    });
  const setLimit = () =>
    type({
      placeholder: "The most changed lines, such as 200, or 0 for no limit",
      onText: (text) => {
        if (!/^\d{1,9}$/.test(text)) return setNotice({ text: "Type a number, such as 200, or 0 for no limit.", isBad: true });
        guard(() => ({ maxChangedLines: Number(text) || null }));
      },
    });

  const rows = loaded ? rowsOf(loaded, record, { guard, onOpen, save, addArea, addCheck, setLimit, onHide }) : [];
  const active = rows.filter(({ act, remove }) => act || remove);
  const at = Math.max(0, active.findIndex(({ key }) => key === selected));
  const current = active[at];

  useInput(
    (input, key) => {
      if (key.escape || key.tab) return onBack();
      setNotice(undefined);
      if (key.upArrow) setSelected(active[Math.max(0, at - 1)]?.key);
      if (key.downArrow) setSelected(active[Math.min(active.length - 1, at + 1)]?.key);
      if (key.return || input === " ") current?.act?.();
      if (input === "x") current?.remove?.();
      if (input === "a" && loaded) addArea();
      if (input === "c" && !key.ctrl && loaded) addCheck();
    },
    { isActive: !typing },
  );

  const isOn = loaded?.config.autoMerge.mode === "practice";
  const intro = wrap(
    isOn
      ? "You still approve every merge. agentx also says which ones it would have made by itself, going by these rules."
      : "You approve every merge. Turn on practice mode, and agentx also says which ones it would have made by itself.",
    width,
  );
  const noticeLines = notice ? wrap(notice.text, width) : [];
  const room = Math.max(3, height - 4 - intro.length - noticeLines.length - (typing ? 3 : 0));
  const { top, page } = windowFor(rows.findIndex(({ key }) => key === current?.key), rows.length, room);
  const column = Math.min(Math.floor(width / 2), Math.max(14, ...rows.filter(({ value }) => value).map(({ label }) => label.length)));
  return (
    <Box flexDirection="column" height={height} overflow="hidden">
      <Header above={above} title="Safeguards" />
      <Text {...look.quiet}>{intro.join("\n")}</Text>
      <Box flexDirection="column" marginTop={1} flexGrow={1} overflow="hidden">
        {rows.slice(top, top + page).map(({ key, label, value, isOn, isTitle, act }) => {
          const isSelected = key === current?.key && !typing;
          return (
            <Clickable
              key={key}
              lights={act !== undefined && !typing}
              onClick={() => {
                if (!act || typing) return;
                setSelected(key);
                act();
              }}
              flexShrink={0}
              width={width}
              backgroundColor={isSelected ? look.row : undefined}
            >
              <Text wrap="truncate-end">
                <Text bold={isSelected || isTitle} color={isSelected ? look.focus : undefined}>
                  {isTitle ? label || " " : `${isSelected ? "›" : " "} ${value ? cell(label, column) : label}`}
                </Text>
                {value && <Text {...(isOn ? { color: look.good } : look.quiet)}>{`   ${value}`}</Text>}
              </Text>
            </Clickable>
          );
        })}
        <Outside above={top} below={rows.length - top - page} />
      </Box>
      {typing && (
        <Box borderStyle="round" borderColor={look.focus} paddingX={1}>
          <TextInput
            placeholder={typing.placeholder}
            onSubmit={(text) => {
              setTyping(undefined);
              typing.onText(text);
            }}
            onCancel={() => setTyping(undefined)}
          />
        </Box>
      )}
      {notice && <Text color={notice.isBad ? look.bad : look.good}>{noticeLines.join("\n")}</Text>}
      <Keys
        keys={
          typing
            ? [
                { key: "enter", does: "save" },
                { key: "esc", does: "back" },
              ]
            : [
                { key: "↑↓", does: "choose" },
                ...(current?.act ? [{ key: "enter", does: current.does ?? "change", act: current.act }] : []),
                ...(current?.remove ? [{ key: "x", does: "remove", act: current.remove }] : []),
                ...(loaded
                  ? [
                      { key: "a", does: "add files", act: addArea },
                      { key: "c", does: "add a command", act: addCheck },
                    ]
                  : []),
                { key: "esc", does: "back", act: onBack },
              ]
        }
      />
    </Box>
  );
}

interface Changes {
  guard(how: (safeguards: Safeguards) => Partial<Safeguards>): void;
  save(how: (config: Config, settings: SettingsChange) => SettingsChange): void;
  addArea(): void;
  addCheck(): void;
  setLimit(): void;
  onOpen(run: string): void;
  onHide(hints: string[]): void;
}

function rowsOf({ config, checks, files }: Loaded, record: PracticeRecord | undefined, { guard, onOpen, save, addArea, addCheck, setLimit, onHide }: Changes): Row[] {
  const { mode, sizes, maxChangedLines, newDependencies, alwaysAsk } = config.autoMerge;
  const title = (label: string): Row[] => [{ key: `space ${label}`, label: "", isTitle: true }, { key: `title ${label}`, label, isTitle: true }];
  const nextSizes = (now: Safeguards["sizes"]) => sizeSteps[(sizeSteps.findIndex((step) => step.join() === now.join()) + 1) % sizeSteps.length]!;
  return [
    { key: "mode", label: "Practice mode", value: mode === "practice" ? "on" : "off", isOn: mode === "practice", does: mode === "practice" ? "turn off" : "turn on", act: () => guard((now) => ({ mode: now.mode === "practice" ? "off" : "practice" })) },
    ...(record ? [...title("How practice mode did so far"), ...recordRows(record, onOpen)] : []),
    ...title("Could go through without you"),
    {
      key: "sizes",
      label: "Size of the run",
      value: sizes.length === runSizes.length ? "any" : sizes.length === 0 ? "none" : `only ${sizes.join(" and ")}`,
      act: () => guard((now) => ({ sizes: nextSizes(now.sizes) })),
    },
    { key: "lines", label: "Changed lines", value: maxChangedLines === null ? "any number" : `at most ${maxChangedLines}`, act: setLimit },
    { key: "packages", label: "New packages", value: newDependencies ? "allowed" : "none", act: () => guard((now) => ({ newDependencies: !now.newDependencies })) },
    ...title("Always waits for you"),
    ...alwaysAsk.map((pattern) => ({
      key: `area ${pattern}`,
      label: plainly(pattern),
      value: filesText(files[pattern] ?? 0),
      remove: () => {
        guard((now) => ({ alwaysAsk: now.alwaysAsk.filter((other) => other !== pattern) }));
        onHide([hintFor.files(pattern)]);
      },
    })),
    { key: "add area", label: "+ a folder or file", does: "add", act: addArea },
    ...title("Has to pass in every run"),
    { key: "built in", label: "Tests and reviews", value: "always" },
    ...checks.map(({ name, command }) => ({
      key: `check ${command}`,
      label: name,
      value: command,
      remove: () => {
        save((_, { checks = [] }) => ({ checks: checks.filter((other) => other.command !== command || other.name !== name) }));
        onHide([hintFor.command(command)]);
      },
    })),
    { key: "add check", label: "+ a command", does: "add", act: addCheck },
    ...title("Always on"),
    { key: "unclear", label: "A failed, skipped, or unclear check waits for you" },
    { key: "rules", label: `A change to ${configFile} or .agentx waits for you` },
  ];
}

const mostMisses = 3;

/** What agentx would have merged and the user did not is what matters most, so those can be opened. */
function recordRows({ merged, waited, misses }: PracticeRecord, onOpen: (run: string) => void): Row[] {
  const said = ({ all, agreed }: PracticeRecord["merged"]) => (all === 0 ? "none" : `${all}, and you merged ${agreed === all ? (all === 1 ? "it" : "all of them") : agreed === 0 ? "none of them" : `${agreed} of them`} without a change`);
  return [
    { key: "record merged", label: "Would have merged", value: said(merged), isOn: merged.all > 0 && merged.agreed === merged.all },
    { key: "record waited", label: "Would have waited", value: said(waited) },
    ...misses.slice(0, mostMisses).map(({ run, title, decided }, index) => ({
      key: `miss ${index} ${run}`,
      label: title,
      value: decided === "change" ? "it would have merged this, but you asked for a change" : "it would have merged this, but you left it open",
      does: "open",
      act: () => onOpen(run),
    })),
  ];
}
