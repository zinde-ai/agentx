import { randomBytes } from "node:crypto";
import { access, mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { TaskWords } from "./plan-edit.js";
import { UserError } from "./types.js";

/** What the user can have done with a run from another AI tool, with what it does in plain words. */
export const actions = {
  pause: "Pause",
  resume: "Go on with",
  archive: "Archive",
  unarchive: "Bring back from the archive",
  delete: "Delete for good",
  tell: "Give more instructions to",
  reword: "Reword the idea",
  file: "Move to another folder",
  "add task": "Add a task to",
  "edit task": "Change a task of",
  "remove task": "Remove a task from",
  "move task up": "Move a task up in",
  "move task down": "Move a task down in",
} as const;
export type Action = keyof typeof actions;
export const actionNames = Object.keys(actions) as Action[];

/** Something that the user wants to have done with a run. An agentx that is open does it. */
export interface Order {
  id: string;
  /** When it was given, as an ISO date. */
  at: string;
  /** What the user calls the tool that passed it on. */
  by: string;
  run: string;
  action: Action;
  /** The id of the task that it is about. */
  task?: string;
  text?: string;
  /** What the task says from now on. The rest of it stays. */
  words?: Partial<TaskWords>;
}

export interface Outcome {
  text: string;
  isError?: true;
}

/** Has agentx work in the background when no window is open. Returns why that is not possible, for the user. */
export type Wake = () => Promise<string | undefined>;
/** How much longer than for an open window to wait for an agentx that has to start first. */
export const wakePatience = 3;

/** An old order could surprise the user, such as a deletion that they gave up on. */
const longest = 60_000;

/** Passes orders from the process that another AI tool talks to, to an agentx that is open. Each one is a file. */
export class Orders {
  private readonly folder: string;

  constructor(home: string) {
    this.folder = join(home, "orders");
  }

  private file = (id: string, kind: "order" | "taken" | "outcome") => join(this.folder, `${id}.${kind}.json`);

  /** Leaves an order, and waits until it is carried out. */
  async give(order: Omit<Order, "id" | "at">, { patience, longest: most = longest, wake }: { patience: number; longest?: number; wake?: Wake | undefined }): Promise<string> {
    const id = randomBytes(8).toString("hex");
    await this.write(id, "order", { ...order, id, at: new Date().toISOString() } satisfies Order);
    const outcome = () => read<Outcome>(this.file(id, "outcome"));
    const until = async (check: () => Promise<unknown>, time: number) => {
      for (const end = Date.now() + time; Date.now() < end; await new Promise((resolve) => setTimeout(resolve, 100))) if (await check()) return;
    };
    const isTaken = () => access(this.file(id, "order")).then(() => false, () => true);
    await until(isTaken, patience);
    const problem = !wake || (await isTaken()) ? undefined : await wake();
    if (wake && !problem) await until(isTaken, patience * wakePatience);
    // Nobody can take it any more after this.
    if (await this.take(id)) {
      await rm(this.file(id, "taken"), { force: true });
      throw new UserError(`Nothing has changed, because agentx is not at work in this project. ${problem ?? "The user has to open `agentx` there first."}`);
    }
    await until(outcome, most);
    const { text, isError } = (await outcome()) ?? { text: "agentx is still at it. Look with check_runs how it went." };
    await rm(this.file(id, "outcome"), { force: true });
    if (isError) throw new UserError(text);
    return text;
  }

  /** The orders that nobody has taken yet, oldest first. */
  async waiting(): Promise<Order[]> {
    const names = (await readdir(this.folder).catch(() => [])).filter((name) => name.endsWith(".order.json"));
    const orders = await Promise.all(names.map((name) => read<Order>(join(this.folder, name))));
    const found = orders.filter((order) => order !== undefined).sort((a, b) => a.at.localeCompare(b.at));
    const isOld = ({ at }: Order) => !(Date.now() - Date.parse(at) < longest);
    await Promise.all(found.filter(isOld).map(({ id }) => rm(this.file(id, "order"), { force: true })));
    return found.filter((order) => !isOld(order));
  }

  /** Whether this process is the one that carries it out. */
  take = (id: string): Promise<boolean> => rename(this.file(id, "order"), this.file(id, "taken")).then(() => true, () => false);

  /** Says how it went. */
  async report(id: string, outcome: Outcome): Promise<void> {
    await this.write(id, "outcome", outcome);
    await rm(this.file(id, "taken"), { force: true });
  }

  /** Writes then renames, so that nobody ever sees half a file. */
  private async write(id: string, kind: "order" | "outcome", value: object): Promise<void> {
    await mkdir(this.folder, { recursive: true });
    await writeFile(`${this.file(id, kind)}.tmp`, JSON.stringify(value));
    await rename(`${this.file(id, kind)}.tmp`, this.file(id, kind));
  }
}

const read = <T>(file: string): Promise<T | undefined> =>
  readFile(file, "utf8").then((text) => JSON.parse(text) as T).catch(() => undefined);
