import { readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { stringify } from "yaml";
import { z } from "zod";
import { readAgentFile } from "./agent-file.js";
import { fold, slug } from "./category.js";
import { plainFolder } from "./plans.js";
import type { MemoryReport } from "./types.js";

/** What earlier runs left for later ones: one short file for each decision or lesson, in a folder for each category. */
export const memoryFolder = ".agentx/memory";
export const isMemoryFile = (path: string) => path.startsWith(`${memoryFolder}/`);

const headerSchema = z.object({
  title: z.string().optional(),
  kind: z.enum(["decision", "lesson"]).default("decision"),
  files: z.array(z.string()).default([]),
  agents: z.array(z.string()).default([]),
  date: z.coerce.string().default(""),
});

export interface Note extends Required<z.infer<typeof headerSchema>> {
  /** Its category and file name, such as reports/semicolons-in-csv-files. */
  name: string;
  category: string;
  text: string;
}

export const noteFile = (name: string) => `${memoryFolder}/${name}.md`;

/** Reads a note. The user can write one by hand, so everything but the text can be left out. */
export function parseNote(path: string, file: string): Note | undefined {
  const name = path.slice(memoryFolder.length + 1, -".md".length);
  try {
    const { settings, text } = readAgentFile(file);
    const { title = basename(name).replaceAll("-", " "), files, ...header } = headerSchema.parse(settings);
    return { ...header, title, files: files.map(cleanPath), name, category: dirname(name), text };
  } catch {
    return undefined; // One broken file should not stop a run.
  }
}

/** "src/ui", also when it was written as ./src/ui/ or src/ui/**. */
const cleanPath = (path: string) => path.replace(/^\.\//, "").replace(/\/(\*\*)?$/, "");

/** The notes in a copy of the repository, newest first. */
export async function readNotes(root: string): Promise<Note[]> {
  const folder = join(root, memoryFolder);
  const real = await realpath(root);
  const paths = (await readdir(folder, { recursive: true }).catch(() => [])).filter((path) => /^[^/]+\/[^/]+\.md$/.test(path));
  const notes = await Promise.all(
    paths.map(async (path) => {
      const file = join(folder, path);
      // A link could lead to a file outside the repository, which an agent must not get to see this way.
      if ((await realpath(file).catch(() => "")) !== join(real, memoryFolder, path)) return undefined;
      return parseNote(`${memoryFolder}/${path}`, await readFile(file, "utf8"));
    }),
  );
  return notes.filter((note) => note !== undefined).sort((a, b) => b.date.localeCompare(a.date) || a.name.localeCompare(b.name));
}

const covers = (path: string, file: string) => file === path || file.startsWith(`${path}/`);

/** Whether a note is about one of these files. */
export const isAbout = (note: Note, files: string[]) => note.files.some((path) => files.some((file) => covers(path, file)));

/** Whether everything that a note is about has gone. */
export const isOutdated = (note: Note, files: string[]) => note.files.length > 0 && !isAbout(note, files);

/** The most notes that the first agent hears of. More would cost more than they help. */
const mostListed = 40;

/** The notes that are likeliest to matter for an idea: the ones that share words with it, then the newest. */
export function likelyNotes(notes: Note[], idea: string): Note[] {
  if (notes.length <= mostListed) return notes;
  const words = [...new Set(fold(idea).match(/[\p{L}\p{N}]{4,}/gu) ?? [])];
  const score = (note: Note) => {
    const text = fold([note.category, note.title, note.text, ...note.files].join(" "));
    return words.filter((word) => text.includes(word)).length;
  };
  const scores = new Map(notes.map((note) => [note, score(note)]));
  return notes.toSorted((a, b) => scores.get(b)! - scores.get(a)!).slice(0, mostListed);
}

/** The notes that one agent gets: the ones chosen for this run that name it, or that name nobody. */
export const notesFor = (agent: string, notes: Note[], chosen: string[]) =>
  notes.filter(({ name, agents }) => chosen.includes(name) && (agents.length === 0 || agents.includes(agent)));

/** Writes and removes notes in a copy of the repository. Returns whether anything changed. */
export async function changeNotes(root: string, category: string, { save, drop }: MemoryReport, date: string, isFile: (path: string) => boolean): Promise<boolean> {
  if (save.length === 0 && drop.length === 0) return false;
  const folder = await plainFolder(root, `${memoryFolder}/${category}`);
  const known = new Set((await readNotes(root)).map(({ name }) => name));
  for (const name of drop) if (known.has(name)) await rm(join(root, noteFile(name)), { force: true });
  for (const { kind, title, text, files, agents } of save) {
    const file = join(folder, `${slug(title) || "note"}.md`);
    const header = {
      title: title.trim(),
      kind,
      // Without a file that exists, the note would count as out of date at once.
      files: files.map(cleanPath).filter(isFile),
      agents,
      date,
    };
    await rm(file, { force: true });
    await writeFile(file, `---\n${stringify(header)}---\n${text.trim()}\n`, { flag: "wx" });
  }
  return true;
}
