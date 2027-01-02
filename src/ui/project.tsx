import { existsSync } from "node:fs";
import { useApp, useInput, useWindowSize } from "ink";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { isInTheWay } from "../checks.js";
import { categoriesOf } from "../category.js";
import { changeSettings, prepareSetupFile } from "../config.js";
import { describePlace, passOn, type Pass, type Place } from "../coordinator.js";
import { declinedBy, knowledgeOf, hintFor, hintsFrom, type Hint } from "../hints.js";
import type { OpenProject, ProjectsSummary } from "../projects.js";
import { recordOf } from "../practice.js";
import type { QuestionView } from "../question.js";
import { differencesOf, saveRules, type Difference } from "../rules.js";
import { savedIn } from "../setup.js";
import { clis } from "../models/clis.js";
import { UserError } from "../types.js";
import { isGoingOn, type RunView } from "../workspace.js";
import { AgentsScreen } from "./agents.js";
import { AnswerScreen, openDiagram } from "./answer.js";
import { BacklogScreen } from "./backlog.js";
import { DeleteQuestionScreen, DeleteScreen } from "./delete.js";
import type { Display } from "./display.js";
import { WithFiles } from "./files.js";
import { FindScreen, type Finding } from "./find.js";
import { Home, questionRow } from "./home.js";
import { Screen, type Crumb, type Notice } from "./parts.js";
import { HintScreen } from "./rules.js";
import { RunScreen } from "./run.js";
import { SafeguardsScreen } from "./safeguards.js";
import { SetupScreen } from "./setup.js";
import { WhereScreen } from "./where.js";

/** What to open a project with, instead of its home screen. */
export interface Opening {
  /** Something that the user typed. An agent finds out what they mean. */
  say?: string;
  /** Something to build in this project. */
  idea?: string;
  /** A run to look at. */
  show?: string;
  /** A run to look at and to continue. */
  resume?: string;
  /** Set to begin with the guided setup. */
  setup?: boolean;
}

interface ProjectScreenProps {
  project: OpenProject;
  /** The height of the terminal that is left for this screen. */
  rows: number;
  /** The other projects that wait for the user. */
  others: ProjectsSummary["waiting"];
  /** Opens a file in the user's editor. Resolves when the editor lets go of the terminal. */
  openEditor(path: string, line?: number): Promise<void>;
  /**
   * Opens the user's own shell, with everything they can do in a terminal. Resolves when they leave it.
   * @param folder Where it opens. By default where agentx was started.
   * @param about What that folder is, in words that go after "in".
   */
  openShell(folder?: string, about?: string): Promise<void>;
  /** Resolves to false when no browser opened. */
  openInBrowser(path: string): Promise<boolean>;
  /** Where the screen is drawn. Without it, the files that a screen names cannot be opened. */
  display?: Display;
  opening: Opening;
  /** Goes before whatever this screen has to say. */
  message?: Notice;
  /** Called when the user is done with the guided setup, or has skipped it. */
  onSawSetup(): void;
  /** Called when the user turns on or off that ideas from the backlog start by themselves. */
  onStartIdeas(isOn: boolean): void;
  /** Called when the user turns auto mode on or off. */
  onAutoMode(isOn: boolean): void;
  /** Called when the user lets auto mode act on work that Claude or Codex handed over, or takes that back. */
  onTrustsHandover(isOn: boolean): void;
  /** Called with the hints that the user does not want to see again. */
  onHideHints(hints: string[]): void;
  /** Goes to the list of all projects. The runs here go on. */
  onProjects(): void;
  onQuit(): void;
}

/** Everything about one project. */
export function ProjectScreen({ project, rows, others, openEditor, openShell, openInBrowser, display, opening, message, onSawSetup, onStartIdeas, onAutoMode, onTrustsHandover, onHideHints, onProjects, onQuit }: ProjectScreenProps) {
  const { path: repoRoot, name, isNew, workspace, questions } = project;
  const view = useSyncExternalStore(workspace.subscribe, workspace.current);
  const asked = useSyncExternalStore(questions.subscribe, questions.current);
  const { suspendTerminal } = useApp();
  const { columns } = useWindowSize();
  const [screen, setScreen] = useState(opening.resume ?? opening.show);
  const [answerId, setAnswerId] = useState<string>();
  const [showsAgents, setShowsAgents] = useState(false);
  /** The selected row while the backlog is open. */
  const [backlog, setBacklog] = useState<{ at?: string }>();
  const [setting, setSetting] = useState<"guide" | "safeguards" | undefined>(
    opening.setup || (project.isFirstTime && Object.keys(opening).length === 0) ? "guide" : undefined,
  );
  /** What the user is looking for. Kept while one of the runs found is open. */
  const [finding, setFinding] = useState<Finding>();
  /** The run or question that the user is asked about. */
  const [deleting, setDeleting] = useState<{ id: string; beside?: string }>();
  const [unfolded, setUnfolded] = useState<string[]>([]);
  const [selected, setSelected] = useState<string>();
  const [draft, setDraft] = useState<string>();
  const [notice, setNotice] = useState<Notice>();
  const [found, setFound] = useState<Awaited<ReturnType<typeof knowledgeOf>>>();
  const [startsIdeas, setStartsIdeas] = useState(project.startsIdeas);
  useEffect(() => setStartsIdeas(project.startsIdeas), [project.startsIdeas]);
  const [autoMode, setAutoMode] = useState(project.autoMode);
  useEffect(() => setAutoMode(project.autoMode), [project.autoMode]);
  const [trustsHandover, setTrustsHandover] = useState(project.trustsHandover);
  useEffect(() => setTrustsHandover(project.trustsHandover), [project.trustsHandover]);
  const [hidden, setHidden] = useState(project.hiddenHints);
  /** The hint that the user looks at. */
  const [hinted, setHinted] = useState<{ hint: Hint; differences: Difference[] }>();
  const isStarting = useRef(false);
  /** Whether the user is asked where their ideas are kept. */
  const [asksWhere, setAsksWhere] = useState(false);
  /** Set once they were, because they may want to decide later. */
  const wasAsked = useRef(false);

  const width = Math.max(40, columns - 2);
  const open = view.runs.find(({ run }) => run.id === screen);
  const answer = asked.find(({ question }) => question.id === answerId);
  const doomed = view.runs.find(({ run }) => run.id === deleting?.id);
  const doomedQuestion = asked.find(({ question }) => question.id === deleting?.id);
  const isHome = !open && !answer && !doomed && !doomedQuestion && !finding && !setting && !showsAgents && !hinted && !asksWhere;
  const hint = found && hintsFrom(found, view.runs.map(({ run }) => run), hidden)[0];

  const tell = (text: string) => setNotice({ tone: "good", text });
  const fail = (error: unknown) => {
    setNotice({ tone: "bad", text: error instanceof UserError ? error.message : `Unexpected error: ${(error as Error).message}` });
  };
  /** Asks where ideas are kept when there is a first one. It is only on this computer until the user has answered. */
  const askWhere = async () => {
    if (wasAsked.current || !(await workspace.isUndecided()) || wasAsked.current) return;
    wasAsked.current = true;
    setAsksWhere(true);
  };
  const keepIdeas = async (where: "local" | "repository") => {
    setAsksWhere(false);
    if (where === "repository") {
      await workspace.agreeToShare();
      return tell("From now on, your ideas are in the repository.");
    }
    await changeSettings(repoRoot, () => ({ backlog: "local" }));
    void workspace.share(true);
    tell(`Your ideas stay on this computer. ${savedIn}`);
  };
  /** Has the coordinator find out what the user means, on its own or after something said earlier. */
  const say = async (text: string, after?: string) => {
    // Without a signed-in AI tool nobody can answer, and the words would end up as a question that failed. They stay in the box instead.
    const labels = Object.values(clis).map(({ label }) => label);
    if (view.checks?.some((check) => isInTheWay(check) && labels.includes(check.name))) {
      setNotice({ tone: "busy", text: "Checking your setup" });
      const failed = (await workspace.check()).filter((check) => isInTheWay(check) && labels.includes(check.name));
      if (failed.length > 0) {
        setDraft(text);
        return fail(new UserError(`${failed.map(({ name, detail }) => `${name}: ${detail}`).join("\n")}\nYour words are still in the box. Press enter once this is fixed.`));
      }
      setNotice(undefined);
    }
    setDraft(undefined);
    const id = questions.ask(text, after);
    setAnswerId(id);
    const { turns, error } = await questions.settled(id);
    const pass = turns.at(-1)!.reply?.pass;
    // Nothing is built before the user approves the plan, an idea for later is only kept, and there is no other project it could go to.
    if (!error && pass && !pass.sent && pass.to.length === 1 && (pass.to[0]!.as === "build" || pass.to[0]!.as === "later")) await send(id, pass.to[0]!, pass);
  };
  const send = async (id: string, place: Place, pass: Pass) => {
    if (place.as === "build") {
      if (await start(pass.text, pass.title)) await questions.markSent(id, "Started as a run.").catch(fail);
      return;
    }
    try {
      if (place.as === "open") await questions.markSent(id, "You opened the run.");
      else {
        const { id: run, told } = await passOn(workspace, place, pass);
        await questions.markSent(id, told);
        tell(told);
        if (place.as === "later" || place.as === "list" || place.as === "split" || place.as === "task") {
          setAnswerId(undefined);
          if (place.as !== "task") void askWhere();
          return setBacklog({ at: run });
        }
      }
      setAnswerId(undefined);
      setScreen(place.run!.id);
    } catch (error) {
      fail(error);
    }
  };
  /** Resolves to whether it started. */
  const start = async (idea: string, title?: string): Promise<boolean> => {
    if (isStarting.current) return false;
    isStarting.current = true;
    setNotice({ tone: "busy", text: "Checking your setup" });
    try {
      const id = await workspace.start(idea, title);
      setNotice(undefined);
      setDraft(undefined);
      setAnswerId(undefined);
      setSelected(id);
      setScreen(id);
      void askWhere();
      return true;
    } catch (error) {
      setAnswerId(undefined);
      setDraft(idea);
      fail(error);
      return false;
    } finally {
      isStarting.current = false;
    }
  };
  const toggle = (item: RunView) => {
    const { run, state } = item;
    if (state === "elsewhere") return void workspace.order(run.id, "pause").then(tell, fail);
    if (state === "idle" && isGoingOn(item)) return void workspace.callOff(run.id).catch(fail);
    if (state === "working") workspace.pause(run.id);
    if (state === "idle") void workspace.resume(run.id).catch(fail);
  };
  const archive = ({ run, state }: RunView) => {
    const isArchived = !run.archivedAt;
    const wasPaused = state === "working" ? "Paused and archived" : "Archived";
    const done = isArchived ? `${wasPaused}. It is in the archived runs, below the others.` : "The run is back in your list.";
    workspace.archive(run.id, isArchived).then(() => tell(done), fail);
  };
  const remove = ({ run }: RunView) => {
    const beside = deleting?.beside;
    setDeleting(undefined);
    const done = () => {
      setSelected((now) => (now === run.id ? beside : now));
      tell("Deleted.");
    };
    workspace.delete(run.id).then(done, fail);
  };
  const removeQuestion = (item: QuestionView) => {
    const beside = deleting?.beside;
    setDeleting(undefined);
    setAnswerId(undefined);
    const done = () => {
      setSelected((now) => (now === questionRow(item) ? beside : now));
      tell("Deleted.");
    };
    questions.delete(item.question.id).then(done, fail);
  };
  /** In a run, this is about the run's own copy of the project, which is gone once the run has ended. */
  const shell = () => {
    const isInRun = open !== undefined && existsSync(open.run.worktree);
    const [folder, about] = isInRun ? [open.run.worktree, "this run's copy of the project"] : [repoRoot, `the project ${name}`];
    // What was in the way of a run may be fixed now.
    openShell(folder, about).then(() => workspace.check()).catch(fail);
  };
  // A run that cannot start leaves its reason and its idea here, so wait for that.
  const leave = () => {
    if (!isStarting.current) onProjects();
  };

  const closeAgents = () => {
    if (!showsAgents) return;
    setShowsAgents(false);
    // The user may have changed the settings.
    void workspace.check();
  };
  const hide = (hints: string[]) => {
    setHidden((now) => [...now, ...hints]);
    onHideHints(hints);
  };
  const lookAt = async (hint: Hint) => {
    if (hint.fix.as === "guide") return setSetting("guide");
    setHinted({ hint, differences: hint.fix.as === "rules" ? await differencesOf(repoRoot, hint.fix.change) : [] });
  };
  const agree = async ({ fix }: Hint) => {
    if (fix.as === "rules") {
      // Before the home screen looks for what is still missing.
      await saveRules(repoRoot, fix.change);
      tell(savedIn);
    }
    setHinted(undefined);
    if (fix.as === "run") await start(fix.idea);
  };
  const saveRule = async (id: string) => {
    const change = questions.current().find(({ question }) => question.id === id)?.question.turns.at(-1)?.reply?.rules?.change;
    tell(await questions.saveRules(id));
    if (change) hide(declinedBy(change));
    setAnswerId(undefined);
  };
  const closeSetup = (done?: string, declined: string[] = []) => {
    onSawSetup();
    setHidden((now) => [...now, hintFor.setup]);
    if (declined.length > 0) hide(declined);
    setSetting(undefined);
    if (done) tell(done);
    void workspace.check();
  };
  const goHome = () => {
    if (setting === "guide") closeSetup();
    setSetting(undefined);
    setAsksWhere(false);
    if (open) setSelected(open.run.id);
    setScreen(undefined);
    setAnswerId(undefined);
    setDeleting(undefined);
    setFinding(undefined);
    setBacklog(undefined);
    setHinted(undefined);
    closeAgents();
  };
  const above: Crumb[] = [
    { name: "Projects", go: leave },
    { name, go: goHome },
  ];

  useEffect(() => {
    if (opening.say) void say(opening.say);
    else if (opening.idea) void start(opening.idea);
    // Outside this window it is at work already.
    else if (opening.resume && view.runs.find(({ run }) => run.id === opening.resume)?.state !== "elsewhere") void workspace.resume(opening.resume).catch(fail);
    else if ((!view.checks || view.checks.some(isInTheWay))) void workspace.check();
  }, []);

  // What the user did meanwhile can have filled a gap. A mistake in the settings is already on the home screen.
  useEffect(() => {
    if (!isHome || isNew) return;
    let isCurrent = true;
    knowledgeOf(repoRoot).then((now) => isCurrent && setFound(now), () => isCurrent && setFound(undefined));
    return () => void (isCurrent = false);
  }, [isHome, isNew, repoRoot]);

  useInput((input, key) => {
    if (key.ctrl && input === "p") return leave();
    if (notice && !isStarting.current) setNotice(undefined);
    if (key.ctrl && input === "s") shell();
  });

  // The settings show names too, but there they stand for something to change.
  const folders = setting || showsAgents ? [] : open ? [open.run.worktree, repoRoot] : [repoRoot];
  return (
    <Screen width={width} rows={rows} message={message ?? notice}>
      {(height) => <WithFiles display={display} folders={folders} openEditor={openEditor} openOutside={openInBrowser} width={width} height={height}>{asksWhere ? (
        <WhereScreen above={above} width={width} height={height} onAnswer={(where) => void keepIdeas(where).catch(fail)} onLater={() => setAsksWhere(false)} />
      ) : open ? (
        <RunScreen
          key={open.run.id}
          item={open}
          above={above}
          width={width}
          height={height}
          loadDiff={() => workspace.diff(open.run.id)}
          onAnswer={(answer) => {
            if (open.decision?.options.find(({ id }) => id === answer.id)?.opensShell) shell();
            else workspace.answer(open.run.id, answer);
          }}
          onToggle={() => toggle(open)}
          folders={categoriesOf(view.runs.map(({ run }) => run))}
          onMove={(folder) => workspace.move(open.run.id, folder).then(() => tell("Moved."), fail)}
          onTasks={() => {
            // Leaves the task selected that the user came from.
            setBacklog((now) => (now?.at?.startsWith(open.run.id) ? now : { at: open.run.id }));
            setScreen(undefined);
          }}
          onShell={shell}
          onBack={() => {
            setSelected(open.run.id);
            setScreen(undefined);
          }}
        />
      ) : doomed ? (
        <DeleteScreen
          key={doomed.run.id}
          item={doomed}
          above={above}
          width={width}
          height={height}
          loadUnsaved={() => workspace.unsavedWork(doomed.run.id)}
          onDelete={() => remove(doomed)}
          onArchive={() => {
            setDeleting(undefined);
            archive(doomed);
          }}
          onKeep={() => setDeleting(undefined)}
        />
      ) : doomedQuestion ? (
        <DeleteQuestionScreen
          item={doomedQuestion}
          folder={questions.folder(doomedQuestion.question.id)}
          above={above}
          width={width}
          height={height}
          onDelete={() => removeQuestion(doomedQuestion)}
          onKeep={() => setDeleting(undefined)}
        />
      ) : answer ? (
        <AnswerScreen
          key={answer.question.id}
          item={answer}
          above={above}
          width={width}
          height={height}
          onAsk={(text) => void say(text, answer.question.id)}
          onRetry={() => questions.retry(answer.question.id)}
          onSave={() => void questions.saveDocument(answer.question.id).then((path) => tell(`Saved as ${path}. It is a normal file in your project, so commit it to keep it.`), fail)}
          onStop={() => questions.stop(answer.question.id)}
          onOpenDiagram={(turn) => void openDiagram(questions, answer.question.id, turn, openInBrowser).then((told) => told && setNotice(told), fail)}
          onBuild={(idea) => void start(idea)}
          describe={(place) => describePlace(place, view.runs.find(({ run }) => run.id === place.run?.id), true)}
          onPass={(place, pass) => void send(answer.question.id, place, pass)}
          onSaveRule={() => void saveRule(answer.question.id).catch(fail)}
          onLeaveRule={() => {
            void questions.markSent(answer.question.id, "You left the rules as they are.").catch(fail);
            setAnswerId(undefined);
          }}
          onDelete={() => setDeleting({ id: answer.question.id })}
          onBack={() => setAnswerId(undefined)}
        />
      ) : backlog ? (
        <BacklogScreen
          runs={view.runs}
          shared={view.shared}
          above={above}
          width={width}
          height={height}
          selected={backlog.at}
          onSelect={(at) => setBacklog({ at })}
          onOpen={setScreen}
          onToggle={toggle}
          onChange={(id, change) => void workspace.changeTasks(id, change).then(tell, fail)}
          onKeep={(idea) => void workspace.keep(idea).then((id) => {
            setBacklog({ at: id });
            tell("Kept for later. Press p on it when you want to start.");
            void askWhere();
          }, fail)}
          onReword={(id, idea) => void workspace.reword(id, idea).then(() => tell("Changed."), fail)}
          startsIdeas={startsIdeas}
          autoMode={autoMode}
          trustsHandover={trustsHandover}
          startProblem={view.startProblem}
          onStartIdeas={(isOn) => {
            setStartsIdeas(isOn);
            onStartIdeas(isOn);
          }}
          onAutoMode={(isOn) => {
            setAutoMode(isOn);
            setStartsIdeas(isOn || startsIdeas);
            if (!isOn) setTrustsHandover(false);
            onAutoMode(isOn);
          }}
          unmarked={workspace.unmarked().length}
          onMarkOwn={() => void workspace.markOwn().then((count) => tell(count === 1 ? "1 idea is marked as your own." : `${count} ideas are marked as your own.`), fail)}
          onTrustsHandover={(isOn) => {
            setTrustsHandover(isOn);
            onTrustsHandover(isOn);
          }}
          onWhere={() => setAsksWhere(true)}
          onDelete={({ run }) => setDeleting({ id: run.id })}
          onBack={() => setBacklog(undefined)}
        />
      ) : hinted ? (
        <HintScreen
          {...hinted}
          above={above}
          width={width}
          height={height}
          onAgree={() => void agree(hinted.hint).catch(fail)}
          onHide={() => {
            hide(hinted.hint.covers);
            setHinted(undefined);
          }}
          onBack={() => setHinted(undefined)}
        />
      ) : finding ? (
        <FindScreen
          runs={view.runs}
          repoRoot={repoRoot}
          above={above}
          width={width}
          height={height}
          finding={finding}
          onChange={setFinding}
          onOpen={setScreen}
          onEdit={(path) => suspendTerminal(() => openEditor(path)).catch(fail)}
          onBack={() => setFinding(undefined)}
        />
      ) : setting === "guide" ? (
        <SetupScreen repoRoot={repoRoot} project={name} above={above} width={width} height={height} checks={view.checks} onCheck={() => void workspace.check()} findTools={workspace.tools} onDone={closeSetup} isUndecided={view.shared?.isUndecided === true} onAgreeToShare={() => workspace.agreeToShare()} />
      ) : setting === "safeguards" ? (
        <SafeguardsScreen repoRoot={repoRoot} above={[...above, { name: "Setup", go: () => setSetting(undefined) }]} width={width} height={height} record={recordOf(view.runs.map(({ run }) => run))} onOpen={setScreen} onHide={hide} onBack={() => setSetting(undefined)} />
      ) : showsAgents ? (
        <AgentsScreen
          repoRoot={repoRoot}
          above={above}
          width={width}
          height={height}
          onEdit={async (file) => {
            const path = await prepareSetupFile(repoRoot, file);
            await suspendTerminal(() => openEditor(path));
          }}
          findTools={workspace.tools}
          findAllowed={workspace.allowed}
          onDisallow={workspace.disallow}
          onSafeguards={() => setSetting("safeguards")}
          onGuide={() => setSetting("guide")}
          onBack={closeAgents}
        />
      ) : (
        <Home
          view={view}
          questions={asked}
          project={name}
          isNew={isNew}
          width={width}
          height={height}
          selected={selected}
          unfolded={unfolded}
          onFold={(row) => setUnfolded((rows) => (rows.includes(row) ? rows.filter((other) => other !== row) : [...rows, row]))}
          draft={draft}
          hint={hint}
          onHint={() => hint && void lookAt(hint).catch(fail)}
          onSelect={setSelected}
          onOpen={setScreen}
          onOpenQuestion={setAnswerId}
          onSay={(text) => void say(text)}
          onToggle={toggle}
          onArchive={archive}
          onDelete={({ run }, beside) => setDeleting({ id: run.id, beside })}
          onDeleteQuestion={({ question }, beside) => setDeleting({ id: question.id, beside })}
          onAgents={() => setShowsAgents(true)}
          onBacklog={() => setBacklog({})}
          onFind={() => setFinding({ query: "", unfolded: [], at: 0 })}
          others={others}
          onProjects={leave}
          onShell={shell}
          onQuit={onQuit}
        />
      )}</WithFiles>}
    </Screen>
  );
}
