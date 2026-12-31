import { spawn } from "node:child_process";
import { mkdirSync, openSync, closeSync } from "node:fs";
import { access, readFile, rm, stat, utimes, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import type { Projects } from "./projects.js";
import { titleOf, UserError } from "./types.js";
import { statusOf } from "./ui/format.js";

// While no window is open, one process without a screen works on what goes on by itself. It ends when nothing is left to do.
// It works like a window: it takes the same runs, answers, and orders from the disk, and a window that opens shows its runs.

const lockFile = (home: string) => join(home, "background.lock");
const stopFile = (home: string) => join(home, "background.stop");
const logFile = (home: string) => join(home, "background.log");

/** How often it looks for something to do while a run is at work, and while all of them wait. Another tool waits eight seconds for an answer. */
const lookEvery = 2000;
const restEvery = 5000;
/** A process that shows no sign of life for this long is gone, whoever has its number by now. */
const longestSilence = 60_000;

/** What a run asks this soon has just been on the user's screen. */
const justClosed = 15_000;

const wait = (time: number) => new Promise<void>((resolve) => setTimeout(resolve, time));

/** Whether agentx works in the background at this moment. */
export async function isInBackground(home: string): Promise<boolean> {
  const file = lockFile(home);
  const [pid, since] = await Promise.all([readFile(file, "utf8").then(Number, () => 0), stat(file).then(({ mtimeMs }) => mtimeMs, () => 0)]);
  if (!(pid > 0) || Date.now() - since > longestSilence) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** What Claude Code tells the programs that it starts about its own session. The agents of a run are sessions of their own. */
const ofSession = /^(CLAUDECODE|AI_AGENT|CLAUDE_PROJECT_DIR|CLAUDE_CODE_(SESSION|CHILD|LAUNCHED|MESSAGING|ENTRYPOINT|REMOTE|SSE|PARENT|PERSONS|ENVIRONMENT|BRIDGE)\w*)$/;
export const withoutSession = (env: NodeJS.ProcessEnv): NodeJS.ProcessEnv => Object.fromEntries(Object.entries(env).filter(([name]) => !ofSession.test(name)));

/** Starts the background process. It outlives this one and its terminal. */
export function startBackground(home: string): void {
  mkdirSync(home, { recursive: true });
  // It starts anew each time, so that it never grows for long.
  const log = openSync(logFile(home), "w", 0o600);
  // The folder that the user is in may be deleted meanwhile.
  const child = spawn(process.execPath, [...process.execArgv, process.argv[1]!, "background"], { cwd: home, detached: true, stdio: ["ignore", log, log], env: withoutSession(process.env) });
  child.on("error", () => undefined);
  child.unref();
  closeSync(log);
}

/** Has the background process pause its runs and end. Returns false when there is none. */
export async function stopBackground(home: string, patience = 60_000): Promise<boolean> {
  if (!(await isInBackground(home))) return false;
  await writeFile(stopFile(home), "");
  for (const end = Date.now() + patience; Date.now() < end; await wait(200)) if (!(await isInBackground(home))) return true;
  await rm(stopFile(home), { force: true });
  throw new UserError(`agentx does not answer in the background. What it did last is in ${logFile(home)}.`);
}

/**
 * Works on until nothing is left that can go on without the user, or until it is told to stop.
 * @param signal Ends it, for example because the computer shuts down. Its runs then go on the next time.
 */
export async function workInBackground(home: string, projects: Projects, { signal, notify = notifyUser, every = lookEvery, quiet = justClosed }: { signal: AbortSignal; notify?: typeof notifyUser; every?: number; quiet?: number }): Promise<void> {
  if (!(await claim(home))) return;
  /** What the user has been told, by run. */
  const told = new Map<string, string>();
  const since = Date.now();
  try {
    await rm(stopFile(home), { force: true });
    // What a window has just handed over can still be on its way to the disk.
    for (let idle = 0; idle < 2 && !signal.aborted; ) {
      await utimes(lockFile(home), new Date(), new Date());
      if (await access(stopFile(home)).then(() => true, () => false)) {
        await projects.close("pause");
        await projects.callOff();
        return;
      }
      let isAtWork = true;
      try {
        await projects.refresh();
        await projects.takeHandovers();
        isAtWork = projects.isAtWork();
        idle = isAtWork || projects.goesOn() ? 0 : idle + 1;
      } catch (error) {
        console.error(new Date().toISOString(), error);
      }
      for (const { name, runs } of projects.current().projects) {
        for (const item of runs) {
          const { run, state, decision } = item;
          const news = decision && state === "working" ? `${statusOf(item)}: ${decision.title}` : told.has(run.id) && run.error && !run.goesOn && state === "idle" ? `Stopped by a problem: ${run.error}` : "";
          if (news && told.get(run.id) !== news && Date.now() - since >= quiet) notify(`agentx, ${name}`, `${titleOf(run)}\n${news}`);
          if (news || state === "working") told.set(run.id, news);
        }
      }
      await until(isAtWork || idle > 0 ? every : Math.max(every, Math.min(restEvery, every * 3)), signal);
    }
  } finally {
    // What it still works on goes on in the next one.
    await projects.close("go on");
    await rm(stopFile(home), { force: true });
    await rm(lockFile(home), { force: true });
  }
}

function until(time: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, time);
    if (signal.aborted) done();
    else signal.addEventListener("abort", done, { once: true });
  });
}

/** Makes sure that there is only one. Two would share the runs without harm, but nobody could tell which one to stop. */
async function claim(home: string): Promise<boolean> {
  const file = lockFile(home);
  mkdirSync(home, { recursive: true });
  const isMine = () => writeFile(file, String(process.pid), { flag: "wx" }).then(() => true, () => false);
  // One that is about to end may have looked for work before there was any, so its place is taken once it is gone.
  for (const end = Date.now() + 10_000; Date.now() < end; await wait(500)) {
    if (await isMine()) return true;
    if (!(await isInBackground(home))) await rm(file, { force: true });
  }
  return false;
}

/** Shows a message on the desktop. Without a way to do that, the user sees it the next time that they open agentx. */
export function notifyUser(title: string, text: string): void {
  const short = text.length > 200 ? `${text.slice(0, 199)}…` : text;
  // Agents write some of the text, so it is passed on as a value and never as a part of a script.
  const [program, args] =
    process.platform === "darwin"
      ? ["osascript", ["-e", "on run argv", "-e", "display notification (item 2 of argv) with title (item 1 of argv)", "-e", "end run", title, short]]
      : ["notify-send", ["--app-name=agentx", "--", title, short]];
  spawn(program as string, args as string[], { stdio: "ignore" }).on("error", () => undefined).unref();
}
