import { run, type CommandResult } from "../shell.js";
import { UserError, type ForgeName } from "../types.js";

export interface PullRequest {
  number: number;
  url: string;
}

/** One of the project's checks that run where its code is hosted, such as a CI job. */
export interface HostCheck {
  name: string;
  /** "unclear" when it ended without a result, or waits for somebody. */
  status: "running" | "passed" | "failed" | "unclear";
  url: string;
  /** Leads to what it printed, if the host has that. */
  job?: number;
  /** What it says about its result in a few words. */
  says?: string;
}

/** Something that was written on a pull request, by a person or by a tool that reviews. */
export interface Remark {
  id: string;
  by: string;
  /** The place that it is about, as file:line. */
  where?: string;
  text: string;
  url: string;
  /** Whether it counts. Anybody can write on a public project, but only some people may change its code. */
  isTrusted: boolean;
}

export type MergeMethod = "squash" | "merge" | "rebase";

/** Where a pull request stands. Somebody can merge or close it on the host, without agentx. */
export type RequestState = "open" | "merged" | "closed";

/** What agentx needs from the place where changes are merged. Each such place has its own adapter. */
export interface Forge {
  readonly name: ForgeName;
  /** Confirms that the user can push to the repository. Returns where it is. */
  check(): Promise<string>;
  /** Opens a pull request for the branch, or updates the one that is already open. */
  openPullRequest(options: { branch: string; base: string; title: string; body: string }): Promise<PullRequest>;
  /** How long to wait before looking again at something that is not done, in milliseconds. */
  readonly pause: number;
  /** The checks for a commit, which can belong to a pull request. None if the project has none, or if they have not begun. */
  checks(sha: string, number?: number): Promise<HostCheck[]>;
  /** What a check printed, up to where it went wrong. Empty if the host does not have it. */
  outputOf(check: HostCheck): Promise<string>;
  /** What was written on a pull request and is not marked as solved, oldest first. Without what is no request, such as an approval. */
  remarks(number: number): Promise<Remark[]>;
  /** Whether new commits on its base branch are in the way of the merge. */
  isOutdated(number: number): Promise<boolean>;
  /** Whether it is still open. Somebody can have merged or closed it on the host. */
  stateOf(number: number): Promise<RequestState>;
  /** The people who asked for changes and have not approved since. Not there when the host has no such thing. */
  requestedChanges?(number: number): Promise<string[]>;
  /** Merges exactly this commit. Fails if the pull request has moved on from it. */
  merge(number: number, options: { sha: string; method: MergeMethod; title: string }): Promise<void>;
  deleteBranch(branch: string): Promise<void>;
}

/** Runs a command line tool that has its own login, so that agentx never handles one. */
export async function runTool(tool: { command: string; name: string; page: string }, args: string[], input?: string): Promise<CommandResult> {
  try {
    return await run(tool.command, args, { cwd: process.cwd(), input });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    throw new UserError(`agentx needs the ${tool.name} for this project. Install it from ${tool.page}, then sign in with ${tool.command} auth login.`);
  }
}

/** A log without its colors. */
export const plainLog = (log: string) => log.replace(/\u001b\[[\d;]*[A-Za-z]/g, "").replace(/\r(?!\n)/g, "\n");
