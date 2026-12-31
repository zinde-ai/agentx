import type { CliName } from "./provider.js";

/**
 * What the short names stand for: the strongest model, the everyday one, and the smallest. The Claude CLI knows them
 * itself. Codex has no names for "the newest", so this list needs a look when OpenAI releases a model.
 * From https://learn.chatgpt.com/docs/models, December 2026.
 */
const shortNames: Record<CliName, Record<string, string>> = {
  claude: {},
  codex: { opus: "gpt-6.3-astra", sonnet: "gpt-6.2-sol", haiku: "gpt-6-luna" },
};

export const modelFor = (cli: CliName, model: string) => shortNames[cli][model] ?? model;

/** What the user calls each tool. */
export const toolNames: Record<CliName, string> = { claude: "Claude", codex: "Codex" };

/** The short names, strongest first, and what each of them is good for. */
export const strengths = { opus: "the strongest", sonnet: "for everyday work", haiku: "the smallest, which costs the least" };
export type Strength = keyof typeof strengths;
const isStrength = (name: string): name is Strength => name in strengths;

/** The model of another tool that comes closest. One that agentx does not know counts as an everyday one. */
export function counterpartOf(model: string, cli: CliName): string {
  const names = Object.keys(strengths).filter(isStrength);
  const same = names.find((name) => model.includes(name) || Object.values(shortNames).some((models) => models[name] === model));
  return modelFor(cli, same ?? (model.includes("fable") ? "opus" : "sonnet"));
}
