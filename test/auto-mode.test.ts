import { describe, expect, it } from "vitest";
import { whatHappensNext } from "../src/mcp.js";
import { isAutoMode, isTrustingHandover } from "../src/projects.js";
import { RunStore } from "../src/store.js";
import { pipelineFor, sampleFiles, sampleRepo, ScriptedHost, ScriptedProvider, spec, workspaceFor } from "./helpers.js";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const approves = { verdict: "approve", summary: "The plan fits the idea", concerns: [] };
const objects = { verdict: "concerns", summary: "It forgets zero", concerns: ["Add a criterion for multiplying by zero."] };

describe("auto mode", () => {
  it("has a plan reviewer approve the plan, and nobody asks the user", async () => {
    const provider = new ScriptedProvider({ "plan-reviewer": [() => approves] });
    const host = new ScriptedHost({ "Build this?": () => { throw new Error("The user was asked"); } });
    const { pipeline, run } = await pipelineFor(sampleRepo(), { provider, host, autoMode: true });
    await pipeline.start();
    expect(run.error).toBeUndefined();
    expect(run.stage).toBe("merged");
    expect(provider.calls.map(({ agent }) => agent).slice(0, 3)).toEqual(["spec", "plan-reviewer", "builder"]);
    expect(host.lines).toContain("Approved the plan in auto mode: The plan fits the idea");
    expect(provider.prompt("plan-reviewer", 0)).toContain(spec.title);
  });

  it("sends a plan back once, and approves the new one", async () => {
    const provider = new ScriptedProvider({ "plan-reviewer": [() => objects, () => approves] });
    const host = new ScriptedHost({ "Build this?": () => { throw new Error("The user was asked"); } });
    const { pipeline, run } = await pipelineFor(sampleRepo(), { provider, host, autoMode: true });
    await pipeline.start();
    expect(run.stage).toBe("merged");
    expect(provider.count("spec")).toBe(2);
    expect(provider.count("plan-reviewer")).toBe(2);
    expect(provider.prompt("spec", 1)).toContain("Add a criterion for multiplying by zero.");
  });

  it("asks the user, with the concerns, when the second plan is not good enough either", async () => {
    const provider = new ScriptedProvider({ "plan-reviewer": [() => objects] });
    const host = new ScriptedHost({ "Build this?": "cancel" });
    const { pipeline, run } = await pipelineFor(sampleRepo(), { provider, host, autoMode: true });
    await pipeline.start();
    expect(run.stage).toBe("cancelled");
    expect(provider.count("plan-reviewer")).toBe(2);
    expect(host.decisions).toHaveLength(1);
    expect(String(host.decisions[0]!.plan!.notes)).toContain("Add a criterion for multiplying by zero.");
  });

  it("leaves a plan to the user when its setup command is more than a plain install, and the reviewer is not asked", async () => {
    const provider = new ScriptedProvider({ spec: [() => ({ spec: { ...spec, setupCommand: "./scripts/bootstrap.sh" } })], "plan-reviewer": [() => approves] });
    const host = new ScriptedHost({ "Build this?": "cancel" });
    const { pipeline, run } = await pipelineFor(sampleRepo(), { provider, host, autoMode: true });
    await pipeline.start();
    expect(run.stage).toBe("cancelled");
    expect(provider.count("plan-reviewer")).toBe(0);
    expect(String(host.decisions[0]!.plan!.notes)).toContain("./scripts/bootstrap.sh");
  });

  it("asks the user when the reviewer does not work", async () => {
    const provider = new ScriptedProvider({ "plan-reviewer": [() => { throw new Error("no answer"); }] });
    const host = new ScriptedHost({ "Build this?": "cancel" });
    const { pipeline, run } = await pipelineFor(sampleRepo(), { provider, host, autoMode: true });
    await pipeline.start();
    expect(run.stage).toBe("cancelled");
    expect(host.decisions).toHaveLength(1);
    expect(host.lines.join("\n")).toContain("The plan reviewer failed");
  });

  it("answers the spec agent's questions with its recommendation", async () => {
    const question = { text: "Integers only?", options: ["Yes", "No"], why: "The other functions do the same." };
    const provider = new ScriptedProvider({ spec: [() => ({ questions: [question], spec: null }), () => ({ spec })] });
    const host = new ScriptedHost({ "Integers only?": () => { throw new Error("The user was asked"); } });
    const { pipeline, run } = await pipelineFor(sampleRepo(), { provider, host, autoMode: true });
    await pipeline.start();
    expect(run.stage).toBe("merged");
    expect(provider.prompt("spec", 1)).toContain("A: Yes");
    // What agentx chose is not what the user decided.
    expect(run.learnings ?? []).toEqual([]);
  });

  it("merges by itself when nothing in the change needs the user", async () => {
    const provider = new ScriptedProvider({ "plan-reviewer": [() => approves] });
    const host = new ScriptedHost({ "Merge into main?": () => { throw new Error("The user was asked"); } });
    const { pipeline, run } = await pipelineFor(sampleRepo(), { provider, host, autoMode: true });
    await pipeline.start();
    expect(run.error).toBeUndefined();
    expect(run.stage).toBe("merged");
    expect(host.lines).toContain("Auto mode: merges, because nothing in it needs you");
  });

  it("asks for the merge, and says why, when the change touches a file that always waits for the user", async () => {
    const provider = new ScriptedProvider({ "plan-reviewer": [() => approves] });
    const host = new ScriptedHost({ "Merge into main?": "leave" });
    const sample = sampleRepo({ ...sampleFiles, "agentx.config.json": JSON.stringify({ autoMerge: { alwaysAsk: ["math.js"] } }) });
    const { pipeline, run } = await pipelineFor(sample, { provider, host, autoMode: true });
    await pipeline.start();
    const asked = host.decisions.find(({ title }) => title.startsWith("Merge into"));
    expect(asked).toBeDefined();
    expect(JSON.stringify(asked!.sections)).toContain("Auto mode leaves the merge to you");
    expect(JSON.stringify(asked!.sections)).toContain("Changes to math.js always wait for you");
    expect(run.error).toBeUndefined();
  });

  it("asks for the merge of an idea from the shared backlog", async () => {
    const provider = new ScriptedProvider();
    const host = new ScriptedHost({ "Build this?": "approve", "Merge into main?": "leave" });
    const { pipeline, run } = await pipelineFor(sampleRepo(), { provider, host, autoMode: true });
    run.handover = { by: "Alex" };
    await pipeline.start();
    expect(run.error).toBeUndefined();
    expect(JSON.stringify(host.decisions.find(({ title }) => title.startsWith("Merge into"))!.sections)).toContain("shared backlog");
  });

  it("asks for the merge of work that a tool handed over", async () => {
    const provider = new ScriptedProvider();
    const host = new ScriptedHost({ "Build this?": "approve", "Merge into main?": "leave" });
    const { pipeline, run } = await pipelineFor(sampleRepo(), { provider, host, autoMode: true });
    run.handover = { by: "Claude", isTool: true, spec: "The text of a ticket" };
    await pipeline.start();
    expect(run.error).toBeUndefined();
    expect(JSON.stringify(host.decisions.find(({ title }) => title.startsWith("Merge into"))!.sections)).toContain("handed this over");
  });

  it("leaves everything to the user when it is off", async () => {
    const provider = new ScriptedProvider();
    const host = new ScriptedHost({ "Build this?": "approve" });
    const { pipeline, run } = await pipelineFor(sampleRepo(), { provider, host });
    await pipeline.start();
    expect(run.stage).toBe("merged");
    expect(provider.count("plan-reviewer")).toBe(0);
    expect(host.decisions.map(({ title }) => title)).toContain("Build this?");
  });

  it.each([
    ["somebody else who shares the backlog", { by: "Alex" }],
    ["a tool that can pass on a ticket", { by: "Claude", isTool: true as const, spec: "The text of a ticket" }],
  ])("does not approve a plan for work from %s", async (_, handover) => {
    const provider = new ScriptedProvider();
    const host = new ScriptedHost({ "Build this?": "cancel" });
    const sample = sampleRepo();
    const { pipeline, run } = await pipelineFor(sample, { provider, host, autoMode: true });
    run.handover = handover;
    await pipeline.start();
    expect(provider.count("plan-reviewer")).toBe(0);
    expect(host.decisions.map(({ title }) => title)).toContain("Build this?");
    // The user is told why auto mode did not approve it.
    expect(JSON.stringify(host.decisions.find(({ title }) => title === "Build this?")!.plan)).toContain("Auto mode leaves this plan to you");
  });
});

describe("auto mode with work that a tool of the user handed over", () => {
  it("approves and merges the user's own idea from Claude, when the user allows it", async () => {
    const provider = new ScriptedProvider({ "plan-reviewer": [() => approves] });
    const host = new ScriptedHost({});
    const { pipeline, run } = await pipelineFor(sampleRepo(), { provider, host, autoMode: true, trustsHandover: true });
    run.handover = { by: "Claude", isTool: true, source: "own" };
    await pipeline.start();
    expect(run.error).toBeUndefined();
    expect(run.stage).toBe("merged");
    expect(provider.count("plan-reviewer")).toBe(1);
    expect(host.decisions.map(({ title }) => title)).not.toContain("Build this?");
  });

  it("counts a bare idea of Claude as the user's own when no source is said and no text was added", async () => {
    const provider = new ScriptedProvider({ "plan-reviewer": [() => approves] });
    const host = new ScriptedHost({});
    const { pipeline, run } = await pipelineFor(sampleRepo(), { provider, host, autoMode: true, trustsHandover: true });
    run.handover = { by: "Claude", isTool: true };
    await pipeline.start();
    expect(run.error).toBeUndefined();
    expect(run.stage).toBe("merged");
    expect(provider.count("plan-reviewer")).toBe(1);
    expect(host.decisions.map(({ title }) => title)).not.toContain("Build this?");
  });

  it.each([["a ticket", "ticket" as const], ["a source that was not said, with text added", undefined]])("has the user approve the plan once for %s, and then merges", async (_, source) => {
    const provider = new ScriptedProvider();
    const host = new ScriptedHost({ "Build this?": "approve" });
    const { pipeline, run } = await pipelineFor(sampleRepo(), { provider, host, autoMode: true, trustsHandover: true });
    run.handover = { by: "Claude", isTool: true, ...(source && { source }), spec: "The text of a ticket" };
    await pipeline.start();
    expect(run.error).toBeUndefined();
    expect(run.stage).toBe("merged");
    expect(provider.count("plan-reviewer")).toBe(0);
    const titles = host.decisions.map(({ title }) => title);
    expect(titles).toContain("Build this?");
    expect(titles.some((title) => title.startsWith("Merge into"))).toBe(false);
    expect(JSON.stringify(host.decisions.find(({ title }) => title === "Build this?")!.plan)).toContain("After you approve the plan");
  });

  it("still leaves the work of the shared backlog to the user, also when tools are trusted", async () => {
    const provider = new ScriptedProvider();
    const host = new ScriptedHost({ "Build this?": "approve", "Merge into main?": "leave" });
    const { pipeline, run } = await pipelineFor(sampleRepo(), { provider, host, autoMode: true, trustsHandover: true });
    run.handover = { by: "Alex" };
    await pipeline.start();
    expect(provider.count("plan-reviewer")).toBe(0);
    expect(host.decisions.map(({ title }) => title)).toEqual(expect.arrayContaining(["Build this?", "Merge into main?"]));
  });

  it("does not trust a tool when the user has not allowed it, even with source own", async () => {
    const provider = new ScriptedProvider();
    const host = new ScriptedHost({ "Build this?": "cancel" });
    const { pipeline, run } = await pipelineFor(sampleRepo(), { provider, host, autoMode: true, trustsHandover: false });
    run.handover = { by: "Claude", isTool: true, source: "own" };
    await pipeline.start();
    expect(provider.count("plan-reviewer")).toBe(0);
    expect(host.decisions.map(({ title }) => title)).toContain("Build this?");
  });
});

describe("the auto mode setting", () => {
  it("is off until the user turns it on", async () => {
    const home = mkdtempSync(join(tmpdir(), "agentx-auto-"));
    expect(await isAutoMode(home, "/work/shop")).toBe(false);
    writeFileSync(join(home, "projects.json"), JSON.stringify([{ path: "/work/shop", openedAt: "2026-12-31T00:00:00Z", autoMode: true }, { path: "/work/other", openedAt: "2026-12-30T00:00:00Z" }]));
    expect(await isAutoMode(home, "/work/shop")).toBe(true);
    expect(await isAutoMode(home, "/work/other")).toBe(false);
  });

  it("lets auto mode trust work from tools only while auto mode is on", async () => {
    const home = mkdtempSync(join(tmpdir(), "agentx-auto-"));
    writeFileSync(join(home, "projects.json"), JSON.stringify([{ path: "/work/shop", openedAt: "2026-12-31T00:00:00Z", trustsHandover: true }, { path: "/work/other", openedAt: "2026-12-30T00:00:00Z", autoMode: true, trustsHandover: true }]));
    expect(await isTrustingHandover(home, "/work/shop")).toBe(false);
    expect(await isTrustingHandover(home, "/work/other")).toBe(true);
    expect(await isTrustingHandover(home, "/work/none")).toBe(false);
  });
});

describe("what Claude is told about a new run", () => {
  const list = (autoMode: boolean, trustsHandover: boolean) => ({ autoMode: () => autoMode, trustsHandover: () => trustsHandover });
  it("says that the user approves, unless auto mode may act on work from Claude", () => {
    expect(whatHappensNext(list(false, false), "/work/shop", "own")).toContain("who then approves the plan");
    expect(whatHappensNext(list(true, false), "/work/shop", "own")).toContain("has not let it act on work that you hand over");
    expect(whatHappensNext(list(true, true), "/work/shop", "own")).toContain("Do not ask the user about the plan or the merge");
    expect(whatHappensNext(list(true, true), "/work/shop", undefined, true)).toContain("the user approves the plan once");
    expect(whatHappensNext(list(true, true), "/work/shop", undefined)).toContain("Do not ask the user about the plan or the merge");
    expect(whatHappensNext(list(true, true), "/work/shop", "ticket")).toContain("the user approves the plan once");
  });
});

describe("marking the ideas of Claude as the user's own", () => {
  it("marks only the ideas that a tool kept without a source, and leaves the others", async () => {
    const sample = sampleRepo();
    const store = new RunStore(sample.home);
    const { workspace } = workspaceFor(sample, { store });
    const [bare, ticket, typed, shared] = [await workspace.keep("Bare"), await workspace.keep("Ticket"), await workspace.keep("Typed"), await workspace.keep("Shared")];
    const set = async (id: string, change: Partial<Awaited<ReturnType<typeof store.load>>>) => store.save({ ...(await store.load(id)), ...change });
    await set(bare, { handover: { by: "Claude", isTool: true } });
    await set(ticket, { handover: { by: "Claude", isTool: true, source: "ticket" } });
    await set(shared, { handover: { by: "Alex" } });
    await workspace.refresh();
    expect(workspace.unmarked()).toEqual([bare]);
    expect(await workspace.markOwn()).toBe(1);
    expect((await store.load(bare)).handover).toMatchObject({ by: "Claude", isTool: true, source: "own" });
    expect((await store.load(ticket)).handover?.source).toBe("ticket");
    expect((await store.load(typed)).handover).toBeUndefined();
    expect((await store.load(shared)).handover).toEqual({ by: "Alex" });
    expect(workspace.unmarked()).toEqual([]);
    expect(await workspace.markOwn()).toBe(0);
  });
});
