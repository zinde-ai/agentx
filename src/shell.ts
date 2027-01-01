import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { lstat, mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import type { Writable } from "node:stream";
import { SandboxManager } from "@anthropic-ai/sandbox-runtime";
import { agentxHome, tempFolders, type Config } from "./config.js";
import { fillCaches, movePnpmStore, toolEnv, toolFolders, toolSecrets } from "./tools.js";
import { UserError } from "./types.js";

export interface CommandResult {
  exitCode: number;
  stdout: string;
  /** Standard output and error together, in the order they arrived. */
  output: string;
  /** Set when it was stopped because it had printed nothing for too long. */
  isStalled?: true;
}

interface SpawnOptions {
  cwd: string;
  env?: NodeJS.ProcessEnv;
  signal?: AbortSignal;
  shell?: boolean;
  /** Text for the program's standard input, which is empty otherwise. */
  input?: string;
  /** Leaves standard input open after that text. Whoever reads the lines then has to end it. */
  isConversation?: boolean;
  /** Stops the program once it has printed nothing for this long, in milliseconds. Not while it waits for somebody else. */
  quiet?: { limit: number; isWaiting?(): boolean };
  /** Stops what the program has started and left running, such as a server, as soon as the program itself ends. */
  isAlone?: boolean;
  /** Called with each complete line of standard output as it arrives, and with the program's standard input. */
  onLine?(line: string, input: Writable): void;
}

/** Runs a program to the end. A failing exit code is a result, not an exception. */
export function run(command: string, args: string[], options: SpawnOptions): Promise<CommandResult> {
  const { cwd, env, shell, signal, input, isConversation, quiet, isAlone, onLine } = options;
  return new Promise((resolve, reject) => {
    // A group of its own lets an abort stop everything the command started.
    const child = spawn(command, args, { cwd, env, shell, detached: true, stdio: "pipe" });
    const kill = (how: NodeJS.Signals) => {
      try {
        process.kill(-child.pid!, how);
      } catch {
        // It has already ended.
      }
    };
    let force: NodeJS.Timeout | undefined;
    const stop = () => {
      // Asking first lets a program stop what it started itself.
      kill("SIGTERM");
      force = setTimeout(() => kill("SIGKILL"), 3000);
    };
    signal?.addEventListener("abort", stop, { once: true });
    // Counted in steps, because the clock also goes on while the computer sleeps.
    const steps = 20;
    let quietFor = 0;
    let isStalled = false;
    const watch =
      quiet &&
      setInterval(() => {
        quietFor = quiet.isWaiting?.() ? 0 : quietFor + 1;
        if (quietFor < steps || isStalled) return;
        isStalled = true;
        stop();
      }, quiet.limit / steps);
    if (signal?.aborted) stop();
    child.stdin.on("error", () => undefined); // The program may end without reading its input.
    if (isConversation) child.stdin.write(input ?? "");
    else child.stdin.end(input);
    if (onLine) createInterface({ input: child.stdout }).on("line", (line) => onLine(line, child.stdin));
    const chunks: Buffer[] = [];
    const stdout: Buffer[] = [];
    child.stdout.on("data", (chunk) => {
      quietFor = 0;
      stdout.push(chunk);
      chunks.push(chunk);
    });
    child.stderr.on("data", (chunk) => {
      quietFor = 0;
      chunks.push(chunk);
    });
    child.on("error", (error) => {
      clearInterval(watch);
      reject(error);
    });
    // Whatever is left holds on to the output, so "close" would only come once that ends too.
    if (isAlone) child.on("exit", stop);
    child.on("close", (code) => {
      clearTimeout(force);
      clearInterval(watch);
      signal?.removeEventListener("abort", stop);
      if (signal?.aborted) return reject(signal.reason);
      const text = (parts: Buffer[]) => Buffer.concat(parts).toString("utf8");
      resolve({ exitCode: code ?? 1, stdout: text(stdout), output: text(chunks), ...(isStalled && { isStalled: true }) });
    });
  });
}

/** How long a command of the project may print nothing. Longer than any build is silent, and short enough that nobody waits all night for one that hangs. */
const quietCommand = 20 * 60_000;

/** The same for a whole agent. It is longer, because an agent can wait for such a command itself. */
export const quietAgent = 30 * 60_000;

/** Runs one of the project's commands. One that hangs, such as a test that waits forever, fails and says so. */
async function runCommand(command: string, options: SpawnOptions): Promise<CommandResult> {
  const result = await run(command, [], { ...options, shell: true, quiet: { limit: quietCommand } });
  if (!result.isStalled) return result;
  return { ...result, exitCode: result.exitCode || 1, output: `${result.output}\nagentx stopped this command, because it had printed nothing for ${quietCommand / 60_000} minutes. Something in it hangs.` };
}

/** Where agents' commands may download packages from. */
const packageRegistries = [
  "registry.npmjs.org",
  "registry.yarnpkg.com",
  "pypi.org",
  "files.pythonhosted.org",
  "proxy.golang.org",
  "sum.golang.org",
  "index.crates.io",
  "static.crates.io",
  "rubygems.org",
  "repo.maven.apache.org",
  "repo1.maven.org",
  "plugins.gradle.org",
  "plugins-artifacts.gradle.org",
];

/** Credentials that no agent, and no code an agent wrote, has a use for. */
const secretVariables =
  /^(ANTHROPIC_|CLAUDE_|OPENAI_|CODEX_|AWS_|AZURE_|GOOGLE_|GH_|GITHUB_|BUNDLE_\w*__)|(TOKEN|SECRET|PASSWORD|PASSWD|PASSPHRASE|CREDENTIALS?)$|(^|_)(PAT|AUTH|DSN|API_?KEY|(ACCESS|SECRET|PRIVATE|AUTH)_?KEY|AUTHTOKEN|DOCKER_AUTH_CONFIG)$|_PWD$/i;

const secretFiles = ["~/.ssh", "~/.aws", "~/.azure", "~/.gnupg", "~/.kube", "~/.netrc", "~/.npmrc", "~/.pypirc", "~/.git-credentials", "~/.docker", "~/.claude", "~/.claude.json", "~/.codex", "~/.config/gh", "~/.config/glab-cli", "~/Library/Application Support/glab-cli", "~/.config/gcloud", "~/.config/anthropic"];

export const isSecretVariable = (name: string) => secretVariables.test(name);

/** An address that the project's repository knows. */
export interface Remote {
  url: string;
  isForPush: boolean;
}

/** The limits shared by agents' own commands and by the commands agentx runs for them. */
export interface SandboxPolicy {
  /** When off, commands have the user's normal access, and the AI tool checks each one that an agent wants to run. */
  enabled: boolean;
  allowedDomains: string[];
  allowWrite: string[];
  /** Folders in the home folder with the user's tools. For a sandbox that closes the rest of it. */
  allowRead: string[];
  /** Stays closed, also inside a folder that is open. */
  denyRead: string[];
  /** Where the tools keep what they download. Belongs to one run. */
  cache: string;
  /** A folder for temporary files and sockets. */
  temp: string;
  /** Where the Claude CLI makes one, beside things of its own that commands must not change. It exists once an agent needs it. */
  claudeTemp: string;
  env: Record<string, string>;
}

export async function sandboxPolicy(config: Config, runDir: string, remotes: Remote[] = []): Promise<SandboxPolicy> {
  const cache = join(runDir, "cache");
  const { temp, claudeTemp } = tempFolders(runDir);
  await mkdir(cache, { recursive: true });
  await mkdir(temp, { recursive: true, mode: 0o700 });
  const { enabled, allowedDomains, allowWrite, allowRead } = config.sandbox;
  const loginFolders = [process.env.CLAUDE_CONFIG_DIR, process.env.CODEX_HOME, process.env.GLAB_CONFIG_DIR].flatMap((folder) => folder || []);
  const denyRead = [...secretFiles, ...toolSecrets(), ...loginFolders];
  return {
    enabled,
    allowedDomains: [...packageRegistries, ...allowedDomains],
    allowWrite: [cache, temp, ...allowWrite],
    allowRead: await toolFolders(allowRead, denyRead),
    denyRead,
    cache,
    temp,
    claudeTemp,
    env: {
      CONTEXT_MODE_DATA_DIR: join(cache, "context-mode"),
      // Without a sandbox, the tools can use the home folder as always, and so could git and gh.
      ...(enabled ? await toolEnv(cache) : withoutHosting(join(cache, "signed-out"), remotes)),
    },
  };
}

/**
 * Keeps commands from pushing or merging with the user's logins, because that waits for their approval. A remote that is a folder still
 * works, since many tests push to one.
 * @param empty A folder without a login in it.
 * @param remotes Those of the project. They can start with a name of the user's own, from their SSH or git settings.
 */
function withoutHosting(empty: string, remotes: Remote[]): Record<string, string> {
  const before = Number(process.env.GIT_CONFIG_COUNT) || 0;
  const own = remotes.filter(({ url }) => /^[^/.~][^/]*:/.test(url) && !url.startsWith("file:"));
  const closed = [
    ...["https://", "http://", "ssh://", "git://", "git@", ...own.filter(({ isForPush }) => !isForPush).map(({ url }) => url)].map((start) => ["pushInsteadOf", start]),
    // Git does not look at the rule above for an address that is only for pushing.
    ...own.filter(({ isForPush }) => isForPush).map(({ url }) => ["insteadOf", url]),
  ];
  const rules = closed.flatMap(([rule, start], index) => [
    [`GIT_CONFIG_KEY_${before + index}`, `url.agentx-pushes-after-approval://.${rule}`],
    [`GIT_CONFIG_VALUE_${before + index}`, start],
  ]);
  return { ...Object.fromEntries(rules), GIT_CONFIG_COUNT: String(before + closed.length), GH_CONFIG_DIR: empty, GLAB_CONFIG_DIR: empty };
}

/**
 * What macOS has to allow besides files and addresses.
 * - uv and rustup crash when they cannot ask for the computer's network settings. This service only tells them.
 * - tsx, Nx, and .NET talk to their own processes through sockets, which are files. On Linux, a sandbox can only allow all sockets
 *   or none, and all would include those of Docker and the SSH agent.
 * @param sockets The folder for the sockets of commands. Whatever has one in there can be reached by them.
 */
export const macAccess = (sockets: string) => ({ allowMachLookup: ["com.apple.SystemConfiguration.configd"], allowUnixSockets: [sockets] });

/** Says what the sandbox is missing on this machine, or nothing when it can run. */
export function sandboxProblem(): string | undefined {
  if (!SandboxManager.isSupportedPlatform()) return "The sandbox works on macOS, Linux, and WSL2 only.";
  const { errors } = SandboxManager.checkDependencies();
  if (errors.length === 0) return undefined;
  const hint = process.platform === "linux" ? " On Debian or Ubuntu: sudo apt-get install bubblewrap socat ripgrep" : "";
  return `The sandbox cannot start: ${errors.join(", ")}.${hint}`;
}

/** What the commands get that agentx runs for agents. */
export const commandEnv = (policy: SandboxPolicy): NodeJS.ProcessEnv => ({ ...withoutSecrets(process.env), ...policy.env });

const withoutSecrets = (env: NodeJS.ProcessEnv): NodeJS.ProcessEnv =>
  Object.fromEntries(Object.entries(env).filter(([name]) => !isSecretVariable(name)));

/** One word for a shell, whatever is in it. */
const quote = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`;

let sandbox: Promise<void> | undefined;

/** Starts the network filter that all sandboxed commands of this process share. It lets through only what every project may reach. */
function startSandbox(): Promise<void> {
  sandbox ??= (async () => {
    const problem = sandboxProblem();
    if (problem) throw new UserError(problem);
    // Everywhere below the folder that this process is in, the sandbox refuses to write files with certain names, such as .gitmodules
    // or .vscode. Many packages have one, and could not be unpacked when agentx was started in the home folder.
    const empty = join(agentxHome(), "empty");
    await mkdir(empty, { recursive: true });
    process.chdir(empty);
    await SandboxManager.initialize({
      network: { allowedDomains: packageRegistries, deniedDomains: [], allowLocalBinding: true, ...(process.platform === "darwin" && macAccess(join(agentxHome(), "tmp"))) },
      // Each command brings its own, stricter ones.
      filesystem: { denyRead: [...secretFiles, ...toolSecrets()], allowWrite: [], denyWrite: [] },
    });
  })().catch((error: unknown) => {
    sandbox = undefined;
    throw error;
  });
  return sandbox;
}

export async function stopSandbox(): Promise<void> {
  if (sandbox) await SandboxManager.reset();
  sandbox = undefined;
}

/** Runs shell commands in a run's worktree, with the tools installed on this machine. */
export class CommandRunner {
  constructor(
    private readonly cwd: string,
    readonly policy: SandboxPolicy,
  ) {}

  /** The same in another folder, such as that of one of several builders. */
  in = (cwd: string) => new CommandRunner(cwd, this.policy);

  /**
   * Runs a command as if the user typed it, with their own caches and registry logins. Only for the setup command, which they
   * approved and which runs before any agent has changed the code, and for a command that they allowed when they saw it.
   */
  async asUser(command: string, signal: AbortSignal): Promise<CommandResult> {
    if (!this.policy.enabled) return runCommand(command, { cwd: this.cwd, signal });
    const stores = { own: join(this.policy.cache, "pnpm", "store"), noted: join(dirname(this.policy.cache), "pnpm-store") };
    await movePnpmStore(this.cwd, "user", stores);
    try {
      return await runCommand(command, { cwd: this.cwd, signal });
    } finally {
      await movePnpmStore(this.cwd, "run", stores);
    }
  }

  /** Whether `sandboxed` puts commands in a sandbox, which the user can turn off. */
  get hasSandbox(): boolean {
    return this.policy.enabled;
  }

  /** Lets sandboxed commands use what the user, or a command that ran as them, has downloaded. Only while no agent works. */
  async takeDownloads(): Promise<void> {
    if (this.policy.enabled) await fillCaches(this.policy.cache);
  }

  /**
   * For commands that run code an agent wrote.
   * @param facts Variables that tell the command about the run.
   * @param isAlone Stops what the command has left running.
   */
  async sandboxed(command: string, signal: AbortSignal, facts: Record<string, string> = {}, { isAlone = false } = {}): Promise<CommandResult> {
    const env = { ...commandEnv(this.policy), ...facts, CI: "1" };
    const wrapped = await wrap(command, this.cwd, this.policy, signal);
    try {
      return await runCommand(wrapped.command, { cwd: this.cwd, env, signal, isAlone });
    } finally {
      wrapped.release();
    }
  }
}

interface Wrapped {
  /** A line for a shell. */
  command: string;
  /** Has to be called once the command has ended. Until then, it can reach the network that the policy allows. */
  release(): void;
}

/**
 * The file that says where the git folder of a worktree is. Whoever changes it decides which settings git uses there, also for the user
 * and for the AI tools, and those can name programs to run.
 */
export async function gitLink(cwd: string): Promise<string[]> {
  const path = join(cwd, ".git");
  return (await lstat(path).then((found) => found.isFile(), () => false)) ? [path] : [];
}

/** Puts a command in the sandbox. */
async function wrap(command: string, cwd: string, policy: SandboxPolicy, signal: AbortSignal): Promise<Wrapped> {
  if (!policy.enabled) return { command, release: () => undefined };
  await startSandbox();
  // Given per command, so that runs working side by side cannot write to each other's worktree.
  const filesystem = {
    denyRead: policy.denyRead,
    allowWrite: [cwd, ...policy.allowWrite],
    denyWrite: await gitLink(cwd),
  };
  // The same goes for the domains: one project's settings must not open them for another project.
  const commandId = randomBytes(16).toString("base64url");
  // The sandbox points TMPDIR at a shared folder that it does not make, and compilers fail without one.
  const withTemp = `export TMPDIR=${quote(policy.temp)}\n${command}`;
  const wrapped = await SandboxManager.wrapWithSandbox(withTemp, undefined, { filesystem }, signal, { commandId });
  SandboxManager.registerCommandNetworkLists(commandId, { allowedDomains: policy.allowedDomains });
  return {
    command: wrapped,
    release: () => {
      SandboxManager.unregisterCommandNetworkLists(commandId);
      SandboxManager.cleanupAfterCommand();
    },
  };
}

/** The same for a program that an AI tool starts for an agent. The line itself takes away the keys that the AI tool would hand on. */
export async function wrapForAgent(command: string, cwd: string, policy: SandboxPolicy, signal: AbortSignal): Promise<Wrapped> {
  const secrets = Object.keys(process.env).filter((name) => isSecretVariable(name) && /^\w+$/.test(name));
  const variables = Object.entries(policy.env).map(([name, value]) => `export ${name}=${quote(value)}`);
  const { command: wrapped, release } = await wrap(command, cwd, policy, signal);
  return { command: [...(secrets.length > 0 ? [`unset ${secrets.join(" ")}`] : []), ...variables, wrapped].join("\n"), release };
}
