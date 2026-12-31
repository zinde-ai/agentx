import type { Run } from "./types.js";

/** Where runs are kept until their plan says what they are about. */
export const unsorted = "unsorted";

/** Makes texts comparable: without capitals and accents, so that "Ödeme" is found by "odeme". */
export const fold = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replaceAll("ı", "i").normalize("NFC");

/** Turns words in any language into a name for a file or folder. */
export function slug(text: string, limit = 60): string {
  let name = "";
  for (const word of fold(text).match(/[\p{L}\p{N}]+/gu) ?? []) {
    const longer = name ? `${name}-${word}` : word.slice(0, limit);
    if (longer.length > limit) break;
    name = longer;
  }
  return name;
}

export const categoryOf = ({ spec }: Pick<Run, "spec">): string => slug(spec?.category ?? "", 30) || unsorted;

/** The categories of some runs, the most used ones first. */
export function categoriesOf(runs: Pick<Run, "spec">[]): string[] {
  const counts = new Map<string, number>();
  for (const category of runs.map(categoryOf)) {
    if (category !== unsorted) counts.set(category, (counts.get(category) ?? 0) + 1);
  }
  return [...counts].sort((a, b) => b[1] - a[1]).map(([name]) => name);
}
