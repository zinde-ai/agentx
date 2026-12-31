import { setTimeout as sleep } from "node:timers/promises";
import { UserError } from "../types.js";
import { plainLog, runTool, type Forge, type HostCheck, type MergeMethod, type Remark, type RequestState } from "./forge.js";

const gh = { command: "gh", name: "GitHub CLI", page: "https://cli.github.com" };

interface CheckRun {
  id: number;
  name: string;
  status: string;
  conclusion: string | null;
  html_url: string;
  output: { title: string | null; summary: string | null };
  check_suite: { id: number };
}

interface CheckSuite {
  id: number;
  status: string;
  latest_check_runs_count: number;
  app: { slug: string; name: string };
}

interface Comment {
  id: number;
  user: { login: string; type: string } | null;
  body: string;
  html_url: string;
}

const actions = "github-actions";

/** Talks to GitHub through the gh command line tool, with the login the user already has there. */
export class GitHub implements Forge {
  readonly name = "GitHub";
  /** Whether somebody may change the code, by their name. */
  private readonly mayPush = new Map<string, Promise<boolean>>();

  constructor(
    private readonly owner: string,
    private readonly repo: string,
    readonly pause = 10_000,
  ) {}

  private async api<T>(method: string, path: string, fields: Record<string, string> = {}): Promise<T> {
    const stdout = await this.send(method, path, fields);
    return (stdout.trim() ? JSON.parse(stdout) : undefined) as T;
  }

  /** All pages of a list. */
  private async all<T, Page = T[]>(path: string, itemsOf: (page: Page) => T[] = (page) => page as T[]): Promise<T[]> {
    const items: T[] = [];
    for (let page = 1; ; page++) {
      const found = itemsOf(await this.api<Page>("GET", path, { per_page: "100", page: String(page) }));
      items.push(...found);
      if (found.length < 100) return items;
    }
  }

  private async send(method: string, path: string, fields: Record<string, string> = {}): Promise<string> {
    const args = ["api", "--method", method, `repos/${this.owner}/${this.repo}${path}`];
    for (const [name, value] of Object.entries(fields)) args.push("--raw-field", `${name}=${value}`);
    const { exitCode, stdout, output } = await runTool(gh, args);
    if (exitCode !== 0) throw new UserError(`GitHub refused the request: ${reasonIn(stdout, output)}`);
    return stdout;
  }

  async check(): Promise<string> {
    // GitHub answers 404 for a private repository that the account may not see.
    const repo = await this.api<{ permissions?: { push?: boolean } }>("GET", "").catch((error: Error) => {
      if (error.message.includes("HTTP 404")) return undefined;
      throw error;
    });
    if (repo?.permissions?.push) return `${this.owner}/${this.repo} on GitHub`;
    throw new UserError(
      `The account that gh uses cannot ${repo ? "push to" : "find"} ${this.owner}/${this.repo}. ` +
        "gh has its own login, separate from SSH. If you have several GitHub accounts, add the right one with gh auth login, or choose it with gh auth switch.",
    );
  }

  async openPullRequest(options: { branch: string; base: string; title: string; body: string }) {
    type Response = { number: number; html_url: string };
    const [open] = await this.api<Response[]>("GET", "/pulls", {
      head: `${this.owner}:${options.branch}`,
      state: "open",
    });
    const { title, body, base } = options;
    const pull = open
      ? await this.api<Response>("PATCH", `/pulls/${open.number}`, { title, body })
      : await this.api<Response>("POST", "/pulls", { title, body, base, head: options.branch });
    return { number: pull.number, url: pull.html_url };
  }

  async checks(sha: string): Promise<HostCheck[]> {
    const [runs, suites, { statuses }] = await Promise.all([
      this.all(`/commits/${sha}/check-runs`, (page: { check_runs: CheckRun[] }) => page.check_runs),
      this.all(`/commits/${sha}/check-suites`, (page: { check_suites: CheckSuite[] }) => page.check_suites),
      // An older way to report a result, which some tools still use.
      this.api<{ statuses: { context: string; state: string; description: string | null; target_url: string | null }[] }>("GET", `/commits/${sha}/status`, { per_page: "100" }),
    ]);
    // A job that waits for another one is not in the list yet. Apps that never check anything have a suite that never ends.
    const isOpen = ({ status, app, latest_check_runs_count }: CheckSuite) => status !== "completed" && (latest_check_runs_count > 0 || app.slug === actions);
    const known = runs.map((run) => ({ suite: run.check_suite.id, check: checkOf(run) }));
    const isShown = ({ id }: CheckSuite) => known.some(({ suite, check }) => suite === id && (check?.status === "running" || check?.status === "unclear"));
    const hidden = suites.filter((suite) => isOpen(suite) && !isShown(suite));
    const states: Record<string, HostCheck["status"]> = { success: "passed", pending: "running" };
    return [
      ...known.flatMap(({ check }) => check ?? []),
      ...hidden.map(({ app }): HostCheck => ({ name: app.name, status: "running", url: "" })),
      ...statuses.map(({ context, state, description, target_url }): HostCheck => ({ name: context, status: states[state] ?? "failed", url: target_url ?? "", ...(description && { says: description }) })),
    ];
  }

  async outputOf({ job, says = "" }: HostCheck): Promise<string> {
    if (!job) return says;
    const log = await this.send("GET", `/actions/jobs/${job}/logs`).catch(() => "");
    if (log) return failureIn(log);
    // A job that could not even start has no log, and other apps have none here.
    const notes = await this.api<{ path: string; start_line: number; annotation_level: string; message: string }[]>("GET", `/check-runs/${job}/annotations`).catch(() => []);
    return [says, ...notes.filter(({ annotation_level }) => annotation_level === "failure").map(({ path, start_line, message }) => `${path === ".github" ? "" : `${path}:${start_line}: `}${message}`)].filter(Boolean).join("\n");
  }

  async remarks(number: number): Promise<Remark[]> {
    const [reviews, written, below, resolved] = await Promise.all([
      this.all<Comment & { state: string }>(`/pulls/${number}/reviews`),
      this.all<Comment & { path: string; line: number | null; in_reply_to_id?: number }>(`/pulls/${number}/comments`),
      this.all<Comment>(`/issues/${number}/comments`),
      this.resolvedComments(number),
    ]);
    // Somebody has marked these threads as solved.
    const inCode = written.filter(({ id }) => !resolved.has(id));
    const isBot = ({ user }: Comment) => user?.type === "Bot";
    const remark = async (kind: string, comment: Comment, where?: string): Promise<Remark> => {
      const by = comment.user?.login ?? "somebody";
      return { id: `${kind}-${comment.id}`, by, ...(where && { where }), text: comment.body.trim(), url: comment.html_url, isTrusted: isBot(comment) || (await this.isMember(by)) };
    };
    const found = await Promise.all([
      // A bot sums up there what it has looked at. What it wants changed is at the lines.
      ...reviews.filter((one) => one.body?.trim() && (one.state === "CHANGES_REQUESTED" || (one.state === "COMMENTED" && !isBot(one)))).map((one) => remark("review", one)),
      // Somebody who may not change the code can have a bot say something in an answer or below the pull request.
      ...inCode.filter((one) => !(isBot(one) && one.in_reply_to_id)).map((one) => remark("comment", one, `${one.path}${one.line ? `:${one.line}` : ""}`)),
      ...below.filter((one) => !isBot(one)).map((one) => remark("below", one)),
    ]);
    return found.filter(({ text }) => text);
  }

  /** The comments in code that belong to a thread that somebody marked as solved. Only GraphQL knows. Without it, nothing counts as solved. */
  private async resolvedComments(number: number): Promise<Set<number>> {
    const query = `query($owner: String!, $repo: String!, $number: Int!, $after: String) {
      repository(owner: $owner, name: $repo) { pullRequest(number: $number) {
        reviewThreads(first: 100, after: $after) { pageInfo { hasNextPage endCursor } nodes { isResolved comments(first: 100) { nodes { databaseId } } } }
      } }
    }`;
    type Threads = { data: { repository: { pullRequest: { reviewThreads: { pageInfo: { hasNextPage: boolean; endCursor: string | null }; nodes: { isResolved: boolean; comments: { nodes: { databaseId: number }[] } }[] } } } } };
    const solved = new Set<number>();
    try {
      for (let after: string | null = null; ; ) {
        const args = ["api", "--method", "POST", "graphql", "--raw-field", `query=${query}`, "--raw-field", `owner=${this.owner}`, "--raw-field", `repo=${this.repo}`, "--field", `number=${number}`, ...(after ? ["--raw-field", `after=${after}`] : [])];
        const { exitCode, stdout } = await runTool(gh, args);
        if (exitCode !== 0) return solved;
        const { nodes, pageInfo } = (JSON.parse(stdout) as Threads).data.repository.pullRequest.reviewThreads;
        for (const thread of nodes) if (thread.isResolved) for (const { databaseId } of thread.comments.nodes) solved.add(databaseId);
        if (!pageInfo.hasNextPage || !pageInfo.endCursor) return solved;
        after = pageInfo.endCursor;
      }
    } catch {
      // GraphQL is not there on every server. Then a solved thread is still read once, and the builder answers it.
      return solved;
    }
  }

  async requestedChanges(number: number): Promise<string[]> {
    const reviews = await this.all<{ user: { login: string } | null; state: string }>(`/pulls/${number}/reviews`);
    // Oldest first. A comment does not take back a request, and neither an approval nor a dismissal leaves one.
    const latest = new Map<string, string>();
    for (const { user, state } of reviews) if (user && ["APPROVED", "CHANGES_REQUESTED", "DISMISSED"].includes(state)) latest.set(user.login, state);
    return [...latest].filter(([, state]) => state === "CHANGES_REQUESTED").map(([login]) => login);
  }

  async stateOf(number: number): Promise<RequestState> {
    const { state, merged } = await this.api<{ state: string; merged?: boolean }>("GET", `/pulls/${number}`);
    return merged ? "merged" : state === "closed" ? "closed" : "open";
  }

  private isMember(login: string): Promise<boolean> {
    const known = this.mayPush.get(login);
    if (known) return known;
    const asked = this.api<{ permission: string }>("GET", `/collaborators/${encodeURIComponent(login)}/permission`).then(
      ({ permission }) => permission === "admin" || permission === "write",
      () => false,
    );
    this.mayPush.set(login, asked);
    return asked;
  }

  async isOutdated(number: number) {
    for (let look = 1; ; look++) {
      const { mergeable_state } = await this.api<{ mergeable_state: string }>("GET", `/pulls/${number}`);
      // It is "behind" only in projects that merge nothing without the newest commits.
      if (mergeable_state !== "unknown" || look === 5) return ["dirty", "behind"].includes(mergeable_state);
      // GitHub only finds out once somebody asks, which takes a moment.
      await sleep(this.pause / 5);
    }
  }

  async merge(number: number, options: { sha: string; method: MergeMethod; title: string }) {
    const { sha, method, title } = options;
    await this.api("PUT", `/pulls/${number}/merge`, {
      sha,
      merge_method: method,
      ...(method === "rebase" ? {} : { commit_title: `${title} (#${number})` }),
    });
  }

  async deleteBranch(branch: string) {
    await this.api("DELETE", `/git/refs/heads/${branch}`);
  }
}

interface Refusal {
  message: string;
  errors?: (string | { message?: string })[];
}

/** Why GitHub refused, in its own words. gh prints the whole answer, and then its message once more with the status. */
function reasonIn(stdout: string, output: string): string {
  const reason = /^.*gh: (.+)$/m.exec(output)?.[1] ?? output.trim();
  try {
    // The message can be as general as "Validation Failed".
    const { errors = [] } = JSON.parse(stdout) as Refusal;
    return [reason, ...errors.map((error) => (typeof error === "string" ? error : error.message)).filter(Boolean)].join(". ");
  } catch {
    return reason;
  }
}

/** Nothing for a job that the project itself leaves out. */
function checkOf({ id, name, status, conclusion, html_url, output }: CheckRun): HostCheck | undefined {
  if (conclusion === "skipped") return undefined;
  const says = [output.title, output.summary].filter(Boolean).join("\n");
  const check = (is: HostCheck["status"]): HostCheck => ({ name, status: is, url: html_url, job: id, ...(says && { says }) });
  // It waits until somebody allows it.
  if (status === "waiting") return check("unclear");
  if (status !== "completed") return check("running");
  if (conclusion === "success" || conclusion === "neutral") return check("passed");
  return check(conclusion === "failure" || conclusion === "timed_out" ? "failed" : "unclear");
}

/** The log of a job without its times. What comes after the last error only cleans up. */
function failureIn(log: string): string {
  const lines = plainLog(log).split("\n").map((line) => line.replace(/^\ufeff?\d{4}-\d\d-\d\dT[\d:.]+Z ?/, ""));
  const last = lines.findLastIndex((line) => line.startsWith("##[error]"));
  return (last === -1 ? lines : lines.slice(0, last + 1)).join("\n").trim();
}
