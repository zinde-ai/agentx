import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { acrossFolder, acrossOf, acrossText, projectName, projectPath, readIdea, RootBacklog, textOf } from "../src/across.js";
import { specAgent } from "../src/agents.js";
import { newRun } from "../src/pipeline.js";

const folder = () => mkdtempSync(join(tmpdir(), "across-"));

describe("the backlog of a root", () => {
  it("keeps an idea for several projects as a file that people can read", async () => {
    const root = folder();
    const backlog = new RootBacklog(root);
    expect(await backlog.list()).toEqual([]);
    const { id } = await backlog.add("Show the calories\nof a recipe in the shop", ["recipes", "shop"], "Show calories in the shop");
    const file = readFileSync(join(acrossFolder(root), `${id}.md`), "utf8");
    expect(file).toBe("---\nstatus: later\ntitle: Show calories in the shop\nprojects:\n  - recipes\n  - shop\n---\nShow the calories\nof a recipe in the shop\n");
    expect(await backlog.list()).toEqual([{ id, idea: "Show the calories\nof a recipe in the shop", title: "Show calories in the shop", projects: ["recipes", "shop"] }]);

    await backlog.started(id, { recipes: "run-1", shop: "run-2" });
    expect((await backlog.list())[0]).toMatchObject({ runs: { recipes: "run-1", shop: "run-2" } });
    expect(readFileSync(join(acrossFolder(root), `${id}.md`), "utf8")).toContain("status: started");

    await backlog.remove(id);
    expect(await backlog.list()).toEqual([]);
  });

  it("needs several projects, but not too many", async () => {
    const backlog = new RootBacklog(folder());
    await expect(backlog.add("Idea", ["shop"])).rejects.toThrow("at least two projects");
    await expect(backlog.add("Idea", ["shop", "shop"])).rejects.toThrow("at least two projects");
    await expect(backlog.add("Idea", ["a", "b", "c", "d", "e", "f", "g"])).rejects.toThrow("at most 6");
    await expect(backlog.started("nothing", {})).rejects.toThrow("not in the backlog");
  });

  it("takes in what somebody writes by hand, and leaves out what is no idea", async () => {
    const root = folder();
    mkdirSync(acrossFolder(root), { recursive: true });
    writeFileSync(join(acrossFolder(root), "by-hand.md"), "---\nprojects: [api, web]\ngroup: g1\n---\nAdd a field\u001b[31m\n");
    writeFileSync(join(acrossFolder(root), "empty.md"), "---\nprojects: [api, web]\n---\n\n");
    writeFileSync(join(acrossFolder(root), "broken.md"), "---\nstatus: nonsense\n---\nHello");
    writeFileSync(join(acrossFolder(root), "not an idea.txt"), "Hello");
    writeFileSync(join(acrossFolder(root), "bad name!.md"), "---\nprojects: [api, web]\n---\nHello");
    const backlog = new RootBacklog(root);
    expect(await backlog.list()).toEqual([{ id: "by-hand", idea: "Add a field[31m", projects: ["api", "web"], more: { group: "g1" } }]);
    // What agentx does not know about stays in the file when it writes it again.
    await backlog.started("by-hand", { api: "r1", web: "r2" });
    expect(readFileSync(join(acrossFolder(root), "by-hand.md"), "utf8")).toContain("group: g1");
    expect(readdirSync(acrossFolder(root))).toHaveLength(5);
  });

  it("only counts the runs of projects that are in the idea, and only for an idea that has started", () => {
    expect(readIdea("x", "---\nstatus: started\nprojects: [a, b]\nruns: { a: r1, z: r2 }\n---\nIdea")).toMatchObject({ runs: { a: "r1" } });
    expect(readIdea("x", "---\nstatus: later\nprojects: [a, b]\nruns: { a: r1 }\n---\nIdea")!.runs).toBeUndefined();
    expect(readIdea("x", textOf({ idea: "Idea", projects: ["a", "b"], runs: { a: "r1" } }))).toMatchObject({ projects: ["a", "b"], runs: { a: "r1" } });
  });

  it("names a project by its folder below the root, or in full when it is somewhere else", () => {
    const root = "/home/ada/code";
    expect(projectName(root, "/home/ada/code/shop")).toBe("shop");
    expect(projectName(root, "/home/ada/code/services/api")).toBe("services/api");
    expect(projectName(root, "/home/ada/work/shop")).toBe("/home/ada/work/shop");
    expect(projectName(root, root)).toBe(root);
    expect(projectPath(root, "services/api")).toBe("/home/ada/code/services/api");
    expect(projectPath(root, "/home/ada/work/shop")).toBe("/home/ada/work/shop");
  });
});

describe("what a run knows about the other projects", () => {
  const idea = { id: "calories", idea: "Show calories", projects: ["recipes", "shop"] };
  const across = acrossOf("/code", idea, "/code/shop");

  it("is its own part and the names of all", () => {
    expect(across).toEqual({ idea: "calories", part: "shop", projects: ["recipes", "shop"] });
    const text = acrossText(across);
    expect(text).toContain("This idea affects 2 projects: recipes, shop.");
    expect(text).toContain("you are in shop");
    expect(text).toContain("leave out the work of recipes");
  });

  it("goes to the spec agent, and only when there is another project", () => {
    const pack = { notes: [], guidelines: [], touched: [], categories: [] };
    const run = newRun({ id: "x", idea: "Show calories", repoRoot: "/code/shop", baseBranch: "main", home: "/home", across });
    const labels = (call: ReturnType<typeof specAgent>) => (call.context as { label: string; text: string }[]).filter(Boolean);
    expect(labels(specAgent(run, pack)).find(({ label }) => label === "The other projects of this idea")?.text).toContain("you are in shop");
    expect(labels(specAgent({ ...run, across: undefined }, pack)).some(({ label }) => label === "The other projects of this idea")).toBe(false);
  });
});
