import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { isLockFile, isManifest } from "./gates.js";
import { Worktree, type WorktreePlace } from "./git.js";
import type { Reuse } from "./reuse.js";
import type { CommandRunner } from "./shell.js";
import type { Action, Run } from "./types.js";

/** Where one builder works while others work at the same time: a copy of the repository of its own, beside that of the run. */
export interface Place {
  path: string;
  worktree: Worktree;
}

interface PlacesOptions {
  run: Run;
  /** Where agentx keeps its own files about the run. */
  runDir: string;
  commands: CommandRunner;
  reuse: Reuse;
  signal: AbortSignal;
  say(line: string, action?: Action): void;
  save(): Promise<void>;
}

/** The folders that builders of a run work in at the same time. They are used again for the next tasks, because setting one up can take long. */
export class Places {
  private readonly opened = new Map<string, Promise<Place>>();
  private adding: Promise<unknown> = Promise.resolve();

  constructor(private readonly options: PlacesOptions) {}

  pathOf = (number: number) => `${this.options.run.worktree}-builder-${number}`;

  /**
   * Opens a place. The first time, that can take as long as the setup command.
   * @param home The run's own folder, where no agent may be at work.
   */
  open(number: number, home: Worktree): Promise<Place> {
    const path = this.pathOf(number);
    const known = this.opened.get(path);
    if (known) return known;
    const opening = this.prepare(path, number, home);
    this.opened.set(path, opening);
    opening.catch(() => this.opened.delete(path));
    return opening;
  }

  private async prepare(path: string, number: number, home: Worktree): Promise<Place> {
    const { run, runDir, commands, reuse, signal, say, save } = this.options;
    const place = placeAt(run, runDir, path);
    await mkdir(place.runDir, { recursive: true });
    const isReady = run.places?.some((one) => one.path === path && one.installed);
    const found = isReady && (await Worktree.find(place));
    if (found) return { path, worktree: found };
    run.places = [...(run.places ?? []).filter((one) => one.path !== path), { path }];
    await save();
    // Git locks its list of worktrees, so they are added one after the other.
    const added = this.adding.then(async () => {
      await removePlace(place);
      return Worktree.open({ ...place, base: run.baseSha });
    });
    this.adding = added.catch(() => undefined);
    const worktree = await added;
    if (run.ranSetup && !(await reuse.copySetup(home, worktree, run.ranSetup))) {
      say(`Getting a place ready for builder ${number}: ${run.ranSetup}`, { kind: "run", target: run.ranSetup });
      // It runs with the user's normal access, so it only ever sees their own code: nothing that an agent wrote is here yet.
      const { exitCode, output } = await commands.in(path).asUser(run.ranSetup, signal);
      if (exitCode !== 0) throw new Error(`The setup command failed in ${path}: ${output.trim().split("\n").at(-1)}`);
    }
    // Agents had a hand in this, so it comes after that command.
    await reuse.takeRunsBuild(home, worktree);
    await worktree.settle(await home.ignored());
    run.places = run.places.map((one) => (one.path === path ? { path, installed: run.baseSha } : one));
    await save();
    return { path, worktree };
  }

  /** Makes a place look like a commit of the run. */
  async moveTo({ path, worktree }: Place, commit: string): Promise<void> {
    await worktree.discard();
    await worktree.reset(commit);
    const known = this.options.run.places?.find((one) => one.path === path);
    if (!known?.installed) return;
    await this.install({ path, worktree }, known.installed);
    known.installed = commit;
  }

  /** Installs what was added since a commit. In the sandbox, because agents have written code since. */
  async install({ path, worktree }: Place, since: string): Promise<void> {
    const { run, commands, signal, say } = this.options;
    if (!run.ranSetup) return;
    const files = await worktree.filesSince(since);
    if (!files.some((file) => isManifest(file) || isLockFile(file))) return;
    say(`Installing what was added: ${run.ranSetup}`, { kind: "run", target: run.ranSetup });
    const { exitCode } = await commands.in(path).sandboxed(run.ranSetup, signal);
    // The next agent can still install what it needs.
    if (exitCode !== 0) say("That did not work, so the next agent has to install it");
    await worktree.discard();
  }

  /** Removes all places. The work of the tasks is in the run's own branch. */
  async close(): Promise<void> {
    const { run, runDir, say } = this.options;
    this.opened.clear();
    for (const place of placesOf(run, runDir)) {
      await removePlace(place).catch((error: Error) => say(`Could not remove ${place.path}: ${error.message}`));
    }
    delete run.places;
    // What stopped builders had left there is gone too.
    if (run.stopped) run.stopped = run.stopped.filter(({ path }) => path === run.worktree);
  }
}

const placeAt = ({ repoRoot, worktree }: Run, runDir: string, path: string): WorktreePlace => ({ repoRoot, path, runDir: join(runDir, path.slice(worktree.length + 1)) });

/** The places that a run has on the disk. */
export const placesOf = (run: Run, runDir: string): WorktreePlace[] => (run.places ?? []).map(({ path }) => placeAt(run, runDir, path));

export async function removePlace(place: WorktreePlace): Promise<void> {
  await (await Worktree.find(place))?.remove({ deleteBranch: false });
  // What a crash has left there, which git does not know about.
  await rm(place.path, { recursive: true, force: true });
}
