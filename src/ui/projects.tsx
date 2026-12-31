import { homedir } from "node:os";
import { basename, resolve } from "node:path";
import { Box, Text, useInput } from "ink";
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { shortPath } from "../files.js";
import type { Projects, ProjectView } from "../projects.js";
import { isPassedOn, type QuestionView } from "../question.js";
import { projectPath, type AcrossIdea } from "../across.js";
import { addUsage, titleOf } from "../types.js";
import type { RunView } from "../workspace.js";
import { consumption, rankOf, usageOf } from "./format.js";
import { GroupTitle, linesOf, QuestionRow, Row, RunRow, type Group } from "./home.js";
import { Clickable } from "./mouse.js";
import { Header, Keys, Outside, Spinner, TextInput, windowFor } from "./parts.js";
import { look } from "./theme.js";

interface ProjectsScreenProps {
  projects: Projects;
  /** What the user said outside of a project, newest first. */
  questions: QuestionView[];
  width: number;
  height: number;
  /** The selected row. Without one, it is the first. */
  selected?: string;
  onSelect(row: string | undefined): void;
  /** Starts an idea of the root: one run in each project that it affects. */
  onStartAcross?(id: string): void;
  /** Deletes an idea of the root that has not started. */
  onDropAcross?(id: string): void;
  /** Opens a project, and one of its runs if there is one to look at. */
  onOpen(folder: string, run?: string): void;
  /** Gets whatever the user typed that is not in the list. */
  onSay(text: string): void;
  onOpenQuestion(id: string): void;
  /** Asks to delete a question. The row beside it is selected once it is gone. */
  onDeleteQuestion(id: string, beside: string | undefined): void;
  onForget(project: ProjectView): void;
  /** Opens a shell in the folder of the selected row, or without one where agentx was started. */
  onShell(folder?: string, about?: string): void;
  /** Goes back to the project that the user comes from. */
  onBack?(): void;
  onQuit(): void;
}

type Item = { asked: QuestionView } | { said: string } | { across: AcrossIdea; folder: string } | ({ folder: string } & ({ project: ProjectView; run?: RunView } | { isFound: true } | { isTyped: true }));

/** Older questions are rarely of use, because the runs have moved on. */
const questionsShown = 3;

/** Every project on this machine and what waits in it. Typing narrows the list down. */
export function ProjectsScreen({ projects, questions, width, height, selected, onSelect, onStartAcross, onDropAcross, onOpen, onSay, onOpenQuestion, onDeleteQuestion, onForget, onShell, onBack, onQuit }: ProjectsScreenProps) {
  const view = useSyncExternalStore(projects.subscribe, projects.current);
  const [query, setQuery] = useState("");
  const { items, groups } = useMemo(() => listOf(view, questions.filter(({ question }) => !isPassedOn(question)).slice(0, questionsShown), query), [view, questions, query]);
  const rows = [...items.keys()];
  const index = Math.max(0, selected === undefined ? 0 : rows.indexOf(selected));
  const current = items.get(rows[index] ?? "");
  const known = current && "project" in current && !current.run ? current.project : undefined;
  const asked = current && "asked" in current ? current.asked.question : undefined;
  const across = current && "across" in current ? current.across : undefined;

  // Only now, because macOS can ask the user whether a program may look into their folders.
  useEffect(() => void projects.search(), []);

  const open = (item: Item | undefined) => {
    if (!item) return;
    if ("said" in item) onSay(item.said);
    else if ("asked" in item) onOpenQuestion(item.asked.question.id);
    else if ("across" in item) {
      const [name, run] = Object.entries(item.across.runs ?? {})[0] ?? [];
      if (name === undefined) onStartAcross?.(item.across.id);
      else onOpen(projectPath(view.root!, name), run);
    }
    else onOpen(item.folder, "run" in item ? item.run?.run.id : undefined);
  };
  /** Takes the place of a row that leaves the list. */
  const beside = rows[index + 1] ?? rows[index - 1];
  const forget = () => {
    if (!known) return;
    onSelect(beside);
    onForget(known);
  };
  const remove = () => {
    if (asked) onDeleteQuestion(asked.id, beside);
    else if (across && !across.runs) {
      onSelect(beside);
      onDropAcross?.(across.id);
    }
  };
  const shell = () => (current && "folder" in current ? onShell(current.folder, `the folder ${basename(current.folder)}`) : onShell());
  useInput((input, key) => {
    if (key.downArrow) onSelect(rows[Math.min(rows.length - 1, index + 1)]);
    if (key.upArrow) onSelect(rows[Math.max(0, index - 1)]);
    if (key.return) open(current);
    if (key.ctrl && input === "x") (asked || across ? remove : forget)();
    if (key.ctrl && input === "p") onBack?.();
    if (key.ctrl && input === "s") shell();
  });

  const room = Math.max(3, height - 7);
  const spacious = linesOf(groups, true);
  const lines = spacious.length <= room ? spacious : linesOf(groups, false);
  const { top, page } = windowFor(lines.findIndex(({ row }) => row !== undefined && row === rows[index]), lines.length, room);
  const spent = questions.reduce((sum, { question }) => addUsage(sum, question.usage), usageOf(view.projects.flatMap(({ runs }) => runs.map(({ run }) => run))));

  return (
    <Box flexDirection="column" height={height}>
      <Header title="Projects" note={spent.costUsd > 0 ? consumption(spent) : undefined} />
      <Box marginY={1} borderStyle="round" borderColor={look.focus} paddingX={1}>
        <TextInput
          placeholder="Say or ask anything, or find a project"
          onChange={(text) => {
            setQuery(text);
            onSelect(undefined);
          }}
          onSubmit={() => undefined}
          // Without this, escape clears what was typed.
          onCancel={query ? undefined : onBack}
        />
      </Box>
      <Box flexDirection="column" flexGrow={1} overflow="hidden">
        {rows.length === 0 && view.found && (
          <Text {...look.quiet}>{"No projects yet. Type the folder of a git repository, or an empty folder to start a new project in."}</Text>
        )}
        {lines.slice(top, top + page).map(({ row, group }, offset) => {
          if (row === undefined) return <GroupTitle key={`line ${top + offset}`} group={group} />;
          const item = items.get(row)!;
          return (
            <Clickable key={row} onClick={() => open(item)} flexShrink={0}>
              <ItemRow item={item} width={width} isSelected={row === rows[index]} />
            </Clickable>
          );
        })}
        <Outside above={top} below={lines.length - top - page} />
        {!view.found && (
          <Box gap={1}>
            <Spinner />
            <Text {...look.quiet}>Looking for more projects</Text>
          </Box>
        )}
      </Box>
      <Keys
        keys={[
          { key: "↑↓", does: "choose" },
          ...(current ? [{ key: "enter", does: "said" in current ? "send" : across && !across.runs ? "start in each" : "open", act: () => open(current) }] : []),
          ...(known ? [{ key: "ctrl+x", does: "take off the list", act: forget }] : []),
          ...(asked || (across && !across.runs) ? [{ key: "ctrl+x", does: "delete", act: remove }] : []),
          ...(query ? [{ key: "esc", does: "clear" }] : onBack ? [{ key: "esc", does: "back", act: onBack }] : []),
          { key: "ctrl+s", does: "shell", act: shell },
          { key: "ctrl+c", does: "quit", act: onQuit },
        ]}
      />
    </Box>
  );
}

function ItemRow({ item, width, isSelected }: { item: Item; width: number; isSelected: boolean }) {
  if ("said" in item) {
    return (
      <Box width={width} backgroundColor={isSelected ? look.row : undefined}>
        <Text wrap="truncate-end">
          <Text color={look.focus}>{isSelected ? "›" : " "}</Text> <Text color={look.brand}>◆</Text>{" "}
          <Text bold={isSelected} color={isSelected ? look.focus : undefined}>
            Tell agentx: {item.said}
          </Text>
        </Text>
      </Box>
    );
  }
  if ("asked" in item) return <QuestionRow item={item.asked} width={width} isSelected={isSelected} />;
  if ("across" in item) return <AcrossRow idea={item.across} width={width} isSelected={isSelected} />;
  if ("project" in item) {
    const { project, run } = item;
    if (run) return <RunRow item={run} aside={project.name} width={width} isSelected={isSelected} />;
    return <ProjectRow project={project} width={width} isSelected={isSelected} />;
  }
  return (
    <Box width={width} backgroundColor={isSelected ? look.row : undefined}>
      <Text wrap="truncate-end">
        <Text color={look.focus}>{isSelected ? "›" : " "}</Text> <Text {...look.quiet}>+</Text>{" "}
        <Text bold={isSelected} color={isSelected ? look.focus : undefined}>
          {"isTyped" in item ? `Open ${shortPath(item.folder)}` : basename(item.folder)}
        </Text>
        {"isFound" in item && <Text {...look.quiet}>  {shortPath(item.folder)}</Text>}
      </Text>
    </Box>
  );
}

/** An idea that changes several projects. */
function AcrossRow({ idea: { title, idea, projects, runs }, ...rest }: { idea: AcrossIdea; width: number; isSelected: boolean }) {
  const names = projects.map((name) => basename(name));
  return (
    <Row
      mark={runs ? <Text color={look.busy}>●</Text> : <Text {...look.quiet}>○</Text>}
      title={title ?? idea.split("\n")[0]!}
      aside={names.join(", ")}
      status={<Text wrap="truncate-end" {...look.quiet}>{runs ? `Started in ${projects.length} projects` : `For later, in ${projects.length} projects`}</Text>}
      {...rest}
    />
  );
}

function ProjectRow({ project: { path, name, isMissing, runs }, ...rest }: { project: ProjectView; width: number; isSelected: boolean }) {
  const count = (rank: number) => runs.filter((item) => !item.run.archivedAt && rankOf(item) === rank).length;
  const [waiting, working, paused] = [count(0), count(1), count(2)];
  const counts = [...(waiting ? [`${waiting} for you`] : []), ...(working ? [`${working} working`] : []), ...(paused ? [`${paused} paused`] : [])];
  const color = isMissing ? look.bad : waiting ? look.you : working ? look.busy : undefined;
  return (
    <Row
      mark={waiting ? <Text color={look.you}>◆</Text> : working ? <Spinner /> : <Text {...look.quiet}>○</Text>}
      title={name}
      aside={shortPath(path)}
      status={
        <Text wrap="truncate-end" color={color} bold={waiting > 0} {...(color ? {} : look.quiet)}>
          {isMissing ? "Folder is gone" : counts.slice(0, 2).join(", ") || "Nothing open"}
        </Text>
      }
      usage={usageOf(runs.map(({ run }) => run))}
      updatedAt={runs.map(({ run }) => run.updatedAt).toSorted().at(-1)}
      {...rest}
    />
  );
}

/** What is in the list, by the key of its row, and the groups that show it. */
function listOf({ projects, found, across, root }: ReturnType<Projects["current"]>, questions: QuestionView[], query: string) {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const fits = (...texts: string[]) => words.every((word) => texts.join(" ").toLowerCase().includes(word));
  const items = new Map<string, Item>();
  const add = (key: string, item: Item) => {
    items.set(key, item);
    return key;
  };
  const typed = folderIn(query);
  const waiting = projects.flatMap((project) => project.runs.filter(({ decision }) => decision).map((run) => ({ project, run })));
  const groups: Group[] = [
    { rows: typed ? [add("typed", { folder: typed, isTyped: true })] : [] },
    {
      title: "Needs you",
      color: look.you,
      rows: waiting
        .filter(({ project, run: { run } }) => fits(project.path, titleOf(run)))
        .map(({ project, run }) => add(`run ${run.run.id}`, { folder: project.path, project, run })),
    },
    {
      title: "Questions",
      color: look.brand,
      // Whoever types the same question again wants a new answer.
      rows: (query ? [] : questions).map((asked) => add(`question ${asked.question.id}`, { asked })),
    },
    {
      title: across ? "Across projects" : undefined,
      color: look.brand,
      rows: (across ?? []).filter((one) => fits(one.title ?? "", one.idea, ...one.projects)).map((one) => add(`across ${one.id}`, { across: one, folder: root! })),
    },
    {
      title: "Working",
      color: look.busy,
      rows: projects.flatMap((project) =>
        project.runs
          .filter((run) => rankOf(run) === 1 && !run.run.archivedAt && fits(project.path, titleOf(run.run)))
          .map((run) => add(`run ${run.run.id}`, { folder: project.path, project, run })),
      ),
    },
    { title: "Projects", color: look.brand, rows: projects.filter(({ path }) => fits(path)).map((project) => add(`project ${project.path}`, { folder: project.path, project })) },
    {
      title: found && `Found in ${shortPath(found.folder)}`,
      rows: (found?.paths ?? []).filter((path) => fits(path)).map((folder) => add(`found ${folder}`, { folder, isFound: true })),
    },
  ];
  // Last, so that a project that fits is the first choice. When nothing fits, it is the only one.
  if (query.trim() && !typed) groups.push({ rows: [add("said", { said: query.trim() })] });
  return { items, groups: groups.filter(({ rows }) => rows.length > 0) };
}

/** The folder that the user typed, if it is one and not a word to search for. */
function folderIn(text: string): string | undefined {
  const path = text.trim();
  if (path === "~" || path.startsWith("~/")) return resolve(homedir(), path.slice(2));
  return /^(\/|\.\.?(\/|$))/.test(path) ? resolve(path) : undefined;
}
