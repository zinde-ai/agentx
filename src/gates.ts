import { parse } from "smol-toml";

/** Reads the number of passed tests from the output of common test runners. */
export function countPassedTests(output: string): number | undefined {
  const text = output.replace(/\u001b\[[0-9;]*m/g, "");
  const sum = (pattern: RegExp) => {
    const counts = [...text.matchAll(pattern)].map((match) => Number(match[1]));
    return counts.length > 0 ? counts.reduce((a, b) => a + b, 0) : undefined;
  };
  return (
    sum(/^\s*Tests:?\s.*?(\d+) passed/gm) ?? // Vitest, Jest
    sum(/^(?:#|ℹ) pass (\d+)/gm) ?? // node --test
    sum(/^test result: .*?(\d+) passed/gm) ?? // Cargo
    sum(/^=+ .*?(\d+) passed.* =+$/gm) ?? // pytest
    sum(/^(\d+) passed.* in [\d.]+/gm) ?? // pytest -q
    sum(/^\s*(\d+) passing/gm) ?? // Mocha
    sum(/^Ran (\d+) tests? in /gm) ?? // unittest
    (/^\s*--- PASS/m.test(text) ? [...text.matchAll(/^\s*--- PASS/gm)].length : undefined) // go test -v
  );
}

export function testEvidence(command: string, exitCode: number, output: string): { passed: boolean; evidence: string } {
  if (exitCode !== 0) return { passed: false, evidence: `"${command}" did not pass` };
  const count = countPassedTests(output);
  if (count === 0) return { passed: false, evidence: `"${command}" ran no tests` };
  if (count === undefined) return { passed: true, evidence: `"${command}" passed` };
  return { passed: true, evidence: `${count} ${count === 1 ? "test" : "tests"} passed` };
}

/** Signs that a command failed because of the machine or the sandbox, where a change to the code rarely helps. */
const outsideSigns =
  /command not found|unable to make temporary file|No space left on device|Operation not permitted|Read-only file system|blocked by network allowlist|Could not resolve host|\b(ENOTFOUND|EAI_AGAIN|EPERM|EROFS|ENOSPC)\b/i;

/** Whether the cause of a failed command could lie outside the project. A shell ends with 126 or 127 when it cannot start a program. */
export const looksOutside = (exitCode: number, output: string) => exitCode === 126 || exitCode === 127 || outsideSigns.test(output);

/** The end of a long output, where test runners put what went wrong. */
export function tail(output: string, limit = 6000): string {
  const text = output.trim();
  return text.length <= limit ? text : `...\n${text.slice(-limit)}`;
}

const testFolder = /(^|\/)(tests?|specs?|__tests__|e2e|testdata|fixtures)\//i;
const testFile = /(^|\/)(test_[^/]*|conftest\.py|[^/]*([._-](test|spec)s?|Tests?|Spec)\.[^/]+)$/;

/** Whether the tester may change this file. */
export const isTestFile = (path: string) => testFolder.test(path) || testFile.test(path);

const documentFile = /\.(md|mdx|rst|adoc|asciidoc)$/i;
/** Instructions for agents, and folders such as .github, whose files do something. */
const notDocument = /(^|\/)(\.|(agents|claude|gemini)\.md$)/i;

/** Whether this file is documentation, which the docs writer may change. */
export const isDocument = (path: string) => documentFile.test(path) && !notDocument.test(path) && !isTestFile(path);

/** Such a name counts only with no extension or a text one: README.sh and LICENSE.js are code. */
const namedDocument = /(^|\/)(README|CHANGELOG|CONTRIBUTING|LICENSE|NOTICE|AUTHORS)(\.(txt|md|markdown|rst|adoc|asciidoc))?$/i;
const imageFile = /\.(png|jpe?g|gif|webp)$/i;

/** Whether a change to this file can only be a change to documentation: a document, a picture for one, or a file such as README. */
const isDocumentation = (path: string) => (isDocument(path) && !/\.mdx$/i.test(path)) || ((namedDocument.test(path) || imageFile.test(path)) && !notDocument.test(path));

/**
 * Whether a line, without its + or -, is blank or a comment. It has to be clear: a line of code that looks like a comment would
 * skip the tests. Text inside a block comment looks like code, so a change in the middle of a long comment does not count.
 */
function isComment(text: string): boolean {
  const line = text.trim();
  if (line === "" || /^(\/\/|#(\s|#|$)|--\s|<!--|-->)/.test(line)) return true;
  if (line.startsWith("/*")) return !line.includes("*/") || line.slice(line.indexOf("*/") + 2).trim() === "";
  if (line.startsWith("*/")) return line.slice(2).trim() === "";
  // The inside of a doc comment. A line of a long sum can start like this too, but it does not end like a sentence.
  return /^\*(\s|$)/.test(line) && !/[;{}]$/.test(line);
}

/**
 * Whether a diff only changes documentation and comments, so that nothing in it can change what the project does.
 * What is not clearly one of them counts as code.
 * @param isSkipped Files that agentx keeps for itself, which do not count.
 */
export function onlyDocsChanged(diff: string, isSkipped: (path: string) => boolean = () => false): boolean {
  let skipped = false;
  let isDocs = true;
  let isInHunk = false;
  for (const line of diff.split("\n")) {
    if (line.startsWith("diff --git ")) {
      const [, from, to] = /^diff --git a\/(.*) b\/(.*)$/.exec(line) ?? [];
      // Cannot tell which files these are.
      if (from === undefined || to === undefined) return false;
      skipped = isSkipped(to) && isSkipped(from);
      isDocs = isDocumentation(to) && isDocumentation(from);
      isInHunk = false;
    } else if (skipped) continue;
    // A link, or a file that can be run, is more than text.
    else if (!isInHunk && /^(new file mode|new mode) (?!100644)/.test(line)) return false;
    else if (line.startsWith("@@")) isInHunk = true;
    else if (isInHunk) {
      if (isDocs || !/^[+-]/.test(line)) continue;
      if (!isComment(line.slice(1))) return false;
    } else if (!isDocs && /^(new file|deleted file|old mode|new mode|rename |copy |similarity|Binary files|GIT binary patch)/.test(line)) return false;
  }
  return true;
}

const lockFile =
  /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|deno\.lock|Cargo\.lock|poetry\.lock|uv\.lock|pdm\.lock|Pipfile\.lock|Gemfile\.lock|composer\.lock|go\.sum|gradle\.lockfile|packages\.lock\.json|Podfile\.lock|Package\.resolved|pubspec\.lock|mix\.lock|flake\.lock)$/;
/** Whether this file says exactly which packages are installed. */
export const isLockFile = (path: string) => lockFile.test(path);

const generatedFile = /\.min\.(js|css)$|\.(js|css)\.map$/;

/** Whether a tool writes this file. Agents only hear that it changed, because reading it costs a lot and says little. */
export const isGenerated = (path: string) => isLockFile(path) || generatedFile.test(path);

const manifests =
  /(^|\/)(package\.json|requirements[^/]*\.txt|pyproject\.toml|Pipfile|go\.mod|Cargo\.toml|Gemfile|composer\.json|pom\.xml|build\.gradle(\.kts)?|[^/]+\.csproj)$/;

export const isManifest = (path: string) => manifests.test(path);

/**
 * Names what a manifest lists now and did not before. For package.json and Cargo.toml that is the exact packages.
 * For the others it is the added lines, which is enough for the user to judge.
 */
export function addedDependencies(path: string, before: string, after: string): string[] {
  if (path.endsWith("package.json")) {
    const old = packageNames(before);
    return [...packageNames(after)].filter((name) => !old.has(name));
  }
  const crates = isCargo(path) && cratesIn(before, after);
  if (crates) {
    const known = new Set(crates.before.map(({ label }) => label));
    return [...new Set(crates.after.map(({ label }) => label))].filter((label) => !known.has(label));
  }
  const old = new Set(before.split("\n").map((line) => line.trim()));
  return after
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line && !old.has(line) && !/^(#|\/\/|<!--|\[|version\b)/.test(line));
}

/** Names every package that a manifest lists in another way than before: added, removed, or with another version. */
export function changedDependencies(path: string, before: string, after: string): string[] {
  const crates = isCargo(path) && cratesIn(before, after);
  if (crates) {
    const settings = (all: Crate[]) => new Set(all.map(({ label, settings }) => `${label}\n${settings}`));
    const [old, now] = [settings(crates.before), settings(crates.after)];
    const changed = [...[...old].filter((one) => !now.has(one)), ...[...now].filter((one) => !old.has(one))];
    return [...new Set(changed.map((one) => one.split("\n")[0]!))];
  }
  if (!path.endsWith("package.json")) return [...new Set([...addedDependencies(path, before, after), ...addedDependencies(path, after, before)])];
  const versions = (text: string) => {
    const value = JSON.parse(text || "{}") as Record<string, object | undefined>;
    // Overrides change packages too, and only some package managers know them by these names.
    const groups = ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies", "overrides", "resolutions", "pnpm"];
    return new Map(groups.flatMap((group) => Object.entries(value[group] ?? {}).map(([name, version]) => [`${group} ${name}`, JSON.stringify(version)])));
  };
  try {
    const [old, now] = [versions(before), versions(after)];
    const changed = [...new Set([...old.keys(), ...now.keys()])].filter((key) => old.get(key) !== now.get(key));
    return [...new Set(changed.map((key) => key.slice(key.indexOf(" ") + 1)))];
  } catch {
    return [path];
  }
}

interface Crate {
  /** Its name, and where it comes from when that is not the usual registry. */
  label: string;
  /** How the manifest lists it. */
  settings: string;
}

const isCargo = (path: string) => /(^|\/)Cargo\.toml$/.test(path);

/** The crates from outside that two versions of a Cargo.toml list. Nothing when one of them cannot be read. */
function cratesIn(before: string, after: string): { before: Crate[]; after: Crate[] } | undefined {
  try {
    return { before: cratesOf(before), after: cratesOf(after) };
  } catch {
    return undefined;
  }
}

function cratesOf(text: string): Crate[] {
  const isTable = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
  const tables = (value: unknown) => (isTable(value) ? Object.values(value).filter(isTable) : []);
  const manifest = parse(text) as Record<string, unknown>;
  const places = [manifest, ...(isTable(manifest.workspace) ? [manifest.workspace] : []), ...tables(manifest.target)];
  const groups = places.flatMap((place) => ["dependencies", "dev-dependencies", "dev_dependencies", "build-dependencies", "build_dependencies"].map((group) => place[group]));
  // These two put another crate in the place of one.
  return [...groups, ...tables(manifest.patch), manifest.replace].filter(isTable).flatMap((group) =>
    Object.entries(group).flatMap(([key, value]) => {
      const { path, workspace, package: name = key, git, registry, "registry-index": index } = isTable(value) ? value : {};
      // Code of the project itself, or a crate that the manifest of the workspace lists.
      if (path !== undefined || workspace === true) return [];
      const source = git ?? registry ?? index;
      return [{ label: `${name}${source === undefined ? "" : ` from ${source}`}`, settings: JSON.stringify(value) }];
    }),
  );
}

function packageNames(text: string): Set<string> {
  try {
    const value = JSON.parse(text) as Record<string, Record<string, string> | undefined>;
    const groups = ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"];
    return new Set(groups.flatMap((group) => Object.keys(value[group] ?? {})));
  } catch {
    return new Set();
  }
}
