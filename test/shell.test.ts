import { existsSync, mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, it } from "vitest";
import { parseConfig } from "../src/config.js";
import { remotesOf } from "../src/git.js";
import { git, sampleRepo } from "./helpers.js";
import { CommandRunner, isSecretVariable, run, sandboxPolicy, sandboxProblem, stopSandbox, wrapForAgent } from "../src/shell.js";

afterAll(stopSandbox);

// A sandbox cannot start inside another one.
const cannotStart = sandboxProblem() !== undefined || process.env.SANDBOX_RUNTIME !== undefined;

it.skipIf(cannotStart)("gives commands a temporary folder of the run's own", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "agentx-it's-")));
  const policy = await sandboxPolicy(parseConfig({ sandbox: { enabled: true } }), join(root, "run"));
  // A compiler makes such a file when it builds C code, also for a package in another language.
  const command = 'file=$(mktemp "$TMPDIR/object-XXXXXX") && echo "$file"';
  const { exitCode, output } = await new CommandRunner(root, policy).sandboxed(command, AbortSignal.timeout(30_000));
  expect(output).toContain(join(policy.temp, "object-"));
  expect(exitCode).toBe(0);
});

it("runs commands as always without the sandbox, but lets them push only to a folder", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "agentx-test-")));
  const policy = await sandboxPolicy(parseConfig({}), join(root, "run"));
  expect(policy.enabled).toBe(false);
  git(root, "init", "--quiet");
  git(root, "init", "--quiet", "--bare", "other.git");
  const { output } = await new CommandRunner(root, policy).sandboxed(
    'touch ../$(basename "$PWD").made && echo made; for url in https://example.com/a git@work:a/b ssh://git@example.com/a "$PWD/other.git"; do git remote add r "$url"; git remote get-url --push r; git remote remove r; done; echo "$GH_CONFIG_DIR"',
    AbortSignal.timeout(30_000),
  );
  expect(output.trim().split("\n")).toEqual([
    "made",
    "agentx-pushes-after-approval://example.com/a",
    "agentx-pushes-after-approval://work:a/b",
    "agentx-pushes-after-approval://git@example.com/a",
    join(root, "other.git"),
    join(root, "run", "cache", "signed-out"),
  ]);
});

it("also stops a push to a remote that starts with a name of the user's own", async () => {
  const { repo, root, origin } = sampleRepo();
  git(repo, "remote", "add", "alias", "work:a/b");
  git(repo, "remote", "add", "two", "https://example.com/a");
  git(repo, "remote", "set-url", "--push", "two", "me@example.com:a/b");
  const policy = await sandboxPolicy(parseConfig({}), join(root, "run"), await remotesOf(repo));
  const { output } = await new CommandRunner(repo, policy).sandboxed("for name in origin alias two; do git remote get-url --push $name; done; git remote get-url alias", AbortSignal.timeout(30_000));
  expect(output.trim().split("\n")).toEqual([origin, "agentx-pushes-after-approval://", "agentx-pushes-after-approval://", "work:a/b"]);
});

it("knows the usual names of variables with a secret in them", () => {
  const secret = ["GH_TOKEN", "TOKEN", "STRIPE_API_KEY", "APIKEY", "DB_PASSWD", "DEPLOY_PAT", "SIGNING_PRIVATE_KEY", "S3_SECRET_KEY", "SSH_PASSPHRASE", "npm_config__authToken", "REGISTRY_CREDENTIALS", "PGPASSWORD", "MYSQL_PWD", "COMPOSER_AUTH", "DOCKER_AUTH_CONFIG", "SENTRY_DSN", "BUNDLE_GITHUB__COM", "MYSECRET"];
  const harmless = ["PATH", "HOME", "PWD", "OLDPWD", "XDG_CONFIG_DIRS", "KEYBOARD", "TOKENS_PER_RUN", "COMPAT", "GIT_CONFIG_KEY_0", "SSH_AUTH_SOCK", "npm_config_registry"];
  expect([...secret, ...harmless].filter(isSecretVariable)).toEqual(secret);
});

it.skipIf(cannotStart)("does not let a command lead git to other settings", async () => {
  const { repo, root } = sampleRepo();
  const cwd = join(root, "work");
  git(repo, "worktree", "add", "--quiet", cwd);
  const policy = await sandboxPolicy(parseConfig({ sandbox: { enabled: true } }), join(root, "run"));
  const { output } = await new CommandRunner(cwd, policy).sandboxed("touch made; echo gitdir: /tmp > .git; mv .git moved; rm -f .git; git status --short", AbortSignal.timeout(30_000));
  expect(output).toContain("?? made");
  expect(git(cwd, "rev-parse", "--git-common-dir")).toBe(join(repo, ".git"));
});

it.skipIf(cannotStart)("opens a domain only to the project that allows it", async () => {
  const visit = async (allowedDomains: string[]) => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "agentx-test-")));
    const policy = await sandboxPolicy(parseConfig({ sandbox: { enabled: true, allowedDomains } }), join(root, "run"));
    // Nothing is there, so an allowed visit fails too, but not because of the sandbox.
    return (await new CommandRunner(root, policy).sandboxed("curl -s -m 10 http://one.invalid/", AbortSignal.timeout(30_000))).output;
  };
  const [allowed, other] = await Promise.all([visit(["one.invalid"]), visit([])]);
  expect(allowed).not.toContain("blocked by network allowlist");
  expect(other).toContain("blocked by network allowlist");
});

it.skipIf(cannotStart)("limits a program that an AI tool starts for an agent, and keeps the tool's keys from it", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "agentx-it's-")));
  const policy = await sandboxPolicy(parseConfig({ sandbox: { enabled: true } }), join(root, "run"));
  const cwd = join(root, "run");
  process.env.EXAMPLE_API_KEY = "key-1";
  const { command, release } = await wrapForAgent('echo "key=[$EXAMPLE_API_KEY] $CONTEXT_MODE_DATA_DIR"; touch inside; touch ../outside', cwd, policy, AbortSignal.timeout(30_000));
  // The tool hands on everything it has.
  const { output } = await run("/bin/sh", ["-c", command], { cwd, env: process.env }).finally(release);
  delete process.env.EXAMPLE_API_KEY;
  expect(output).toContain(`key=[] ${join(root, "run", "cache", "context-mode")}`);
  expect(existsSync(join(root, "run", "inside"))).toBe(true);
  expect(existsSync(join(root, "outside"))).toBe(false);
});
