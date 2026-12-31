import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runChecks } from "../src/checks.js";
import { agentFile, changeSettings, chosenSettings, clisOf, configFile, configSchema, loadConfig, parseConfig, prepareSetupFile } from "../src/config.js";
import { sampleRepo, write } from "./helpers.js";

const ids = (value: unknown, files?: Record<string, string>) => parseConfig(value, files).steps.map(({ id }) => id);
const builtIn = ["plan", "first-tests", "build", "test", "docs-writer", "review", "merge"];

describe("steps", () => {
  it("are the built-in ones without any settings", () => {
    expect(ids({})).toEqual(builtIn);
    expect(ids({ docs: false })).toEqual(builtIn.filter((id) => id !== "docs-writer"));
  });

  it("follow the step they name, also one of the user's own", () => {
    const checks = [
      { name: "Lint", command: "npm run lint" },
      { name: "Types", command: "npx tsc", after: "lint" },
    ];
    const files = {
      security: "---\nafter: test\n---\nLook for leaks.",
      designer: "---\nafter: plan\n---\nDraw it.",
      "a11y-check": "Check the keyboard.",
    };
    expect(ids({ checks }, files)).toEqual(["plan", "designer", "first-tests", "build", "lint", "types", "test", "a11y-check", "security", "docs-writer", "review", "merge"]);
  });

  it.each([
    ["an unknown step", { x: "---\nafter: tset\n---\nJob" }, 'runs after "tset"'],
    ["a circle", { x: "---\nafter: y\n---\nJob", y: "---\nafter: x\n---\nJob" }, 'runs after "y"'],
    ["the merge", { x: "---\nafter: merge\n---\nJob" }, "cannot run after the merge"],
    ["the review, when it changes files", { x: '---\nafter: review\nchanges: ["docs/**"]\n---\nJob' }, "before the review"],
  ])("cannot follow %s", (_name, files, message) => {
    expect(() => ids({}, files as Record<string, string>)).toThrow(message);
  });

  it("cannot share a name, or take one that agentx uses", () => {
    expect(() => ids({ checks: [{ name: "Security", command: "x" }] }, { security: "Job" })).toThrow('Two steps are called "Security"');
    expect(() => ids({ checks: [{ name: "Tests", command: "x" }] })).toThrow("agentx uses itself");
    expect(() => ids({ checks: [{ name: "Builder", command: "x" }] })).toThrow("agentx uses itself");
  });
});

describe("the AI tool of each agent", () => {
  it("is the Claude CLI unless the user chooses another one", () => {
    const { agents } = parseConfig({}, { security: "Look for leaks." });
    expect(Object.values(agents).every(({ runWith }) => runWith === "claude")).toBe(true);
  });

  it("can be set for all, for one, and in an agent's own file", () => {
    const files = { tester: "---\nrunWith: claude\n---\n", security: "Look for leaks.", style: "---\nrunWith: claude\n---\nLook at names." };
    const config = parseConfig({ runWith: { default: "codex", reviewer: "claude" } }, files);
    const { spec, builder, reviewer, tester, memory, security, style } = config.agents;
    expect([spec, builder, memory, security].map((agent) => agent!.runWith)).toEqual(["codex", "codex", "codex", "codex"]);
    expect([reviewer, tester, style].map((agent) => agent!.runWith)).toEqual(["claude", "claude", "claude"]);
    expect(clisOf(config)).toEqual(["claude", "codex"]);
    expect(clisOf(parseConfig({ runWith: { default: "codex" } }))).toEqual(["codex"]);
  });

  it("gives Codex a model of its own for the short names, and leaves other names alone", () => {
    const { agents } = parseConfig({ runWith: { default: "codex" }, models: { tester: "gpt-6.1-terra" } }, { security: "---\nmodel: opus\n---\nLook for leaks." });
    expect([agents.spec, agents.builder, agents.memory, agents.tester, agents.security].map((agent) => agent!.model)).toEqual(["gpt-6.3-astra", "gpt-6.2-sol", "gpt-6-luna", "gpt-6.1-terra", "gpt-6.3-astra"]);
  });

  it("decides which tools agentx looks for", async () => {
    const { repo } = sampleRepo();
    write(repo, { [configFile]: JSON.stringify({ runWith: { default: "codex" } }) });
    const names = (await runChecks(repo)).map(({ name }) => name);
    expect(names).toContain("Codex CLI");
    expect(names).not.toContain("Claude CLI");
  });

  it("still reads a file with a setting that agentx no longer has, and takes it out with the next change", async () => {
    const { repo } = sampleRepo();
    write(repo, { [configFile]: JSON.stringify({ contextMode: false, builders: 2 }) });
    expect(await loadConfig(repo)).toEqual(parseConfig({ builders: 2 }));
    await changeSettings(repo, () => ({ docs: false }));
    expect(JSON.parse(readFileSync(join(repo, configFile), "utf8"))).toEqual({ builders: 2, docs: false });
  });

  it("names the tools it knows when the user asks for another one", () => {
    expect(() => parseConfig({ runWith: { default: "gemini" } })).toThrow(/claude.*codex/s);
  });
});

describe("agent files", () => {
  it("change a built-in agent, and win over the model in the settings file", () => {
    const files = { builder: "---\r\nmodel: haiku\r\neffort: high\r\ntools: [web]\r\n---\r\nUse tabs.\r\n" };
    const { agents } = parseConfig({ models: { builder: "opus", tester: "sonnet" } }, files);
    expect(agents.builder).toEqual({ runWith: "claude", model: "haiku", effort: "high", tools: ["web"], text: "Use tabs.", replaceRole: false, hasFile: true });
    expect(agents.tester).toMatchObject({ model: "sonnet", effort: "medium", hasFile: false });
  });

  it("need no settings, and may have comments that agents do not see", () => {
    expect(parseConfig({}, { builder: "<!-- note\nto me -->\nUse tabs.\n\n---\n\nReally." }).agents.builder!.text).toBe("Use tabs.\n\n---\n\nReally.");
  });

  it.each([
    ["a setting that does not exist", { builder: "---\nmodle: opus\n---\n" }, ".agentx/agents/builder.md is not valid"],
    ["a setting for the user's own agents only", { builder: "---\nafter: test\n---\n" }, "after"],
    ["settings that are not YAML", { builder: "---\nchanges: [\n---\n" }, "The settings at the top of .agentx/agents/builder.md"],
    ["a replaced role without a text", { builder: "---\nreplaceRole: true\n---\n" }, "has no text"],
    ["a name that is not a simple one", { "My Agent": "Job" }, "such as my-agent.md"],
  ])("are refused with %s", (_name, files, message) => {
    expect(() => parseConfig({}, files as Record<string, string>)).toThrow(message);
  });
});

it("puts every default into a new settings file, and never into one that is there", async () => {
  const [opened, changed, there] = [sampleRepo().repo, sampleRepo().repo, sampleRepo().repo];
  const saved = (repo: string) => JSON.parse(readFileSync(join(repo, configFile), "utf8"));
  await prepareSetupFile(opened, configFile);
  expect(saved(opened)).toEqual(configSchema.parse({}));
  expect(saved(opened)).toMatchObject({ testFirst: true, builders: 3, sandbox: { enabled: false, allowedDomains: [] } });
  expect(await loadConfig(opened)).toEqual(parseConfig({}));
  // Nobody has chosen these, so agentx still suggests what it finds.
  expect(await chosenSettings(opened)).toEqual({});

  await changeSettings(changed, (_, { sandbox }) => ({ sandbox: { ...sandbox, enabled: true } }));
  expect(saved(changed)).toEqual({ ...configSchema.parse({}), sandbox: { enabled: true, allowedDomains: [], allowWrite: [], allowRead: [] } });
  expect(Object.keys(await chosenSettings(changed))).toEqual(["sandbox"]);

  write(there, { [configFile]: JSON.stringify({ builders: 2 }) });
  await prepareSetupFile(there, configFile);
  await changeSettings(there, () => ({ docs: false }));
  expect(saved(there)).toEqual({ builders: 2, docs: false });
});

it("makes files that are valid as they are, and never replaces one", async () => {
  const { repo } = sampleRepo();
  for (const file of [agentFile("builder"), agentFile("security"), configFile]) await prepareSetupFile(repo, file);
  const config = await loadConfig(repo);
  // Until the user writes something, nothing changes.
  expect(config).toMatchObject({ unfinished: ["security"], agents: { builder: { model: "sonnet", text: "" } } });
  expect(config.steps.map(({ id }) => id)).toEqual(builtIn);

  // Every setting that the template only mentions works once its # is gone.
  const path = join(repo, agentFile("security"));
  write(repo, { [agentFile("security")]: `${readFileSync(path, "utf8").replace(/^# (?=\w+:)/gm, "")}Look for leaks.` });
  const { agents, steps } = await loadConfig(repo);
  expect(agents.security).toMatchObject({ effort: "high", tools: ["commands"], text: "Look for leaks." });
  expect(steps.map(({ id }) => id)).toContain("security");
  await prepareSetupFile(repo, agentFile("security"));
  expect((await loadConfig(repo)).agents.security!.text).toBe("Look for leaks.");
});
