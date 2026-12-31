import { describe, expect, it } from "vitest";
import { mostTries } from "../src/limits.js";
import { LimitReached } from "../src/models/provider.js";
import { duration, howItWent, outcomesDetails, outcomesLine, outcomesOf, reasonsOf, timesOf } from "../src/outcomes.js";
import { newRun } from "../src/pipeline.js";
import { Stopwatch } from "../src/stopwatch.js";
import type { Run, StopReason } from "../src/types.js";
import { advice, buildReport, good, pipelineFor, sampleRepo, ScriptedHost, ScriptedProvider, write } from "./helpers.js";

describe("the time of a run", () => {
  const minute = 60_000;

  function start() {
    const run: Pick<Run, "times"> = {};
    let now = 1_000_000;
    const watch = new Stopwatch(run, () => now);
    /** The clock moves on, and the stopwatch looks at it as often as it does by itself. */
    const pass = (minutes: number) => {
      for (let step = 0; step < minutes * 2; step += 1) {
        now += minute / 2;
        watch.look();
      }
    };
    return { run, watch, pass, sleep: (minutes: number) => void (now += minutes * minute) };
  }
  /** Something that lasts until it is told to end. */
  function open() {
    let end = () => {};
    const lasts = new Promise<void>((resolve) => (end = resolve));
    return { lasts: () => lasts, end };
  }

  it("counts for the step that is on, and waiting for the user counts apart", async () => {
    const { run, watch, pass } = start();
    watch.at("plan");
    pass(2);
    const question = open();
    const asked = watch.asking(question.lasts);
    pass(10);
    question.end();
    await asked;
    pass(1);
    watch.at("build");
    pass(4);
    watch.at();
    // The run is paused.
    pass(30);
    expect(run.times).toEqual({ plan: { work: 3 * minute, wait: 10 * minute }, build: { work: 4 * minute, wait: 0 } });
  });

  it("is work while one agent asks and another goes on", async () => {
    const { run, watch, pass } = start();
    const [question, work] = [open(), open()];
    watch.at("build");
    const asks = watch.working(() => watch.held(() => watch.asking(question.lasts)));
    const works = watch.working(work.lasts);
    pass(2);
    work.end();
    await works;
    pass(3);
    question.end();
    await asks;
    watch.at();
    expect(run.times).toEqual({ build: { work: 2 * minute, wait: 3 * minute } });
  });

  it("leaves out the time in which the computer was asleep", () => {
    const { run, watch, pass, sleep } = start();
    watch.at("build");
    pass(1);
    sleep(8 * 60);
    pass(1);
    watch.at();
    expect(run.times!.build!.work).toBeLessThanOrEqual(2 * minute);
  });
});

describe("what a run needed the user for", () => {
  async function start(script: ConstructorParameters<typeof ScriptedProvider>[0] = {}, replies: ConstructorParameters<typeof ScriptedHost>[0] = {}, more: Partial<Run> = {}) {
    const { pipeline, run, store } = await pipelineFor(sampleRepo(), { provider: new ScriptedProvider(script), host: new ScriptedHost({ "The usage limit": "pause", ...replies }) });
    Object.assign(run, more);
    await pipeline.start();
    return { run, saved: await store.load(run.id) };
  }

  it("is nothing when it only asked for the decisions that are always up to the user", async () => {
    const { run, saved } = await start({}, { "Merge into": "leave" });
    expect(saved.stage).toBe("left-open");
    expect(reasonsOf(saved)).toEqual([]);
    expect(howItWent(saved)).toMatch(/^No help needed: .+ of work, .+ waiting for you\.$/);
    expect(timesOf(run).map(({ label }) => label)).toEqual(["Plan", "Set up", "Build", "Test", "Docs", "Review", "Merge"]);
  });

  it("is still nothing when agents solve a failed check themselves", async () => {
    const problem = { summary: "No", findings: [{ severity: "blocking", location: "math.js:2", problem: "Overflows" }] };
    const { run } = await start({ reviewer: [() => problem, () => ({ summary: "Fine", findings: [] })], planner: [() => advice] });
    expect(run.stage).toBe("merged");
    expect(reasonsOf(run)).toEqual([]);
  });

  it("names each reason once", async () => {
    let builds = 0;
    const builder = ({ cwd }: { cwd: string }) => {
      write(cwd, { "math.js": `${good}// ${(builds += 1)}\n` });
      return { ...buildReport, newServices: ["Mailer"] };
    };
    const { run } = await start({ builder: [builder] }, { "The builder wants": "allow", "Merge into": [{ id: "change", text: "Also round it" }, { id: "change", text: "Up" }, "merge"] });
    expect(run.stage).toBe("merged");
    // Allowing a new service is always up to the user.
    expect(reasonsOf(run)).toEqual(["change"]);
    expect(howItWent(run)).toContain("Needed your help:");
  });

  it("is kept when the run stops", async () => {
    const stops = async (error: Error, agent = "builder", more?: Partial<Run>) => {
      const { run, saved } = await start({ [agent]: [() => Promise.reject(error)] }, {}, more);
      expect(run.error).toBeDefined();
      return reasonsOf(saved);
    };
    expect(await stops(new Error("Broken"))).toEqual(["error"]);
    const limit = new LimitReached("Used up.", { runWith: "claude", says: "Used up" });
    // It goes on by itself, until it has tried that too often. An agent that gets its work done starts the count again.
    const triedOften = { goesOn: { at: new Date().toISOString(), because: "limit" as const, tries: mostTries } };
    expect(await stops(limit)).toEqual([]);
    expect(await stops(limit, "builder", triedOften)).toEqual([]);
    expect(await stops(limit, "spec", triedOften)).toEqual(["limit"]);
  });
});

describe("how well runs finish", () => {
  const minute = 60_000;
  let day = 0;
  const ended = (stage: Run["stage"], stops: StopReason[], build = 10, more: Partial<Run> = {}): Run => ({
    ...newRun({ id: `run-${(day += 1)}`, idea: "An idea", repoRoot: "/repo", baseBranch: "main", home: "/home" }),
    updatedAt: new Date(day * 24 * 60 * minute).toISOString(),
    stage,
    tasks: [],
    stops: stops.map((why) => ({ at: "", why })),
    times: { plan: { work: 2 * minute, wait: 5 * minute }, build: { work: build * minute, wait: 0 } },
    ...more,
  });

  it("counts the runs that needed no help, and says what the others needed", () => {
    const runs = [
      ended("merged", []),
      ended("left-open", [], 14),
      ended("merged", ["limit", "limit", "permission"], 40),
      ended("cancelled", ["limit"], 1),
      // Given up on, in the archive.
      ended("build", ["retries"], 1, { archivedAt: "2026-01-01" }),
    ];
    const outcomes = outcomesOf(runs)!;
    expect(outcomesLine(outcomes)).toBe("2 of 5 runs finished without your help");
    expect(outcomesDetails(outcomes)).toEqual([
      { label: "Needed you for", text: "a usage limit (2), a problem that agentx could not solve (1), a permission for an agent (1)" },
      { label: "Never finished", text: "2 runs" },
      { label: "Usual work", text: "16 min: Plan 2 min, Build 14 min" },
      { label: "Usual wait", text: "5 min for you" },
    ]);
  });

  it("leaves out runs that are still going, that were never approved, and that agentx did not measure", () => {
    const old = ended("merged", []);
    delete old.stops;
    const unapproved = ended("cancelled", []);
    delete unapproved.tasks;
    expect(outcomesOf([ended("build", ["error"]), unapproved, old])).toBeUndefined();
    expect(howItWent(old)).toBeUndefined();
    expect(timesOf(old)).toEqual([]);
  });

  it("goes by the latest twenty", () => {
    const early = Array.from({ length: 10 }, () => ended("merged", ["error"]));
    const late = Array.from({ length: 20 }, () => ended("merged", []));
    expect(outcomesLine(outcomesOf([...early, ...late])!)).toBe("20 of 20 runs finished without your help");
  });

  it("says times in words", () => {
    expect([10_000, 5 * minute, 60 * minute, 125 * minute].map(duration)).toEqual(["under 1 min", "5 min", "1 h", "2 h 5 min"]);
  });
});
