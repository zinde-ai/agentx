import { Limits, type AiTools } from "../limits.js";
import type { SandboxPolicy } from "../shell.js";
import { checkClaude, ClaudeProvider } from "./claude.js";
import { checkCodex, CodexProvider } from "./codex.js";
import { cliNames, type AgentTask, type CliName, type ModelProvider } from "./provider.js";

interface Cli {
  label: string;
  /** Confirms that it can be used. Returns a line that says which one it is. */
  check(): Promise<string>;
  connect(sandbox: SandboxPolicy): ModelProvider;
}

/** To support another tool, add its name in provider.ts, its models in names.ts, and its adapter here. */
export const clis: Record<CliName, Cli> = {
  claude: { label: "Claude CLI", check: checkClaude, connect: (sandbox) => new ClaudeProvider(sandbox) },
  codex: { label: "Codex CLI", check: checkCodex, connect: (sandbox) => new CodexProvider(sandbox) },
};

/** The AI tools on this machine that are installed and signed in. */
export async function workingTools(): Promise<CliName[]> {
  const works = await Promise.all(cliNames.map((name) => clis[name].check().then(() => true, () => false)));
  return cliNames.filter((_, index) => works[index]);
}

/** The user's plans are the same in every run and project. */
const limits = new Limits();

/** Gives each agent to the tool that it is meant for. */
export class InstalledClis implements AiTools {
  readonly limits = limits;
  readonly ready = workingTools;

  constructor(private readonly sandbox: SandboxPolicy) {}

  run<T>(task: AgentTask<T>) {
    return clis[task.runWith].connect(this.sandbox).run(task);
  }
}
