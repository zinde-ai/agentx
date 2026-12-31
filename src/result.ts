import { copyFile, lstat, mkdir, readdir, rm } from "node:fs/promises";
import { extname, join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { shortPath } from "./files.js";
import type { Section } from "./pipeline.js";
import type { Result, Run, Shown, ToShow } from "./types.js";

// What the finished change does: the builder names commands, agentx runs them, and the user sees what came out before they decide.

/** Where a command leaves its pictures, from the top of the repository. */
export const picturesFolder = "agentx-result";

/** How long such a command may take, in milliseconds. It can have to build the project first. */
export const showLimit = 5 * 60_000;

/** Of a large change with many tasks, the user sees what came last, because that builds on the rest. */
const mostShown = 5;
/** The most text that is kept of what one command prints. */
const mostText = 6000;
/** The lines of it that the question about the merge shows. */
const mostLines = 12;

export const isPicture = (file: string) => [".png", ".jpg", ".jpeg", ".gif", ".webp"].includes(extname(file).toLowerCase());

/** What to run for the change as it is now, going by all builders so far. */
export function whatToShow({ builds }: Pick<Run, "builds">): { show: ToShow[]; why: string } {
  let show: ToShow[] = [];
  let why = "";
  // Runs from before agentx showed results have builds without these.
  for (const { task, show: now = [], nothingToShow = "" } of builds) {
    why = nothingToShow || why;
    // A builder of one task only knows about its own part. One without a task speaks for the whole change.
    if (task) show = [...show.filter(({ command }) => !now.some((one) => one.command === command)), ...now];
    else if (now.length > 0 || nothingToShow) show = now;
  }
  return { show: show.slice(-mostShown), why };
}

/** Keeps what a command printed so that it can be shown. The start says more than the end, unlike in a test. */
export function readable(output: string): string {
  const text = stripVTControlCharacters(output).replace(/\r\n/g, "\n").trimEnd().replace(/^(?:[^\S\n]*\n)+/, "");
  return text.length > mostText ? `${text.slice(0, mostText)}\n...` : text;
}

/** Whether there is something to look at, and nothing went wrong. */
export const isShown = ({ exitCode, output, pictures }: Shown) => exitCode === 0 && (output !== "" || pictures.length > 0);

/** Takes the pictures that a command has made out of the copy of the project, which goes away with the run. */
export async function takePictures(worktree: string, folder: string, nth: number): Promise<string[]> {
  const from = join(worktree, picturesFolder);
  // Neither the folder nor a picture may be a link, which could point to any file of the user.
  const isThere = await lstat(from).then((it) => it.isDirectory(), () => false);
  const entries = isThere ? await readdir(from, { withFileTypes: true }) : [];
  const names = entries.filter((entry) => entry.isFile() && isPicture(entry.name)).map(({ name }) => name).sort();
  await mkdir(folder, { recursive: true });
  const pictures: string[] = [];
  for (const name of names) {
    // A space or a bracket would keep the screen from finding the name.
    const picture = join(folder, `${nth}-${name.replace(/[^\w.-]+/g, "-")}`);
    await copyFile(join(from, name), picture);
    pictures.push(picture);
  }
  await clearPictures(worktree);
  return pictures;
}

export const clearPictures = (worktree: string) => rm(join(worktree, picturesFolder), { recursive: true, force: true });

const count = (number: number, one: string) => `${number} ${one}${number === 1 ? "" : "s"}`;

export function resultEvidence({ items }: Pick<Result, "items">): string {
  const failed = items.filter((item) => !isShown(item));
  if (failed.length > 0) return `agentx could not show ${failed.map(({ title }) => `"${title}"`).join(", ")}`;
  const pictures = items.reduce((sum, item) => sum + item.pictures.length, 0);
  return `Ran the finished change ${items.length === 1 ? "once" : `${items.length} times`}${pictures > 0 ? ` and took ${count(pictures, "picture")}` : ""}`;
}

/** What went wrong, in words for the user and for the builder. */
const problemOf = ({ exitCode, output }: Shown) => (exitCode !== 0 ? `It ended with exit code ${exitCode}.` : output ? "" : "It printed nothing and made no picture.");

/** What each command showed. A short version leaves out most of a long output, and the command unless it failed. */
export function resultSections({ items }: Pick<Result, "items">, { isShort = false } = {}): Section[] {
  return items.map((item) => {
    const { title, command, output, pictures } = item;
    const lines = output.split("\n");
    const isCut = isShort && lines.length > mostLines;
    const isGood = isShown(item);
    const about = [
      ...(isShort && isGood ? [] : [`agentx ran \`${command.replace(/\s*\n\s*/g, " ")}\``]),
      ...(isGood ? [] : [problemOf(item)]),
      ...pictures.map((picture) => `Picture: ${shortPath(picture)}`),
    ];
    return {
      title: isGood ? title : `Could not be shown: ${title}`,
      ...(about.length > 0 && { text: about.join("\n\n") }),
      ...(output && { output: `${about.length > 0 ? "\n" : ""}${isCut ? [...lines.slice(0, mostLines), `... ${lines.length - mostLines} more lines. All of them are in the details, under Checks.`].join("\n") : output}` }),
      ...(!isGood && { tone: "bad" as const }),
    };
  });
}

/** What the builder has to know to put right what could not be shown. */
export const failedToShow = (items: Shown[]) =>
  items
    .filter((item) => !isShown(item))
    .map((item) => `- ${item.title}: \`${item.command}\`\n${problemOf(item)}${item.output ? ` It printed:\n${item.output}` : ""}`)
    .join("\n\n");
