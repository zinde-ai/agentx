import { readFileSync } from "node:fs";
import { z } from "zod";
import { readAgentFile } from "./agent-file.js";
import { mostParts, type Part } from "./groups.js";
import { modelFor } from "./models/names.js";
import type { AgentTask, CliName } from "./models/provider.js";
import { cleanTitle, keepName } from "./titles.js";

export const splitSchema = z.object({
  title: z.string().describe("What the whole intent is, in at most 7 words"),
  parts: z
    .array(
      z.object({
        title: z.string().describe("What will be different, starting with a verb, in at most 7 words"),
        idea: z.string().describe("The part in the user's words, complete, for an agent that sees nothing else"),
        after: z.array(z.number()).describe("The numbers, counted from 1, of the parts before this one that have to be merged first"),
      }),
    )
    .describe("One part when the wish is a single change. Otherwise 2 to 8, in the order in which they can be built."),
});
export type Split = z.infer<typeof splitSchema>;

const file = readAgentFile(readFileSync(new URL("../agents/fixed/splitter.md", import.meta.url), "utf8"));
const settings = z.strictObject({ model: z.string(), effort: z.enum(["low", "medium", "high"]) }).parse(file.settings);

/** What the agent is given that splits a wish. It reads the folder of the project. */
export function splitTask(cli: CliName, repoRoot: string, now: string, text: string) {
  return {
    instructions: `# Your role: splitter\n\n${file.text}`,
    prompt: [now, `The user wants:\n${text}`].filter(Boolean).join("\n\n"),
    output: splitSchema,
    runWith: cli,
    model: modelFor(cli, settings.model),
    effort: settings.effort,
    tools: [],
    cwd: repoRoot,
  } satisfies Partial<AgentTask<Split>>;
}

/** The parts that the agent proposed, made safe: no empty ones, no more than agentx takes, and each waits only for the ones before it. Nothing is returned when it is one change. */
export function partsFrom({ title, parts }: Split, most = mostParts): { title: string; parts: Part[] } | undefined {
  const kept = parts.flatMap(({ title: name, idea, after }, number) => (idea.trim() ? [{ number, name, idea: idea.trim(), after }] : [])).slice(0, most);
  if (kept.length < 2) return undefined;
  const placeOf = (number: number) => kept.findIndex((part) => part.number === number - 1);
  return {
    title: cleanTitle(title) ?? cleanTitle(kept[0]!.name) ?? "Split idea",
    parts: kept.map(({ name, idea, after }, place) => ({
      title: keepName(cleanTitle(name), idea) ?? cleanTitle(idea) ?? `Part ${place + 1}`,
      idea,
      after: [...new Set(after.map(placeOf))].filter((at) => at >= 0 && at < place).sort((a, b) => a - b),
    })),
  };
}
