import { readFileSync } from "node:fs";
import { z } from "zod";
import { readAgentFile } from "./agent-file.js";
import type { Config } from "./config.js";
import { enginesFor, onFirstFree, type AiTools } from "./limits.js";
import { modelFor } from "./models/names.js";
import { addUsage, isFinished, type Run, type Usage } from "./types.js";

// What the user types can be a whole paragraph. In a list, it gets a short title. The agents still work with the user's own words.

/** Shorter texts are their own title. */
const longest = 40;
export const needsTitle = (text: string) => text.trim().length > longest || text.trim().includes("\n");

/** A title for a text that somebody typed. */
export interface Title {
  title: string;
  /** Its share of what the agent has used. */
  usage: Usage;
  session: string;
}

/** Gives each of the texts a title, in the same order. One is not there if the agent left it out. */
export type TitleWriter = (texts: string[], signal: AbortSignal) => Promise<(Title | undefined)[]>;

/** One line that cannot steer the terminal. Returns nothing when no title is left. */
export function cleanTitle(text: string): string | undefined {
  const title = text.replace(/[\p{Cc}\p{Cf}\s]+/gu, " ").trim().replace(/\.$/, "");
  return title.length > 80 ? `${title.slice(0, 79).trimEnd()}…` : title || undefined;
}

/** How a text names the task or ticket that it is about, at its start: T298, SHOP-42, #12, or the number of a list such as "3.". */
const reference = /^[\s\[(]*(#\d+|[A-Z][A-Z0-9]{0,9}-\d+|[A-Z]\d{2,}|\d+[.)])(?![\w-])/;

/** The title, with the name or number of the task that the text starts with. The title that a model wrote often leaves it out. */
export function keepName(title: string | undefined, text: string): string | undefined {
  const [, name] = reference.exec(text) ?? [];
  if (!title || !name) return title;
  const bare = name.replace(/[.)]$/, "");
  if (title.toLowerCase().includes(bare.toLowerCase())) return title;
  return cleanTitle(/^\d/.test(name) ? `${name.replace(/\)$/, ".")} ${title}` : `${name}: ${title}`);
}

const file = readAgentFile(readFileSync(new URL("../agents/fixed/titles.md", import.meta.url), "utf8"));
const settings = z.strictObject({ model: z.string(), effort: z.enum(["low", "medium", "high"]) }).parse(file.settings);
/** What makes a good title. The coordinator, which names the work that it passes on, is told the same. */
export const titleRules = readAgentFile(readFileSync(new URL("../agents/fixed/title-rules.md", import.meta.url), "utf8")).text;

export const titlesSchema = z.object({
  titles: z.array(z.object({ number: z.number().describe("The number of the text"), title: z.string() })).describe("One for each text"),
});

/** What a text is about is clear long before this. */
const mostRead = 1500;

/** Has a small model write titles, all in one go. */
export async function writeTitles(texts: string[], { config, provider, cwd, signal }: { config: Config; provider: AiTools; cwd: string; signal: AbortSignal }): Promise<(Title | undefined)[]> {
  const { runWith } = config.agents.question!;
  const engines = enginesFor({ runWith, model: modelFor(runWith, settings.model) }, config.backups ?? []);
  const { output, usage, session } = await onFirstFree(provider, engines, (engine) =>
    provider.run({
      ...engine,
      instructions: `# Your role: titles\n\n${file.text}\n\n${titleRules}`,
      prompt: texts.map((text, index) => `<text number="${index + 1}">\n${text.trim().slice(0, mostRead)}\n</text>`).join("\n\n"),
      output: titlesSchema,
      effort: settings.effort,
      tools: [],
      cwd,
      signal,
      onActivity: () => {},
      onUsage: () => {},
    }),
  );
  const share = shareOf(usage, texts.length);
  return texts.map((_, index) => {
    const title = keepName(cleanTitle(output.titles.find(({ number }) => number === index + 1)?.title ?? ""), texts[index]!);
    return title ? { title, usage: share, session } : undefined;
  });
}

const shareOf = (usage: Usage, count: number): Usage => ({
  inputTokens: Math.round(usage.inputTokens / count),
  outputTokens: Math.round(usage.outputTokens / count),
  cacheReadTokens: Math.round(usage.cacheReadTokens / count),
  cacheWriteTokens: Math.round(usage.cacheWriteTokens / count),
  costUsd: usage.costUsd / count,
});

/** The texts in a run that stand where a title should be. */
export function untitledIn(run: Run): string[] {
  const tasks = isFinished(run) ? [] : (run.tasks ?? []).filter(({ byUser, goal, title }) => byUser && !goal && needsTitle(title));
  return [...(!run.spec && !run.title && needsTitle(run.idea) ? [run.idea] : []), ...tasks.map(({ title }) => title)];
}

/** Puts a title in the place of a text, if that is still there. A task keeps the text as its goal. Returns whether anything has changed. */
export function giveTitle(run: Run, text: string, { title, usage, session }: Title): boolean {
  if (!untitledIn(run).includes(text)) return false;
  if (!run.spec && !run.title && run.idea === text) run.title = title;
  for (const task of run.tasks ?? []) if (task.byUser && !task.goal && task.title === text) Object.assign(task, { title, goal: text });
  const before = run.usage[session];
  run.usage[session] = { agent: "titles", ...(before ? addUsage(before, usage) : usage) };
  return true;
}
