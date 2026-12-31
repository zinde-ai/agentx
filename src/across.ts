import { randomBytes } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { parse, stringify } from "yaml";
import { z } from "zod";
import { splitSettings } from "./agent-file.js";
import { cleanTitle } from "./titles.js";
import { UserError, type Across } from "./types.js";

/**
 * Ideas that affect several projects. They belong to the root: the folder that holds the projects, where agentx was started.
 * Each one is a plain file below it, so that the user can read, change, and share it without agentx.
 */
export const acrossFolder = (root: string) => join(root, ".agentx", "across");

/** The id of an idea becomes the name of its file. */
const fileName = /^(?=.{1,80}\.md$)[\p{L}\p{N}]+([-_][\p{L}\p{N}]+)*\.md$/u;
const longest = 20_000;
const mostFiles = 300;
/** More projects than this in one idea is a mistake, and each of them gets a run. */
export const mostProjects = 6;

const headerSchema = z.object({
  status: z.enum(["later", "started"]).default("later"),
  title: z.string().optional(),
  /** The folders of the projects, from the root. */
  projects: z.array(z.string()).default([]),
  /** The runs that came from it, by project. */
  runs: z.record(z.string(), z.string()).optional(),
  /** Other keys, such as the ones of a group of ideas, stay in the file as they are. */
}).passthrough();

/** An idea that affects several projects, as its file has it. */
export interface AcrossIdea {
  id: string;
  idea: string;
  title?: string;
  /** The folders of the projects, from the root. Folders outside the root are written in full. */
  projects: string[];
  /** The runs that were started for it, by project. Not there while it is kept for later. */
  runs?: Record<string, string>;
  /** What else its file says at the top, such as the group that it belongs to. Written back as it is. */
  more?: Record<string, unknown>;
}

/** Whether a project folder is below the root. Names that climb out of it are not. */
const isBelow = (root: string, path: string) => {
  const from = relative(root, path);
  return from !== "" && !from.startsWith("..") && !isAbsolute(from);
};

/** A project as the file names it: its folder from the root, or in full when it is somewhere else. */
export const projectName = (root: string, path: string) => (isBelow(root, path) ? relative(root, path).split(sep).join("/") : path);

/** The folder that a name in a file stands for. */
export const projectPath = (root: string, name: string) => (isAbsolute(name) ? resolve(name) : resolve(root, name));

/** The text of a file. Nothing in it may steer the terminal. */
export function textOf({ idea, title, projects, runs, more }: Omit<AcrossIdea, "id">): string {
  const header = { ...more, status: runs ? "started" : "later", ...(title && { title }), projects, ...(runs && { runs }) };
  return `---\n${stringify(header)}---\n${idea.trim()}\n`;
}

/** Reads an idea from its file. Other people can write there, so nothing is certain. Returns nothing when the file holds no idea. */
export function readIdea(id: string, file: string): AcrossIdea | undefined {
  const { settings, text } = splitSettings(file.slice(0, longest).replace(/[^\P{Cc}\n\t]/gu, ""));
  let header;
  try {
    header = headerSchema.parse(parse(settings) ?? {});
  } catch {
    return undefined;
  }
  const idea = text.trim();
  if (!idea) return undefined;
  const title = cleanTitle(header.title ?? "");
  const projects = [...new Set(header.projects.map((name) => name.trim()).filter(Boolean))].slice(0, mostProjects);
  const { status: _status, title: _title, projects: _projects, runs: _runs, ...more } = header;
  const runs = header.status === "started" ? Object.fromEntries(Object.entries(header.runs ?? {}).filter(([name]) => projects.includes(name))) : undefined;
  return { id, idea, projects, ...(title && { title }), ...(runs && { runs }), ...(Object.keys(more).length > 0 && { more }) };
}

/** What a run is told about the idea that it is a part of. */
export const acrossOf = (root: string, { id, projects }: AcrossIdea, path: string): Across => ({ idea: id, part: projectName(root, path), projects });

/** A name for the file: a few words of the idea, and something to tell two of them apart. */
const idOf = (idea: string) => [...(idea.toLowerCase().match(/[a-z0-9]+/g) ?? []).slice(0, 4).map((word) => word.slice(0, 20)), randomBytes(2).toString("hex")].join("-");

/** The ideas of a root. */
export class RootBacklog {
  constructor(readonly root: string) {}

  private file = (id: string) => join(acrossFolder(this.root), `${id}.md`);

  /** The ideas, oldest first. */
  async list(): Promise<AcrossIdea[]> {
    const names = (await readdir(acrossFolder(this.root)).catch(() => [] as string[])).filter((name) => fileName.test(name)).sort().slice(0, mostFiles);
    const ideas = await Promise.all(names.map(async (name) => readIdea(name.slice(0, -".md".length), await readFile(join(acrossFolder(this.root), name), "utf8").catch(() => ""))));
    return ideas.filter((idea) => idea !== undefined);
  }

  /** Keeps an idea for later. Returns it. */
  async add(idea: string, projects: string[], title?: string): Promise<AcrossIdea> {
    const names = [...new Set(projects)];
    if (names.length < 2) throw new UserError("An idea across projects needs at least two projects. For one, use that project's own backlog.");
    if (names.length > mostProjects) throw new UserError(`An idea can affect at most ${mostProjects} projects.`);
    const cleaned = title && cleanTitle(title);
    const one: AcrossIdea = { id: idOf(idea), idea: idea.trim(), projects: names, ...(cleaned && { title: cleaned }) };
    await this.save(one);
    return one;
  }

  /** Remembers the runs that were started for an idea. */
  async started(id: string, runs: Record<string, string>): Promise<void> {
    const one = (await this.list()).find((other) => other.id === id);
    if (!one) throw new UserError("This idea is not in the backlog of the root any more.");
    await this.save({ ...one, runs });
  }

  async remove(id: string): Promise<void> {
    await rm(this.file(id), { force: true });
  }

  private async save(one: AcrossIdea): Promise<void> {
    await mkdir(acrossFolder(this.root), { recursive: true });
    // Write then rename, so a crash never leaves half a file.
    const draft = `${this.file(one.id)}.${process.pid}.tmp`;
    await writeFile(draft, textOf(one));
    await rename(draft, this.file(one.id));
  }
}

/** Tells an agent what its part of a change across projects is. It builds only that part, and says what the others need from it. */
export function acrossText({ part, projects }: Across): string {
  const others = projects.filter((name) => name !== part);
  return `This idea affects ${projects.length} projects: ${projects.join(", ")}. Each of them has its own run, and you are in ${part}. The runs are not made by you, and you cannot see the other repositories.
Plan only what ${part} needs to change, and leave out the work of ${others.join(", ")}. Where the parts have to fit together, such as a name, a route, a message format, or a version, put exactly what the others can rely on in the summary of the plan and in the acceptance criteria, and where you had to choose, in the assumptions.`;
}
