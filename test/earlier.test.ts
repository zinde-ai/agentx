import { describe, expect, it } from "vitest";
import { earlierLine, earlierRuns, earlierText, mostEarlier } from "../src/earlier.js";
import { newRun } from "../src/pipeline.js";
import { RunStore } from "../src/store.js";
import type { Run } from "../src/types.js";
import { buildReport, FakeForge, pipelineFor, sampleRepo, ScriptedHost, ScriptedProvider, spec, write } from "./helpers.js";

/** A finished run, as the store keeps it. */
function finished(id: string, idea: string, changes: Partial<Run> = {}): Run {
  const run = newRun({ id, idea, repoRoot: "/repo", baseBranch: "main", home: "/home" });
  return Object.assign(run, { stage: "merged" as const, updatedAt: "2026-12-01T10:00:00.000Z" }, changes);
}

describe("what the first agent hears of finished work", () => {
  it("names what a run did, what it left out, and where", () => {
    const run = finished("a", "Add CSV export", {
      spec: { ...spec, title: "Export reports as CSV", summary: "Reports can be downloaded\nas a CSV file.", outOfScope: ["Excel files", "Scheduled exports"] },
      files: ["src/export.ts", "src/reports.ts"],
    });
    expect(earlierLine(run)).toBe(
      "- 2026-12-01 Export reports as CSV: Reports can be downloaded as a CSV file.\n  Files: src/export.ts, src/reports.ts\n  Left out: Excel files; Scheduled exports",
    );
  });

  it("still says what a run without a plan did, such as one that only changed documents", () => {
    const withBuild = finished("a", "Fix the typo in the guide", { builds: [{ summary: "Fixed the typo in GUIDE.md" } as Run["builds"][number]] });
    expect(earlierLine(withBuild)).toBe("- 2026-12-01 Fix the typo in the guide: Fixed the typo in GUIDE.md");
    expect(earlierLine(finished("b", "Reword the intro"))).toBe("- 2026-12-01 Reword the intro: Reword the intro");
  });

  it("leaves out runs that are not merged, and the one that asks", () => {
    const runs = [finished("now", "Add export"), finished("a", "Old", { stage: "cancelled" }), finished("b", "Open", { stage: "left-open" }), finished("c", "Done")];
    expect(earlierRuns(runs, { id: "now", idea: "Add export" }).map(({ id }) => id)).toEqual(["c"]);
  });

  it("puts what shares words or files with the idea first, and then the newest", () => {
    const runs = [finished("new", "Dark theme"), finished("login", "Add login with passwords"), finished("export", "Export", { files: ["src/export.ts"] }), finished("last", "Logos")];
    const order = (idea: string, files?: string[]) => earlierRuns(runs, { id: "x", idea }, files).map(({ id }) => id);
    expect(order("Password reset for the login page")[0]).toBe("login");
    expect(order("Something else", ["src/export.ts"])[0]).toBe("export");
    expect(order("Something else")).toEqual(["new", "login", "export", "last"]);
  });

  it("is cut when there are many runs", () => {
    const runs = Array.from({ length: 30 }, (_, n) => finished(`r${n}`, `Idea ${n}`));
    expect(earlierRuns(runs, { id: "x", idea: "Idea" })).toHaveLength(mostEarlier);
    expect(earlierText(earlierRuns(runs, { id: "x", idea: "Idea" }), 30)).toContain(`${mostEarlier} of 30`);
    expect(earlierText([])).toBe("");
  });
});

describe("planning with what is done", () => {
  const setup = (config?: object) => {
    const sample = sampleRepo();
    return new RunStore(sample.home)
      .save({ ...finished("earlier-1", "Add subtract", { repoRoot: sample.repo, spec: { ...spec, title: "Subtract numbers", summary: "math.js gets a subtract function." } }) })
      .then(async () => {
        const provider = new ScriptedProvider({ spec: [() => ({ spec })] });
        const { pipeline, run } = await pipelineFor(sample, { provider, host: new ScriptedHost(), ...(config && { config }) });
        await pipeline.start();
        return { provider, run };
      });
  };

  it("gives the plan of the next idea the merged runs before it", async () => {
    const { provider, run } = await setup();
    expect(run.stage).toBe("merged");
    expect(provider.prompt("spec", 0)).toContain("Subtract numbers: math.js gets a subtract function.");
    // Only the first agent hears of it. The builder reads the plan.
    expect(provider.prompt("builder", 0)).not.toContain("Subtract numbers");
  });

  it("does not, when memory is turned off", async () => {
    const { provider } = await setup({ sandbox: { enabled: false }, memory: false });
    expect(provider.prompt("spec", 0)).not.toContain("Subtract numbers");
  });
});

describe("a run that only changed documentation", () => {
  it("is part of what the next plan hears of", async () => {
    const sample = sampleRepo();
    const docs = {
      spec: [() => ({ spec: { ...spec, title: "Explain multiply", summary: "The README explains multiply.", testCommand: "node --test" }, docsOnly: "Only the README changes." })],
      builder: [({ cwd }: { cwd: string }) => (write(cwd, { "README.md": "multiply(a, b) multiplies.\n" }), buildReport)],
      reviewer: [() => ({ summary: "Fine", findings: [], criteria: [{ id: "C1", met: true, evidence: "README.md explains it" }] })],
    };
    const first = await pipelineFor(sample, { provider: new ScriptedProvider(docs), forge: new FakeForge(sample.origin) });
    await first.pipeline.start();
    expect(first.run.stage).toBe("merged");
    expect(first.run.docsOnly).toBeDefined();

    const provider = new ScriptedProvider({ spec: [() => ({ spec })] });
    const second = await pipelineFor(sample, { provider, run: newRun({ id: "second-1", idea: "Add divide to math", repoRoot: sample.repo, baseBranch: "main", home: sample.home }) });
    await second.pipeline.start();
    expect(provider.prompt("spec", 0)).toContain("Explain multiply: The README explains multiply.");
  });
});
