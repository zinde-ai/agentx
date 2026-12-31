import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { configSchema } from "../src/config.js";
import { knowledgeOf, hintsFrom } from "../src/hints.js";
import { differencesOf, saveRules } from "../src/rules.js";
import { proposalFrom } from "../src/rules-agent.js";
import { asRule, questionsFor, questionsForAll, rule, sampleRepo, ScriptedProvider, write } from "./helpers.js";

const files = {
  "package.json": JSON.stringify({ scripts: { test: "node --test", lint: "eslint ." } }),
  "src/payments/card.js": "",
  "src/login.js": "",
};
const autoMerge = { mode: "practice", alwaysAsk: ["src/payments/**"] };
const settings = { docs: false, autoMerge, checks: [{ name: "Size", command: "npm run size" }] };

function project(config?: object, more: Record<string, string> = {}) {
  const sample = sampleRepo({ ...files, ...more });
  if (config) write(sample.repo, { "agentx.config.json": JSON.stringify(config) });
  const saved = () => JSON.parse(readFileSync(join(sample.repo, "agentx.config.json"), "utf8"));
  return { ...sample, saved, place: { path: sample.repo, name: "repo" } };
}

it("says exactly what a change would make different, and marks what is less careful", async () => {
  const { repo } = project(settings);
  const change = { protect: ["src/login.js", "src/payments/**"], require: [{ command: "npm run lint" }], drop: ["npm run size"], maxChangedLines: null, newDependencies: true };
  expect(await differencesOf(repo, change)).toEqual([
    { text: "A change to `src/login.js` always waits for you (1 file)" },
    { text: "`npm run lint` has to pass in every run" },
    { text: "Changed lines that could go through without you: any number. Now: at most 200", isLooser: true },
    { text: "New packages could go through without you", isLooser: true },
    { text: "`npm run size` no longer has to pass", isLooser: true },
  ]);
  expect(await differencesOf(repo, { sizes: [], maxChangedLines: 50, unprotect: ["src/payments/**"] })).toEqual([
    { text: "Runs that could go through without you: none. Now: only small", isLooser: false },
    { text: "Changed lines that could go through without you: at most 50. Now: at most 200", isLooser: false },
    { text: "A change to `src/payments/` no longer waits for you", isLooser: true },
  ]);
});

it("saves only what was changed", async () => {
  const { repo, saved } = project(settings);
  await saveRules(repo, { require: [{ command: "npm run lint", name: "Lint" }] });
  expect(saved()).toEqual({ ...settings, checks: [...settings.checks, { name: "Lint", command: "npm run lint" }] });
});

it("checks what the agent says against the project", async () => {
  const { place } = project(settings);
  const { proposal } = await proposalFrom(rule({ unprotect: ["src/payments"], protect: ["src/login.js"], maxChangedLines: 0 }), place);
  expect(proposal).toMatchObject({ change: { unprotect: ["src/payments/**"], protect: ["src/login.js"], maxChangedLines: null }, isAsleep: false });

  expect(await proposalFrom(rule({ protect: ["src/payments/"] }), place)).toEqual({ answer: "That is how it is set already, so there is nothing to change." });
  expect(await proposalFrom(rule({ protect: ["../other"] }), place)).toEqual({ answer: "Name a folder or a file inside the project, such as src/payments." });
  expect(await proposalFrom(rule({ answer: "Which files?" }), place)).toEqual({ answer: "Which files?" });
});

it("finds a rule in what the user says outside of a project, and saves it there", async () => {
  const { repo, home, saved } = project();
  const provider = new ScriptedProvider({ coordinator: [() => asRule("always run the linter", "repo")], rules: [() => rule({ require: ["npm run lint"] })] });
  const questions = questionsForAll(home, provider)(async () => [{ path: repo, name: "repo", isMissing: false, runs: [] }]);
  const id = questions.ask("always run the linter in repo");
  const { turns, error } = await questions.settled(id);
  expect(error).toBeUndefined();
  expect(turns[0]!.reply!.rules).toMatchObject({ path: repo, differences: [{ text: "`npm run lint` has to pass in every run" }] });
  expect(provider.prompt("rules", 0)).toContain("- src/payments/ (payments)");
  expect(provider.calls[1]!.task).toMatchObject({ cwd: repo, tools: [] });
  expect(existsSync(join(repo, "agentx.config.json"))).toBe(false);

  expect(await questions.saveRules(id)).toContain("repo: Saved in");
  expect(saved()).toEqual({ ...configSchema.parse({}), checks: [{ name: "Lint", command: "npm run lint" }] });
  // It is not offered twice, and not saved twice.
  write(repo, { "agentx.config.json": "{}" });
  await questions.saveRules(id);
  expect(saved()).toEqual({});
});

it("tells the agents later whether the user has agreed", async () => {
  const sample = project();
  const provider = new ScriptedProvider({ coordinator: [() => asRule("lint", "repo")], rules: [() => rule({ require: ["npm run lint"] })] });
  const questions = questionsFor(sample, provider);
  const id = questions.ask("lint");
  await questions.settled(id);
  questions.ask("and types", id);
  await questions.settled(id);
  expect(provider.prompt("coordinator", 1)).toContain("(This is a rule: `npm run lint` has to pass in every run. The user has not agreed.)");
});

const hints = async (config?: object, more?: Record<string, string>, hidden: string[] = [], runs: Parameters<typeof hintsFrom>[1] = []) =>
  hintsFrom(await knowledgeOf(project(config, more).repo), runs, hidden).map(({ text }) => text);
const lintHint = "npm run lint does not have to pass before a merge";

it("notices what a project lacks, the most useful first", async () => {
  expect(await hints()).toEqual(["agentx is not set up for this project yet", lintHint]);
  expect(await hints({ autoMerge: { mode: "practice" } })).toEqual(["Nothing protects src/payments/ and src/login.js", lintHint]);
  expect(await hints(settings)).toEqual(["Nothing protects src/login.js", lintHint]);
  // Without practice mode it makes no difference which files are protected.
  expect(await hints({ autoMerge: { mode: "off" }, checks: [{ name: "Lint", command: "npm run lint" }] })).toEqual([]);
  expect(await hints(settings, {}, ["files src/login.js", "command npm run lint"])).toEqual([]);
});

it("offers tests and a linter once, and not to a project that has just begun", async () => {
  const none = { "package.json": "{}" };
  const many = Object.fromEntries(Array.from({ length: 10 }, (_, index) => [`src/${index}.js`, ""]));
  const off = { docs: false };
  expect(await hints(off, { ...none, ...many })).toEqual(["agentx found no tests here", "agentx found no linter here"]);
  const { repo } = project(off, { ...none, ...many });
  const known = await knowledgeOf(repo);
  const [{ fix }] = hintsFrom(known, [], []) as [ReturnType<typeof hintsFrom>[number]];
  const idea = fix.as === "run" ? fix.idea : "";
  expect(hintsFrom(known, [{ idea, stage: "build" }], [])).toHaveLength(1);
  expect(hintsFrom(known, [{ idea, stage: "cancelled" }], [])).toHaveLength(2);
  expect(hintsFrom(await knowledgeOf(sampleRepo({ "a.js": "" }).repo), [], ["setup"])).toEqual([]);
});
