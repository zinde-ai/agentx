import { setTimeout as sleep } from "node:timers/promises";
import { experimentalNote } from "../experimental.js";
import { UserError } from "../types.js";
import { plainLog, runTool, type Forge, type HostCheck, type MergeMethod, type Remark, type RequestState } from "./forge.js";

const glab = { command: "glab", name: "GitLab CLI", page: "https://docs.gitlab.com/cli" };

interface MergeRequest {
  iid: number;
  web_url: string;
  source_project_id: number;
  target_project_id: number;
  target_branch: string;
  state: string;
  /** The newest commit that GitLab has seen on the branch. */
  sha: string;
  squash: boolean;
  /** Not there before GitLab 15.6. */
  detailed_merge_status?: string;
  has_conflicts?: boolean;
  head_pipeline?: Pipeline | null;
}

interface Pipeline {
  id: number;
  sha: string;
  status: string;
  web_url: string;
}

interface Job {
  id: number;
  name: string;
  status: string;
  allow_failure: boolean;
  web_url: string;
  failure_reason?: string;
}

interface Note {
  id: number;
  body: string;
  /** Written by GitLab itself, such as "changed the description". */
  system: boolean;
  resolvable: boolean;
  resolved?: boolean;
  author: { id: number; username: string };
  position?: { new_path?: string; old_path?: string; new_line?: number | null };
}

/** A pipeline or a job that still does something, or will by itself. */
const atWork = new Set(["created", "waiting_for_resource", "waiting_for_callback", "preparing", "pending", "running", "scheduled", "canceling"]);

/** From here on, a member of a project may change its code. */
const developer = 30;

/** GitLab is still working something out, and will know more in a moment. */
const unsettled = new Set(["unchecked", "checking", "preparing", "approvals_syncing"]);

/** Why GitLab does not merge, in words for the user. For anything else, it is asked to merge and gives its own reason. */
const obstacles: Record<string, string> = {
  ci_still_running: "its pipeline is still running",
  ci_must_pass: "its pipeline has to succeed first",
  conflict: "it conflicts with the target branch",
  discussions_not_resolved: "it has discussions that are not resolved",
  draft_status: "it is marked as a draft",
  merge_request_blocked: "another merge request has to be merged first",
  need_rebase: "it has to be rebased first",
  not_approved: "somebody has to approve it first",
  not_open: "it is no longer open",
  requested_changes: "a reviewer asked for changes",
  security_policy_violations: "it does not meet the project's security policies",
  status_checks_must_pass: "its status checks have to pass first",
};

/** Talks to GitLab through the glab command line tool, with the login the user already has there. */
export class GitLab implements Forge {
  readonly name = "GitLab";
  /** Whether somebody may change the code, by their id. */
  private readonly mayPush = new Map<number, Promise<boolean>>();

  constructor(
    /** Its name on the web, such as gitlab.com or the user's own server. */
    private readonly server: string,
    /** With all groups around the project, such as group/subgroup/project. */
    private readonly path: string,
        readonly pause = 10_000,
  ) {}

  private async send<T>(method: string, path: string, body?: object): Promise<T> {
    const stdout = await this.sendPlain(method, path, body);
    return (stdout.trim() ? JSON.parse(stdout) : undefined) as T;
  }

  private async sendPlain(method: string, path: string, body?: object): Promise<string> {
    // The body goes in as it is, because glab gives some values of its own fields another meaning.
    const input = body && ["--header", "Content-Type: application/json", "--input", "-"];
    const args = ["api", "--hostname", this.server, "--method", method, ...(input ?? []), path];
    const { exitCode, stdout, output } = await runTool(glab, args, body && JSON.stringify(body));
    if (exitCode !== 0) throw new UserError(`GitLab refused the request: ${reasonIn(output)}`);
    return stdout;
  }

  private place = (path: string) => `projects/${encodeURIComponent(this.path)}${path}`;
  private api = <T>(method: string, path: string, body?: object) => this.send<T>(method, this.place(path), body);

  /** All pages of a list. */
  private async all<T>(path: string): Promise<T[]> {
    const items: T[] = [];
    for (let page = 1; ; page++) {
      const found = await this.api<T[]>("GET", `${path}?per_page=100&page=${page}`);
      items.push(...found);
      if (found.length < 100) return items;
    }
  }

  async check(): Promise<string> {
    // Only this answer counts every way to get access, such as a group that the project is shared with.
    const { data } = await this.send<{
      data: { currentUser: { username: string } | null; project: { mergeRequestsEnabled: boolean; userPermissions: { pushCode: boolean } } | null };
    }>("POST", "graphql", {
      query: "query($path: ID!) { currentUser { username } project(fullPath: $path) { mergeRequestsEnabled userPermissions { pushCode } } }",
      variables: { path: this.path },
    });
    if (!data.currentUser) {
      throw new UserError(
        `glab is not signed in to ${this.server}. Run glab auth login --hostname ${this.server}. ` +
          "It has its own login, separate from SSH.",
      );
    }
    const { currentUser, project } = data;
    if (!project?.userPermissions.pushCode) {
      throw new UserError(
        `glab is signed in to ${this.server} as ${currentUser.username}, who cannot ${project ? "push to" : "find"} ${this.path}. ` +
          `To use another account, run glab auth login --hostname ${this.server}.`,
      );
    }
    if (!project.mergeRequestsEnabled) throw new UserError(`Merge requests are turned off in ${this.path}. Turn them on in its settings on GitLab.`);
    return `${this.path} on ${this.server}.${experimentalNote(this.name)}`;
  }

  async openPullRequest({ branch, base, title, body }: { branch: string; base: string; title: string; body: string }) {
    const query = new URLSearchParams({ state: "opened", source_branch: branch });
    const found = await this.api<MergeRequest[]>("GET", `/merge_requests?${query}`);
    // A fork can have a branch of the same name.
    const open = found.find((request) => request.source_project_id === request.target_project_id);
    const text = { title, description: withoutQuickActions(body) };
    const request = open
      ? await this.api<MergeRequest>("PUT", `/merge_requests/${open.iid}`, text)
      : await this.api<MergeRequest>("POST", "/merge_requests", { ...text, source_branch: branch, target_branch: base });
    return { number: request.iid, url: request.web_url };
  }

  async checks(sha: string, number?: number): Promise<HostCheck[]> {
    const pipeline = await (number === undefined
      ? this.api<Pipeline[]>("GET", `/pipelines?sha=${sha}&per_page=1`).then(([newest]) => newest)
      : this.settled(`/merge_requests/${number}`, sha).then(({ head_pipeline }) => head_pipeline ?? undefined));
    // Right after a push, GitLab still names the pipeline of the commit before.
    if (!pipeline || !(await this.isAbout(pipeline, sha))) return [];
    const jobs = (await this.all<Job>(`/pipelines/${pipeline.id}/jobs`)).filter(({ status }) => status !== "skipped" && status !== "manual");
    const checks = jobs.map(({ id, name, status, allow_failure, web_url, failure_reason }): HostCheck => ({
      name,
      status: atWork.has(status) ? "running" : status === "success" || allow_failure ? "passed" : status === "failed" ? "failed" : "unclear",
      url: web_url,
      job: id,
      ...(status === "failed" && failure_reason && { says: failure_reason }),
    }));
    // Its other parts, such as a pipeline that it has started, are not in the list.
    const { status, web_url: url } = pipeline;
    const whole = (is: HostCheck["status"]): HostCheck[] => (checks.some((check) => check.status === is) ? [] : [{ name: "Pipeline", status: is, url }]);
    return [...checks, ...(status === "failed" ? whole("failed") : atWork.has(status) ? whole("running") : [])];
  }

  /** A pipeline can also run on the commit that GitLab makes to try the merge. */
  private async isAbout(pipeline: Pipeline, sha: string): Promise<boolean> {
    if (pipeline.sha === sha) return true;
    const commit = await this.api<{ parent_ids: string[] }>("GET", `/repository/commits/${pipeline.sha}`).catch(() => undefined);
    return commit?.parent_ids.includes(sha) ?? false;
  }

  async outputOf({ job, says = "" }: HostCheck): Promise<string> {
    if (!job) return says;
    const log = await this.sendPlain("GET", this.place(`/jobs/${job}/trace`)).catch(() => "");
    // GitLab marks where the parts of a log begin and end.
    return plainLog(log).replace(/section_(start|end):\d+:[^\n]*\n?/g, "").trim() || says;
  }

  async remarks(number: number): Promise<Remark[]> {
    const path = `/merge_requests/${number}`;
    const [{ web_url }, discussions] = await Promise.all([this.api<MergeRequest>("GET", path), this.all<{ notes: Note[] }>(`${path}/discussions`)]);
    const notes = discussions.flatMap((one) => one.notes).filter(({ system, resolvable, resolved, body }) => !system && !(resolvable && resolved) && body.trim());
    return Promise.all(
      notes.map(async ({ id, body, author, position }) => {
        const file = position?.new_path ?? position?.old_path;
        const where = file && `${file}${position?.new_line ? `:${position.new_line}` : ""}`;
        return { id: `note-${id}`, by: author.username, ...(where && { where }), text: body.trim(), url: `${web_url}#note_${id}`, isTrusted: await this.isMember(author.id) };
      }),
    );
  }

  private isMember(id: number): Promise<boolean> {
    const known = this.mayPush.get(id);
    if (known) return known;
    const asked = this.api<{ access_level: number }>("GET", `/members/all/${id}`).then(({ access_level }) => access_level >= developer, () => false);
    this.mayPush.set(id, asked);
    return asked;
  }

  async isOutdated(number: number) {
    const { has_conflicts, detailed_merge_status } = await this.api<MergeRequest>("GET", `/merge_requests/${number}`);
    return has_conflicts === true || detailed_merge_status === "need_rebase";
  }

  async stateOf(number: number): Promise<RequestState> {
    const { state } = await this.api<MergeRequest>("GET", `/merge_requests/${number}`);
    return state === "merged" ? "merged" : state === "closed" ? "closed" : "open";
  }

  async merge(number: number, { sha, method, title }: { sha: string; method: MergeMethod; title: string }) {
    const path = `/merge_requests/${number}`;
    const request = await this.settled(path, sha);
    if (request.sha !== sha) throw new UserError("GitLab refused to merge: the merge request has other commits than the ones that agentx checked.");
    const obstacle = obstacles[request.detailed_merge_status ?? ""];
    if (obstacle) throw new UserError(`GitLab does not merge this yet: ${obstacle}. See ${request.web_url}`);
    const squash = method === "squash";
    // The request to merge can turn squashing on, but not off.
    if (request.squash !== squash) await this.api("PUT", path, { squash });
    const message = `${title} (!${number})`;
    // Whether there is also a merge commit is up to the project's settings.
    const merged = await this.api<MergeRequest>("PUT", `${path}/merge`, {
      sha,
      squash,
      ...(squash ? { squash_commit_message: message } : {}),
      ...(method === "merge" ? { merge_commit_message: message } : {}),
    }).catch((error: Error) => {
      if (!error.message.includes("HTTP 401")) throw error;
      throw new UserError(`Your GitLab account may not merge into ${request.target_branch}. Leave the merge request open for somebody who may.`);
    });
    if (merged.state !== "merged") throw new UserError(`GitLab did not merge this. See ${request.web_url}`);
  }

  /** GitLab looks at new commits in the background, so its answer can lag behind the push. */
  private async settled(path: string, sha: string): Promise<MergeRequest> {
    for (let look = 1; ; look++) {
      const request = await this.api<MergeRequest>("GET", path);
      if (look === 10 || (request.sha === sha && !unsettled.has(request.detailed_merge_status ?? ""))) return request;
      // It only takes a moment.
      await sleep(this.pause / 5);
    }
  }

  async deleteBranch(branch: string) {
    await this.api("DELETE", `/repository/branches/${encodeURIComponent(branch)}`);
  }
}

/** glab prints the whole answer, and then one line about what went wrong. */
const reasonIn = (output: string) => /^.*?glab: (.+)$/m.exec(output)?.[1] ?? output.trim().replace(/\s+/g, " ");

/** GitLab carries out lines such as "/approve" in a description. Agents write part of it, so these have to stay text. */
const withoutQuickActions = (text: string) => text.replace(/^(\s*)\//gm, "$1\\/");
