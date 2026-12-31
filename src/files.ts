import { readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join, relative, resolve, sep } from "node:path";

/** A path as a user would type it. */
export const shortPath = (path: string) => (path === homedir() ? "~" : path.startsWith(`${homedir()}${sep}`) ? `~${path.slice(homedir().length)}` : path);

/** A place in a text that could name a file. */
export interface Mention {
  /** Where it is in the text. The last letter is not included. */
  from: number;
  to: number;
  path: string;
  /** Counted from 1. */
  line?: number;
}

/** What can be part of a name, without quotes, brackets, and what else stands around names in a sentence. */
const letter = String.raw`[^\s"'\x60<>|,;:!?*{}=#()[\]“”‘’«»…\u2500-\u259f]`;
/** Some frameworks give names such as [id] and (shop) to files and folders. */
const bracket = String.raw`[[(][^\s()[\]/]+[\])]`;
const name = String.raw`(?:${letter}|(?<=/)${bracket}|${bracket}(?=/))+`;
const lineAfter = /:(\d+)(?:[:-]\d+)*|#L(\d+)(?:-L?\d+)?|\((\d+)(?:, ?\d+)?\)/y;
const lineInWords = /,? \(?(?:on |at )?lines? (\d+)/y;

const escaped = (text: string) => text.replace(/[\\^$.*+?()[\]{}|/]/g, String.raw`\$&`);

/**
 * Finds what looks like the path of a file, such as src/login.ts:12. Whether there is such a file is another question.
 * @param folders Found in paths even when they have spaces in them.
 */
export function mentionsIn(text: string, folders: readonly string[] = []): Mention[] {
  const spaced = folders.filter((folder) => /\s/.test(folder)).map((folder) => `${escaped(folder)}/`);
  const pattern = new RegExp([...spaced.map((start) => start + name), name].join("|"), "gu");
  const mentions: Mention[] = [];
  for (const { 0: found, index: from } of text.matchAll(pattern)) {
    const path = found.replace(/\.+$/, "");
    const end = from + path.length;
    // The rest of a name that was cut to fit is another name.
    if (text[from - 1] === "…" || text[end] === "…") continue;
    if (!/\p{L}/u.test(path) || !/\/|\.\w/.test(path)) continue;
    const isAddress = path.startsWith("//") && text[from - 1] === ":";
    if (isAddress && !text.slice(0, from).endsWith("file:")) continue;
    lineAfter.lastIndex = lineInWords.lastIndex = end;
    const sign = path === found ? lineAfter.exec(text) : null;
    const line = Number(sign?.slice(1).find(Boolean) ?? lineInWords.exec(text)?.[1]);
    mentions.push({ from, to: end + (sign?.[0].length ?? 0), path: isAddress ? path.slice(2) : path, ...(line > 0 && { line }) });
  }
  return mentions;
}

/** How long an answer counts before it is worth another look. Agents add and remove files all the time. */
const patience = 3000;

/** Knows which paths are files. Answers right away with what it knows, and says when it knows more. */
export class KnownFiles {
  private readonly known = new Map<string, { file?: string; until: number }>();

  /** @param folders Where paths begin. A file that is in several of them is taken from the first. */
  constructor(
    readonly folders: readonly string[],
    private readonly onNews: () => void,
  ) {}

  /** The full path, if there is such a file. */
  find(path: string): string | undefined {
    const known = this.known.get(path);
    if (!known || known.until < Date.now()) {
      this.known.set(path, { ...known, until: Number.POSITIVE_INFINITY });
      void this.look(path).then((file) => {
        this.known.set(path, { file, until: Date.now() + patience });
        if (file !== known?.file) this.onNews();
      });
    }
    return known?.file;
  }

  private async look(path: string): Promise<string | undefined> {
    const whole = path.startsWith("~/") ? join(homedir(), path.slice(2)) : path;
    // A run's own copy goes away with the run. The same file is then in the project.
    const folder = this.folders.find((folder) => whole.startsWith(`${folder}/`));
    const full = folder ? relative(folder, whole) : whole;
    for (const file of new Set(this.folders.map((folder) => resolve(folder, full)))) {
      // Reading something that is not a normal file, such as a pipe, could wait forever.
      if (await stat(file).then((it) => it.isFile(), () => false)) return file;
    }
    return undefined;
  }
}

/** Larger files are not written by people. */
const largest = 5_000_000;

export type FileText = { text: string } | { problem: string };

/** Reads a file to show it, or says why that is not possible. */
export async function readText(file: string): Promise<FileText> {
  try {
    if ((await stat(file)).size > largest) return { problem: "This file is too big to show here." };
    const content = await readFile(file);
    return content.subarray(0, 8000).includes(0) ? { problem: "This file is not text." } : { text: content.toString("utf8") };
  } catch (error) {
    const { code, message } = error as NodeJS.ErrnoException;
    return { problem: code === "ENOENT" ? "This file is not there anymore." : `This file cannot be read: ${message}` };
  }
}

/** What to give an editor so that it opens a file at a line. One that is not known only gets the file. */
export function editorArguments(editor: string, file: string, line?: number): string[] {
  const is = (names: string) => new RegExp(String.raw`(?:^|[/\s])(?:${names})(?=['"\s]|$)`).test(editor);
  if (line === undefined) return [file];
  if (is("code|code-insiders|codium|cursor|windsurf")) return ["--goto", `${file}:${line}`];
  if (is("subl|zed|hx|helix")) return [`${file}:${line}`];
  if (is("vi|vim|nvim|nano|emacs|emacsclient|micro|kak")) return [`+${line}`, file];
  return [file];
}
