import type { z } from "zod";
import type { Shortened } from "../shortener.js";
import { UserError, type Action, type Usage } from "../types.js";

/** What an agent can do besides reading files in cwd. Commands run in the sandbox, or after a check by the AI tool. */
export type Tool = "edit" | "commands" | "web";
export type Effort = "low" | "medium" | "high";

/** The AI tools that can run an agent. Each one has an adapter in clis.ts. */
export const cliNames = ["claude", "codex"] as const;
export type CliName = (typeof cliNames)[number];

/** What an AI tool wants to know from the user before an agent goes on. */
export interface Ask {
  /** The command, or whatever else the agent wants to do. */
  what: string;
  why: string;
  /** Set when the tool can remember a yes for this project, in its own settings. */
  canRemember: boolean;
}

export type AskAnswer = { isAllowed: true; remember?: boolean } | { isAllowed: false; /** What the user said instead. */ text?: string };

export interface AgentTask<T> {
  runWith: CliName;
  /** The agent's role and rules. */
  instructions: string;
  prompt: string;
  /** The handoff the agent must return. */
  output: z.ZodType<T>;
  model: string;
  effort: Effort;
  tools: readonly Tool[];
  /** The project's own commands for its tests and checks. Their output can be long, so an agent gets the part that matters, if the user has context-mode. */
  checks?: readonly string[];
  cwd: string;
  /** Folders outside cwd that the agent may read. */
  readable?: string[];
  /** File names that the agent may not open in any folder, as patterns such as *.pem. */
  unreadable?: readonly string[];
  /** Continues an earlier conversation. Starts a new one if it no longer exists. */
  session?: string;
  signal: AbortSignal;
  /** Called when the AI tool leaves it to the user whether an agent may do something. Not every tool can ask while an agent works. */
  onAsk?(ask: Ask): Promise<AskAnswer>;
  /** Called with a short line each time the agent does something. */
  onActivity(line: string, action?: Action): void;
  /** Called each time context-mode has shortened what the agent gets. */
  onShortened?(size: Shortened): void;
  /**
   * Called while the agent works, with what it has used since this task started. The price is an estimate.
   * Not called by a tool that only counts at the end.
   */
  onUsage(session: string, usage: Usage): void;
}

export interface AgentResult<T> {
  output: T;
  session: string;
  /** What the whole session has used so far, earlier turns included. */
  usage: Usage;
}

/** An agent ended without a report that can be used. Its conversation is still there, so it can go on from where it was. */
export class AgentStopped extends UserError {
  constructor(
    message: string,
    readonly session: string,
    /** What the whole session has used so far. Not there when only onUsage has told. */
    readonly usage?: Usage,
  ) {
    super(message);
  }
}

/** Why agentx stops an agent that hangs. */
export const stalled = "Nothing had happened for a long time, probably because a command was hanging.";

/** A model of an AI tool. */
export interface Engine {
  runWith: CliName;
  model: string;
}

/** What a user's plan or key no longer allows, for some time. */
export interface Limit {
  runWith: CliName;
  /** Set when only this model is used up. */
  model?: string;
  /** When it works again, as an ISO date. Not every tool says so. */
  until?: string;
  /** The tool's own words. */
  says: string;
}

/** An agent was stopped because its AI tool is used up. The files that it changed are as it left them. */
export class LimitReached extends UserError {
  constructor(
    message: string,
    readonly limit: Limit,
    /** Its conversation, which can go on once the limit is over, or with another model of the same tool. */
    readonly session?: string,
  ) {
    super(message);
  }
}

/** The only thing the pipeline knows about a model, so that tools can be added without changing it. */
export interface ModelProvider {
  run<T>(task: AgentTask<T>): Promise<AgentResult<T>>;
}
