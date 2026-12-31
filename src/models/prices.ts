import type { Usage } from "../types.js";

/**
 * Dollars per million tokens, for the models that agents usually run on. A model that is not listed shows no price.
 * For Claude this is only used while an agent works: once it is done, the Claude CLI's own figure replaces it.
 * From https://platform.claude.com/docs/en/about-claude/pricing and
 * https://developers.openai.com/api/docs/pricing, December 2026.
 */
interface Price {
  input: number;
  cacheRead: number;
  output: number;
  /** How many times as much everything costs once the prompt has more than 100,000 tokens. */
  long?: number;
}
const prices: Record<string, Price> = {
  "claude-fable-5-2": { input: 8, cacheRead: 0.2, output: 40 },
  "claude-opus-5-6": { input: 4, cacheRead: 0.2, output: 20 },
  "claude-opus-5-5": { input: 4, cacheRead: 0.2, output: 20 },
  "claude-sonnet-5-6": { input: 2, cacheRead: 0.1, output: 10 },
  "claude-sonnet-5-5": { input: 2, cacheRead: 0.1, output: 10 },
  "claude-haiku-5-5": { input: 0.1, cacheRead: 0.01, output: 0.5, long: 5 },
  "gpt-6.3-astra": { input: 8, cacheRead: 0.4, output: 40 },
  "gpt-6.2-sol": { input: 2, cacheRead: 0.1, output: 10 },
  "gpt-6.1-terra": { input: 1, cacheRead: 0.05, output: 5 },
  "gpt-6-luna": { input: 0.1, cacheRead: 0.01, output: 0.5 },
};

export interface ModelTokens extends Omit<Usage, "costUsd"> {
  /** The part of cacheWriteTokens that is kept for an hour, which costs more. */
  hourCacheWriteTokens: number;
}

/** The price of one message of the model. */
export function priceOf(model: string, tokens: ModelTokens): number {
  const price = prices[model];
  if (!price) return 0;
  const { inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, hourCacheWriteTokens } = tokens;
  const shortWrites = cacheWriteTokens - hourCacheWriteTokens;
  const input = inputTokens + shortWrites * 1.25 + hourCacheWriteTokens * 2;
  const isLong = inputTokens + cacheReadTokens + cacheWriteTokens > 100_000;
  const total = input * price.input + cacheReadTokens * price.cacheRead + outputTokens * price.output;
  return (total * (isLong ? (price.long ?? 1) : 1)) / 1_000_000;
}
