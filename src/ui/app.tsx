import { existsSync } from "node:fs";
import { Box, useApp, useInput, useWindowSize } from "ink";
import { memo, useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { describePlace, passAcross, passOn, type Pass, type Place } from "../coordinator.js";
import type { OpenProject, Projects } from "../projects.js";
import type { Shells } from "../shells.js";
import { UserError } from "../types.js";
import type { Leaving } from "../workspace.js";
import { AnswerScreen, openDiagram } from "./answer.js";
import { DeleteQuestionScreen } from "./delete.js";
import type { Display } from "./display.js";
import { clean, fit } from "./page.js";
import { WithFiles } from "./files.js";
import { HasKeys, Screen, type Notice } from "./parts.js";
import { ProjectScreen, type Opening } from "./project.js";
import { ProjectsScreen } from "./projects.js";
import { useSelection } from "./selection.js";
import { ShellPanel, shellHeight } from "./shell.js";
import { WarningScreen } from "./warning.js";

interface AppProps {
  projects: Projects;
  /** The project to begin with. Without one, the user picks it from the list. */
  start?: OpenProject;
  /** Opens a file in the user's editor. Resolves when the editor lets go of the terminal. */
  openEditor(repoRoot: string, path: string, line?: number): Promise<void>;
  /** Gives the whole terminal to the user's own shell until they leave it. For when there are no `shells`, or none can start. */
  openShell(folder: string, about: string): Promise<void>;
  /** The user's shells below the screen of agentx. */
  shells?: Shells;
  /** The folder where the user started agentx. */
  startedIn: string;
  /** Resolves to false when no browser opened. */
  openInBrowser(path: string): Promise<boolean>;
  /** Where the screen is drawn. Without it, no text can be selected, and no file opened from its name. */
  display?: Display;
  /** Puts a text on the clipboard. Resolves to false when it is not sure that it got there. */
  copy?(text: string): Promise<boolean>;
  /** What to do in the first project. */
  opening?: Opening;
  /** Called when a run starts to wait for the user, in any project. */
  onAttention?(): void;
  /** Set when the user has not confirmed yet what agents can do on this computer. Called once they do. Nothing starts before that. */
  onConfirmWarning?(): void;
}

/** agentx, and below it the user's own shell while that is open. */
export function App({ openShell, shells, startedIn, onConfirmWarning, ...props }: AppProps) {
  const { exit, suspendTerminal } = useApp();
  const { columns, rows } = useWindowSize();
  const shell = useSyncExternalStore(shells?.subscribe ?? never, shells?.current ?? nothing);
  // Stays the same, so that what the shell writes does not draw all of agentx again.
  const open = useCallback(async (folder = startedIn, about = "the folder where you started agentx") => {
    if (!existsSync(folder)) throw new UserError(`The folder ${folder} is gone.`);
    // Before it starts, so that it does not have to draw everything twice.
    shells?.fit(columns, shellHeight(rows) - 1);
    await (shells?.show(folder, about) ?? suspendTerminal(() => openShell(folder, about)));
  }, [startedIn, columns, rows, shells, openShell, suspendTerminal]);
  const height = shell ? shellHeight(rows) : 0;
  const [isWarned, setIsWarned] = useState(!onConfirmWarning);
  if (!isWarned) {
    const confirm = () => {
      setIsWarned(true);
      onConfirmWarning?.();
    };
    return <WarningScreen rows={rows} onConfirm={confirm} onClose={() => exit()} />;
  }
  return (
    <Box flexDirection="column" height={rows} overflow="hidden">
      <HasKeys value={!shell?.isFocused}>
        <Main {...props} rows={rows - height} openShell={open} />
      </HasKeys>
      {shells && shell && <ShellPanel shells={shells} view={shell} width={columns} top={rows - height} height={height} />}
    </Box>
  );
}
const never = () => () => undefined;
const nothing = () => undefined;

interface MainProps extends Omit<AppProps, "openShell" | "shells" | "startedIn" | "onConfirmWarning"> {
  /** The height that is left for agentx. */
  rows: number;
  /**
   * Opens the user's own shell, with everything they can do in a terminal. Resolves when they leave it.
   * @param folder Where it opens. By default where agentx was started.
   * @param about What that folder is, in words that go after "in".
   */
  openShell(folder?: string, about?: string): Promise<void>;
}

/** How often to look for changes that other terminals made. */
const refreshEvery = 2000;

/** Shows one project, or the list of all of them. What was started goes on in either case. */
const Main = memo(function Main({ projects, start, rows, openEditor, openShell, openInBrowser, display, copy, opening = {}, onAttention }: MainProps) {
  const { busy, waiting } = useSyncExternalStore(projects.subscribe, projects.summary);
  const { exit } = useApp();
  const { columns } = useWindowSize();
  const [place, setPlace] = useState<{ project: OpenProject; opening: Opening } | undefined>(start && { project: start, opening });
  /** Where the user was before the list. */
  const [last, setLast] = useState<OpenProject>();
  const { questions } = projects;
  const asked = useSyncExternalStore(questions.subscribe, questions.current);
  /** What the user said to the coordinator, while it is open. */
  const [answerId, setAnswerId] = useState<string>();
  /** The question that the user is asked about. */
  const [deleting, setDeleting] = useState<{ id: string; beside?: string }>();
  /** The selected row in the list of projects. */
  const [row, setRow] = useState<string>();
  /** An idea that still needs a project. */
  const [idea, setIdea] = useState<string>();
  const [notice, setNotice] = useState<Notice>();
  const [quitting, setQuitting] = useState<"asked" | "now">();
  const isOpening = useRef(false);
  const doomed = asked.find(({ question }) => question.id === deleting?.id);
  const answer = asked.find(({ question }) => question.id === answerId);

  const width = Math.max(40, columns - 2);
  const fail = (error: unknown) => {
    setNotice({ tone: "bad", text: error instanceof UserError ? error.message : `Unexpected error: ${(error as Error).message}` });
  };
  const open = async (folder: string, run?: string) => {
    if (isOpening.current) return;
    isOpening.current = true;
    try {
      const project = await projects.open(folder);
      setNotice(undefined);
      setPlace({ project, opening: run ? { show: run } : idea ? { idea } : {} });
      if (!run) setIdea(undefined);
    } catch (error) {
      fail(error);
    } finally {
      isOpening.current = false;
    }
  };
  const say = (text: string, after?: string) => {
    // Before there is any project, all that is left to find out is where the first one is.
    if (projects.current().projects.length === 0) setIdea(text);
    else setAnswerId(questions.ask(text, after));
  };
  const send = async (id: string, place: Place, pass: Pass) => {
    if (place.as === "open") {
      setAnswerId(undefined);
      await questions.markSent(id, "You opened the run.").catch(fail);
      return open(place.path, place.run!.id);
    }
    if (isOpening.current) return;
    isOpening.current = true;
    setNotice({ tone: "busy", text: `Passing it on to ${place.project}` });
    try {
      const { told } = await passAcross(projects, place, pass).then((across) => across ?? projects.open(place.path).then(({ workspace }) => passOn(workspace, place, pass)));
      await questions.markSent(id, told);
      setAnswerId(undefined);
      setNotice({ tone: "good", text: told });
    } catch (error) {
      fail(error);
    } finally {
      isOpening.current = false;
    }
  };
  const shell = (folder?: string, about?: string) => void openShell(folder, about).catch(fail);
  const quit = (leaving: Leaving = "go on") => {
    if (busy > 0 && !quitting) return setQuitting("asked");
    setQuitting("now");
    void projects.close(leaving).then(() => exit());
  };

  useEffect(() => {
    const refresh = () => projects.refresh().then(() => projects.takeHandovers()).catch(fail);
    void refresh().then(() => !start && opening.say && say(opening.say));
    void questions.load().catch(fail);
    const timer = setInterval(() => void refresh(), refreshEvery);
    return () => clearInterval(timer);
  }, []);

  const seen = useRef(0);
  const count = waiting.reduce((sum, { runs }) => sum + runs, 0);
  useEffect(() => {
    if (count > seen.current) onAttention?.();
    seen.current = count;
  }, [count]);

  useInput((input, key) => {
    if (key.ctrl && input === "c") return quit();
    if (quitting === "asked" && key.ctrl && input === "z") return quit("pause");
    // Any other key means the user carries on.
    if (quitting === "asked") setQuitting((now) => (now === "asked" ? undefined : now));
    if (notice) setNotice(undefined);
    // A project and the list know better which folder is meant.
    if (key.ctrl && input === "s" && !place && (doomed || answer)) shell();
  });

  useSelection(display, (text) => {
    void copy?.(text).then((isSure) => {
      const start = fit(clean(text), 50);
      setNotice(
        isSure
          ? { tone: "good", text: `Copied: ${start}` }
          : { tone: "you", text: `Asked your terminal to copy: ${start}. If pasting gives you something else, hold Shift while you drag (Option in iTerm2, Fn in the macOS Terminal).` },
      );
    }, fail);
  });

  const message: Notice | undefined =
    quitting === "now"
      ? { tone: "busy", text: "Saving and closing" }
      : quitting === "asked"
        ? { tone: "you", text: `${busy === 1 ? "1 run is" : `${busy} runs are`} at work. Press ctrl+c again to close agentx, and ${busy === 1 ? "it goes" : "they go"} on in the background. Press ctrl+z to pause ${busy === 1 ? "it" : "them"} and close.` }
        : notice;
  if (place) {
    const { project } = place;
    return (
      <ProjectScreen
        key={project.path}
        project={project}
        rows={rows}
        others={waiting.filter(({ path }) => path !== project.path)}
        openEditor={(path, line) => openEditor(project.path, path, line)}
        openShell={openShell}
        openInBrowser={openInBrowser}
        display={display}
        opening={place.opening}
        message={message}
        onSawSetup={() => void projects.sawSetup(project.path).catch(fail)}
        onStartIdeas={(isOn) => void projects.startIdeas(project.path, isOn).catch(fail)}
        onAutoMode={(isOn) => void projects.setAutoMode(project.path, isOn).catch(fail)}
        onTrustsHandover={(isOn) => void projects.setTrustsHandover(project.path, isOn).catch(fail)}
        onHideHints={(hints) => void projects.hideHints(project.path, hints).catch(fail)}
        onProjects={() => {
          setLast(project);
          setRow(`project ${project.path}`);
          setPlace(undefined);
        }}
        onQuit={() => quit()}
      />
    );
  }
  if (doomed) {
    const { id } = doomed.question;
    const leave = () => {
      setDeleting(undefined);
      setAnswerId(undefined);
    };
    const remove = () => {
      if (deleting?.beside) setRow(deleting.beside);
      leave();
      questions.delete(id).then(() => setNotice({ tone: "good", text: "Deleted." }), fail);
    };
    return (
      <Screen width={width} rows={rows} message={message}>
        {(height) => (
          <DeleteQuestionScreen
            item={doomed}
            folder={questions.folder(id)}
            above={[{ name: "Projects", go: leave }]}
            width={width}
            height={height}
            onDelete={remove}
            onKeep={() => setDeleting(undefined)}
          />
        )}
      </Screen>
    );
  }
  if (answer) {
    const { id } = answer.question;
    const leave = () => setAnswerId(undefined);
    /** The project that the answer is about. Paths begin there. */
    const { sessionIn } = answer.question;
    const runs = projects.current().projects.flatMap((project) => project.runs);
    return (
      <Screen width={width} rows={rows} message={message}>
        {(height) => (
          <WithFiles
            display={display}
            folders={sessionIn ? [sessionIn] : []}
            openEditor={(path, line) => openEditor(sessionIn!, path, line)}
            openOutside={openInBrowser}
            width={width}
            height={height}
          >
            <AnswerScreen
              key={id}
              item={answer}
              above={[{ name: "Projects", go: leave }]}
              width={width}
              height={height}
              onAsk={(text) => say(text, id)}
              onRetry={() => questions.retry(id)}
              onStop={() => questions.stop(id)}
              onOpenDiagram={(turn) => void openDiagram(questions, id, turn, openInBrowser).then((told) => told && setNotice(told), fail)}
              onBuild={(wish) => {
                setIdea(wish);
                leave();
              }}
              describe={(place) => describePlace(place, runs.find(({ run }) => run.id === place.run?.id), false)}
              onPass={(place, pass) => void send(id, place, pass)}
              onSaveRule={() =>
                void questions.saveRules(id).then((text) => {
                  setNotice({ tone: "good", text });
                  leave();
                }, fail)
              }
              onLeaveRule={() => {
                void questions.markSent(id, "You left the rules as they are.").catch(fail);
                leave();
              }}
              onElsewhere={(text) => {
                void questions.markSent(id, "You chose the project yourself.").catch(fail);
                setIdea(text);
                leave();
              }}
              onDelete={() => setDeleting({ id })}
              onBack={leave}
            />
          </WithFiles>
        )}
      </Screen>
    );
  }
  return (
    <Screen width={width} rows={rows} message={message ?? (idea ? { tone: "you", text: `Choose the project for: ${idea}` } : undefined)}>
      {(height) => (
        <ProjectsScreen
          projects={projects}
          questions={asked}
          width={width}
          height={height}
          selected={row}
          onSelect={setRow}
          onStartAcross={(id) => {
            setNotice({ tone: "busy", text: "Starting a run in each project" });
            projects.startAcross(id).then(
              (runs) => setNotice({ tone: "good", text: `Started in ${Object.keys(runs).join(", ")}. Each asks you before it builds anything.` }),
              fail,
            );
          }}
          onDropAcross={(id) => void projects.dropAcross(id).then(() => setNotice({ tone: "good", text: "The idea is gone from the backlog of the root." }), fail)}
          onOpen={(folder, run) => void open(folder, run)}
          onSay={say}
          onOpenQuestion={setAnswerId}
          onDeleteQuestion={(id, beside) => setDeleting({ id, beside })}
          onForget={({ path, name }) =>
            projects.forget(path).then(() => {
              setLast((now) => (now?.path === path ? undefined : now));
              setNotice({ tone: "good", text: `${name} is off the list. Its folder and its runs are still there.` });
            }, fail)
          }
          onShell={shell}
          onBack={last && (() => setPlace({ project: last, opening: {} }))}
          onQuit={() => quit()}
        />
      )}
    </Screen>
  );
});
