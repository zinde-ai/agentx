import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { Section } from "../src/pipeline.js";
import { readable, whatToShow } from "../src/result.js";
import { gatesOf } from "../src/steps.js";
import type { AgentTask } from "../src/models/provider.js";
import type { Build, Run } from "../src/types.js";
import { bad, buildReport, FakeForge, git, good, pipelineFor, sampleRepo, ScriptedHost, ScriptedProvider, spec, write } from "./helpers.js";

const multiply = `node --input-type=module -e 'import { multiply } from "./math.js"; console.log("3 x 4 =", multiply(3, 4))'`;
const show = [{ title: "Multiplying 3 and 4", command: multiply }];
const shows = (some: { title: string; command: string }[], more: object = {}) => ({ ...buildReport, show: some, nothingToShow: "", ...more });
/** A builder that builds the right thing, and reports each of these in turn. */
const builder = (...reports: object[]) => reports.map((report) => ({ cwd }: AgentTask<unknown>) => (write(cwd, { "math.js": good }), report));
const small = { spec: [() => ({ spec: { ...spec, size: "small" } })] };
const review = { summary: "Fine", findings: [], criteria: [{ id: "C1", met: true, evidence: "math.js" }] };

/** What the user reads when they are asked to merge. */
const asked = (host: ScriptedHost): Section[] => host.decisions.findLast(({ title }) => title.startsWith("Merge into"))!.sections!;
const text = (sections: Section[]) => sections.map((one) => [one.title, one.text, one.output].join("\n")).join("\n");

async function start(script: ConstructorParameters<typeof ScriptedProvider>[0]) {
  const provider = new ScriptedProvider(script);
  const host = new ScriptedHost();
  const sample = sampleRepo();
  const forge = new FakeForge(sample.origin);
  const { pipeline, run, store } = await pipelineFor(sample, { provider, host, forge });
  await pipeline.start();
  expect(run.error).toBeUndefined();
  expect(run.stage).toBe("merged");
  return { provider, host, sample, forge, run, store };
}

describe("the result of a change", () => {
  it("is what agentx saw itself, for the reviewer and for the user before they merge", async () => {
    const { provider, host, run, forge } = await start({ builder: builder(shows(show)) });
    expect(run.gates.result).toEqual({ status: "passed", evidence: "Ran the finished change once" });
    const shown = asked(host).find(({ title }) => title === "Multiplying 3 and 4")!;
    // The user does not read code, so the command is only in the details.
    expect(shown).toEqual({ title: "Multiplying 3 and 4", output: "3 x 4 = 12" });
    for (const seen of ["3 x 4 = 12", multiply]) expect(provider.prompt("reviewer", 0)).toContain(seen);
    // What a program prints can be private, and the pull request is there before the user has seen it.
    expect(forge.body).not.toContain("3 x 4 = 12");
  });

  it("can be a picture, which stays when the copy of the project is gone and is not part of the change", async () => {
    const command = `node -e 'fs.mkdirSync("agentx-result"); fs.writeFileSync("agentx-result/home page.png", "a picture"); fs.writeFileSync("agentx-result/notes.txt", "no")'`;
    const { host, run, sample } = await start({ builder: builder(shows([{ title: "The home page", command }])) });
    const [picture, ...others] = run.result!.items[0]!.pictures;
    expect(others).toEqual([]);
    expect(readFileSync(picture!, "utf8")).toBe("a picture");
    expect(existsSync(run.worktree)).toBe(false);
    expect(run.gates.result!.evidence).toBe("Ran the finished change once and took 1 picture");
    expect(asked(host).find(({ title }) => title === "The home page")!.text).toContain(`Picture: ${picture}`);
    expect(git(sample.origin, "ls-tree", "-r", "--name-only", "main")).not.toContain("agentx-result");
  });

  it("goes back to the builder once when it does not work, also when only the command was wrong", async () => {
    const { provider, run, host } = await start({ builder: builder(shows([{ title: "Multiplying", command: "node missing.js" }]), shows(show)) });
    expect(provider.count("builder")).toBe(2);
    expect(provider.prompt("builder", 1)).toContain("node missing.js");
    expect(provider.prompt("builder", 1)).toContain("Cannot find module");
    expect(provider.count("planner")).toBe(0);
    expect(provider.count("reviewer")).toBe(1);
    expect(run.gates.result).toEqual({ status: "passed", evidence: "Ran the finished change once" });
    expect(text(asked(host))).toContain("3 x 4 = 12");
  });

  it("does not hold up the run when it still cannot be shown, and says so", async () => {
    const { provider, run, host } = await start({ builder: builder(shows([{ title: "Multiplying", command: "echo oops; exit 3" }])) });
    expect(provider.count("builder")).toBe(2);
    expect(run.gates.result).toEqual({ status: "passed", evidence: 'agentx could not show "Multiplying"', isUnsure: true });
    const shown = asked(host).find(({ title }) => title === "Could not be shown: Multiplying")!;
    expect(shown).toMatchObject({ tone: "bad", output: "\noops" });
    expect(shown.text).toContain("exit code 3");
  });

  it("does not bother the builder with something that is missing on this machine", async () => {
    const { provider, run } = await start({ builder: builder(shows([{ title: "Multiplying", command: "no-such-program" }])) });
    expect(provider.count("builder")).toBe(1);
    expect(run.gates.result!.isUnsure).toBe(true);
  });

  it("is looked at again after a fix", async () => {
    const problem = { summary: "It adds", findings: [{ severity: "blocking", location: "math.js:2", problem: "It adds" }] };
    const { provider, host } = await start({
      ...small,
      builder: [
        ({ cwd }) => (write(cwd, { "math.js": bad }), shows(show)),
        // What it had named still counts.
        ({ cwd }) => (write(cwd, { "math.js": good }), shows([])),
      ],
      reviewer: [() => ({ ...review, ...problem }), () => review],
    });
    expect(provider.prompt("reviewer", 0)).toContain("3 x 4 = 7");
    expect(provider.prompt("builder", 1)).toContain(multiply);
    expect(provider.prompt("reviewer", 1)).toContain("3 x 4 = 12");
    expect(text(asked(host))).toContain("3 x 4 = 12");
    expect(text(asked(host))).not.toContain("3 x 4 = 7");
  });

  it("comes with what the change does, also when something was fixed at the end", async () => {
    const { host } = await start({
      ...small,
      builder: [
        ...builder({ ...shows(show), summary: "There is a multiply function now." }),
        ({ cwd }) => (write(cwd, { "math.js": `${good}// Zero works too.\n` }), { ...shows(show), summary: "It handles zero too." }),
      ],
      reviewer: [() => ({ ...review, findings: [{ severity: "blocking", location: "math.js:1", problem: "Zero is missing" }] }), () => review],
    });
    const built = asked(host).find(({ title }) => title === "What was built")!.text!;
    expect(built).toContain("There is a multiply function now.\n\n**Fixed at the end**: It handles zero too.");
  });

  it("comes with the small remarks of the reviewer, which nobody has fixed", async () => {
    const { host } = await start({ ...small, builder: builder(shows(show)), reviewer: [() => ({ ...review, findings: [{ severity: "minor", location: "math.js:1", problem: "Saves twice" }] })] });
    expect(asked(host)).toContainEqual({ title: "Small remarks, not fixed", items: ["math.js:1: Saves twice"] });
  });

  it("is left out when the change has nothing to see", async () => {
    const why = "It only moves code";
    const { host, run } = await start({ builder: builder(shows([], { nothingToShow: why })) });
    expect(run.gates.result).toEqual({ status: "passed", evidence: `Nothing to show: ${why}` });
    expect(asked(host).map(({ title }) => title)).toEqual(["What was built", "All checks passed"]);
  });

  it("is left out when only documents changed, whatever the builder says", async () => {
    const onlyDocs = ({ cwd }: AgentTask<unknown>) => (write(cwd, { "README.md": "# Sample\n" }), shows(show));
    const { run } = await start({ ...small, builder: [onlyDocs], reviewer: [() => review] });
    expect(run.gates.result).toEqual({ status: "passed", evidence: "Nothing changed that can be run" });
  });

  it("does not wait for a server that the command leaves running", async () => {
    const command = `node -e 'setInterval(() => {}, 1000); fs.writeFileSync("server.pid", String(process.pid))' & while [ ! -s server.pid ]; do sleep 0.1; done; cat server.pid`;
    const { run } = await start({ builder: builder(shows([{ title: "The server", command }])) });
    const { output, exitCode } = run.result!.items[0]!;
    expect(exitCode).toBe(0);
    // It is gone from the list of processes a moment after it has ended.
    await vi.waitFor(() => expect(() => process.kill(Number(output), 0)).toThrow("ESRCH"), { timeout: 5000 });
  }, 30_000);

  it("shows only the start of a long output, and keeps the rest for the details", async () => {
    const { host, run } = await start({ builder: builder(shows([{ title: "Many lines", command: "seq 100" }])) });
    const shown = asked(host).find(({ title }) => title === "Many lines")!;
    expect(shown.output).toContain("12\n... 88 more lines");
    expect(run.result!.items[0]!.output).toMatch(/\n100$/);
  });
});

describe("what to run", () => {
  const build = (some: Partial<Build>) => ({ ...buildReport, nothingToShow: "", ...some });
  const [one, two] = [{ title: "One", command: "one" }, { title: "Two", command: "two" }];

  it("comes from all tasks, and from the last builder that looked at the whole change", () => {
    const tasks = [build({ task: "T1", show: [one] }), build({ task: "T2", show: [], nothingToShow: "Later" }), build({ task: "T3", show: [two] })];
    expect(whatToShow({ builds: tasks }).show).toEqual([one, two]);
    expect(whatToShow({ builds: [...tasks, build({})] }).show).toEqual([one, two]);
    expect(whatToShow({ builds: [...tasks, build({ show: [two] })] }).show).toEqual([two]);
    expect(whatToShow({ builds: [...tasks, build({ nothingToShow: "It is gone" })] })).toEqual({ show: [], why: "It is gone" });
  });

  it("is nothing for a run from before agentx showed results", () => {
    const { show: _, nothingToShow: __, ...old } = build({});
    expect(whatToShow({ builds: [old as Build] })).toEqual({ show: [], why: "" });
    expect(gatesOf({ stage: "merged", spec, gates: {} } as unknown as Run).map(({ id }) => id)).not.toContain("result");
  });

  it("keeps the text without what only a terminal understands", () => {
    expect(readable("\n\n  \u001b[31mred\u001b[0m\r\nline\n\n")).toBe("  red\nline");
  });
});
