import { randomBytes } from "node:crypto";
import type { Group, Run } from "./types.js";

// A big intent is split into ideas for the backlog. Each is a change of its own, and together they are a group.

/** The most ideas that one intent is split into. More are too much to read before agreeing to them. */
export const mostParts = 8;

/** The most ideas that a list from the user is kept as. The user wrote them and chose them, so there is no need to read them all before agreeing. */
export const mostListed = 20;

/** One idea of a split intent, as it is proposed. */
export interface Part {
  title: string;
  idea: string;
  /** The places in the list of the parts that have to be merged first. Always before this one. */
  after: number[];
}

/** Readable in a file name and in a branch, such as gift-cards-3f9a. */
export function newGroupId(title: string): string {
  const words = title.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  return [...words.slice(0, 3).map((word) => word.slice(0, 20)), randomBytes(2).toString("hex")].join("-");
}

/** What an id of a group may look like when it comes from the repository. Others write there too. */
export const groupIdPattern = /^(?=.{1,80}$)[\p{L}\p{N}]+([-_][\p{L}\p{N}]+)*$/u;

/** The ideas that this one still waits for: the ones of its group that are not merged. An idea that is not known any more is merged or deleted. */
export function waitsOn({ id, group }: Pick<Run, "id" | "group">, known: Pick<Run, "id" | "stage" | "idea" | "title" | "spec">[]): typeof known {
  return (group?.after ?? []).flatMap((other) => {
    const run = other === id ? undefined : known.find((one) => one.id === other);
    return run && run.stage !== "merged" ? [run] : [];
  });
}

/** Whether an idea has to wait until other ideas of its group are merged. Nothing starts it by itself before that. */
export const isBlocked = (run: Pick<Run, "id" | "group">, known: Pick<Run, "id" | "stage" | "idea" | "title" | "spec">[]) => waitsOn(run, known).length > 0;

/** Gives each of the parts the group that they belong to, with the ids of the runs that they become. */
export function groupOf(title: string, parts: Pick<Part, "after">[], ids: string[], id = newGroupId(title)): Group[] {
  return parts.map(({ after }) => ({ id, title, after: [...new Set(after)].flatMap((at) => (ids[at] ? [ids[at]!] : [])) }));
}
