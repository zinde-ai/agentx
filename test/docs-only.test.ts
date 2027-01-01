import { describe, expect, it } from "vitest";
import { onlyDocsChanged } from "../src/gates.js";
import { gatesOf } from "../src/steps.js";
import { buildReport, FakeForge, pipelineFor, sampleRepo, ScriptedHost, ScriptedProvider, spec, write } from "./helpers.js";

const docsSpec = { ...spec, title: "Explain multiply", size: "medium" as const, testCommand: "node --test" };
const reason = "Only the README changes.";
const met = { summary: "Fine", findings: [], criteria: [{ id: "C1", met: true, evidence: "README.md explains it" }] };
const readme = () => ({ spec: docsSpec, docsOnly: reason });

describe("a run that only changes documentation", () => {
  it("skips the tests and the extra agents, and is recorded like any other run", async () => {
    const provider = new ScriptedProvider({
      spec: [readme],
      builder: [({ cwd }) => (write(cwd, { "README.md": "multiply(a, b) multiplies.\n" }), buildReport)],
      reviewer: [() => met],
    });
    const sample = sampleRepo();
    const forge = new FakeForge(sample.origin);
    const host = new ScriptedHost({ "Build this?": (decision) => {
      expect(decision.plan!.notes.join("\n")).toContain(reason);
      expect(decision.plan!.sizes.medium.does).toContain("no tests");
      return "approve";
    } });
    const { pipeline, run } = await pipelineFor(sample, { provider, forge, host });
    await pipeline.start();
    expect(run.error).toBeUndefined();
    expect(run.stage).toBe("merged");
    expect(provider.calls.map(({ agent }) => agent)).toEqual(["spec", "builder", "reviewer"]);
    expect(run.steps!.map(({ label }) => label)).toEqual(["Plan", "Build", "Review", "Merge"]);
    expect(gatesOf(run).map(({ label, status }) => [label, status])).toEqual([["Result", "passed"], ["Review", "passed"]]);
    expect(run.gates.tests).toBeUndefined();
    expect(provider.prompt("builder", 0)).toContain("This run only changes documentation or comments");
    expect(forge.body).toContain("- [x] multiply(3, 4) returns 12 (README.md explains it)");
  });

  it("goes the whole way when the builder changes code", async () => {
    const provider = new ScriptedProvider({ spec: [readme], reviewer: [() => met] });
    const { pipeline, run } = await pipelineFor(sampleRepo(), { provider });
    await pipeline.start();
    expect(run.error).toBeUndefined();
    expect(run.stage).toBe("merged");
    expect(run.docsOnly).toBeUndefined();
    expect(run.steps!.map(({ id }) => id)).toContain("test");
    expect(provider.calls.map(({ agent }) => agent)).toEqual(["spec", "builder", "builder", "tester", "reviewer", "memory"]);
    expect(run.gates.tests?.status).toBe("passed");
  });

  it("takes the full flow when the user chooses a size", async () => {
    const provider = new ScriptedProvider({ spec: [readme] });
    const host = new ScriptedHost({ "Build this?": { id: "approve", text: "", size: "large" } });
    const { pipeline, run } = await pipelineFor(sampleRepo(), { provider, host });
    await pipeline.start();
    expect(run.docsOnly).toBeUndefined();
    expect(provider.count("tester")).toBe(1);
  });
});

const change = (path: string, lines: string[]) => `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -1,2 +1,2 @@\n${lines.join("\n")}\n`;

describe("what counts as documentation or comments", () => {
  it("accepts documents, pictures, and comment lines", () => {
    expect(onlyDocsChanged(change("docs/GUIDE.md", ["-old", "+const x = 1;"]))).toBe(true);
    expect(onlyDocsChanged(`diff --git a/docs/a.png b/docs/a.png\nBinary files a/docs/a.png and b/docs/a.png differ\n`)).toBe(true);
    expect(onlyDocsChanged(change("src/a.ts", ["-// old", "+// new", "+", " keep();", "+/** Says it. */", "+ * and more"]))).toBe(true);
    expect(onlyDocsChanged(change("run.py", ["+# a comment", "+## another"]))).toBe(true);
  });

  it("counts everything else as code", () => {
    expect(onlyDocsChanged(change("src/a.ts", ["-run();", "+// run();"]))).toBe(false);
    expect(onlyDocsChanged(change("src/a.ts", ["+const x = 1; // note"]))).toBe(false);
    expect(onlyDocsChanged(change("src/a.ts", ["+/* a */ run();"]))).toBe(false);
    expect(onlyDocsChanged(change("a.c", ["+#include <a.h>"]))).toBe(false);
    expect(onlyDocsChanged(change("a.c", ["+ *ptr = 1;"]))).toBe(false);
    expect(onlyDocsChanged(change("a.c", ["+ * 2;"]))).toBe(false);
    expect(onlyDocsChanged(change("agents.md", ["+Always run it."]))).toBe(false);
    expect(onlyDocsChanged(change(".github/workflows/ci.yml", ["+# only a comment"]))).toBe(true);
    expect(onlyDocsChanged("diff --git a/run.sh b/run.sh\nold mode 100644\nnew mode 100755\n")).toBe(false);
    expect(onlyDocsChanged("diff --git a/new.ts b/new.ts\nnew file mode 100644\n")).toBe(false);
    expect(onlyDocsChanged("diff --git a/a.ts b/b.ts\nsimilarity index 90%\nrename from a.ts\nrename to b.ts\n")).toBe(false);
  });

  it("does not take a code file for a document because of its name", () => {
    for (const path of ["README.sh", "CONTRIBUTING.py", "LICENSE.js", "docs/page.mdx", "x/NOTICE.rb"]) expect(onlyDocsChanged(change(path, ["-old", "+new"])), path).toBe(false);
    for (const path of ["README", "LICENSE", "CHANGELOG.md", "docs/NOTICE.txt"]) expect(onlyDocsChanged(change(path, ["-old", "+new"])), path).toBe(true);
  });

  it("does not take a link or a program for a document", () => {
    expect(onlyDocsChanged("diff --git a/README.md b/README.md\nold mode 100644\nnew mode 100755\n")).toBe(false);
    expect(onlyDocsChanged("diff --git a/README.md b/README.md\nnew file mode 120000\n--- /dev/null\n+++ b/README.md\n@@ -0,0 +1 @@\n+../../etc/passwd\n")).toBe(false);
  });

  it("ignores the files that agentx keeps for itself", () => {
    expect(onlyDocsChanged(change(".agentx/plans/x.md", ["+x"]), (path) => path.startsWith(".agentx/"))).toBe(true);
  });
});
