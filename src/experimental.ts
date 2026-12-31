/**
 * Features with limited live verification. When a feature is ready to drop the label, update README.md and docs/GUIDE.md too.
 */
const experimental: readonly string[] = ["Codex", "GitLab", "Phone use"];

/** The name with the label, for a place where the user chooses. */
export const labelled = (name: string): string => (experimental.includes(name) ? `${name} (experimental)` : name);

/** Says so in a sentence, with a space in front. Empty when none of the names has the label. */
export const experimentalNote = (...names: string[]): string => names.filter((name) => experimental.includes(name)).map((name) => ` ${name} is still experimental in agentx.`).join("");
