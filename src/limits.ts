import { counterpartOf, modelFor, toolNames } from "./models/names.js";
import { LimitReached, type CliName, type Engine, type Limit, type ModelProvider } from "./models/provider.js";

/** An AI tool that takes over when another one is used up. Without a model, it gets the one that comes closest. */
export interface Backup {
  runWith: CliName;
  model?: string;
}

/** Every AI tool that an agent could run on. */
export interface AiTools extends ModelProvider {
  limits: Limits;
  /** The tools that are installed and signed in. */
  ready(): Promise<CliName[]>;
}

/** How long to stay away from a tool that does not say when it works again. */
const usualPause = 10 * 60_000;

/** How long a run waits when it cannot know when it can go on. */
const usualWait = 30 * 60_000;
/** The clock of the AI company and the one here are not the same. */
const spare = 60_000;
/** How often a run goes on by itself without any agent getting its work done, before it leaves that to the user. About a day. */
export const mostTries = 48;

/** When a run that a limit has stopped can go on. Waits longer each time that the limit did not end when it should have. */
export function goesOnAt(until: string | undefined, tries: number, now = Date.now()): string {
  const again = now + Math.min(usualWait, 2 ** tries * spare);
  return new Date(until ? Math.max(Date.parse(until) + spare, again) : now + usualWait).toISOString();
}

/** The limit that ends first, because the run can go on from then. */
const soonest = (limits: Limit[]) => limits.toSorted((a, b) => goesOnAt(a.until, 0).localeCompare(goesOnAt(b.until, 0)))[0]!;

/** What is used up at the moment, so that not every agent has to find that out again. */
export class Limits {
  private readonly known = new Map<string, { limit: Limit; ends: number }>();

  add(limit: Limit) {
    this.known.set(`${limit.runWith} ${limit.model ?? ""}`, { limit, ends: limit.until ? Date.parse(limit.until) : Date.now() + usualPause });
  }

  /** The limit that keeps an agent from running on this. */
  of({ runWith, model }: Engine): Limit | undefined {
    return ["", model].map((name) => this.known.get(`${runWith} ${name}`)).find((one) => one && one.ends > Date.now())?.limit;
  }

  /** It works, whatever was known about it. The user can have bought more, for example. */
  clear({ runWith, model }: Engine) {
    for (const name of ["", model]) this.known.delete(`${runWith} ${name}`);
  }
}

/** A time as the user would say it, with the day if that is not today. */
export function clock(date: string, now = new Date()): string {
  const then = new Date(date);
  const time = then.toTimeString().slice(0, 5);
  if (then.toDateString() === now.toDateString()) return time;
  return `${time} on ${then.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" }).replace(",", "")}`;
}

/** What is used up, such as "The usage limit of Claude is reached until 15:15". */
export const describeLimit = ({ runWith, model, until }: Limit) =>
  `The usage limit of ${toolNames[runWith]}${model ? ` for ${model}` : ""} is reached${until ? ` until ${clock(until)}` : ""}`;

export const engineName = ({ runWith, model }: Engine) => `${toolNames[runWith]} (${model})`;

/** Where an agent can run, in the order in which that is tried. Its own place comes first. */
export function enginesFor(own: Engine, backups: Backup[]): Engine[] {
  const all = [
    own,
    ...backups.map(({ runWith, model }) => ({
      runWith,
      model: model ? modelFor(runWith, model) : runWith === own.runWith ? own.model : counterpartOf(own.model, runWith),
    })),
  ];
  return all.filter((engine, index) => all.findIndex(({ runWith, model }) => runWith === engine.runWith && model === engine.model) === index);
}

/**
 * Has an agent work on the first of these that is not used up, and on the next one when that changes while it works.
 * Throws the limit when nothing is left.
 * @param attempt Is also told why the agent does not run on the first one, when that is so.
 */
export async function onFirstFree<T>(tools: AiTools, engines: Engine[], attempt: (engine: Engine, instead?: Limit) => Promise<T>): Promise<T> {
  const { limits } = tools;
  const [own] = engines as [Engine, ...Engine[]];
  let left = engines;
  let isChecked = false;
  let stopped: LimitReached | undefined;
  const reached: Limit[] = [];
  const missing = new Set<CliName>();
  while (left.length > 0) {
    // What is known can be out of date, so a tool that seems to be used up is still tried before giving up.
    const engine = left.find((one) => !limits.of(one)) ?? left[0]!;
    if (engine.runWith !== own.runWith && !isChecked) {
      isChecked = true;
      const ready = await tools.ready();
      for (const { runWith } of left) if (runWith !== own.runWith && !ready.includes(runWith)) missing.add(runWith);
      left = left.filter(({ runWith }) => !missing.has(runWith));
      continue;
    }
    left = left.filter((one) => one !== engine);
    try {
      const result = await attempt(engine, engine === own ? undefined : (reached[0] ?? limits.of(own)));
      limits.clear(engine);
      return result;
    } catch (error) {
      if (!(error instanceof LimitReached)) throw error;
      stopped = error;
      limits.add(error.limit);
      reached.push(error.limit);
    }
  }
  const lines = [
    ...new Set(reached.map(describeLimit)),
    ...[...missing].map((name) => `${toolNames[name]} could not take over, because it is not installed or not signed in`),
  ];
  throw new LimitReached(`${lines.join(". ")}.`, soonest(reached), stopped!.session);
}
