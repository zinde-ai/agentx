/** Part of a text, from one position up to another. */
export type Range = [from: number, to: number];

const most = 200;
/** Longer lines are not written by people. */
const longest = 2000;

/** Finds the words that differ between two versions of a line. Nothing if the lines have too little in common. */
export function changedWords(before: string, after: string): { before: Range[]; after: Range[] } | undefined {
  if (before.length > longest || after.length > longest) return undefined;
  const a = split(before);
  const b = split(after);
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let end = 0;
  while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
  const [isKeptA, isKeptB] = common(a.slice(start, a.length - end), b.slice(start, b.length - end));
  const kept = (words: string[], isKept: boolean[]) => words.map((_, at) => at < start || at >= words.length - end || isKept[at - start]!);
  const [keptA, keptB] = [kept(a, isKeptA), kept(b, isKeptB)];
  const same = a.reduce((sum, word, at) => sum + (keptA[at] ? word.trim().length : 0), 0);
  const size = Math.max(before.replace(/\s/g, "").length, after.replace(/\s/g, "").length);
  if (same * 2 < size) return undefined;
  return { before: ranges(a, keptA), after: ranges(b, keptB) };
}

const split = (text: string) => text.match(/[\p{L}\p{N}_]+|\s+|[^\p{L}\p{N}_\s]/gu) ?? [];

/** Marks the words of the longest sequence that both have. */
function common(a: string[], b: string[]): [boolean[], boolean[]] {
  const inA = a.map(() => false);
  const inB = b.map(() => false);
  // The work grows with both lengths, so a long middle counts as changed as a whole.
  if (a.length > most || b.length > most) return [inA, inB];
  const columns = b.length + 1;
  const best = new Uint16Array((a.length + 1) * columns);
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      const at = i * columns + j;
      best[at] = a[i] === b[j] ? best[at + columns + 1]! + 1 : Math.max(best[at + columns]!, best[at + 1]!);
    }
  }
  for (let i = 0, j = 0; i < a.length && j < b.length; ) {
    const at = i * columns + j;
    if (a[i] === b[j]) inA[i++] = inB[j++] = true;
    else if (best[at + columns]! >= best[at + 1]!) i++;
    else j++;
  }
  return [inA, inB];
}

function ranges(words: string[], isKept: boolean[]): Range[] {
  const found: Range[] = [];
  let at = 0;
  words.forEach((word, index) => {
    const last = found.at(-1);
    // A space between two changed words belongs to them, or the mark would have holes.
    const bridges = isKept[index] && !word.trim() && isKept[index - 1] === false && isKept[index + 1] === false;
    if (!isKept[index] || bridges) {
      if (last?.[1] === at) last[1] = at + word.length;
      else found.push([at, at + word.length]);
    }
    at += word.length;
  });
  return found;
}
