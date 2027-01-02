import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { parseConfig } from "../src/config.js";
import { findForge } from "../src/forges/find.js";
import { UserError } from "../src/types.js";
import { GitHub } from "../src/forges/github.js";
import { GitLab } from "../src/forges/gitlab.js";

/** Stands in for ssh, and knows the names of an SSH settings file. */
const ssh = `#!/bin/sh
[ "$1" = -G ] || exit 1
case "$2" in
  *githubp) echo "hostname github.com";;
  *gitlab.com-work) echo "hostname gitlab.com";;
  *work) echo "hostname gitlab.example.com";;
  *gitlab.internal) echo "hostname 10.0.0.5";;
  *) echo "hostname \${2#*@}";;
esac
`;

/** Stands in for glab: notes each request, and gives the answers that a test prepared for it. */
const glab = `#!/usr/bin/env node
const { appendFileSync, readFileSync, writeFileSync } = require("node:fs");
const args = process.argv.slice(2);
const after = (name) => args[args.indexOf(name) + 1];
const request = after("--method") + " " + args.at(-1).replace(/^projects\\/[^/]+/, "");
const body = args.includes("--input") ? JSON.parse(readFileSync(0, "utf8")) : undefined;
appendFileSync(__dirname + "/requests", JSON.stringify({ request, server: after("--hostname"), project: args.at(-1).split("/")[1], body }) + "\\n");
const answers = JSON.parse(readFileSync(__dirname + "/answers", "utf8"));
const list = answers[request];
if (!list) throw new Error("Unexpected request: " + request);
const isLeft = list.length > 1;
const answer = isLeft ? list.shift() : list[0];
// Only when it changed. Writing the file empties it for a moment, and a request beside this one would read nothing.
if (isLeft) writeFileSync(__dirname + "/answers", JSON.stringify(answers));
if (typeof answer === "string") {
  process.stdout.write(JSON.stringify({ message: answer }));
  process.stderr.write("glab: " + answer + "\\n");
  process.exit(1);
}
process.stdout.write(answer ? JSON.stringify(answer) : "");
`;

// One after the other, because they share the PATH.
let bin: string;
beforeEach(async () => {
  bin = await mkdtemp(join(tmpdir(), "agentx-bin-"));
  await writeFile(join(bin, "gh"), "#!/bin/sh\necho 'gh: Not Found (HTTP 404)' >&2\nexit 1\n", { mode: 0o755 });
  await writeFile(join(bin, "ssh"), ssh, { mode: 0o755 });
  await writeFile(join(bin, "glab"), glab, { mode: 0o755 });
  vi.stubEnv("PATH", `${bin}:${process.env.PATH}`);
  return async () => {
    vi.unstubAllEnvs();
    await rm(bin, { recursive: true });
  };
});

describe("the address of origin", { concurrent: false }, () => {
  it.each([
    "git@github.com:me/app.git",
    "https://github.com/me/app",
    "ssh://git@github.com/me/app.git",
    "git@githubp:me/app.git",
    "githubp:me/app",
    "ssh://git@githubp/me/app.git",
  ])("leads to GitHub from %s", async (url) => expect(await findForge(url)).toEqual(new GitHub("me", "app")));

  it.each([
    ["git@gitlab.com:me/app.git", "gitlab.com", "me/app"],
    ["https://oauth2:secret@gitlab.com/team/web/app.git", "gitlab.com", "team/web/app"],
    ["ssh://git@altssh.gitlab.com:443/me/app.git", "gitlab.com", "me/app"],
    ["git@gitlab.com-work:me/app.git", "gitlab.com", "me/app"],
    ["git@work:me/app.git", "gitlab.example.com", "me/app"],
    ["https://gitlab.example.com:8443/me/app/", "gitlab.example.com", "me/app"],
    ["ssh://git@gitlab.internal:2222/team/app.git", "gitlab.internal", "team/app"],
  ])("leads to GitLab from %s", async (url, server, path) => {
    expect(await findForge(url)).toEqual(expect.objectContaining({ name: "GitLab", server, path }));
  });

  it("needs the setting for a GitLab server with another name", async () => {
    const url = "git@code.example.com:me/app.git";
    await expect(findForge(url)).rejects.toThrow('"gitlabServer": "git.example.com"');
    const { gitlabServer } = parseConfig({ gitlabServer: "git.example.com" });
    expect(await findForge(url, gitlabServer)).toEqual(expect.objectContaining({ name: "GitLab", server: "git.example.com" }));
    expect(await findForge("git@github.com:me/app.git", gitlabServer)).toEqual(new GitHub("me", "app"));
    expect(() => parseConfig({ gitlabServer: "https://git.example.com" })).toThrow("only the server's name");
  });

  it.each(["git@notgithub.com:me/app.git", "git@notgitlab.com:me/app.git", "https://githubp/me/app", "https://github.com/me/app/more", "/srv/app.git"])(
    "is refused when it is %s",
    async (url) => expect(findForge(url)).rejects.toThrow("agentx works with GitHub and GitLab"),
  );

  it("is shown without the credentials in it", async () => {
    await expect(findForge("https://user:hunter2@example.com/me/app")).rejects.toThrow(/^(?!.*hunter2).*example\.com/);
  });
});

it("says so when gh is signed in to an account that cannot see the repository", { concurrent: false }, async () => {
  await expect(new GitHub("me", "app").check()).rejects.toThrow(/cannot find me\/app.*gh auth switch/);
});

/** Stands in for gh, with an answer for each path. Its lists are all on one page. */
const gh = `#!/usr/bin/env node
const path = process.argv[5].replace("repos/me/app", "");
const answer = JSON.parse(require("node:fs").readFileSync(__dirname + "/answers", "utf8"))[path];
if (answer === undefined) {
  process.stderr.write("gh: Not Found (HTTP 404) " + path + "\\n");
  process.exit(1);
}
process.stdout.write(typeof answer === "string" ? answer : JSON.stringify(answer));
`;

describe("GitHub", { concurrent: false }, () => {
  const answer = async (answers: Record<string, unknown>) => {
    await writeFile(join(bin, "gh"), gh, { mode: 0o755 });
    await writeFile(join(bin, "answers"), JSON.stringify(answers));
    return new GitHub("me", "app", 0);
  };
  const run = (id: number, name: string, conclusion: string | null, status = "completed", suite = 1) => ({
    id, name, status, conclusion, html_url: `https://github.com/run/${id}`, output: { title: null, summary: null }, app: { slug: "github-actions" }, check_suite: { id: suite },
  });
  const suite = (id: number, status: string, count: number, slug = "github-actions") => ({ id, status, latest_check_runs_count: count, app: { slug, name: slug } });
  const checksWith = (check_runs: unknown[], check_suites: unknown[], statuses: unknown[] = []) =>
    answer({ "/commits/abc/check-runs": { check_runs }, "/commits/abc/check-suites": { check_suites }, "/commits/abc/status": { statuses } });

  it.each([
    ["dirty", true],
    ["behind", true],
    ["clean", false],
    ["blocked", false],
    ["unknown", false],
  ])("knows whether new commits are in the way when a pull request is %s", async (mergeable_state, isOutdated) => {
    const github = await answer({ "/pulls/7": { mergeable_state } });
    expect(await github.isOutdated(7)).toBe(isOutdated);
  });

  it("asks again while GitHub is still finding out whether new commits are in the way", async () => {
    // It answers "unknown" the first time.
    const script = `#!/bin/sh\nif [ -e ${bin}/asked ]; then echo '{"mergeable_state":"dirty"}'; else touch ${bin}/asked; echo '{"mergeable_state":"unknown"}'; fi\n`;
    await writeFile(join(bin, "gh"), script, { mode: 0o755 });
    expect(await new GitHub("me", "app", 0).isOutdated(7)).toBe(true);
  });

  it.each([
    ["the status", { message: "Pull Request has merge conflicts", documentation_url: "https://docs.github.com", status: "405" }, "Pull Request has merge conflicts (HTTP 405)", "Pull Request has merge conflicts (HTTP 405)"],
    ["the details", { message: "Validation Failed", errors: [{ code: "custom", message: "No commits between main and main" }, "Too many"] }, "Validation Failed (HTTP 422)", "Validation Failed (HTTP 422). No commits between main and main. Too many"],
  ])("gives the reason for a refusal in plain words, with %s", async (_name, body, said, reason) => {
    await writeFile(join(bin, "gh"), `#!/bin/sh\nprintf '%s' '${JSON.stringify(body)}'\necho 'gh: ${said}' >&2\nexit 1\n`, { mode: 0o755 });
    const merge = new GitHub("me", "app").merge(7, { sha: "abc", method: "squash", title: "Add CSV" });
    await expect(merge).rejects.toThrow(new UserError(`GitHub refused the request: ${reason}`));
  });

  it("says what gh says when it cannot reach GitHub", async () => {
    await writeFile(join(bin, "gh"), "#!/bin/sh\necho 'error connecting to api.github.com' >&2\nexit 1\n", { mode: 0o755 });
    await expect(new GitHub("me", "app").isOutdated(7)).rejects.toThrow(/^GitHub refused the request: error connecting to api\.github\.com$/);
  });

  it("tells how each check went, and leaves out what the project skips", async () => {
    const github = await checksWith(
      [run(1, "lint", "success"), run(2, "test", "failure"), run(3, "docs", "skipped"), run(4, "deploy", "cancelled"), run(5, "slow", null, "in_progress")],
      [suite(1, "in_progress", 5), suite(2, "queued", 0, "claude")],
      [{ context: "ci/other", state: "error", description: "No machine", target_url: null }],
    );
    expect((await github.checks("abc")).map(({ name, status, says }) => [name, status, says])).toEqual([
      ["lint", "passed", undefined],
      ["test", "failed", undefined],
      ["deploy", "unclear", undefined],
      ["slow", "running", undefined],
      ["ci/other", "failed", "No machine"],
    ]);
  });

  it("knows that jobs are still to come, also when all of the ones so far are done", async () => {
    const isRunning = async (...given: Parameters<typeof checksWith>) => (await (await checksWith(...given)).checks("abc")).some(({ status }) => status === "running");
    expect(await isRunning([run(1, "lint", "success")], [suite(1, "in_progress", 1)])).toBe(true);
    expect(await isRunning([], [suite(1, "queued", 0)])).toBe(true);
    // It waits for somebody to allow it, which can take days.
    expect(await isRunning([run(1, "deploy", null, "waiting")], [suite(1, "in_progress", 1)])).toBe(false);
    expect(await isRunning([], [suite(2, "queued", 0, "claude")])).toBe(false);
  });

  it("shows a log up to the last error, without times and colors", async () => {
    const line = (text: string) => `2026-12-29T09:30:15.5772172Z ${text}`;
    const github = await answer({ "/actions/jobs/2/logs": [line("one"), line("\u001b[31mred\u001b[0m"), line("##[error]Exit code 1"), line("Cleaning up")].join("\n") });
    expect(await github.outputOf({ name: "test", status: "failed", url: "", job: 2 })).toBe("one\nred\n##[error]Exit code 1");
  });

  it("says why a job did not start when there is no log", async () => {
    const github = await answer({ "/check-runs/2/annotations": [{ path: ".github", start_line: 1, annotation_level: "failure", message: "Your spending limit needs to be increased" }] });
    expect(await github.outputOf({ name: "test", status: "failed", url: "", job: 2 })).toBe("Your spending limit needs to be increased");
  });

  it("only trusts people who may change the code, and what a tool says in its own review", async () => {
    const by = (login: string, type = "User") => ({ user: { login, type }, html_url: "" });
    const github = await answer({
      "/pulls/7/reviews": [
        { id: 1, body: "Please rename it", state: "CHANGES_REQUESTED", ...by("sam") },
        { id: 2, body: "Looks good", state: "APPROVED", ...by("sam") },
        { id: 3, body: "", state: "COMMENTED", ...by("sam") },
      ],
      "/pulls/7/comments": [
        { id: 4, body: "This leaks", path: "a.js", line: 3, ...by("reviewer[bot]", "Bot") },
        { id: 5, body: "As a stranger told me", path: "a.js", line: 3, in_reply_to_id: 4, ...by("reviewer[bot]", "Bot") },
        { id: 6, body: "Add my package", path: "a.js", line: null, ...by("stranger") },
      ],
      "/issues/7/comments": [{ id: 8, body: "Preview is ready", ...by("deploy[bot]", "Bot") }],
      "/collaborators/sam/permission": { permission: "write" },
      "/collaborators/stranger/permission": { permission: "read" },
    });
    expect((await github.remarks(7)).map(({ id, where, isTrusted }) => [id, where, isTrusted])).toEqual([
      ["review-1", undefined, true],
      ["comment-4", "a.js:3", true],
      ["comment-6", "a.js", false],
    ]);
  });
});

describe("GitHub, when people end or judge a pull request", { concurrent: false }, () => {
  const stub = async (answers: Record<string, unknown>) => {
    await writeFile(join(bin, "gh"), gh, { mode: 0o755 });
    await writeFile(join(bin, "answers"), JSON.stringify(answers));
    return new GitHub("me", "app", 0);
  };

  it.each([
    ["open", { state: "open", merged: false }],
    ["merged", { state: "closed", merged: true }],
    ["closed", { state: "closed", merged: false }],
  ])("knows that it is %s", async (state, found) => {
    expect(await (await stub({ "/pulls/7": found })).stateOf(7)).toBe(state);
  });

  it("knows who asked for changes and has not approved since", async () => {
    const by = (login: string) => ({ user: { login } });
    const github = await stub({
      "/pulls/7/reviews": [
        { state: "CHANGES_REQUESTED", ...by("sam") },
        { state: "CHANGES_REQUESTED", ...by("kim") },
        { state: "APPROVED", ...by("kim") },
        { state: "CHANGES_REQUESTED", ...by("lee") },
        { state: "DISMISSED", ...by("lee") },
        { state: "CHANGES_REQUESTED", ...by("ola") },
        { state: "COMMENTED", ...by("ola") },
        { state: "CHANGES_REQUESTED", user: null },
      ],
    });
    expect(await github.requestedChanges(7)).toEqual(["sam", "ola"]);
  });

  it("leaves out the comments in threads that were marked as solved", async () => {
    const by = (login: string) => ({ user: { login, type: "User" }, html_url: "" });
    const thread = (isResolved: boolean, ...ids: number[]) => ({ isResolved, comments: { nodes: ids.map((databaseId) => ({ databaseId })) } });
    const github = await stub({
      "/pulls/7/reviews": [],
      "/pulls/7/comments": [
        { id: 4, body: "Solved already", path: "a.js", line: 3, ...by("sam") },
        { id: 5, body: "And my answer to it", path: "a.js", line: 3, in_reply_to_id: 4, ...by("sam") },
        { id: 6, body: "Still open", path: "b.js", line: 1, ...by("sam") },
      ],
      "/issues/7/comments": [],
      "/collaborators/sam/permission": { permission: "write" },
      graphql: { data: { repository: { pullRequest: { reviewThreads: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [thread(true, 4, 5), thread(false, 6)] } } } } },
    });
    expect((await github.remarks(7)).map(({ id }) => id)).toEqual(["comment-6"]);
  });

  it("reads all comments when GitHub cannot say which threads are solved", async () => {
    const by = (login: string) => ({ user: { login, type: "User" }, html_url: "" });
    const github = await stub({
      "/pulls/7/reviews": [],
      "/pulls/7/comments": [{ id: 4, body: "Maybe solved", path: "a.js", line: 3, ...by("sam") }],
      "/issues/7/comments": [],
      "/collaborators/sam/permission": { permission: "write" },
      graphql: "this is not what GraphQL says",
    });
    expect((await github.remarks(7)).map(({ id }) => id)).toEqual(["comment-4"]);
  });
});

describe("GitLab", { concurrent: false }, () => {
  const gitlab = new GitLab("gitlab.example.com", "team/web/app", 0);
  const options = { branch: "agentx/add-csv", base: "main", title: "Add CSV", body: "Adds it.\n\n/approve\n  /merge now\nIn src/a.ts" };
  const request = {
    iid: 7,
    web_url: "https://gitlab.example.com/team/web/app/-/merge_requests/7",
    source_project_id: 1,
    target_project_id: 1,
    target_branch: "main",
    state: "opened",
    sha: "abc",
    squash: true,
    detailed_merge_status: "mergeable",
  };
  const search = "GET /merge_requests?state=opened&source_branch=agentx%2Fadd-csv";
  const answer = (answers: Record<string, unknown[]>) => writeFile(join(bin, "answers"), JSON.stringify(answers));
  const requests = async () => (await readFile(join(bin, "requests"), "utf8")).trim().split("\n").map((line) => JSON.parse(line));

  it("opens a merge request, and lets no line of its text act as a command", async () => {
    await answer({ [search]: [[{ ...request, iid: 3, source_project_id: 2 }]], "POST /merge_requests": [request] });
    expect(await gitlab.openPullRequest(options)).toEqual({ number: 7, url: request.web_url });
    expect((await requests())[1]).toEqual({
      request: "POST /merge_requests",
      server: "gitlab.example.com",
      project: "team%2Fweb%2Fapp",
      body: {
        title: "Add CSV",
        description: "Adds it.\n\n\\/approve\n  \\/merge now\nIn src/a.ts",
        source_branch: "agentx/add-csv",
        target_branch: "main",
      },
    });
  });

  it("updates the merge request that is already open", async () => {
    await answer({ [search]: [[request]], "PUT /merge_requests/7": [request] });
    expect((await gitlab.openPullRequest(options)).number).toBe(7);
  });

  it.each([
    ["changed the same lines", { has_conflicts: true }, true],
    ["have to come in first", { detailed_merge_status: "need_rebase" }, true],
    ["are not in the way", { has_conflicts: false }, false],
  ])("knows when new commits %s", async (_name, found, isOutdated) => {
    await answer({ "GET /merge_requests/7": [{ ...request, ...found }] });
    expect(await gitlab.isOutdated(7)).toBe(isOutdated);
  });

  it.each([
    ["opened", "open"],
    ["merged", "merged"],
    ["closed", "closed"],
  ])("knows that a merge request is %s", async (state, found) => {
    await answer({ "GET /merge_requests/7": [{ ...request, state }] });
    expect(await gitlab.stateOf(7)).toBe(found);
  });

  it("waits until GitLab has seen the commit, and then merges exactly that one", async () => {
    await answer({
      "GET /merge_requests/7": [{ ...request, sha: "old" }, { ...request, detailed_merge_status: "checking" }, request],
      "PUT /merge_requests/7/merge": [{ ...request, state: "merged" }],
    });
    await gitlab.merge(7, { sha: "abc", method: "squash", title: "Add CSV" });
    const all = await requests();
    expect(all).toHaveLength(4);
    expect(all.at(-1).body).toEqual({ sha: "abc", squash: true, squash_commit_message: "Add CSV (!7)" });
  });

  it("turns squashing off first when all commits are to be kept", async () => {
    await answer({
      "GET /merge_requests/7": [request],
      "PUT /merge_requests/7": [request],
      "PUT /merge_requests/7/merge": [{ ...request, state: "merged" }],
    });
    await gitlab.merge(7, { sha: "abc", method: "merge", title: "Add CSV" });
    expect((await requests()).slice(1).map(({ body }) => body)).toEqual([
      { squash: false },
      { sha: "abc", squash: false, merge_commit_message: "Add CSV (!7)" },
    ]);
  });

  it.each([
    ["a pipeline", { ...request, detailed_merge_status: "ci_still_running" }, {}, "its pipeline is still running"],
    ["new commits", { ...request, sha: "other" }, {}, "other commits"],
    ["a protected branch", request, "401 Unauthorized (HTTP 401)", "may not merge into main"],
    ["something else", request, "Branch cannot be merged (HTTP 422)", /^GitLab refused the request: Branch cannot be merged \(HTTP 422\)$/],
    ["an answer without a merge", request, request, "GitLab did not merge this"],
  ])("gives the reason when %s stops the merge", async (_name, found, merged, reason) => {
    await answer({ "GET /merge_requests/7": [found], "PUT /merge_requests/7/merge": [merged] });
    await expect(gitlab.merge(7, { sha: "abc", method: "squash", title: "Add CSV" })).rejects.toThrow(reason);
  });

  const job = (id: number, name: string, status: string, allow_failure = false) => ({ id, name, status, allow_failure, web_url: "" });
  const pipeline = { id: 5, sha: "abc", status: "failed", web_url: "https://gitlab.example.com/p/5" };
  const jobsOf = "GET /pipelines/5/jobs?per_page=100&page=1";

  it("tells how each job of the pipeline went", async () => {
    await answer({
      "GET /merge_requests/7": [{ ...request, head_pipeline: pipeline }],
      [jobsOf]: [[job(1, "lint", "success"), job(2, "test", "failed"), job(3, "audit", "failed", true), job(4, "deploy", "manual"), job(5, "old", "canceled")]],
    });
    expect((await gitlab.checks("abc", 7)).map(({ name, status }) => [name, status])).toEqual([["lint", "passed"], ["test", "failed"], ["audit", "passed"], ["old", "unclear"]]);
  });

  it("does not take the pipeline of an older commit for that of the newest", async () => {
    await answer({ "GET /merge_requests/7": [{ ...request, head_pipeline: { ...pipeline, sha: "old" } }], "GET /repository/commits/old": [{ parent_ids: ["older"] }] });
    expect(await gitlab.checks("abc", 7)).toEqual([]);
  });

  it("knows the pipeline that runs on a trial of the merge, and one that waits for another one", async () => {
    await answer({
      "GET /merge_requests/7": [{ ...request, head_pipeline: { ...pipeline, sha: "trial", status: "running" } }],
      "GET /repository/commits/trial": [{ parent_ids: ["main", "abc"] }],
      [jobsOf]: [[job(1, "lint", "success")]],
    });
    expect((await gitlab.checks("abc", 7)).map(({ name, status }) => [name, status])).toEqual([["lint", "passed"], ["Pipeline", "running"]]);
  });

  it("reads what is not solved yet, and only trusts people who may change the code", async () => {
    const note = (id: number, author: number, more: object = {}) => ({ id, body: `Note ${id}`, system: false, resolvable: true, resolved: false, author: { id: author, username: `user${author}` }, ...more });
    await answer({
      "GET /merge_requests/7": [request],
      "GET /merge_requests/7/discussions?per_page=100&page=1": [
        [{ notes: [note(1, 1, { position: { new_path: "a.js", new_line: 4 } })] }, { notes: [note(2, 1, { resolved: true })] }, { notes: [note(3, 1, { system: true }), note(4, 2, { resolvable: false })] }],
      ],
      "GET /members/all/1": [{ access_level: 40 }],
      "GET /members/all/2": ["404 Not found (HTTP 404)"],
    });
    expect(await gitlab.remarks(7)).toEqual([
      { id: "note-1", by: "user1", where: "a.js:4", text: "Note 1", url: `${request.web_url}#note_1`, isTrusted: true },
      { id: "note-4", by: "user2", text: "Note 4", url: `${request.web_url}#note_4`, isTrusted: false },
    ]);
  });

  it("removes the branch", async () => {
    await answer({ "DELETE /repository/branches/agentx%2Fadd-csv": [null] });
    await gitlab.deleteBranch("agentx/add-csv");
  });

  const access = (pushCode: boolean, mergeRequestsEnabled = true) => ({ mergeRequestsEnabled, userPermissions: { pushCode } });
  it.each([
    ["nobody is signed in", { currentUser: null, project: null }, "glab auth login --hostname gitlab.example.com"],
    ["the project cannot be found", { currentUser: { username: "me" }, project: null }, "as me, who cannot find team/web/app"],
    ["the user can only read", { currentUser: { username: "me" }, project: access(false) }, "cannot push to team/web/app"],
    ["merge requests are off", { currentUser: { username: "me" }, project: access(true, false) }, "turned off"],
  ])("does not start when %s", async (_name, data, reason) => {
    await answer({ "POST graphql": [{ data }] });
    await expect(gitlab.check()).rejects.toThrow(reason);
  });
  it("says where the project is when everything is fine", async () => {
    await answer({ "POST graphql": [{ data: { currentUser: { username: "me" }, project: access(true) } }] });
    expect(await gitlab.check()).toBe("team/web/app on gitlab.example.com. GitLab is still experimental in agentx.");
  });

  it("asks for glab when it is not installed", async () => {
    vi.stubEnv("PATH", "/nowhere");
    await expect(gitlab.check()).rejects.toThrow("needs the GitLab CLI");
  });
});
