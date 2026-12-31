import { parse, parseDocument } from "yaml";

/** Splits off the settings that a file can have at its top, between two lines of dashes. */
export function splitSettings(file: string): { settings: string; text: string } {
  const match = /^\uFEFF?---[ \t]*\r?\n(?:([\s\S]*?)\r?\n)?---[ \t]*(?:\r?\n|$)/.exec(file);
  return { settings: match?.[1] ?? "", text: file.slice(match?.[0].length ?? 0) };
}

/** Comments are notes for people, not for an agent. */
export const withoutComments = (text: string) => text.replace(/<!--[\s\S]*?(-->|$)/g, "").trim();

/** An agent's file has its settings at the top, and its job in plain words below. */
export function readAgentFile(file: string): { settings: unknown; text: string } {
  const { settings, text } = splitSettings(file);
  return { settings: parse(settings) ?? {}, text: withoutComments(text) };
}

/** Changes settings at the top of a file. The user's other settings, comments, and text stay. */
export function withSettings(file: string, change: Record<string, string>): string {
  const { settings, text } = splitSettings(file);
  const document = parseDocument(settings);
  for (const [name, value] of Object.entries(change)) document.set(name, value);
  return `---\n${document.toString().trimEnd()}\n---\n${text}`;
}
