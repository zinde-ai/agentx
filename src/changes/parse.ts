export interface FileChange {
  path: string;
  kind: "new" | "deleted" | "changed";
  /** The earlier name of a file that was renamed. */
  from?: string;
  lines: ChangedLine[];
}
export interface ChangedLine {
  /** "skipped" stands for unchanged lines that were left out. */
  kind: "added" | "removed" | "same" | "skipped";
  /** Git often says in which function it goes on after skipped lines. That is their text. */
  text: string;
  /** In the new file, or in the old one for a removed line. */
  number?: number;
  /** How many lines were skipped. */
  count?: number;
}

/** Reads what `git diff` prints. */
export function parseDiff(diff: string): FileChange[] {
  const files: FileChange[] = [];
  let old = { number: 0, left: 0 };
  let now = { number: 1, left: 0 };
  for (const line of diff.split("\n")) {
    const file = files.at(-1);
    // The counts say where a part ends, because a removed line can look like a header.
    if (file && (old.left > 0 || now.left > 0) && !line.startsWith("\\")) {
      const kind = line.startsWith("+") ? "added" : line.startsWith("-") ? "removed" : "same";
      file.lines.push({ kind, text: line.slice(1), number: kind === "removed" ? old.number : now.number });
      if (kind !== "added") old = { number: old.number + 1, left: old.left - 1 };
      if (kind !== "removed") now = { number: now.number + 1, left: now.left - 1 };
      continue;
    }
    const start = /^diff --git (.*)$/.exec(line);
    if (start) {
      // Both names are the same here, except for a renamed file, which gets its name below.
      const names = start[1]!;
      files.push({ path: nameOf(names.slice(Math.ceil(names.length / 2))), kind: "changed", lines: [] });
      now = { number: 1, left: 0 };
      continue;
    }
    if (!file) continue;
    const part = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@ ?(.*)$/.exec(line);
    if (part) {
      old = { number: Number(part[1]), left: Number(part[2] ?? 1) };
      const left = Number(part[4] ?? 1);
      // Where a part has no lines, git names the line before it.
      const number = Number(part[3]) + (left === 0 ? 1 : 0);
      if (number > now.number) file.lines.push({ kind: "skipped", text: part[5]!, count: number - now.number });
      now = { number, left };
    } else if (line.startsWith("new file")) file.kind = "new";
    else if (line.startsWith("deleted file")) file.kind = "deleted";
    else if (line.startsWith("rename from ")) file.from = nameOf(line.slice("rename from ".length), "");
    else if (line.startsWith("rename to ")) file.path = nameOf(line.slice("rename to ".length), "");
  }
  return files;
}

/** Git puts names with unusual letters in quotes, with those letters as octal bytes. */
function nameOf(name: string, prefix = "b/"): string {
  const quoted = /^"(.*)"$/.exec(name.trim());
  const plain = quoted
    ? Buffer.from(
        quoted[1]!.replace(/\\(?:([0-7]{3})|(.))/g, (_, octal?: string, letter?: string) =>
          octal ? String.fromCharCode(parseInt(octal, 8)) : ({ t: "\t", n: "\n" }[letter!] ?? letter!),
        ),
        "latin1",
      ).toString()
    : name.trim();
  return plain.startsWith(prefix) ? plain.slice(prefix.length) : plain;
}
