import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { withSettings } from "../src/agent-file.js";
import { chooseEngine, engineQuestion } from "../src/ai-choice.js";
import { configFile, configSchema, loadConfig, parseConfig } from "../src/config.js";
import { clock, describeLimit, enginesFor, Limits } from "../src/limits.js";
import { counterpartOf } from "../src/models/names.js";
import { LimitReached, type AgentTask, type CliName, type Limit } from "../src/models/provider.js";
import { usageOf } from "../src/ui/format.js";
import { bad, buildReport, git, good, look, pipelineFor, questionsFor, reply, sampleRepo, ScriptedHost, ScriptedProvider, spec, write } from "./helpers.js";

const until = new Date(Date.now() + 3_600_000).toISOString();
const limitOf = (more: Partial<Limit> = {}): Limit => ({ runWith: "claude", until, says: "You've hit your 5-hour limit", ...more });
const usedUp = (more: Partial<Limit> = {}, session?: string): never => {
  const limit = limitOf(more);
  throw new LimitReached(`${describeLimit(limit)}.`, limit, session);
};
type Script = NonNullable<ConstructorParameters<typeof ScriptedProvider>[0]>;
type Task = AgentTask<unknown>;

/** Has every agent run into a limit on one tool. */
class Limited extends ScriptedProvider {
  constructor(script: Script, private readonly isUsedUp: (task: Task) => boolean, installed: CliName[] = ["claude", "codex"]) {
    super(script);
    this.ready = async () => installed;
  }
  override async run<T>(task: AgentTask<T>) {
    if (this.isUsedUp(task as Task)) usedUp({ runWith: task.runWith });
    return { ...(await super.run(task)), session: `${task.runWith}-${this.calls.length}` };
  }
}

const switching = { sandbox: { enabled: false }, ifLimitReached: ["codex", "claude"] };
const ran = (provider: ScriptedProvider) => provider.calls.map(({ agent, task }) => `${agent} ${task.runWith}`).filter((one) => !one.startsWith("memory"));

describe("where an agent goes", () => {
  it("takes the closest model of the other tool, and leaves out its own place", () => {
    expect(enginesFor({ runWith: "claude", model: "sonnet" }, [{ runWith: "codex" }, { runWith: "claude" }])).toEqual([
      { runWith: "claude", model: "sonnet" },
      { runWith: "codex", model: "gpt-6.2-sol" },
    ]);
    expect(enginesFor({ runWith: "codex", model: "gpt-6.3-astra" }, [{ runWith: "codex" }, { runWith: "claude" }])[1]).toEqual({ runWith: "claude", model: "opus" });
    expect(enginesFor({ runWith: "claude", model: "opus" }, [{ runWith: "claude", model: "sonnet" }, { runWith: "codex", model: "gpt-6-luna" }]).map(({ model }) => model)).toEqual(["opus", "sonnet", "gpt-6-luna"]);
    expect(counterpartOf("claude-haiku-5-5", "codex")).toBe("gpt-6-luna");
    expect(counterpartOf("gpt-6.1-terra", "claude")).toBe("sonnet");
  });

  it("reads the setting in both forms", () => {
    expect(parseConfig({}).backups).toBeUndefined();
    expect(parseConfig({ ifLimitReached: [] }).backups).toEqual([]);
    expect(parseConfig({ ifLimitReached: [{ runWith: "claude", model: "sonnet" }, "codex"] }).backups).toEqual([{ runWith: "claude", model: "sonnet" }, { runWith: "codex" }]);
    expect(() => parseConfig({ ifLimitReached: ["gemini"] })).toThrow("ifLimitReached");
  });

  it("remembers a limit until it ends, for one model or for the whole tool", () => {
    const limits = new Limits();
    const opus = { runWith: "claude", model: "opus" } as const;
    limits.add(limitOf({ model: "opus" }));
    expect(limits.of(opus)).toBeDefined();
    expect(limits.of({ ...opus, model: "sonnet" })).toBeUndefined();
    limits.add(limitOf());
    expect(limits.of({ ...opus, model: "sonnet" })).toBeDefined();
    limits.clear(opus);
    expect(limits.of(opus)).toBeUndefined();
    limits.add(limitOf({ until: new Date(Date.now() - 1000).toISOString() }));
    expect(limits.of(opus)).toBeUndefined();
  });

  it("says the day only when it is not today", () => {
    const now = new Date(2026, 11, 28, 10, 0);
    expect(clock(new Date(2026, 11, 28, 15, 5).toISOString(), now)).toBe("15:05");
    expect(clock(new Date(2027, 0, 1, 9, 30).toISOString(), now)).toBe("09:30 on Fri 1 Jan");
  });
});

describe("a run whose AI tool is used up", () => {
  it("goes on with the other one, which gets what was done so far", async () => {
    let isBuilding = true;
    const provider = new ScriptedProvider({
      builder: [
        ({ cwd }) => (write(cwd, { "math.js": bad }), usedUp({}, "half")),
        ({ cwd }) => {
          isBuilding = false;
          expect(readFileSync(join(cwd, "math.js"), "utf8")).toBe(bad);
          return write(cwd, { "math.js": good }), buildReport;
        },
      ],
    });
    const host = new ScriptedHost();
    const { pipeline, run } = await pipelineFor(sampleRepo(), { provider, host, config: switching });
    await pipeline.start();
    expect(run.error).toBeUndefined();
    expect(isBuilding).toBe(false);
    expect(run.stage).toBe("merged");
    // The others do not try Claude again before the limit ends.
    expect(ran(provider)).toEqual(["spec claude", "builder claude", "builder codex", "tester codex", "reviewer codex"]);
    const second = provider.calls.filter(({ agent }) => agent === "builder")[1]!.task;
    expect(second).toMatchObject({ model: "gpt-6.2-sol", session: undefined });
    expect(second.prompt).toContain("The approved spec:");
    expect(second.prompt).toMatch(/was stopped halfway\. .*not committed yet: math\.js\./);
    expect(host.decisions.map(({ title }) => title)).toEqual(["Build this?", "Merge into main?"]);
    expect(host.lines.join("\n")).toMatch(/Works with Codex \(gpt-6\.2-sol\)\. The usage limit of Claude is reached until \d\d:\d\d/);
    expect(run.turns!.filter(({ agent }) => agent === "builder").map(({ on, because }) => [on!.runWith, Boolean(because)])).toEqual([["claude", false], ["codex", true]]);
    expect(run.stopped).toBeUndefined();
    expect(run.attempt).toBe(1);
  });

  it("goes on in the same conversation with another model of the same tool", async () => {
    const provider = new ScriptedProvider({ builder: [() => usedUp({ model: "sonnet" }, "half"), ({ cwd }) => (write(cwd, { "math.js": good }), buildReport)] });
    const { pipeline, run } = await pipelineFor(sampleRepo(), { provider, config: { ...switching, ifLimitReached: [{ runWith: "claude", model: "haiku" }] } });
    await pipeline.start();
    expect(run.stage).toBe("merged");
    const second = provider.calls.filter(({ agent }) => agent === "builder")[1]!.task;
    expect(second).toMatchObject({ runWith: "claude", model: "haiku", session: "half" });
    expect(second.prompt).toContain("You were stopped halfway");
    // Only that model was used up.
    expect(provider.calls.find(({ agent }) => agent === "reviewer")!.task.model).toBe("opus");
  });

  it("asks first when nothing is set, and can remember the answer for the project", async () => {
    const sample = sampleRepo();
    const provider = new Limited({}, ({ runWith }) => runWith === "claude");
    const host = new ScriptedHost({ "The usage limit of Claude": "always" });
    const { pipeline, run } = await pipelineFor(sample, { provider, host });
    await pipeline.start();
    expect(run.stage).toBe("merged");
    const asked = host.decisions.filter(({ title }) => title.startsWith("The usage limit"));
    expect(asked).toHaveLength(1);
    expect(asked[0]!.title).toMatch(/until \d\d:\d\d( on .+)?\. Go on with Codex\?$/);
    expect(asked[0]!.body).toContain("Codex then gets to see the code of this project.");
    expect(asked[0]!.options.map(({ id }) => id)).toEqual(["once", "always", "pause"]);
    expect(JSON.parse(readFileSync(join(sample.repo, configFile), "utf8"))).toEqual({ ...configSchema.parse({}), ifLimitReached: ["codex", "claude"] });
  });

  it("keeps the work of the agent when the user pauses, and goes on from there", async () => {
    const sample = sampleRepo();
    const first = new ScriptedProvider({ builder: [({ cwd }) => (write(cwd, { "math.js": bad }), usedUp({}, "half"))] });
    const { pipeline, run } = await pipelineFor(sample, { provider: first, host: new ScriptedHost({ "The usage limit": "pause" }) });
    await pipeline.start();
    expect(run.stage).toBe("build");
    expect(run.error).toMatch(/^The usage limit of Claude is reached until .+\.$/);
    expect(run.stopped).toMatchObject([{ agent: "builder", session: "half" }]);

    const second = new ScriptedProvider({
      builder: [
        ({ cwd }) => {
          expect(readFileSync(join(cwd, "math.js"), "utf8")).toBe(bad);
          return write(cwd, { "math.js": good }), buildReport;
        },
      ],
    });
    const again = await pipelineFor(sample, { provider: second, run });
    await again.pipeline.start();
    expect(run.error).toBeUndefined();
    expect(run.stage).toBe("merged");
    expect(second.calls[0]!.task).toMatchObject({ runWith: "claude", session: "half" });
  });

  describe("while several builders are at work", () => {
    const tasks = ["Multiply", "Two", "Three"].map((title, index) => ({ id: `T${index + 1}`, title, goal: "", doneWhen: "", criteria: index === 0 ? ["C1"] : [], files: [], after: [] }));
    const plan = { spec: [() => ({ spec: { ...spec, tasks } })] };
    const titleOf = ({ prompt }: Task) => /# Your task: (.+)/.exec(prompt)![1]!;
    /** Every builder on Claude leaves something half done, once all of them have started. The third one finishes. */
    const halfway = () => {
      let started = 0;
      return async (task: Task) => {
        const title = titleOf(task);
        started++;
        await vi.waitFor(() => expect(started).toBeGreaterThanOrEqual(3), { timeout: 60_000 });
        write(task.cwd, { [`${title}.txt`]: title === "Three" ? "done" : "half" });
        return title === "Three" ? buildReport : usedUp({}, `half-${title}`);
      };
    };
    const finisher = () => {
      const seen: { title: string; runWith: CliName; session?: string | undefined; found: string }[] = [];
      const finish = (task: Task) => {
        const title = titleOf(task);
        seen.push({ title, runWith: task.runWith, session: task.session, found: readFileSync(join(task.cwd, `${title}.txt`), "utf8") });
        write(task.cwd, { [`${title}.txt`]: "done", ...(title === "Multiply" && { "math.js": good }) });
        return buildReport;
      };
      return { seen, finish };
    };
    const work = (sample: ReturnType<typeof sampleRepo>) => ["Multiply", "Two", "Three"].map((title) => git(sample.origin, "show", `main:${title}.txt`));

    it("asks once, and each one goes on in its own folder", async () => {
      const sample = sampleRepo();
      const { seen, finish } = finisher();
      const claude = halfway();
      const provider = new ScriptedProvider({ ...plan, builder: [(task) => (task.runWith === "claude" ? claude(task) : finish(task))] });
      const host = new ScriptedHost({ "The usage limit": "once" });
      const { pipeline, run } = await pipelineFor(sample, { provider, host });
      await pipeline.start();
      expect(run.error).toBeUndefined();
      expect(run.stage).toBe("merged");
      expect(host.decisions.filter(({ title }) => title.startsWith("The usage limit"))).toHaveLength(1);
      expect(seen.sort((a, b) => a.title.localeCompare(b.title))).toEqual(["Multiply", "Two"].map((title) => ({ title, runWith: "codex", session: undefined, found: "half" })));
      expect(work(sample)).toEqual(["done", "done", "done"]);
      expect(run.stopped).toBeUndefined();
    });

    it("keeps what each one has left when the user pauses", async () => {
      const sample = sampleRepo();
      const { seen, finish } = finisher();
      const host = new ScriptedHost({ "The usage limit": "pause" });
      const { pipeline, run, store } = await pipelineFor(sample, { provider: new ScriptedProvider({ ...plan, builder: [halfway()] }), host });
      await pipeline.start();
      expect(host.decisions.filter(({ title }) => title.startsWith("The usage limit"))).toHaveLength(1);
      expect(run.error).toContain("The usage limit of Claude is reached");
      expect(run.stopped!.map(({ task }) => task).sort()).toEqual(["T1", "T2"]);

      const saved = await store.load(run.id);
      await (await pipelineFor(sample, { provider: new ScriptedProvider({ ...plan, builder: [finish] }), run: saved })).pipeline.start();
      expect(saved.error).toBeUndefined();
      expect(saved.stage).toBe("merged");
      expect(seen.sort((a, b) => a.title.localeCompare(b.title))).toEqual(["Multiply", "Two"].map((title) => ({ title, runWith: "claude", session: `half-${title}`, found: "half" })));
      expect(work(sample)).toEqual(["done", "done", "done"]);
      expect(saved.stopped).toBeUndefined();
    });

    it("goes back to the folder of a single one that was stopped", async () => {
      const sample = sampleRepo();
      const { seen, finish } = finisher();
      const all = halfway();
      const first = new ScriptedProvider({ ...plan, builder: [async (task) => (titleOf(task) === "Two" ? all(task) : (await all(task).catch(() => {}), finish(task)))] });
      const { pipeline, run } = await pipelineFor(sample, { provider: first, config: { sandbox: { enabled: false }, ifLimitReached: [] } });
      await pipeline.start();
      expect(run.stopped!.map(({ task }) => task)).toEqual(["T2"]);
      seen.length = 0;
      await (await pipelineFor(sample, { provider: new ScriptedProvider({ ...plan, builder: [finish] }), run })).pipeline.start();
      expect(run.stage).toBe("merged");
      expect(seen).toEqual([{ title: "Two", runWith: "claude", session: "half-Two", found: "half" }]);
      expect(work(sample)).toEqual(["done", "done", "done"]);
    });
  });

  it("does not take the half-finished tests of a tester for a problem of the builder", async () => {
    const sample = sampleRepo();
    const halfway = { "test/multiply.test.js": "this is not finished" };
    const first = new ScriptedProvider({ tester: [({ cwd }) => (write(cwd, halfway), usedUp())] });
    const { pipeline, run } = await pipelineFor(sample, { provider: first, config: { ...switching, ifLimitReached: [] } });
    await pipeline.start();
    expect(run.stopped).toMatchObject([{ agent: "tester" }]);
    const second = new ScriptedProvider();
    await (await pipelineFor(sample, { provider: second, run })).pipeline.start();
    expect(run.stage).toBe("merged");
    expect(ran(second)).toEqual(["tester claude", "reviewer claude"]);
  });

  it("drops the half-finished work when the user asks for something else in the meantime", async () => {
    const sample = sampleRepo();
    const first = new ScriptedProvider({ tester: [({ cwd }) => (write(cwd, { "test/left.test.js": "half" }), usedUp())] });
    const { pipeline, run } = await pipelineFor(sample, { provider: first, config: { ...switching, ifLimitReached: [] } });
    await pipeline.start();
    run.messages = ["Also handle zero"];
    const second = new ScriptedProvider();
    const again = await pipelineFor(sample, { provider: second, run });
    await again.pipeline.start();
    expect(run.stage).toBe("merged");
    expect(ran(second)[0]).toBe("builder claude");
    expect(run.acceptance!.files).toEqual(["test/multiply.test.js"]);
  });

  it("pauses and says when it can go on, once every tool is used up", async () => {
    const provider = new Limited({}, () => true);
    const { pipeline, run } = await pipelineFor(sampleRepo(), { provider, config: switching });
    await pipeline.start();
    expect(run.error).toMatch(/^The usage limit of Claude is reached until .+\. The usage limit of Codex is reached until .+\.$/);
  });

  it("says when the other tool is not there to take over, and does not offer it", async () => {
    const isClaude = ({ runWith }: Task) => runWith === "claude";
    const set = await pipelineFor(sampleRepo(), { provider: new Limited({}, isClaude, ["claude"]), config: switching });
    await set.pipeline.start();
    expect(set.run.error).toContain("Codex could not take over, because it is not installed or not signed in.");
    const host = new ScriptedHost();
    const unset = await pipelineFor(sampleRepo(), { provider: new Limited({}, isClaude, ["claude"]), host });
    await unset.pipeline.start();
    expect(host.decisions).toEqual([]);
    expect(unset.run.error).toMatch(/^The usage limit of Claude is reached/);
  });

  it("starts a new conversation when the work has moved to another tool, and counts both", async () => {
    let isUsedUp = false;
    const provider = new Limited(
      { reviewer: [() => ((isUsedUp = true), { summary: "No", findings: [{ severity: "blocking", location: "math.js:2", problem: "Overflows" }] }), () => ({ summary: "Fine", findings: [] })] },
      ({ runWith }) => isUsedUp && runWith === "claude",
    );
    const { pipeline, run } = await pipelineFor(sampleRepo(), { provider, config: switching });
    await pipeline.start();
    expect(run.stage).toBe("merged");
    const builders = provider.calls.filter(({ agent }) => agent === "builder").map(({ task }) => [task.runWith, task.session]);
    expect(builders).toEqual([["claude", undefined], ["codex", undefined]]);
    expect(usageOf([run], "builder").inputTokens).toBe(200);
  });
});

describe("a question when the AI tool is used up", () => {
  const isClaude = ({ runWith }: Task) => runWith === "claude";

  it("is answered by the other one", async () => {
    const sample = sampleRepo();
    write(sample.repo, { [configFile]: JSON.stringify({ ifLimitReached: ["codex"] }) });
    const provider = new Limited({ coordinator: [() => look("repo")] }, isClaude);
    const questions = questionsFor(sample, provider);
    const first = await questions.settled(questions.ask("What does add do?"));
    expect(first.error).toBeUndefined();
    expect(first.turns[0]!.reply!.answer).toBe(reply.answer);
    expect(first.sessionWith).toBe("codex");
    expect(ran(provider)).toEqual(["coordinator codex", "question codex"]);
  });

  it("says what is used up, and where to change that", async () => {
    const questions = questionsFor(sampleRepo(), new Limited({}, isClaude));
    const { error } = await questions.settled(questions.ask("What does add do?"));
    expect(error).toMatch(/^The usage limit of Claude is reached until .+\. .*"Usage limits"/);
  });
});

describe("choosing the AI of an agent", () => {
  it("goes into the settings, or into the agent's file when that decides", async () => {
    const { repo } = sampleRepo();
    write(repo, {
      [configFile]: JSON.stringify({ runWith: { default: "claude" }, docs: false }),
      ".agentx/agents/tester.md": "---\n# Slower, but it thinks more.\neffort: high\n---\nTest it well.\n",
      ".agentx/agents/reviewer.md": "---\nmodel: haiku # cheap\n---\n",
      ".agentx/agents/style.md": "Look at the names.\n",
    });
    for (const [agent, answer] of [["builder", "codex opus"], ["tester", "codex sonnet"], ["reviewer", "codex haiku"], ["style", "claude haiku"], ["spec", "now"]] as const) {
      await chooseEngine(repo, agent, answer);
    }
    expect(JSON.parse(readFileSync(join(repo, configFile), "utf8"))).toEqual({
      docs: false,
      runWith: { default: "claude", builder: "codex", tester: "codex" },
      models: { builder: "opus", tester: "sonnet" },
    });
    const file = (name: string) => readFileSync(join(repo, `.agentx/agents/${name}.md`), "utf8");
    expect(file("tester")).toContain("# Slower");
    expect(file("reviewer")).toBe("---\nmodel: haiku # cheap\nrunWith: codex\n---\n");
    expect(file("style")).toBe("---\nrunWith: claude\nmodel: haiku\n---\nLook at the names.\n");
    const { agents } = await loadConfig(repo);
    expect(["builder", "tester", "reviewer", "style", "spec"].map((name) => `${agents[name]!.runWith} ${agents[name]!.model}`)).toEqual([
      "codex gpt-6.3-astra",
      "codex gpt-6.2-sol",
      "codex gpt-6-luna",
      "claude haiku",
      "claude opus",
    ]);
  });

  it("keeps the comments of a file that agentx has prepared", () => {
    const file = withSettings("---\n# model: opus\n# effort: high\n---\n<!-- note -->\n", { runWith: "codex" });
    expect(file).toContain("# effort: high");
    expect(file).toContain("runWith: codex\n---\n<!-- note -->\n");
  });

  it("offers what is set now first, and says what is not installed", () => {
    const { options } = engineQuestion("builder", { runWith: "codex", model: "gpt-6.1-terra" }, ["codex"]);
    expect(options[0]!.label).toBe("Codex (gpt-6.1-terra), as it is now");
    expect(options).toHaveLength(7);
    expect(options.find(({ id }) => id === "claude opus")!.label).toBe("Claude (opus), the strongest, once you have installed it and signed in");
  });
});
