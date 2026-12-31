import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { slug } from "../src/category.js";
import { newRun } from "../src/pipeline.js";
import { recall } from "../src/recall.js";
import { searchRuns } from "../src/search.js";
import { RunStore } from "../src/store.js";
import type { Run } from "../src/types.js";
import { buildReport, git, pipelineFor, sampleRepo, ScriptedHost, ScriptedProvider, spec, write } from "./helpers.js";

const runOf = (id: string, title: string, category: string, more: Partial<Run> = {}): Run => ({
  ...newRun({ id, idea: `${title} please`, repoRoot: "/shop", baseBranch: "main", home: "/home" }),
  spec: { ...spec, title, category },
  ...more,
});

describe("search", () => {
  const runs = [
    runOf("one", "Add CSV export", "reports", { interview: [{ question: "Which separator?", answer: "Semicolons, for Excel" }] }),
    runOf("two", "Fix the login", "login", { builds: [{ ...buildReport, summary: "Sessions survive the CSV import" }] }),
    runOf("three", "Ödeme sayfası, KIRIK bağlantı", "ödeme"),
  ];
  const find = (query: string) => searchRuns(runs, query).map(({ item }) => item.id);

  it("finds a run by its title, category, answers, and results", () => {
    expect(find("csv")).toEqual(["one", "two"]);
    expect(find("excel semicolons")).toEqual(["one"]);
    expect(find("login")).toEqual(["two"]);
    expect(find("csv banana")).toEqual([]);
    expect(find("  ")).toHaveLength(3);
  });

  it("says where it found the words, unless that is the title", () => {
    expect(searchRuns(runs, "excel")[0]!.line).toBe("Semicolons, for Excel");
    expect(searchRuns(runs, "export")[0]!.line).toBeUndefined();
  });

  it("does not care about capitals and accents", () => {
    for (const query of ["odeme", "ÖDEME", "sayfasi", "kirik", "İ kırık"]) expect(find(query), query).toContain("three");
  });
});

it("makes safe names for folders from any language", () => {
  expect(["Reports & Charts", "../../etc", "Ödeme", "結果", "!!", "a".repeat(99)].map((name) => slug(name, 30))).toEqual([
    "reports-charts",
    "etc",
    "odeme",
    "結果",
    "",
    "a".repeat(30),
  ]);
});

describe("the page about a run", () => {
  it("is in the folder of its category, and follows it", async () => {
    const sample = sampleRepo();
    const host = new ScriptedHost({ "Build this?": [{ id: "change", text: "Also handle zero" }, "approve"] });
    const { pipeline, run, store } = await pipelineFor(sample, { host });
    await pipeline.start();
    const folder = store.historyFolder(sample.repo);
    expect(readdirSync(folder)).toEqual(["math"]);
    const page = readFileSync(join(folder, "math", `${run.id}.md`), "utf8");
    for (const text of ["# Add a multiply function", "- Status: Merged", "Add multiply to math", "- [x] multiply(3, 4) returns 12", "1. Added multiply.", "**Also handle zero**"]) {
      expect(page).toContain(text);
    }

    await store.move(run.id, "numbers");
    expect(readdirSync(folder)).toEqual(["numbers"]);
    await store.delete(run.id);
    expect(readdirSync(folder)).toEqual([]);
  });

  it("is made for runs from before there were pages, and plans without a category", async () => {
    const sample = sampleRepo();
    const { run, store } = await pipelineFor(sample);
    const { category: _, ...older } = spec;
    write(store.dir(run.id), { "run.json": JSON.stringify({ ...run, spec: older, stage: "approve", baseSha: git(sample.repo, "rev-parse", "main") }) });
    await store.fileAll(sample.repo);
    expect(existsSync(join(store.historyFolder(sample.repo), "unsorted", `${run.id}.md`))).toBe(true);

    // Such a run can still be edited and finished.
    const host = new ScriptedHost({ "Build this?": [({ plan }) => ({ id: "edit", text: "", spec: { ...plan!.spec, title: "Multiply" } }), "approve"] });
    const second = await pipelineFor(sample, { run: await store.load(run.id), host });
    await second.pipeline.start();
    expect(second.run).toMatchObject({ stage: "merged", spec: { title: "Multiply" } });
  });

  it("does not get lost when runs change folders at the same time", async () => {
    const { home, repo } = sampleRepo();
    const store = new RunStore(home);
    const run = (n: number) => newRun({ id: `run-${n}`, idea: "Idea", repoRoot: repo, baseBranch: "main", home });
    await Promise.all(
      Array.from({ length: 8 }, async (_, n) => {
        for (const category of ["a", "b", "c", "a"]) await store.save({ ...run(n), spec: { ...spec, category } });
      }),
    );
    expect(readdirSync(store.historyFolder(repo))).toEqual(["a"]);
    expect(readdirSync(join(store.historyFolder(repo), "a"))).toHaveLength(8);
  });
});

it("tells the first agent which folders exist", async () => {
  const sample = sampleRepo();
  const store = new RunStore(sample.home);
  await store.save({ ...runOf("old", "Old", "Reports"), repoRoot: sample.repo });
  const provider = new ScriptedProvider();
  const { pipeline } = await pipelineFor(sample, { provider });
  await pipeline.start();
  expect(provider.prompt("spec", 0)).toContain("The categories so far: reports");
});

it("sums up a project's past for an agent that has to answer a question", async () => {
  const sample = sampleRepo();
  const store = new RunStore(sample.home);
  expect(await recall(store, sample.repo, "Why?")).toEqual({ folders: [], index: "" });
  await store.save({ ...runOf("csv-1", "Add CSV export", "reports"), repoRoot: sample.repo });
  write(sample.repo, { ".agentx/memory/reports/semicolons.md": "Excel needs them." });
  const { folders, index } = await recall(store, sample.repo, "Why does the export use semicolons?");
  expect(folders).toEqual([store.historyFolder(sample.repo)]);
  expect(index).toContain("- .agentx/memory/reports/semicolons.md: semicolons (decision)");
  expect(index).toMatch(/- reports\/csv-1\.md: Add CSV export \(prepare, \d{4}-\d\d-\d\d\)/);
});
