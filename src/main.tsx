import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, readFileSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs, stripVTControlCharacters } from "node:util";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import chalk from "chalk";
import { render } from "ink";
import { instructionsFor } from "./agents.js";
import { backlogFor } from "./backlog.js";
import { categoryOf } from "./category.js";
import { runChecks } from "./checks.js";
import { copyText } from "./clipboard.js";
import { agentsFolder, agentxHome, loadConfig, openHome, parseConfig, type Config } from "./config.js";
import { startBackground, stopBackground, withoutSession, workInBackground } from "./background.js";
import { asksFirst, connectTo } from "./connect.js";
import { experimentalNote } from "./experimental.js";
import { editorArguments } from "./files.js";
import { currentBranch, editorCommand, newerBaseOf, originUrl, remotesOf } from "./git.js";
import { followUp } from "./requests.js";
import { findForge } from "./forges/find.js";
import { drawings, widthOf } from "./diagram.js";
import { clis, InstalledClis, workingTools } from "./models/clis.js";
import { cliNames } from "./models/provider.js";
import { handoverServer } from "./mcp.js";
import { outcomesDetails, outcomesLine, outcomesOf } from "./outcomes.js";
import { Pipeline } from "./pipeline.js";
import { afterClosing, Updates, updateModes, type UpdateMode } from "./update.js";
import { findProject, projectAt, startProject } from "./project.js";
import { isAutoMode, isTrustingHandover, Projects } from "./projects.js";
import { Questions } from "./question.js";
import { searchRuns } from "./search.js";
import { CommandRunner, sandboxPolicy, stopSandbox } from "./shell.js";
import { Shells } from "./shells.js";
import { RunStore } from "./store.js";
import { writeTitles } from "./titles.js";
import { isFinished, titleOf, UserError, type Run } from "./types.js";
import { setupRows, type SetupRow } from "./ui/agents.js";
import { App } from "./ui/app.js";
import { consumption, statusOf } from "./ui/format.js";
import { Display } from "./ui/display.js";
import { Mouse, MouseContext, TerminalInput } from "./ui/mouse.js";
import type { Opening } from "./ui/project.js";
import { backgroundFrom, backgroundOf, setBackground, surfaceFor } from "./ui/theme.js";
import { hasSeenWarning, sawWarning } from "./warning.js";
import { savedView, Workspace, type RunView } from "./workspace.js";

const help = `agentx turns an idea into a merged change.

Usage, inside a git repository, or in an empty folder to start a new project:
  agentx                 Open agentx: start runs, watch them, and answer their questions
                         In any other folder, it opens the list of all your projects
  agentx "<idea>"        Open it and start a run, or get an answer if it is a question
  agentx ask "<question>"  Print the answer to a question, without opening agentx
                         In any other folder, it answers about the runs in all your projects
  agentx resume [id]     Open it and continue a run, the newest unfinished one by default
  agentx setup           Answer a few questions to set up this project
  agentx runs [words]    List the runs by folder, or the ones with these words
  agentx agents [name]   List the steps and agents, or show everything one agent is told
  agentx stop            Pause the runs that go on in the background while agentx is closed
  agentx connect <tool>  Let claude or codex hand work to agentx, and manage it from there
  agentx phone           Use agentx from the Claude app on your phone, while this command runs
  agentx update [mode]   Install the newest version, or choose: ask (the default), auto, or off
  agentx doctor          Check that everything agentx needs is in place

Options:
  --base <branch>        Branch to start from and merge into (default: the current one)
  -h, --help             Show this help
  --version              Show the installed version
`;

/** Reads the words after `agentx`. What Node says about a wrong option is a stack trace, so it becomes a sentence. */
function readArguments() {
  try {
    return parseArgs({
      allowPositionals: true,
      options: { base: { type: "string" }, help: { type: "boolean", short: "h" }, version: { type: "boolean" } },
    });
  } catch (error) {
    const option = /'(--?[\w-]+)/.exec(error instanceof Error ? error.message : "")?.[1] ?? "";
    const code = (error as { code?: string }).code;
    if (code === "ERR_PARSE_ARGS_UNKNOWN_OPTION") throw new UserError(`agentx has no option ${option}. See agentx --help.`);
    if (code === "ERR_PARSE_ARGS_INVALID_OPTION_VALUE") throw new UserError(`${option} needs a value, such as: agentx ${option} main. See agentx --help.`);
    throw error;
  }
}

/** Commands that are one word. With more words after them, agentx cannot tell a typo from an idea. */
const commandWords = ["doctor", "stop", "mcp", "phone", "connect", "setup", "agents", "resume", "update"];

async function main() {
  const { values, positionals } = readArguments();
  const [command, ...rest] = positionals;
  if (values.help) return console.log(`${help}\nTo update agentx, run: ${updateCommand()}`);
  if (values.version) return console.log(ownVersion());

  await openHome();
  const store = new RunStore(agentxHome());
  /** Not there in a folder that is no project itself. Some commands then work on all projects. */
  const here = await projectAt(process.cwd());
  const runsHere = () => (here ? store.list(here) : store.all());

  if (command === "runs") return showRuns(await runsHere(), store, rest.join(" "));
  if (command === "doctor" && rest.length === 0) return doctor();

  if (command === "update" && rest.length <= 1) return update(store, rest[0]);
  if (command === "stop" && rest.length === 0) return stop(store);
  // Started by agentx itself when the user closes it.
  if (command === "background" && rest.length === 0) return background(store);
  if (command === "mcp" && rest.length === 0) return serve(store);
  if (command === "phone" && rest.length === 0) return phone(here, store);
  const tool = cliNames.find((name) => name === rest[0]);
  if (command === "connect" && rest.length <= 1) {
    if (!tool) throw new UserError(`${rest[0] ? `agentx cannot connect "${rest[0]}". ` : ""}Name the tool to connect: ${cliNames.map((name) => `agentx connect ${name}`).join(", or ")}.`);
    await connectTo(tool);
    return console.log(`${clis[tool].label.replace(" CLI", "")} can now hand work to agentx, in every project. Start a new session there and say, for example:\n  "Give this to agentx: add a CSV export to the reports page"\nWork starts while agentx is open, or while it works in the background. ${
      tool === "claude"
        ? "You can also approve plans, manage runs, and change settings in Claude. Claude asks you each time, because agentx added rules for that to Claude's settings. The command `agentx phone` brings all of it to your phone." + experimentalNote("Phone use")
        : "You approve the plan and the merge there."
    }`);
  }

  if (command === "setup" && rest.length === 0) return openApp(await findProject(process.cwd()), store, { setup: true }, values.base);
  if (command === "agents" && rest.length <= 1) return showAgents(await loadConfig(await findProject(process.cwd())), rest[0]);

  if (command === "ask") {
    const saved = async () => Promise.all((await runsHere()).map((run) => savedView(store, run)));
    return ask(here ? newQuestions(here, store, saved) : newProjects(process.cwd(), store).questions, rest.join(" ").trim());
  }

  if (command === "resume" && rest.length <= 1) {
    const run = rest[0] ? await store.load(rest[0]) : (await runsHere()).find((r) => !isFinished(r));
    if (!run) throw new UserError(here ? "There is no unfinished run in this repository." : "There is no unfinished run.");
    if (isFinished(run)) throw new UserError(`Run ${run.id} has ended: ${statusOf({ run, state: "idle" })}.`);
    return openApp(run.repoRoot, store, { resume: run.id }, values.base);
  }
  if (!command) return openApp(here, store, {}, values.base);

  // A command with more words than it takes, such as `agentx stop now`. An idea in quotes is one word for the terminal, so it does not end up here.
  if (commandWords.includes(command!) && positionals.length > 1) {
    throw new UserError(`"agentx ${command}" does not take "${rest.join(" ")}". To give agentx an idea that starts with "${command}", put it in quotes: agentx "${positionals.join(" ")}"`);
  }
  const idea = positionals.join(" ").trim();
  // Some languages write a whole sentence without a space.
  if (/^[\w-]+$/.test(idea)) throw new UserError(`Unknown command "${idea}". Describe an idea in a sentence, or see agentx --help.`);
  return openApp(here, store, { say: idea }, values.base);
}

/** Where agentx itself is, one folder above both src and dist. */
const ownFolder = fileURLToPath(new URL("..", import.meta.url));

const ownPackage = (): { name: string; version: string } => JSON.parse(readFileSync(join(ownFolder, "package.json"), "utf8"));

const ownVersion = () => ownPackage().version;

/** The package on npm comes without the source code. */
const updateCommand = () =>
  existsSync(join(ownFolder, "src")) ? `git pull && npm install, in ${ownFolder}` : `npm install -g ${ownPackage().name}@latest`;

/** Without a project, the settings are the ones that come with agentx. */
async function connectQuestion(folder: string, repoRoot?: string) {
  const config = repoRoot === undefined ? parseConfig({}) : await loadConfig(repoRoot);
  return { config, provider: new InstalledClis(await sandboxPolicy(config, folder)) };
}

/** What the user says in one project. The runs are read each time. */
const newQuestions = (repoRoot: string, store: RunStore, runs: () => RunView[] | Promise<RunView[]>) =>
  new Questions({
    repoRoot,
    home: agentxHome(),
    store,
    projects: async () => [{ path: repoRoot, name: basename(repoRoot), isMissing: false, runs: await runs() }],
    connect: connectQuestion,
  });

/** All projects of the user. */
const newProjects = (around: string, store: RunStore, baseOf?: (repoRoot: string) => string | undefined, root?: string) =>
  new Projects({
    home: agentxHome(),
    store,
    around,
    ...(root !== undefined && { root }),
    connect: (repoRoot) => connectProject(repoRoot, store, baseOf?.(repoRoot)),
    connectQuestions: (projects) => new Questions({ home: agentxHome(), store, projects, connect: connectQuestion }),
  });

/** Gives other AI tools a way to hand work over. They start this, and talk to it over its input and output. */
function serve(store: RunStore) {
  if (process.stdin.isTTY) throw new UserError("Claude and Codex start this themselves. Set it up with: agentx connect claude, or agentx connect codex.");
  const all = newProjects(process.cwd(), store);
  const projects = async () => {
    await all.refresh();
    return all.current().projects;
  };
  const wake = async () => {
    if (!(await hasSeenWarning(agentxHome()))) return `The user has to do something first: ${openFirst}`;
    startBackground(agentxHome());
    return undefined;
  };
  serveStdio(() => handoverServer({ version: ownVersion(), home: agentxHome(), store, projects, list: all, wake, asksFirst }));
}

const openFirst = "Open `agentx` on this computer once first, and confirm what it says about agents.";

/** Sets everything up for the Claude app on the user's phone, and hands the terminal to Claude, which connects to it. */
async function phone(here: string | undefined, store: RunStore) {
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw new UserError("agentx phone needs an interactive terminal.");
  if (!(await hasSeenWarning(agentxHome()))) throw new UserError(openFirst);
  await connectTo("claude");
  // Who runs this in a project wants agentx to work in it.
  if (here) await newProjects(here, store).add(here);
  console.log(`Claude connects this computer to your phone now. Press space for a code to scan, and leave this window open and the computer awake.\nThen ask on your phone: "What does agentx need from me?" agentx itself does not have to be open.${experimentalNote("Phone use")}\n`);
  // Keys such as ctrl+c are for Claude.
  const ignore = () => undefined;
  process.on("SIGINT", ignore);
  const child = spawn("claude", ["remote-control", "--name", "agentx"], { stdio: "inherit", env: withoutSession(process.env) });
  const [code] = (await once(child, "close")) as [number | null];
  process.exitCode = code ?? 0;
}

/** Works without a screen on what goes on by itself. */
async function background(store: RunStore) {
  const end = new AbortController();
  for (const name of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(name, () => end.abort());
  await workInBackground(agentxHome(), newProjects(agentxHome(), store), { signal: end.signal });
  await stopSandbox();
  // Nobody is there to notice something that still hangs.
  process.exit();
}

const updatesOf = (store: RunStore) => new Updates({ home: agentxHome(), name: ownPackage().name, current: ownVersion(), store });

/** Whether this copy came from npm. One from the source code is updated with git, and is not looked after here. */
const isFromNpm = () => !existsSync(join(ownFolder, "src"));

const modeText: Record<UpdateMode, string> = {
  ask: "agentx asks when you close it, once for each newer version, whether to install it",
  auto: "agentx installs a newer version by itself when you close it, without asking, and only while no run is at work",
  off: "agentx does not look for a newer version",
};

async function update(store: RunStore, word?: string) {
  const updates = updatesOf(store);
  if (word !== undefined) {
    const mode = updateModes.find((one) => one === word);
    if (!mode) throw new UserError(`"${word}" is not a way to update. Choose one of: ${updateModes.join(", ")}. To install the newest version now, run: agentx update`);
    await updates.setMode(mode);
    return console.log(`Updates are ${mode}: ${modeText[mode]}.`);
  }
  if (!isFromNpm()) return console.log(`This copy of agentx is the source code. To update it, run: ${updateCommand()}`);
  const newer = await updates.newer(true).catch((error: Error) => {
    throw new UserError(`agentx could not ask npm for the newest version: ${harmless(error.message)}`);
  });
  if (!newer) return console.log(`agentx ${ownVersion()} is the newest version.`);
  // Files that change under a run that is at work could break it.
  if (await updates.isBusy()) throw new UserError(`agentx ${newer} is out, and this is ${ownVersion()}. A run is at work, so nothing was changed. Close the windows and pause it with "agentx stop", then run agentx update again.`);
  console.log(`Updating agentx from ${ownVersion()} to ${newer}...`);
  const result = await updates.install(newer);
  if (!result.ok) throw new UserError(`The update failed, so you keep ${ownVersion()}:\n${harmless(result.reason)}\nnpm may need another place to install to. To update by hand, run: ${updateCommand()}`);
  console.log(`agentx ${newer} is installed. It is used the next time you open agentx. ${modeText[await updates.mode()]}.`);
}

async function stop(store: RunStore) {
  const goingOn = async () => (await Promise.all((await store.all()).map(async (run) => ((await store.isOpen(run.id)) ? [run] : [])))).flat();
  const before = await goingOn();
  if (!(await stopBackground(agentxHome()))) return console.log("agentx does nothing in the background.");
  const still = new Set((await goingOn()).map(({ id }) => id));
  const paused = before.filter(({ id }) => !still.has(id));
  console.log(paused.length === 0 ? "Stopped. No run was at work." : "Paused. Open agentx to go on with:");
  if (paused.length > 0) await eachProject(await Promise.all(paused.map(({ id }) => store.load(id))), (runs) => listRuns(runs, store));
}

/** A text that agents or other people had a part in, without anything that would tell the terminal to do something. */
const harmless = (text: string) => stripVTControlCharacters(text).replace(/[^\P{Cc}\n\t]/gu, "");

async function ask(questions: Questions, text: string) {
  if (!text) throw new UserError('Ask something, such as: agentx ask "How does the login work?"');
  const stop = () => void questions.close();
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  // Beside the answer, so that only the answer ends up in a file or another program.
  console.error("Looking into it");
  const { turns, error, usage } = await questions.settled(questions.ask(text, undefined, { isQuestion: true }));
  const reply = turns[0]!.reply;
  if (!reply) throw new UserError(error!);
  const print = (value: string) => console.log(`${harmless(value)}\n`);
  print(reply.answer.trim());
  if (reply.pass) console.error(harmless(`This is work: "${reply.pass.text}". Open agentx to start it.`));
  const drawing = reply.diagram && (await drawings(reply.diagram)).find((lines) => widthOf(lines) <= (process.stdout.columns ?? Infinity));
  if (drawing) print(drawing.join("\n"));
  if (reply.sources.length > 0) print(`From ${reply.sources.join(", ")}`);
  console.error(`${consumption(usage)}. Open agentx to ask more about it.`);
}

/** Opens the app in a project, or with the list of all projects. */
async function openApp(folder: string | undefined, store: RunStore, opening: Opening, base: string | undefined) {
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw new UserError("agentx needs an interactive terminal. See agentx --help.");
  if (base && !folder) throw new UserError("--base only works inside a project.");
  const openedAt = new Date().toISOString();
  // Asked while the user works, and told to them when they are done. Not a reason to fail.
  const updates = updatesOf(store);
  const newer = isFromNpm() ? updates.newer().catch(() => undefined) : Promise.resolve(undefined);
  // The option is about the project that agentx was started in.
  const projects = newProjects(folder === undefined ? process.cwd() : dirname(folder), store, (repoRoot) => (repoRoot === folder ? base : undefined), folder === undefined ? process.cwd() : undefined);
  const start = folder === undefined ? undefined : await projects.open(folder);

  // Read now, because agentx leaves this folder when it starts the sandbox.
  const startedIn = process.cwd();
  const ring = () => process.stdout.write("\u0007");
  const shell = process.env.SHELL || "sh";
  const shells = new Shells({ shell, onBell: ring });
  const mouse = new Mouse();
  const input = new TerminalInput(process.stdin, process.stdout, mouse, (keys) => shells.take(keys));
  const lendTerminal = async (command: string, args: string[], cwd?: string) => {
    // While another program has the terminal, neither its keys nor its ctrl+c are for agentx.
    const ignore = () => undefined;
    process.on("SIGINT", ignore);
    input.stop();
    try {
      await once(spawn(command, args, { stdio: "inherit", cwd }), "close");
    } finally {
      input.start();
      process.off("SIGINT", ignore);
      // A shell is told about a new window size instead of agentx, which therefore looks again.
      process.kill(process.pid, "SIGWINCH");
    }
  };
  const openEditor = async (repoRoot: string, path: string, line?: number) => {
    const editor = await editorCommand(repoRoot);
    await lendTerminal("sh", ["-c", `${editor} "$@"`, "sh", ...editorArguments(editor, path, line)]);
  };
  const openShell = async (folder: string, about: string) => {
    process.stdout.write(`\n${chalk.bold(`Your own shell, in ${about}`)}\n${folder}\nNothing is limited here, and your runs go on. To go back to agentx, type exit.\n\n`);
    await lendTerminal(shell, [], folder).catch((error: Error) => {
      throw new UserError(`Your shell ${shell} did not start: ${error.message}`);
    });
  };
  input.start();
  // The colours have to be known before the first screen is drawn.
  const { background = "" } = await input.askColors();
  setBackground(backgroundOf(background) ?? backgroundFrom(process.env.COLORFGBG));
  const surface = surfaceFor(background);
  if (surface) input.setSurface(surface);
  process.once("exit", () => input.giveBackColors());
  const display = new Display(process.stdout);
  let mayWork = await hasSeenWarning(agentxHome());
  const confirm = () => {
    mayWork = true;
    // If it cannot be saved, the warning only comes up once more.
    void sawWarning(agentxHome()).catch(() => undefined);
  };
  const app = render(
    <MouseContext value={mouse}>
      <App
        projects={projects}
        start={start}
        openEditor={openEditor}
        openShell={openShell}
        shells={shells}
        startedIn={startedIn}
        openInBrowser={openInBrowser}
        display={display}
        copy={(text) => copyText(text, process.stdout)}
        opening={opening}
        onAttention={ring}
        onConfirmWarning={mayWork ? undefined : confirm}
      />
    </MouseContext>,
    { stdin: input, stdout: display as unknown as NodeJS.WriteStream, exitOnCtrlC: false, alternateScreen: true, maxFps: 60 },
  );
  // The window may be gone already. Its runs still have to be saved.
  const close = () => {
    process.stdout.on("error", () => undefined);
    void projects.close("go on").then(() => app.unmount());
  };
  process.on("SIGTERM", close);
  process.on("SIGHUP", close);
  try {
    await app.waitUntilExit();
  } finally {
    input.stop();
    shells.close();
    await projects.close();
    await stopSandbox();
  }
  const goesOn = mayWork && projects.goesOn();
  if (goesOn) startBackground(agentxHome());
  // The app's screen is gone now, so leave behind what is worth knowing.
  const touched = (await store.all()).filter(({ updatedAt }) => updatedAt >= openedAt);
  await eachProject(touched, (runs) => listRuns(runs, store));
  if (goesOn) console.log("\nagentx goes on in the background. Open it to see how far it is, or pause everything with: agentx stop");
  const paused = touched.find((run) => !isFinished(run) && !run.isLater && !run.goesOn && !run.isQueued);
  if (paused) console.log(`\nContinue with: agentx resume ${paused.id}`);
  await afterClosing(updates, newer, ownVersion(), { goesOn });
}

function connectProject(repoRoot: string, store: RunStore, base?: string) {
  const workspace = new Workspace({
    repoRoot,
    home: agentxHome(),
    store,
    // A mistake in the settings is shown elsewhere. Until it is clear what the user wants, nothing leaves this machine.
    backlog: backlogFor(repoRoot, agentxHome()),
    baseBranch: async () => base ?? (await loadConfig(repoRoot)).baseBranch ?? (await currentBranch(repoRoot)),
    prepare: () => startProject(repoRoot),
    check: () => runChecks(repoRoot),
    tools: workingTools,
    connect: async (run, host, signal) => {
      const config = await loadConfig(repoRoot);
      const origin = await originUrl(repoRoot);
      const policy = await sandboxPolicy(config, store.dir(run.id), await remotesOf(repoRoot));
      const commands = new CommandRunner(run.worktree, policy);
      await commands.takeDownloads();
      return new Pipeline(run, {
        config,
        store,
        forge: origin ? await findForge(origin, config.gitlabServer) : undefined,
        commands,
        provider: new InstalledClis(policy),
        host,
        signal,
        autoMode: () => isAutoMode(agentxHome(), repoRoot),
        trustsHandover: () => isTrustingHandover(agentxHome(), repoRoot),
      });
    },
    follow: async (run) => {
      const config = await loadConfig(repoRoot);
      const origin = await originUrl(repoRoot);
      if (!origin) return undefined;
      return followUp(await findForge(origin, config.gitlabServer), run, async () => (await newerBaseOf(repoRoot, run.baseBranch, run.baseSha, true).catch(() => undefined)) !== undefined);
    },
    titles: async (texts, signal) => {
      const cwd = join(agentxHome(), "titles");
      await mkdir(cwd, { recursive: true });
      const config = await loadConfig(repoRoot);
      return writeTitles(texts, { config, provider: new InstalledClis(await sandboxPolicy(config, cwd)), cwd, signal });
    },
  });
  return { workspace, questions: newQuestions(repoRoot, store, () => workspace.current().runs) };
}

/** Resolves to false when this machine has no program that opens a page. */
async function openInBrowser(path: string): Promise<boolean> {
  const opener = process.platform === "darwin" ? "open" : process.env.WSL_DISTRO_NAME ? "wslview" : "xdg-open";
  const child = spawn(opener, [path], { stdio: "ignore", detached: true });
  child.unref();
  // Some openers only end when the browser does.
  const patience = new Promise<boolean>((resolve) => setTimeout(resolve, 2000, true).unref());
  const ended = once(child, "close").then(([code]) => code === 0, () => false);
  return Promise.race([ended, patience]);
}

/** Goes through runs project by project, and names the projects when there are several. */
async function eachProject(runs: Run[], show: (runs: Run[], repoRoot: string) => Promise<void>) {
  const roots = [...new Set(runs.map(({ repoRoot }) => repoRoot))];
  for (const [index, root] of roots.entries()) {
    if (roots.length > 1) console.log(`${index > 0 ? "\n" : ""}${chalk.bold(basename(root))}  ${root}`);
    await show(runs.filter(({ repoRoot }) => repoRoot === root), root);
  }
}

/** The runs in their folders. With words, only the ones that have them all somewhere, archived ones included. */
async function showRuns(all: Run[], store: RunStore, words: string) {
  if (all.length === 0) return listRuns([], store);
  const matching = words ? searchRuns(all, words).map(({ item }) => item) : all;
  if (matching.length === 0) return console.log(`No run has "${words}" in its plan, answers, or results.`);
  await eachProject(matching, async (runs, repoRoot) => {
    const found = words ? runs : runs.filter((run) => !run.archivedAt);
    for (const folder of [...new Set(found.map(categoryOf))].sort((a, b) => a.localeCompare(b))) {
      console.log(`${harmless(folder)}/`);
      await listRuns(found.filter((run) => categoryOf(run) === folder), store, "  ");
    }
    if (found.length < runs.length) console.log(`${runs.length - found.length} archived. Add words to search those too, or see them in agentx.`);
    const outcomes = words ? undefined : outcomesOf(runs);
    if (outcomes) {
      console.log(`\n${outcomesLine(outcomes)}`);
      for (const { label, text } of outcomesDetails(outcomes)) console.log(`  ${label.padEnd(16)}${text}`);
    }
    console.log(`\nA page about each run is in ${store.historyFolder(repoRoot)}`);
  });
}

async function listRuns(runs: Run[], store: RunStore, indent = "") {
  if (runs.length === 0) return console.log('No runs yet. Start one with: agentx "<idea>"');
  const width = Math.max(...runs.map((run) => run.id.length));
  for (const run of runs) {
    const state = (await store.isOpen(run.id)) ? "elsewhere" : "idle";
    console.log(`${indent}${run.id.padEnd(width)}  ${statusOf({ run, state }).padEnd(24)}  ${harmless(run.pullRequest?.url ?? titleOf(run))}`);
  }
}

function showAgents(config: Config, name?: string) {
  if (name) {
    const settings = config.agents[name];
    if (!settings) throw new UserError(`There is no agent called "${name}". The agents are: ${Object.keys(config.agents).join(", ")}.`);
    return console.log(harmless(`Runs with: ${clis[settings.runWith].label}, model: ${settings.model}, effort: ${settings.effort}\n\n${instructionsFor(name, config)}`));
  }
  const rows = setupRows(config);
  const width = (pick: (row: SetupRow) => string) => Math.max(...rows.map((row) => pick(row).length));
  const [label, who, ai] = [width((row) => row.label), width((row) => row.who), width((row) => row.ai ?? "")];
  for (const row of rows) {
    console.log(harmless(`${row.label.padEnd(label)}  ${row.who.padEnd(who)}  ${(row.ai ?? "").padEnd(ai)}  ${row.note ?? ""}`.trimEnd()));
  }
  console.log(`\nRead what an agent is told with "agentx agents builder". Change an agent in ${agentsFolder}, or by pressing tab in agentx.`);
}

async function doctor() {
  // First, because it also helps outside a project.
  console.log(`${chalk.green("✓")} agentx: version ${ownVersion()}. To update it, run: ${updateCommand()}`);
  const repoRoot = await findProject(process.cwd());
  for (const { name, ok, detail, isOptional } of await runChecks(repoRoot)) {
    console.log(`${ok ? chalk.green("✓") : isOptional ? chalk.yellow("!") : chalk.red("✗")} ${name}${detail ? `: ${detail}` : ""}`);
    if (!ok && !isOptional) process.exitCode = 1;
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof UserError ? harmless(error.message) : error);
  process.exitCode = 1;
});
