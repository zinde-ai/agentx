import { readFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { isDocument, isTestFile } from "./gates.js";
import { filesMatching, projectFiles } from "./git.js";
import { UserError } from "./types.js";

// Looks at a project with code only, so that it costs no tokens and takes no time.

export interface FoundCommand {
  name: string;
  command: string;
}

/** Files whose changes a person should probably see. */
export interface FoundArea {
  /** As the safeguards write it, such as src/login/**. */
  pattern: string;
  /** What it seems to be about, in a word or two. */
  about: string;
  files: number;
}

export interface Survey {
  /** The number of files that are not documents. */
  code: number;
  /** The command that seems to run all tests. */
  tests?: string;
  /** Other commands that a change should pass, such as a linter. */
  checks: FoundCommand[];
  areas: FoundArea[];
}

export async function surveyProject(repoRoot: string): Promise<Survey> {
  const files = await projectFiles(repoRoot);
  const known = new Set(files);
  const read = async (name: string) => (known.has(name) ? readFile(join(repoRoot, name), "utf8").catch(() => "") : "");
  const [manifest, pyproject, requirements, makefile] = await Promise.all(["package.json", "pyproject.toml", "requirements.txt", "Makefile"].map(read));
  const node = nodeCommands(manifest!, known);
  const other = otherCommands(files, known, { python: `${pyproject}\n${requirements}`, makefile: makefile! });
  return {
    code: files.filter((file) => !isDocument(file)).length,
    tests: node.tests ?? other.tests,
    checks: [...node.checks, ...other.checks],
    areas: areasIn(files),
  };
}

const packageManagers = [
  ["pnpm-lock.yaml", "pnpm"],
  ["yarn.lock", "yarn"],
  ["bun.lock", "bun"],
  ["bun.lockb", "bun"],
] as const;

const checkScripts: [string, RegExp][] = [
  ["Lint", /^(lint|eslint|lint:(check|all))$/],
  ["Types", /^(typecheck|type-check|types?:check|check[:-]types|tsc)$/],
  ["Format", /^(format[:-]check|check[:-]format|prettier[:-]check)$/],
];

function nodeCommands(manifest: string, files: Set<string>): Pick<Survey, "tests" | "checks"> {
  let scripts: Record<string, unknown> = {};
  try {
    scripts = (JSON.parse(manifest || "{}") as { scripts?: Record<string, unknown> }).scripts ?? {};
  } catch {
    // Not for agentx to complain about.
  }
  const manager = packageManagers.find(([file]) => files.has(file))?.[1] ?? "npm";
  // A command that watches files never ends, and npm writes a test script that only prints an error.
  const works = (name: string) => typeof scripts[name] === "string" && !/--watch(?!=false|All=false)|\bnodemon\b|no test specified/.test(scripts[name] as string);
  return {
    tests: works("test") ? (manager === "bun" ? "bun run test" : `${manager} test`) : undefined,
    checks: checkScripts.flatMap(([name, pattern]) => {
      const script = Object.keys(scripts).find((script) => pattern.test(script) && works(script));
      return script ? [{ name, command: `${manager} run ${script}` }] : [];
    }),
  };
}

function otherCommands(files: string[], known: Set<string>, { python, makefile }: { python: string; makefile: string }): Pick<Survey, "tests" | "checks"> {
  const has = (pattern: RegExp) => files.some((file) => pattern.test(file));
  const isTarget = (name: string) => new RegExp(`^${name}\\s*:(?!=)`, "m").test(makefile);
  const inPython = known.has("uv.lock") ? "uv run " : known.has("poetry.lock") ? "poetry run " : "";
  const usesRuff = /\[tool\.ruff/.test(python) || known.has("ruff.toml") || known.has(".ruff.toml");
  const usesMypy = /\[tool\.mypy/.test(python) || known.has("mypy.ini");
  const tests: [boolean, string][] = [
    [isTarget("test"), "make test"],
    [known.has("go.mod") && has(/_test\.go$/), "go test ./..."],
    [known.has("Cargo.toml"), "cargo test"],
    [has(/(^|\/)(test_[^/]*|[^/]*_test)\.py$/), /pytest/.test(python) || known.has("pytest.ini") || has(/(^|\/)conftest\.py$/) ? `${inPython}pytest` : `${inPython}python3 -m unittest`],
    [known.has("Gemfile") && has(/_spec\.rb$/), "bundle exec rspec"],
    [known.has("gradlew"), "./gradlew test"],
    [known.has("pom.xml"), known.has("mvnw") ? "./mvnw test" : "mvn test"],
  ];
  const checks: [boolean, string, string][] = [
    [isTarget("lint"), "Lint", "make lint"],
    [known.has("go.mod"), "Vet", "go vet ./..."],
    [usesRuff, "Lint", `${inPython}ruff check .`],
    [usesMypy, "Types", `${inPython}mypy .`],
    [known.has(".rubocop.yml"), "Lint", "bundle exec rubocop"],
  ];
  const found = checks.flatMap(([fits, name, command]) => (fits ? [{ name, command }] : []));
  return {
    tests: tests.find(([fits]) => fits)?.[1],
    checks: found.filter(({ name }, index) => found.findIndex((other) => other.name === name) === index),
  };
}

/** Words in the name of a folder or a file, the most delicate things first. */
const areas: [string, Set<string>][] = [
  ["payments", new Set(["payment", "payments", "billing", "checkout", "invoice", "invoices", "stripe", "refund", "refunds"])],
  ["logins", new Set(["auth", "authentication", "login", "logins", "signin", "signup", "oauth", "password", "passwords", "session", "sessions", "credentials", "secrets"])],
  ["permissions", new Set(["permission", "permissions", "authorization", "acl"])],
  ["database changes", new Set(["migration", "migrations"])],
  ["deployment", new Set(["workflows", "deploy", "deployment", "terraform", "infra", "infrastructure", "k8s", "helm"])],
];
const mostAreas = 8;

/** A folder such as [id] is a name here, and not a pattern. */
const exactly = (path: string) => path.replace(/[\\*?[\]]/g, "\\$&");

/** Turns what the user typed into an area: a folder, a file, or a pattern of their own. It may be there only later. */
export async function areaFor(repoRoot: string, typed: string): Promise<Omit<FoundArea, "about">> {
  const text = typed.trim();
  const inside = text.startsWith(`${repoRoot}/`) ? text.slice(repoRoot.length + 1) : text.replace(/^\.\//, "");
  const path = inside.replace(/\/(\*\*)?$/, "");
  if (!path || /^[/~:]/.test(path) || path.split("/").includes("..")) throw new UserError("Name a folder or a file inside the project, such as src/payments.");
  const files = await projectFiles(repoRoot);
  const pattern = files.includes(path) ? exactly(path) : files.some((file) => file.startsWith(`${path}/`)) ? `${exactly(path)}/**` : path === inside ? path : `${path}/**`;
  return { pattern, files: (await filesMatching(repoRoot, pattern)).length };
}

export const filesText = (files: number) => (files === 0 ? "no files yet" : files === 1 ? "1 file" : `${files} files`);

/** The folders and files that sound delicate. Only the topmost of folders that are inside each other. */
function areasIn(files: string[]): FoundArea[] {
  const found = new Map<string, FoundArea & { rank: number }>();
  for (const file of files.filter((file) => !isTestFile(file) && !isDocument(file))) {
    const folders = dirname(file).split("/");
    const at = folders.findIndex((folder) => rankOf(folder) !== -1);
    const rank = at === -1 ? rankOf(basename(file).replace(/\.[^.]+$/, "")) : rankOf(folders[at]!);
    if (rank === -1) continue;
    const pattern = at === -1 ? exactly(file) : `${exactly(folders.slice(0, at + 1).join("/"))}/**`;
    const known = found.get(pattern) ?? { pattern, about: areas[rank]![0], files: 0, rank };
    found.set(pattern, { ...known, files: known.files + 1 });
  }
  return [...found.values()]
    .sort((a, b) => a.rank - b.rank || b.files - a.files || a.pattern.localeCompare(b.pattern))
    .slice(0, mostAreas)
    .map(({ rank: _, ...area }) => area);
}

/** Its place in the list above, or -1. Goes by whole words, so that "author" is not taken for "auth". */
function rankOf(name: string): number {
  const words = name.replace(/([a-z\d])([A-Z])/g, "$1 $2").toLowerCase().split(/[^a-z\d]+/);
  // Written with a space or a dash between them, some of these are two words.
  const whole = words.join("");
  return areas.findIndex(([, known]) => known.has(whole) || words.some((word) => known.has(word)));
}
