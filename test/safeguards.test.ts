import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { changeSettings, configFile, configSchema, parseConfig, rulesIn } from "../src/config.js";
import { changedDependencies } from "../src/gates.js";
import { judge, safeguardsSchema, type ChangeFacts, type Safeguards } from "../src/safeguards.js";
import { buildReport, git, good, pipelineFor, sampleRepo, ScriptedHost, ScriptedProvider, spec, write } from "./helpers.js";

const facts: ChangeFacts = {
  size: "small",
  gates: [{ id: "tests", label: "Tests", status: "passed", evidence: "4 tests passed" }],
  commands: [],
  lines: 12,
  uncounted: [],
  packages: [],
  setupFiles: [],
  matching: {},
};
const rules = (safeguards: Partial<Safeguards> = {}) => ({ safeguards: safeguardsSchema.parse({ mode: "practice", ...safeguards }), commands: [] });
const reasons = (change: Partial<ChangeFacts>, ...all: ReturnType<typeof rules>[]) => {
  const { wouldMerge, reasons } = judge({ ...facts, ...change }, all.length > 0 ? all : [rules()]);
  return wouldMerge ? "merges" : reasons.join("; ");
};

describe("the verdict about a change", () => {
  it("is to merge when nothing speaks against it", () => {
    expect(judge(facts, [rules()])).toEqual({ wouldMerge: true, reasons: ["Every check clearly passed", "Small run, 12 changed lines"] });
  });

  it.each([
    ["a check that failed", { gates: [{ id: "x", label: "Review", status: "failed", evidence: "One problem" }] }, "Review: One problem"],
    ["a check that did not run", { gates: [{ id: "x", label: "Review", status: "waiting", evidence: "" }] }, "Review: has not passed"],
    ["a check that proved nothing", { gates: [{ id: "x", label: "Tests", status: "passed", evidence: "There are none", isUnsure: true }] }, "Tests: There are none"],
    ["no checks at all", { gates: [] }, "Nothing was checked"],
    ["a change to the rules", { setupFiles: [configFile] }, "It changes agentx.config.json, which decides how agentx works here"],
    ["a larger run", { size: "medium" }, "It is a medium run. Only small runs may go through"],
    ["too many lines", { lines: 201 }, "It changes 201 lines, and your limit is 200"],
    ["lines that cannot be counted", { uncounted: ["logo.png"] }, "It changes logo.png, where lines cannot be counted"],
    ["other packages", { packages: ["a", "b", "c", "d"] }, "It adds or changes packages: a, b and 2 more"],
  ] as [string, Partial<ChangeFacts>, string][])("is to wait for %s", (_name, change, reason) => {
    expect(reasons(change)).toBe(reason);
  });

  it("follows what the user allows", () => {
    const wide = rules({ sizes: ["small", "medium", "large"], maxChangedLines: null, newDependencies: true });
    expect(reasons({ size: "large", lines: 9000, uncounted: ["logo.png"], packages: ["a"] }, wide)).toBe("merges");
  });

  it("needs every set of rules to agree", () => {
    expect(reasons({ lines: 50 }, rules(), rules({ maxChangedLines: 20 }))).toBe("It changes 50 lines, and your limit is 20");
    const guarded = rules({ alwaysAsk: ["src/login/**"] });
    expect(reasons({ matching: { "src/login/**": ["src/login/a.js"] } }, rules(), guarded)).toBe("It changes src/login/a.js, which you want to see first");
  });

  it("needs the commands that are required now, exactly as they are written", () => {
    const lint = { id: "lint", label: "Lint", command: "npm run lint" };
    const gates = [...facts.gates, { id: "lint", label: "Lint", status: "passed" as const, evidence: "passed" }];
    const required = [{ ...rules(), commands: [lint] }];
    expect(judge({ ...facts, gates, commands: [lint] }, required).wouldMerge).toBe(true);
    expect(judge({ ...facts, gates, commands: [{ id: "lint", command: "true" }] }, required).reasons).toEqual(['Lint: "npm run lint" has to pass, but this run did not use it']);
    expect(judge(facts, required).wouldMerge).toBe(false);
  });
});

it("sees packages that come, go, and change", () => {
  const before = JSON.stringify({ dependencies: { a: "1", b: "1" }, scripts: { x: "1" } });
  expect(changedDependencies("package.json", before, JSON.stringify({ dependencies: { a: "2", c: "1" }, scripts: { x: "2" } }))).toEqual(["a", "b", "c"]);
  expect(changedDependencies("package.json", before, before)).toEqual([]);
  expect(changedDependencies("package.json", before, "{")).toEqual(["package.json"]);
  expect(changedDependencies("go.mod", "require x v1\n", "")).toEqual(["require x v1"]);
});

describe("the settings", () => {
  it("are careful and off unless the user says otherwise", () => {
    expect(parseConfig({}).autoMerge).toEqual({ mode: "off", sizes: ["small"], maxChangedLines: 200, newDependencies: false, alwaysAsk: [] });
    expect(rulesIn("{}")).toEqual({ commands: [] });
    expect(() => parseConfig({ autoMerge: { mode: "on" } })).toThrow("agentx cannot merge without you yet");
    expect(() => rulesIn("[]")).toThrow("has to hold settings");
  });

  it("change without touching the rest of the file, and never break it", async () => {
    const { repo } = sampleRepo();
    write(repo, { [configFile]: '{\n\t"docs": false\n}\n' });
    await changeSettings(repo, ({ autoMerge }) => ({ autoMerge: { ...autoMerge, mode: "practice" } }));
    const text = readFileSync(join(repo, configFile), "utf8");
    expect(text).toMatch(/^\{\n\t"docs": false,\n\t"autoMerge": \{\n\t\t"mode": "practice"/);
    await expect(changeSettings(repo, () => ({ checks: [{ name: "Tests", command: "x" }] }))).rejects.toThrow("agentx uses itself");
    expect(readFileSync(join(repo, configFile), "utf8")).toBe(text);
  });
});

describe("practice mode", () => {
  const small = { ...spec, size: "small" as const };
  /** Builds with the settings in the project, and returns what is said about it before the merge. */
  async function practise(autoMerge: Partial<Safeguards> | undefined, options: { builds?: Record<string, string>; uncommitted?: object; checks?: object[] } = {}) {
    const sample = sampleRepo();
    if (autoMerge) {
      write(sample.repo, { [configFile]: JSON.stringify({ autoMerge, checks: options.checks }) });
      git(sample.repo, "add", "--all");
      git(sample.repo, "commit", "--quiet", "--message", "Set up");
      git(sample.repo, "push", "--quiet", "origin", "main");
    }
    if (options.uncommitted) write(sample.repo, { [configFile]: JSON.stringify(options.uncommitted) });
    const provider = new ScriptedProvider({
      spec: [() => ({ spec: small })],
      builder: [
        ({ cwd }) => {
          write(cwd, options.builds ?? { "math.js": good });
          return buildReport;
        },
      ],
      reviewer: [() => ({ summary: "Fine", findings: [], criteria: [{ id: "C1", met: true, evidence: "seen" }] })],
    });
    const host = new ScriptedHost({ "The builder wants": "allow" });
    const { pipeline, run } = await pipelineFor(sample, { provider, host });
    await pipeline.start();
    expect(run.error).toBeUndefined();
    expect(run.stage).toBe("merged");
    return host.decisions.at(-1)!.sections!.find(({ title }) => title.startsWith("Practice"));
  }
  const would = "Practice: agentx would have merged this";
  const waits = (...items: unknown[]) => ({ title: "Practice: agentx would have waited for you", items });

  it("says nothing while it is off", async () => {
    expect(await practise(undefined)).toBeUndefined();
    expect(await practise({ maxChangedLines: 5 })).toBeUndefined();
  });

  it("still asks, and says that it would have merged", async () => {
    expect(await practise({ mode: "practice" })).toMatchObject({ title: would, tone: "good" });
    // Also before the user has committed the rules.
    expect(await practise(undefined, { uncommitted: { autoMerge: { mode: "practice" } } })).toMatchObject({ title: would });
    // A committed file that only has the defaults asks for nothing.
    const uncommitted = { autoMerge: { mode: "practice", maxChangedLines: 500, sizes: ["small", "medium", "large"] } };
    expect(await practise(configSchema.parse({}).autoMerge, { uncommitted, builds: { "math.js": good, "b.js": "1;\n".repeat(300) } })).toMatchObject({ title: would });
  });

  it.each(["math.js", "MATH.js", "*.js", "**/math.js"])("waits for a file that is guarded as %s", async (pattern) => {
    expect(await practise({ mode: "practice", alwaysAsk: [pattern] })).toEqual(waits("It changes math.js, which you want to see first"));
  });

  it.each(["src/pay", "src/pay/", "src/pay/**"])("waits for a file that is new in the folder %s", async (pattern) => {
    const builds = { "math.js": good, "src/pay/card/a.js": "" };
    expect(await practise({ mode: "practice", alwaysAsk: [pattern] }, { builds })).toEqual(waits("It changes src/pay/card/a.js, which you want to see first"));
  });

  it("does not let a change loosen the rules it is judged by", async () => {
    const builds = { "math.js": good, [configFile]: JSON.stringify({ autoMerge: { mode: "practice", maxChangedLines: null } }) };
    expect(await practise({ mode: "practice", maxChangedLines: 1 }, { builds })).toEqual(
      waits("It changes agentx.config.json, which decides how agentx works here", expect.stringMatching(/^It changes \d+ lines, and your limit is 1$/)),
    );
  });

  it("does not let the user's own folder loosen what the base branch asks for", async () => {
    const uncommitted = { autoMerge: { mode: "practice", maxChangedLines: null } };
    expect(await practise({ mode: "practice", maxChangedLines: 1 }, { uncommitted, builds: { "math.js": good, "b.js": "1;\n" } })).toEqual(waits("It changes 2 lines, and your limit is 1"));
  });

  it("waits when the rules cannot be read", async () => {
    expect(await practise({ mode: "practice", alwaysAsk: ["../elsewhere"] })).toEqual(waits(expect.stringContaining("agentx could not check your safeguards")));
  });

  it("waits for new packages, also when the user has allowed them in the run", async () => {
    const manifest = JSON.stringify({ name: "sample", type: "module", scripts: { test: "node --test" }, dependencies: { "left-pad": "1" } });
    expect(await practise({ mode: "practice" }, { builds: { "math.js": good, "package.json": manifest } })).toEqual(waits("It adds or changes packages: left-pad"));
  });
});
