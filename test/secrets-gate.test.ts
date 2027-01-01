import { describe, expect, it } from "vitest";
import { buildReport, FakeForge, pipelineFor, sampleRepo, ScriptedHost, ScriptedProvider, spec, write } from "./helpers.js";

const docsSpec = { ...spec, title: "Explain multiply", size: "medium" as const, testCommand: "node --test" };
const met = { summary: "Fine", findings: [], criteria: [{ id: "C1", met: true, evidence: "README.md explains it" }] };
const token = `ghp_${"a1B2".repeat(9)}`;
const title = "This change may hold a secret. Push it anyway?";

describe("a change that looks like it holds a secret", () => {
  it("asks before anything is pushed, even in a run that skips the reviews, and goes on when the user says it is no secret", async () => {
    const provider = new ScriptedProvider({
      spec: [() => ({ spec: docsSpec, docsOnly: "Only the README changes." })],
      builder: [({ cwd }) => (write(cwd, { "README.md": `Use ${token} to log in.\n` }), buildReport)],
      reviewer: [() => met],
    });
    const sample = sampleRepo();
    const forge = new FakeForge(sample.origin);
    const asked: string[] = [];
    const host = new ScriptedHost({
      "Build this?": "approve",
      [title]: (decision) => {
        asked.push(JSON.stringify(decision));
        expect(forge.body).toBe("");
        return "push";
      },
    });
    const { pipeline, run } = await pipelineFor(sample, { provider, forge, host });
    await pipeline.start();
    expect(run.error).toBeUndefined();
    expect(run.stage).toBe("merged");
    expect(asked).toHaveLength(1);
    expect(asked[0]).toContain("README.md:");
    expect(asked[0]).not.toContain(token);
  });

  it("sends the work back to the builder when the user asks for that", async () => {
    const provider = new ScriptedProvider({
      spec: [() => ({ spec: docsSpec, docsOnly: "Only the README changes." })],
      builder: [({ cwd }) => (write(cwd, { "README.md": `Use ${token} to log in.\n` }), buildReport), ({ cwd, prompt }) => {
        expect(prompt).toContain("looks like a secret");
        write(cwd, { "README.md": "Use your own token to log in.\n" });
        return buildReport;
      }],
      reviewer: [() => met, () => met],
    });
    const sample = sampleRepo();
    const forge = new FakeForge(sample.origin);
    let times = 0;
    const host = new ScriptedHost({ "Build this?": "approve", [title]: () => (++times, "fix") });
    const { pipeline, run } = await pipelineFor(sample, { provider, forge, host });
    await pipeline.start();
    expect(run.error).toBeUndefined();
    expect(times).toBe(1);
    expect(run.stage).toBe("merged");
  });
});
