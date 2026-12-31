import { expect, it } from "vitest";
import { isDocument } from "../src/gates.js";
import { FakeForge, git, good, pipelineFor, sampleRepo, ScriptedHost, ScriptedProvider, write } from "./helpers.js";

const documented = () => {
  const sample = sampleRepo();
  write(sample.repo, { "README.md": "It can add.\n", "AGENTS.md": "Use tabs.\n" });
  git(sample.repo, "add", "--all");
  git(sample.repo, "commit", "--quiet", "--message", "Document it");
  git(sample.repo, "push", "--quiet", "origin", "main");
  return sample;
};

it.each([
  ["README.md", true],
  ["docs/setup.mdx", true],
  ["packages/a/guide.rst", true],
  ["src/index.ts", false],
  ["AGENTS.md", false],
  ["web/CLAUDE.md", false],
  [".github/pull_request_template.md", false],
  [".agentx/agents/builder.md", false],
  ["test/fixtures/page.md", false],
])("knows a document from other files: %s", (path, expected) => {
  expect(isDocument(path)).toBe(expected);
});

it("updates the documentation before the review, and changes nothing else", async () => {
  const sample = documented();
  const provider = new ScriptedProvider({
    "docs-writer": [
      ({ cwd }) => {
        write(cwd, { "README.md": "It can add and multiply.\n", "math.js": "broken\n", "AGENTS.md": "Use spaces.\n" });
        return { summary: "Described multiply" };
      },
    ],
  });
  const host = new ScriptedHost();
  const forge = new FakeForge(sample.origin);
  const { pipeline, run } = await pipelineFor(sample, { provider, host, forge });
  await pipeline.start();
  expect(run.error).toBeUndefined();
  expect(run.stage).toBe("merged");
  expect(provider.calls.map(({ agent }) => agent).slice(0, 5)).toEqual(["spec", "builder", "tester", "docs-writer", "reviewer"]);
  const show = (file: string) => git(sample.origin, "show", `main:${file}`);
  expect(show("README.md")).toBe("It can add and multiply.");
  expect(show("math.js")).toBe(good.trim());
  expect(show("AGENTS.md")).toBe("Use tabs.");
  expect(run.gates["docs-writer"]).toEqual({ status: "passed", evidence: "Updated README.md" });
  expect(forge.body).toContain("- Docs: Updated README.md");
  expect(provider.prompt("docs-writer", 0)).toContain("README.md");
  expect(provider.prompt("builder", 0)).toContain("A docs writer updates the documentation after you");
  // Twice around the tester, and once after the documents changed.
  expect(host.lines.filter((line) => line === "Running node --test")).toHaveLength(3);
});

it("hears what the reviewer found in the documentation", async () => {
  const wrong = { summary: "Wrong", findings: [{ severity: "blocking", location: "README.md:1", problem: "It cannot divide" }] };
  const provider = new ScriptedProvider({ reviewer: [() => wrong, () => ({ summary: "Fine", findings: [] })] });
  const { pipeline, run } = await pipelineFor(documented(), { provider });
  await pipeline.start();
  expect(run.stage).toBe("merged");
  expect(provider.prompt("docs-writer", 1)).toContain("It cannot divide");
});

it("costs nothing without documentation, or when it is turned off", async () => {
  const provider = new ScriptedProvider();
  const { pipeline, run } = await pipelineFor(sampleRepo(), { provider });
  await pipeline.start();
  expect(run.stage).toBe("merged");
  expect(provider.count("docs-writer")).toBe(0);
  expect(run.gates["docs-writer"]!.evidence).toBe("This project has no documentation");

  const off = new ScriptedProvider();
  const second = await pipelineFor(documented(), { provider: off, config: { docs: false, sandbox: { enabled: false } } });
  await second.pipeline.start();
  expect(second.run.stage).toBe("merged");
  expect(second.run.steps!.map(({ label }) => label)).not.toContain("Docs");
  expect(off.count("docs-writer")).toBe(0);
  expect(off.prompt("builder", 0)).toContain("Also update the documentation");
});
