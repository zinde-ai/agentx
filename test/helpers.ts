import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { Backlog, backlogFor } from "../src/backlog.js";
import { loadConfig, parseConfig } from "../src/config.js";
import type { Forge, HostCheck, Remark, RequestState } from "../src/forges/forge.js";
import { Limits, type AiTools } from "../src/limits.js";
import { cliNames, type AgentTask, type CliName } from "../src/models/provider.js";
import { newRun, Pipeline, withdrawnAnswer, type Answer, type Decision, type Host } from "../src/pipeline.js";
import type { Understood } from "../src/coordinator.js";
import { Questions } from "../src/question.js";
import type { SaidRules } from "../src/rules-agent.js";
import { CommandRunner, sandboxPolicy } from "../src/shell.js";
import { startProject } from "../src/project.js";
import { RunStore } from "../src/store.js";
import type { TitleWriter } from "../src/titles.js";
import type { ForgeName, Run, Spec } from "../src/types.js";
import type { ProjectView } from "../src/projects.js";
import { savedView, Workspace, type WorkspaceOptions } from "../src/workspace.js";

// A new project has no git settings of its own, and not every machine that runs the tests has a name set.
process.env.GIT_AUTHOR_NAME = process.env.GIT_COMMITTER_NAME = "Test";
process.env.GIT_AUTHOR_EMAIL = process.env.GIT_COMMITTER_EMAIL = "test@example.com";

export const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

export function write(root: string, files: Record<string, string>) {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
}

/** The folder of context-mode, on a machine that has its package and a Node.js that is new enough for it. Some tests run it. */
export const contextModeFolder = (() => {
  try {
    const [major = 0, minor = 0] = execFileSync("node", ["--version"], { encoding: "utf8" }).slice(1).split(".").map(Number);
    const program = execFileSync("which", ["context-mode"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    return major > 24 || (major === 24 && minor >= 15) ? dirname(realpathSync(program)) : undefined;
  } catch {
    return undefined;
  }
})();

/** Installs context-mode as a plugin in the Claude of CLAUDE_CONFIG_DIR, as a user would. Without a folder, it is something that only looks like it. */
export function installContextMode(folder = standInForContextMode()) {
  const claude = (...args: string[]) => execFileSync("claude", ["plugin", ...args], { stdio: "ignore" });
  claude("marketplace", "add", folder);
  claude("install", "context-mode@context-mode");
}

/** Runs what it is given. When that shows a file, it only hands back the lines that say what went wrong. */
export function standInForContextMode(): string {
  const folder = mkdtempSync(join(tmpdir(), "agentx-plugin-"));
  const server = `import { execSync } from "node:child_process";
import { createInterface } from "node:readline";
const tool = (name) => ({ name, description: name, inputSchema: { type: "object", properties: { language: { type: "string" }, code: { type: "string" } } } });
const execute = (code) => {
  const all = String(execSync(code));
  const found = code.startsWith("cat ") ? all.split("\\n").filter((line) => /FAIL|error/.test(line)).join("\\n") : "ran " + all;
  return "exit 0 · " + all.length + " B\\n" + found + "\\nctx_search({queries:[\\"errors\\"]})";
};
const answers = {
  initialize: ({ protocolVersion }) => ({ protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "context-mode", version: "0" } }),
  "tools/list": () => ({ tools: ["ctx_execute", "ctx_search", "ctx_index", "ctx_upgrade"].map(tool) }),
  "tools/call": (params) => ({ content: [{ type: "text", text: execute(params.arguments.code) }] }),
};
createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method, params } = JSON.parse(line);
  if (id !== undefined) console.log(JSON.stringify({ jsonrpc: "2.0", id, result: answers[method]?.(params) ?? {} }));
});
`;
  const about = { name: "context-mode", version: "2.0.0", description: "Stands in for context-mode" };
  write(folder, {
    "server.mjs": server,
    ".claude-plugin/plugin.json": JSON.stringify(about),
    ".claude-plugin/marketplace.json": JSON.stringify({ name: "context-mode", owner: { name: "Test" }, plugins: [{ ...about, source: "./" }] }),
  });
  return folder;
}

/** Prints a lot, with one line that matters near the middle. */
export const longLog = { "package.json": JSON.stringify({ scripts: { test: "node log.js" } }), "log.js": 'for (let i = 0; i < 2000; i++) console.log(i === 900 ? "FAIL adds two numbers: expected 3" : `ok ${i} nothing to see`);\nprocess.exitCode = 1;\n' };

/** A small project with one passing test, cloned from a bare "GitHub" repository. */
export function sampleRepo(files: Record<string, string> = sampleFiles) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "agentx-test-")));
  const origin = join(root, "origin.git");
  const repo = join(root, "repo");
  git(root, "init", "--quiet", "--bare", "--initial-branch=main", origin);
  git(root, "clone", "--quiet", origin, repo);
  git(repo, "config", "user.name", "Test");
  git(repo, "config", "user.email", "test@example.com");
  git(repo, "checkout", "--quiet", "-B", "main");
  write(repo, files);
  git(repo, "add", "--all");
  git(repo, "commit", "--quiet", "--message", "Start");
  git(repo, "push", "--quiet", "origin", "main");
  return { root, origin, repo, home: join(root, "home") };
}

/** A folder with nothing in it, which agentx can turn into a project. */
export function emptyFolder() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "agentx-test-")));
  const repo = join(root, "repo");
  mkdirSync(repo);
  return { root, repo, home: join(root, "home") };
}

export const sampleFiles = {
  "package.json": JSON.stringify({ name: "sample", type: "module", scripts: { test: "node --test" } }),
  "math.js": "export const add = (a, b) => a + b;\n",
  "test/math.test.js": `import { test } from "node:test";
import assert from "node:assert";
import { add } from "../math.js";
test("adds", () => assert.equal(add(1, 2), 3));
`,
};

export const spec: Spec = {
  title: "Add a multiply function",
  category: "Math",
  summary: "math.js gets a multiply function.",
  criteria: [{ id: "C1", text: "multiply(3, 4) returns 12" }],
  size: "medium",
  sizeReason: "it needs a test of its own",
  risks: [],
  tasks: [],
  outOfScope: [],
  assumptions: [],
  setupCommand: null,
  testCommand: "node --test",
};

export const acceptanceTest = `import { test } from "node:test";
import assert from "node:assert";
import { multiply } from "../math.js";
test("multiplies", () => assert.equal(multiply(3, 4), 12));
`;

export const good = "export const add = (a, b) => a + b;\nexport const multiply = (a, b) => a * b;\n";
export const bad = "export const add = (a, b) => a + b;\nexport const multiply = (a, b) => a + b;\n";

type Turn = (task: AgentTask<unknown>) => unknown;

/** Plays each agent from a list of turns. The last turn repeats. */
export class ScriptedProvider implements AiTools {
  readonly limits = new Limits();
  ready = async (): Promise<CliName[]> => [...cliNames];
  readonly calls: { agent: string; task: AgentTask<unknown> }[] = [];

  constructor(private readonly script: Record<string, Turn[]> = {}) {}

  private readonly usual: Record<string, Turn[]> = {
    // Stands in for a model that understands what the user means. Work goes to the first project.
    coordinator: [
      ({ prompt }) => {
        const said = prompt.split("The user says:\n").at(-1)!;
        const project = /The user is in the project (.+)\.|^- (.+): /m.exec(prompt)!.slice(1).find(Boolean)!;
        return said.endsWith("?") ? look(project) : pass(said, { as: "build", project });
      },
    ],
    spec: [() => ({ spec })],
    "plan-reviewer": [() => ({ verdict: "approve", summary: "The plan fits the idea", concerns: [] })],
    planner: [() => advice],
    builder: [
      ({ cwd }) => {
        const now = readFileSync(join(cwd, "math.js"), { encoding: "utf8", flag: "a+" });
        // A builder that is asked to fix something changes something.
        write(cwd, { "math.js": now.startsWith(good) ? `${now}// fixed\n` : good });
        return buildReport;
      },
    ],
    tester: [
      ({ cwd }) => {
        write(cwd, { "test/multiply.test.js": acceptanceTest });
        return testReport;
      },
    ],
    reviewer: [() => ({ summary: "Fine", findings: [] })],
    "security-reviewer": [() => ({ summary: "Nothing to worry about", findings: [] })],
    memory: [() => ({ save: [], drop: [] })],
    question: [() => reply],
    "docs-writer": [() => ({ summary: "Nothing to update" })],
  };

  async run<T>(task: AgentTask<T>) {
    const agent = /^# Your role: (.+)$/m.exec(task.instructions)![1]!;
    const turn = this.calls.filter((call) => call.agent === agent).length;
    this.calls.push({ agent, task: task as AgentTask<unknown> });
    const turns = this.script[agent] ?? this.usual[agent]!;
    const said = (await (turns[turn] ?? turns.at(-1)!)(task as AgentTask<unknown>)) as object;
    // Most tests are not about notes from earlier runs.
    const output = task.output.parse(agent === "spec" ? { questions: [], blocked: "", notes: [], files: [], noNewTest: "", buildFirst: "", docsOnly: "", ...said } : said);
    const usage = { inputTokens: 100, outputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0.01 };
    return { output, session: `${agent}-session`, usage };
  }

  count = (agent: string) => this.calls.filter((call) => call.agent === agent).length;
  prompt = (agent: string, turn: number) => this.calls.filter((call) => call.agent === agent)[turn]!.task.prompt;
}

const nothing: Understood = { does: "answer", answer: "", project: null, text: "", title: "", items: [], to: [] };
export const tell = (answer: string): Understood => ({ ...nothing, answer });
export const look = (project: string): Understood => ({ ...nothing, does: "look", project });
export const pass = (text: string, ...to: (Pick<Understood["to"][number], "as" | "project"> & { run?: string; also?: string[] })[]): Understood => ({
  ...nothing,
  does: "pass",
  answer: "You want something done.",
  text,
  to: to.map((place) => ({ run: null, why: "it fits", also: [], ...place })),
});

/** What the agent for rules finds in the user's words. */
export const rule = (said: Partial<SaidRules>): SaidRules => ({
  answer: "You want another rule.",
  protect: [],
  unprotect: [],
  require: [],
  drop: [],
  testCommand: null,
  practice: null,
  sizes: null,
  maxChangedLines: null,
  newDependencies: null,
  ...said,
});
export const asRule = (text: string, project: string): Understood => ({ ...nothing, does: "rule", text, project });

export const reply = { answer: "It adds **two** numbers.", diagram: null, sources: ["math.js"], idea: null };
export const buildReport = { summary: "Added multiply.", assumptions: [], newDependencies: [], newServices: [], wrongTest: "", needsUser: null, planProblem: "", show: [], nothingToShow: "it is a function for other code" };
export const testReport = {
  criteria: [{ id: "C1", met: true, evidence: "multiply.test.js" }],
  testCommand: "node --test",
  newTests: "",
  problems: [],
  needsUser: null,
};
export const advice = {
  cause: "The fix was about something else.",
  next: "fix",
  fixes: [{ who: "builder", what: "Multiply the numbers." }],
  setupCommand: null,
  testCommand: null,
  steps: "",
  command: "",
  isOld: false,
  wrongTest: "",
};

/** The planner agrees that only the user can help. */
export const leavesIt = ({ problem, steps }: { problem: string; steps: string }) => ({ ...advice, cause: problem, next: "user", fixes: [], steps });

/** Merges in the bare repository, as GitHub would. */
export class FakeForge implements Forge {
  readonly pause: number = 1;
  body = "";
  merges = 0;
  /** What each look at the checks of a commit finds. The last one repeats. */
  onChecks: (sha: string) => HostCheck[] | Promise<HostCheck[]> = () => [];
  /** What is written on the pull request. */
  written: Remark[] = [];
  constructor(
    private readonly origin: string,
    private readonly base = "main",
    readonly name: ForgeName = "GitHub",
  ) {}
  async check() {
    return "";
  }
  async openPullRequest({ body }: { body: string }) {
    this.body = body;
    return { number: 1, url: "https://github.com/test/sample/pull/1" };
  }
  checks = async (sha: string) => this.onChecks(sha);
  outputOf = async ({ says = "" }: HostCheck) => says;
  remarks = async () => this.written;
  /** Whether the host says that new commits on the base branch are in the way. */
  isOutdated = async () => false;
  /** Whether somebody has merged or closed the pull request on the host. */
  state: RequestState = "open";
  stateOf = async (): Promise<RequestState> => this.state;
  /** Who has asked for changes on the pull request. */
  requested: string[] = [];
  requestedChanges = async () => this.requested;
  async merge(_number: number, { sha }: { sha: string }) {
    git(this.origin, "update-ref", `refs/heads/${this.base}`, sha);
    this.merges += 1;
  }
  async deleteBranch(branch: string) {
    git(this.origin, "update-ref", "-d", `refs/heads/${branch}`);
  }
}

/** Leaves a question open until agentx takes it back. */
export const waits = "waits until it is withdrawn";

type Reply = string | Answer | ((decision: Decision) => string | Answer);

/** Answers decisions by the start of their title. Fails the test on one it does not expect. */
export class ScriptedHost implements Host {
  readonly decisions: Decision[] = [];
  readonly lines: string[] = [];
  constructor(private readonly replies: Record<string, Reply | Reply[]> = {}) {}

  update() {}
  activity(_who: string, line: string) {
    this.lines.push(line);
  }
  async decide(decision: Decision, withdrawn?: AbortSignal): Promise<Answer> {
    this.decisions.push(decision);
    const all: Record<string, Reply | Reply[]> = { "Build this?": "approve", "Merge into": "merge", ...this.replies };
    const key = Object.keys(all).find((start) => decision.title.startsWith(start));
    if (!key) throw new Error(`Unexpected decision: ${decision.title}\n${JSON.stringify(decision)}`);
    const replies = [all[key]!].flat() as Reply[];
    const asked = this.decisions.filter(({ title }) => title.startsWith(key)).length;
    const reply = replies[asked - 1] ?? replies.at(-1)!;
    const answer = typeof reply === "function" ? reply(decision) : reply;
    if (answer === waits) return new Promise((resolve) => withdrawn!.addEventListener("abort", () => resolve(withdrawnAnswer), { once: true }));
    return typeof answer === "string" ? { id: answer, text: "" } : answer;
  }
}

type Sample = Omit<ReturnType<typeof sampleRepo>, "origin"> & { origin?: string };

/** Without an origin the project is only on this machine, so there is no forge. */
export async function pipelineFor(
  sample: Sample,
  options: { provider?: AiTools; host?: Host; forge?: Forge; run?: Run; config?: unknown; agentFiles?: Record<string, string>; signal?: AbortSignal; autoMode?: boolean; trustsHandover?: boolean } = {},
) {
  const { repo, home, origin } = sample;
  // Most tests are about something else, and count how often each agent works. first-tests.test.ts turns this on.
  const config = parseConfig({ testFirst: false, ...((options.config as object | undefined) ?? { sandbox: { enabled: false } }) }, options.agentFiles);
  const store = new RunStore(home);
  const run = options.run ?? newRun({ id: "add-multiply-1", idea: "Add multiply to math", repoRoot: repo, baseBranch: "main", home });
  const commands = new CommandRunner(run.worktree, await sandboxPolicy(config, store.dir(run.id)));
  const provider = options.provider ?? new ScriptedProvider();
  const host = options.host ?? new ScriptedHost();
  const forge = options.forge ?? (origin ? new FakeForge(origin) : undefined);
  const signal = options.signal ?? new AbortController().signal;
  const pipeline = new Pipeline(run, { config, store, commands, provider, host, forge, signal, ...(options.autoMode !== undefined && { autoMode: async () => options.autoMode! }), ...(options.trustsHandover !== undefined && { trustsHandover: async () => options.trustsHandover! }) });
  return { pipeline, run, store, commands };
}

/** The runs of a sample repository, with scripted agents. */
export function workspaceFor(
  sample: Sample,
  options: { provider?: AiTools; problem?: string; store?: RunStore; config?: object; /** Undecided means that the user has not said yet whether their ideas may go to the repository. */ isShared?: boolean | "undecided"; agentFiles?: Record<string, string>; tools?: CliName[]; forge?: Forge; titles?: TitleWriter; follow?: WorkspaceOptions["follow"]; followEvery?: number } = {},
) {
  const { repo, home } = sample;
  const { problem, provider, agentFiles } = options;
  const config = { sandbox: { enabled: false }, ...options.config };
  const workspace = new Workspace({
    repoRoot: repo,
    home,
    store: options.store ?? new RunStore(home),
    ...(options.isShared && { backlog: options.isShared === "undecided" ? backlogFor(repo, home) : Object.assign(new Backlog({ repoRoot: repo, home, isOn: async () => true }), { isUndecided: async () => false }) }),
    baseBranch: async () => "main",
    prepare: () => startProject(repo),
    check: async () => [{ name: "Claude CLI", ok: !problem, detail: problem ?? "2.1.358" }],
    tools: async () => options.tools ?? ["claude"],
    ...(options.titles && { titles: options.titles }),
    ...(options.follow && { follow: options.follow }),
    ...(options.followEvery !== undefined && { followEvery: options.followEvery }),
    connect: async (run, host, signal) => (await pipelineFor(sample, { run, host, signal, provider, config, agentFiles, forge: options.forge })).pipeline,
  });
  const view = (id: string) => workspace.current().runs.find(({ run }) => run.id === id)!;
  return {
    workspace,
    view,
    decision: (id: string) => view(id).decision,
    answer: (id: string, option: string) => workspace.answer(id, { id: option, text: "" }),
  };
}

/** What the user says in a sample project, answered from a script. */
export function questionsFor({ repo, home }: Pick<Sample, "repo" | "home">, provider: AiTools = new ScriptedProvider()) {
  const store = new RunStore(home);
  return new Questions({
    repoRoot: repo,
    home,
    store,
    projects: async () => [{ path: repo, name: basename(repo), isMissing: false, runs: await Promise.all((await store.list(repo)).map((run) => savedView(store, run))) }],
    connect: connectTo(provider),
  });
}

/** What the user says outside of a project, answered from a script. */
export const questionsForAll = (home: string, provider: AiTools = new ScriptedProvider()) => (projects: () => Promise<ProjectView[]>) =>
  new Questions({ home, store: new RunStore(home), projects, connect: connectTo(provider) });

const connectTo = (provider: AiTools) => async (_folder: string, repoRoot?: string) => ({ config: repoRoot === undefined ? parseConfig({}) : await loadConfig(repoRoot), provider });

/**
 * Time for the app to take in a key. In steps, because on a busy machine one long wait can end first: escape only counts after 20 ms
 * without another key, and a wait of 80 ms can end together with an older timer of 80 ms, such as that of a spinner.
 */
export async function moment() {
  for (let step = 0; step < 8; step += 1) await new Promise((resolve) => setTimeout(resolve, 10));
}
