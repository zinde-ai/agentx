import type { Run } from "./types.js";

/** How often to look at the clock while nothing happens. */
const lookEvery = 5_000;
/** A longer gap means that the computer was asleep, so nobody worked and nobody waited. */
const longestGap = 60_000;

/** Measures how long each step of a run takes, and keeps apart how long it only waits for the user. */
export class Stopwatch {
  private step?: string;
  private last = 0;
  private timer?: NodeJS.Timeout;
  private agents = 0;
  private questions = 0;

  constructor(
    private readonly run: Pick<Run, "times">,
    private readonly now = Date.now,
  ) {}

  /** Goes on with a step, or stops. */
  at(step?: string) {
    this.look();
    this.step = step;
    if (step) this.timer ??= setInterval(this.look, lookEvery).unref();
    else {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }

  /** Adds the time since the last look. */
  look = () => {
    const now = this.now();
    const passed = now - this.last;
    this.last = now;
    if (!this.step || passed <= 0 || passed > longestGap) return;
    const time = ((this.run.times ??= {})[this.step] ??= { work: 0, wait: 0 });
    // While one agent asks, others can go on.
    time[this.questions > 0 && this.agents === 0 ? "wait" : "work"] += passed;
  };

  /** Lasts as long as an agent is at work. */
  working = <T>(work: () => Promise<T>) => this.during(() => (this.agents += 1), work, () => (this.agents -= 1));

  /** Lasts as long as an agent that is at work can only go on after an answer. */
  held = <T>(work: () => Promise<T>) => this.during(() => (this.agents -= 1), work, () => (this.agents += 1));

  /** Lasts as long as the user has a question to answer. */
  asking = <T>(work: () => Promise<T>) => this.during(() => (this.questions += 1), work, () => (this.questions -= 1));

  private async during<T>(begin: () => void, work: () => Promise<T>, end: () => void): Promise<T> {
    this.look();
    begin();
    try {
      return await work();
    } finally {
      this.look();
      end();
    }
  }
}
