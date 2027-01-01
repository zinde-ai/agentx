import { execFile } from "node:child_process";
import { readFile, writeFile, rename } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { promisify } from "node:util";
import { isInBackground } from "./background.js";
import type { RunStore } from "./store.js";

// agentx finds out that npm has a newer version, and can install it. It only touches the files of agentx when nothing is at work.

/** `ask` asks the user once for each new version, and installs it on a yes. `auto` installs without asking, and `off` does not even ask npm. */
export type UpdateMode = "ask" | "auto" | "off";

export const updateModes: UpdateMode[] = ["ask", "auto", "off"];

/** How long an answer of npm is good. agentx is not asked more than once a day. */
export const checkEvery = 24 * 60 * 60 * 1000;

/** What is kept in the home folder. */
interface Saved {
  /** Left out for `ask`. */
  mode?: "auto" | "off";
  checkedAt?: string;
  latest?: string;
  /** The version that an update failed for. `auto` does not try that one again, so that a failure does not repeat at every exit. */
  failed?: string;
  /** The version that the user said no to. It is not asked about again. */
  declined?: string;
}

/** Only these reach npm as a version. What it answers is not trusted, because it is part of a command. */
const plain = /^\d+\.\d+\.\d+$/;

/** Whether `latest` comes after `current`. A version with a suffix, such as a beta, counts as none. */
export function isNewer(latest: string, current: string): boolean {
  if (!plain.test(latest)) return false;
  const [a, b] = [latest, current.replace(/[-+].*$/, "")].map((version) => version.split(".").map(Number));
  for (let at = 0; at < 3; at++) {
    const [x = 0, y = 0] = [a![at], b![at]];
    if (x !== y) return x > y;
  }
  // A beta is older than the version that it leads to.
  return current.includes("-");
}

const run = promisify(execFile);

/** Asks npm for the newest version, so that its own settings for the registry and a proxy count. */
export async function latestOnNpm(name: string): Promise<string> {
  const { stdout } = await run("npm", ["view", name, "version"], { timeout: 15_000, env: { ...process.env, npm_config_update_notifier: "false" } });
  return stdout.trim();
}

/** Installs exactly this version, for all users of the computer that npm installs for. */
export async function installFromNpm(name: string, version: string): Promise<void> {
  if (!plain.test(version)) throw new Error(`"${version}" is not a version`);
  try {
    await run("npm", ["install", "--global", `${name}@${version}`], { timeout: 300_000, env: { ...process.env, npm_config_update_notifier: "false" } });
  } catch (error) {
    const text = (error as { stderr?: string }).stderr || (error instanceof Error ? error.message : String(error));
    // What npm printed last is what went wrong.
    throw new Error(text.trim().split("\n").filter((line) => !line.startsWith("npm notice")).slice(-4).join("\n"));
  }
}

export interface UpdatesOptions {
  home: string;
  name: string;
  current: string;
  store: RunStore;
  latestOnNpm?: (name: string) => Promise<string>;
  install?: (name: string, version: string) => Promise<void>;
  now?: () => number;
}

export class Updates {
  constructor(private readonly options: UpdatesOptions) {}

  private file = () => join(this.options.home, "update.json");

  private async read(): Promise<Saved> {
    try {
      return JSON.parse(await readFile(this.file(), "utf8")) as Saved;
    } catch {
      return {};
    }
  }

  private async change(change: (saved: Saved) => Saved): Promise<void> {
    const file = this.file();
    await writeFile(`${file}.tmp`, JSON.stringify(change(await this.read()), undefined, 2));
    await rename(`${file}.tmp`, file);
  }

  async mode(): Promise<UpdateMode> {
    return (await this.read()).mode ?? "ask";
  }

  async setMode(mode: UpdateMode): Promise<void> {
    await this.change(({ mode: _, ...saved }) => (mode === "ask" ? saved : { ...saved, mode }));
  }

  /**
   * The newer version, when there is one. A check that lasts a day is not repeated, unless `force` says so.
   * Gives nothing when npm cannot be reached, because that is no reason to bother anyone.
   */
  async newer(force = false): Promise<string | undefined> {
    const saved = await this.read();
    if (saved.mode === "off" && !force) return undefined;
    const isFresh = saved.checkedAt !== undefined && this.now() - Date.parse(saved.checkedAt) < checkEvery;
    let latest = saved.latest;
    if (force || !isFresh || latest === undefined) {
      try {
        latest = await (this.options.latestOnNpm ?? latestOnNpm)(this.options.name);
      } catch (error) {
        if (force) throw error;
        return undefined;
      }
      await this.change((now) => ({ ...now, checkedAt: new Date(this.now()).toISOString(), latest })).catch(() => undefined);
    }
    return isNewer(latest, this.options.current) ? latest : undefined;
  }

  /** Whether a run is at work, in this or another process. Changing the files under it could break it. */
  async isBusy(): Promise<boolean> {
    if (await isInBackground(this.options.home)) return true;
    const runs = await this.options.store.all();
    return (await Promise.all(runs.map((run) => this.options.store.isOpen(run.id)))).some(Boolean);
  }

  /** Whether `auto` has tried this version already, and failed. */
  async hasFailed(version: string): Promise<boolean> {
    return (await this.read()).failed === version;
  }

  /** Whether the user has said no to this version. */
  async hasDeclined(version: string): Promise<boolean> {
    return (await this.read()).declined === version;
  }

  async decline(version: string): Promise<void> {
    await this.change((saved) => ({ ...saved, declined: version })).catch(() => undefined);
  }

  /** Installs the version. Says what went wrong, and remembers it. */
  async install(version: string): Promise<{ ok: true } | { ok: false; reason: string }> {
    try {
      await (this.options.install ?? installFromNpm)(this.options.name, version);
      await this.change(({ failed: _, ...saved }) => saved).catch(() => undefined);
      return { ok: true };
    } catch (error) {
      await this.change((saved) => ({ ...saved, failed: version })).catch(() => undefined);
      return { ok: false, reason: error instanceof Error ? error.message : String(error) };
    }
  }

  private now = () => (this.options.now ?? Date.now)();
}

/** Asks a question that is answered with yes or no, on the terminal that agentx was started in. Nothing but y or yes counts as yes. */
export async function askYesNo(question: string): Promise<boolean> {
  // The window gave the terminal back, but may have left it without echo.
  if (process.stdin.isTTY) process.stdin.setRawMode(false);
  const lines = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return /^y(es)?$/i.test((await lines.question(question)).trim());
  } finally {
    lines.close();
  }
}

/**
 * What a window says after it closed, when there is a newer version. Says nothing when there is none.
 * By default it asks whether to install it. The question is put once for each version, and only when nothing is at work.
 */
export async function afterClosing(
  updates: Updates,
  newer: Promise<string | undefined>,
  current: string,
  options: { goesOn: boolean; say?: (line: string) => void; /** `false` for a terminal that cannot be asked. */ ask?: ((question: string) => Promise<boolean>) | false },
): Promise<void> {
  const say = options.say ?? console.log;
  const version = await newer.catch(() => undefined);
  if (!version) return;
  const mode = await updates.mode();
  const manual = `agentx ${version} is out, and this is ${current}. To update, run: agentx update`;
  if (mode === "auto" && (await updates.hasFailed(version))) return say(`\n${manual}\nUpdating by itself failed before. Run agentx update to see why.`);
  if (mode === "ask" && (await updates.hasDeclined(version))) return;
  if (options.goesOn || (await updates.isBusy())) return say(`\nagentx ${version} is out. ${mode === "auto" ? "It updates itself" : "You can update it"} once no run is at work.`);
  if (mode === "ask") {
    const ask = options.ask === false ? undefined : (options.ask ?? (process.stdin.isTTY && process.stdout.isTTY ? askYesNo : undefined));
    if (!ask) return say(`\n${manual}`);
    if (!(await ask(`\nagentx ${version} is out, and this is ${current}. Update now? [y/N] `))) {
      await updates.decline(version);
      return say(`Not now. To update later, run: agentx update`);
    }
  }
  say(`${mode === "ask" ? "" : "\n"}Updating agentx from ${current} to ${version}...`);
  const result = await updates.install(version);
  say(result.ok ? `agentx ${version} is installed. It is used the next time you open agentx.` : `Updating failed, so you keep ${current}:\n${result.reason}\nRun agentx update to try again.`);
}
