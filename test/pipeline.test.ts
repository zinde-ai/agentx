import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { pageOf } from "../src/history.js";
import { statusOf } from "../src/ui/format.js";
import {
  acceptanceTest,
  bad,
  buildReport,
  FakeForge,
  git,
  good,
  pipelineFor,
  sampleRepo,
  ScriptedHost,
  ScriptedProvider,
  spec,
  testReport,
  write,
} from "./helpers.js";

const build = (files: Record<string, string>, report = buildReport) => ({ cwd }: { cwd: string }) => {
  write(cwd, files);
  return report;
};

describe("a run", () => {
  it("goes from an idea to a merged change", async () => {
    const sample = sampleRepo();
    const forge = new FakeForge(sample.origin);
    const { pipeline, run, store } = await pipelineFor(sample, { forge });
    await pipeline.start();

    expect(run.error).toBeUndefined();
    expect(run.stage).toBe("merged");
    expect(run.gates.tests).toEqual({ status: "passed", evidence: "2 tests passed" });
    expect(run.gates.acceptance).toEqual({ status: "passed", evidence: "1 of 1 criteria met" });
    expect(run.gates.review!.status).toBe("passed");
    expect(git(sample.origin, "show", "main:math.js")).toContain("multiply");
    expect(git(sample.origin, "show", "main:test/multiply.test.js")).toContain("multiplies");
    expect(forge.body).toContain("- [x] multiply(3, 4) returns 12");
    expect(Object.values(run.usage).map(({ agent }) => agent)).toEqual(["spec", "builder", "tester", "reviewer"]);
    // Nothing is left behind, and the user's checkout was not touched.
    expect(existsSync(run.worktree)).toBe(false);
    expect(git(sample.repo, "branch", "--list", "agentx/*")).toBe("");
    expect(git(sample.repo, "status", "--porcelain")).toBe("");
    expect((await store.load(run.id)).stage).toBe("merged");
  });

  it("passes on what the agent's AI tool asks, and the user's answer", async () => {
    const answers: unknown[] = [];
    const ask = (what: string, canRemember: boolean) => ({ what, why: "Your own Claude settings say so.", canRemember });
    const provider = new ScriptedProvider({
      builder: [
        async (task) => {
          answers.push(await task.onAsk!(ask("docker compose up", true)), await task.onAsk!(ask("rm -rf ../x", false)));
          return build({ "math.js": good })(task);
        },
      ],
    });
    const host = new ScriptedHost({ "Claude asks you": ["always", { id: "tell", text: "Leave it" }] });
    const { pipeline, run } = await pipelineFor(sampleRepo(), { provider, host });
    await pipeline.start();
    expect(run.stage).toBe("merged");
    expect(answers).toEqual([{ isAllowed: true, remember: true }, { isAllowed: false, text: "Leave it" }]);
    const [first, second] = host.decisions.filter(({ title }) => title === "Claude asks you: may the builder do this?");
    expect(first).toMatchObject({ asUser: "docker compose up", sections: [{ text: "Your own Claude settings say so." }] });
    expect([first, second].map((one) => one!.options.map(({ id }) => id))).toEqual([["allow", "always", "refuse", "tell"], ["allow", "refuse", "tell"]]);
  });

  it("interviews the user and takes changes to the spec", async () => {
    const question = { text: "Integers only?", options: ["Yes", "No"], why: "The other functions do the same." };
    const provider = new ScriptedProvider({
      spec: [() => ({ questions: [question], spec: null }), () => ({ spec }), () => ({ spec })],
    });
    const host = new ScriptedHost({
      "Integers only?": { id: "own", text: "Whole numbers and fractions" },
      "Build this?": [{ id: "change", text: "Also handle zero" }, "approve"],
    });
    const { pipeline, run } = await pipelineFor(sampleRepo(), { provider, host });
    await pipeline.start();
    expect(run.stage).toBe("merged");
    expect(host.decisions[0]!.options.map(({ recommended }) => recommended)).toEqual([{ why: question.why }, undefined, undefined]);
    expect(provider.prompt("spec", 1)).toContain("Whole numbers and fractions");
    expect(provider.prompt("spec", 2)).toContain("Also handle zero");
  });

  describe("when the spec agent cannot plan", () => {
    const why = "T298 is on hold until January 8, 2027.";

    it("shows its reason and goes on when the user says so", async () => {
      const provider = new ScriptedProvider({ spec: [() => ({ spec: null, blocked: why }), () => ({ spec })] });
      const host = new ScriptedHost({ "The spec agent cannot plan": "go", "Build this?": "approve" });
      const { pipeline, run } = await pipelineFor(sampleRepo(), { provider, host });
      await pipeline.start();
      expect(run.stage).toBe("merged");
      expect(host.decisions[0]).toMatchObject({ title: "The spec agent cannot plan this yet. Go on anyway?", body: why });
      expect(provider.prompt("spec", 1)).toContain(why);
      expect(provider.prompt("spec", 1)).toContain("Go on and plan it anyway");
    });

    it("hands the user's own words to the agent", async () => {
      const provider = new ScriptedProvider({ spec: [() => ({ spec: null, blocked: why }), () => ({ spec })] });
      const host = new ScriptedHost({ "The spec agent cannot plan": { id: "own", text: "The date is wrong. Plan it now." }, "Build this?": "approve" });
      const { pipeline } = await pipelineFor(sampleRepo(), { provider, host });
      await pipeline.start();
      expect(provider.prompt("spec", 1)).toContain("The date is wrong. Plan it now.");
    });

    it("stops with the reason when the user wants to wait", async () => {
      const provider = new ScriptedProvider({ spec: [() => ({ spec: null, blocked: why })] });
      const host = new ScriptedHost({ "The spec agent cannot plan": "wait" });
      const { pipeline, run } = await pipelineFor(sampleRepo(), { provider, host });
      await pipeline.start();
      expect(run.stage).toBe("spec");
      expect(run.error).toContain(why);
      expect(provider.count("spec")).toBe(1);
    });

    it("tells an agent that said nothing usable, once, before it bothers the user", async () => {
      const provider = new ScriptedProvider({ spec: [() => ({ spec: null }), () => ({ spec })] });
      const { pipeline, run } = await pipelineFor(sampleRepo(), { provider, host: new ScriptedHost({ "Build this?": "approve" }) });
      await pipeline.start();
      expect(run.stage).toBe("merged");
      expect(provider.prompt("spec", 1)).toContain("Your last answer had no spec");
    });

    it("still stops when the agent says nothing twice", async () => {
      const provider = new ScriptedProvider({ spec: [() => ({ spec: null })] });
      const { pipeline, run } = await pipelineFor(sampleRepo(), { provider });
      await pipeline.start();
      expect(run.error).toContain("neither a question nor a spec");
      expect(provider.count("spec")).toBe(2);
    });
  });

  it("starts from local commits that are not pushed, and says so", async () => {
    const sample = sampleRepo();
    write(sample.repo, { "local.txt": "local\n" });
    git(sample.repo, "add", "--all");
    git(sample.repo, "commit", "--quiet", "--message", "Local work");
    write(sample.repo, { "math.js": "dirty\n" });
    const host = new ScriptedHost({ "Build this?": "cancel" });
    const { pipeline, run } = await pipelineFor(sample, { host });
    await pipeline.start();
    expect(run.stage).toBe("cancelled");
    expect(run.baseSha).toBe(git(sample.repo, "rev-parse", "main"));
    expect(String(host.decisions[0]!.plan!.notes)).toContain("1 commit not on GitHub yet");
    expect(String(host.decisions[0]!.plan!.notes)).toContain("uncommitted changes are not part of this run");
    expect(git(sample.repo, "branch", "--list", "agentx/*")).toBe("");
  });

  it("starts from GitHub when the local branch is behind", async () => {
    const sample = sampleRepo();
    pushToMain(sample, { "new.txt": "new\n" });
    const { pipeline, run } = await pipelineFor(sample, { host: new ScriptedHost({ "Build this?": "cancel" }) });
    await pipeline.start();
    expect(run.baseSha).toBe(git(sample.origin, "rev-parse", "main"));
  });

  it("can leave the pull request open", async () => {
    const sample = sampleRepo();
    const host = new ScriptedHost({ "Merge into": "leave" });
    const { pipeline, run } = await pipelineFor(sample, { host });
    await pipeline.start();
    expect(run.stage).toBe("left-open");
    expect(git(sample.origin, "show", "main:math.js")).not.toContain("multiply");
    expect(git(sample.origin, "show", `${run.branch}:math.js`)).toContain("multiply");
    expect(statusOf({ run, state: "idle" })).toBe("Pull request left open");
  });

  it("speaks of merge requests in a project on GitLab", async () => {
    const sample = sampleRepo();
    git(sample.repo, "commit", "--allow-empty", "--quiet", "--message", "Local");
    const host = new ScriptedHost({ "Merge into": "leave" });
    const { pipeline, run } = await pipelineFor(sample, { host, forge: new FakeForge(sample.origin, "main", "GitLab") });
    await pipeline.start();
    expect(String(host.decisions[0]!.plan!.notes)).toContain("not on GitLab yet. They will be part of the merge request");
    expect(host.decisions.at(-1)!.options.at(-1)!.label).toBe("Leave the merge request open and finish here");
    expect(statusOf({ run, state: "idle" })).toBe("Merge request left open");
    expect(pageOf(run)).toContain("- Merge request: https://");
  });
});

describe("gates", () => {
  it("sends a failed build back with the reason, and keeps the acceptance tests as written", async () => {
    const provider = new ScriptedProvider({
      builder: [build({ "math.js": bad }), build({ "math.js": good, "test/multiply.test.js": "// removed\n" })],
      tester: [
        ({ cwd }) => {
          write(cwd, { "test/multiply.test.js": acceptanceTest });
          return { ...testReport, criteria: [{ id: "C1", met: false, evidence: "It returned 7" }] };
        },
        () => testReport,
      ],
    });
    const sample = sampleRepo();
    const { pipeline, run } = await pipelineFor(sample, { provider });
    await pipeline.start();
    expect(run.stage).toBe("merged");
    expect(run.attempt).toBe(2);
    expect(provider.prompt("builder", 1)).toContain("C1 is not met: It returned 7");
    expect(git(sample.origin, "show", "main:test/multiply.test.js")).toBe(acceptanceTest.trim());
  });

  it("does not trust a tester that says all is well while the tests fail", async () => {
    const provider = new ScriptedProvider({
      builder: [build({ "math.js": bad }), build({ "math.js": good })],
      tester: [
        build({ "test/multiply.test.js": acceptanceTest }, testReport as never),
        () => ({ ...testReport, criteria: [{ id: "C1", met: false, evidence: "It returned 7" }] }),
        () => testReport,
      ],
    });
    const { pipeline, run } = await pipelineFor(sampleRepo(), { provider });
    await pipeline.start();
    expect(run.stage).toBe("merged");
    // First it has to say what is wrong, then the builder can fix it.
    expect(provider.calls.map(({ agent }) => agent).slice(1, 6)).toEqual(["builder", "tester", "tester", "builder", "tester"]);
    expect(provider.prompt("tester", 1)).toContain('"node --test" did not pass');
    expect(provider.count("reviewer")).toBe(1);
  });

  it("skips the tester while the existing tests fail", async () => {
    const provider = new ScriptedProvider({
      builder: [build({ "math.js": "export const add = () => 0;\n" }), build({ "math.js": good })],
    });
    const { pipeline, run } = await pipelineFor(sampleRepo(), { provider });
    await pipeline.start();
    expect(run.stage).toBe("merged");
    expect(provider.count("builder")).toBe(2);
    expect(provider.count("tester")).toBe(1);
  });

  it("undoes the tester's changes to product code", async () => {
    const provider = new ScriptedProvider({
      builder: [build({ "math.js": bad }), build({ "math.js": good })],
      tester: [
        ({ cwd }) => {
          write(cwd, { "test/multiply.test.js": acceptanceTest, "math.js": good, "sneaky.js": "1\n" });
          return testReport;
        },
        () => ({ ...testReport, criteria: [{ id: "C1", met: false, evidence: "It returned 7" }] }),
        () => testReport,
      ],
    });
    const sample = sampleRepo();
    const { pipeline, run } = await pipelineFor(sample, { provider });
    await pipeline.start();
    expect(provider.count("builder")).toBe(2); // The tester's fix did not count.
    expect(provider.prompt("tester", 1)).toContain("agentx undid your changes to math.js, sneaky.js");
    expect(git(sample.origin, "ls-tree", "-r", "--name-only", "main")).not.toContain("sneaky.js");
  });

  it("asks the user after five retries, and passes their guidance on", async () => {
    const provider = new ScriptedProvider({
      reviewer: [
        ...Array(6).fill(() => ({ summary: "No", findings: [{ severity: "blocking", location: "math.js:2", problem: "Overflows" }] })),
        () => ({ summary: "Fine", findings: [] }),
      ],
      builder: [1, 2, 3, 4, 5, 6, 7].map((n) => build({ "math.js": `${good}// ${n}\n` })),
    });
    const host = new ScriptedHost({ "Still not right after 5 retries": { id: "guide", text: "Use BigInt" } });
    const { pipeline, run } = await pipelineFor(sampleRepo(), { provider, host });
    await pipeline.start();
    expect(run.stage).toBe("merged");
    expect(provider.count("builder")).toBe(7);
    expect(provider.prompt("builder", 1)).toContain("math.js:2: Overflows");
    expect(provider.prompt("builder", 6)).toContain("Use BigInt");
    expect(provider.prompt("reviewer", 6)).toContain("Use BigInt");
  });

  it("asks before a new dependency, even one the builder did not report", async () => {
    const withPackage = JSON.stringify({ name: "sample", type: "module", dependencies: { lodash: "4" } });
    const provider = new ScriptedProvider({
      builder: [
        build({ "math.js": good, "package.json": withPackage }),
        build({ "package.json": JSON.stringify({ name: "sample", type: "module" }) }),
      ],
    });
    const host = new ScriptedHost({ "The builder wants to add": "refuse" });
    const { pipeline, run } = await pipelineFor(sampleRepo(), { provider, host });
    await pipeline.start();
    expect(run.stage).toBe("merged");
    expect(host.decisions.find(({ title }) => title.startsWith("The builder wants"))!.body).toBe("- lodash");
    expect(provider.prompt("builder", 1)).toContain("The user refused these additions: lodash");
  });

  it("warns about a repository without tests, and uses the tester's command", async () => {
    const provider = new ScriptedProvider({ spec: [() => ({ spec: { ...spec, testCommand: null } })] });
    const host = new ScriptedHost();
    const sample = sampleRepo({ "math.js": "export const add = (a, b) => a + b;\n", "package.json": '{"type":"module"}' });
    const { pipeline, run } = await pipelineFor(sample, { provider, host });
    await pipeline.start();
    expect(String(host.decisions[0]!.plan!.notes)).toContain("This repository has no tests");
    expect(run.stage).toBe("merged");
    expect(run.gates.tests!.evidence).toBe("1 test passed");
  });

  it("leaves files made by the setup command out of the change", async () => {
    const provider = new ScriptedProvider({
      spec: [() => ({ spec: { ...spec, setupCommand: "mkdir deps && echo x > deps/x && echo // >> math.js" } })],
    });
    const sample = sampleRepo();
    const { pipeline, run } = await pipelineFor(sample, { provider });
    await pipeline.start();
    expect(run.error).toBeUndefined();
    expect(git(sample.origin, "ls-tree", "-r", "--name-only", "main")).not.toContain("deps");
  });
});

describe("the merge", () => {
  it("tests again on top of commits that arrived during the run", async () => {
    const sample = sampleRepo();
    const host = new ScriptedHost({
      "Build this?": () => {
        pushToMain(sample, { "other.txt": "other\n" });
        return "approve";
      },
    });
    const { pipeline, run } = await pipelineFor(sample, { host });
    await pipeline.start();
    expect(run.stage).toBe("merged");
    expect(host.lines.filter((line) => line === "Running node --test")).toHaveLength(3);
    expect(git(sample.origin, "ls-tree", "-r", "--name-only", "main")).toContain("other.txt");
  });

  it("has the user's own commands pass again on top of them, and tells them about the run", async () => {
    const sample = sampleRepo();
    const provider = new ScriptedProvider();
    const host = new ScriptedHost({
      "Build this?": () => {
        pushToMain(sample, { "other.txt": "other\n" });
        return "approve";
      },
    });
    // Fails on the combination alone, until the builder has done something about it.
    const lint = 'echo "about $AGENTX_TITLE on $AGENTX_BRANCH"; git merge-base --is-ancestor "$AGENTX_BASE" HEAD && if test -e other.txt; then grep fixed math.js; fi';
    const config = { sandbox: { enabled: false }, checks: [{ name: "Lint", command: lint }, { name: "Size", command: "true", after: "review" }] };
    const { pipeline, run } = await pipelineFor(sample, { provider, host, config });
    await pipeline.start();
    expect(run.error).toBeUndefined();
    expect(run.stage).toBe("merged");
    expect(provider.count("builder")).toBe(2);
    expect(provider.prompt("builder", 1)).toContain(`about ${spec.title} on ${run.branch}`);
    expect(host.lines.filter((line) => line === `Running ${lint}`)).toHaveLength(3);
    // Nobody pays for another review of what was reviewed.
    expect(provider.count("reviewer")).toBe(1);
    expect(run.gates).toMatchObject({ lint: { status: "passed" }, size: { status: "passed" }, tests: { status: "passed" } });
  });

  it("lets the user ask for a change after seeing the result", async () => {
    const provider = new ScriptedProvider();
    const host = new ScriptedHost({ "Merge into": [{ id: "change", text: "Rename it to times" }, "merge"] });
    const { pipeline, run } = await pipelineFor(sampleRepo(), { provider, host });
    await pipeline.start();
    expect(run.stage).toBe("merged");
    expect(provider.prompt("builder", 1)).toContain("Rename it to times");
    expect(provider.prompt("tester", 1)).toContain("Rename it to times");
  });
});

describe("resuming", () => {
  it("repeats only the stage that was interrupted", async () => {
    const sample = sampleRepo();
    const abort = new AbortController();
    const interrupted = new ScriptedProvider({
      tester: [
        ({ cwd }) => {
          write(cwd, { "math.js": "half done", "junk.js": "junk" });
          abort.abort(new Error("Paused by the user"));
          throw abort.signal.reason;
        },
      ],
    });
    const first = await pipelineFor(sample, { provider: interrupted, signal: abort.signal });
    await first.pipeline.start();
    expect(first.run.error).toBeUndefined();

    const saved = await first.store.load(first.run.id);
    expect(saved.stage).toBe("test");
    const provider = new ScriptedProvider();
    const second = await pipelineFor(sample, { run: saved, provider });
    await second.pipeline.start();
    expect(second.run.error).toBeUndefined();
    expect(second.run.stage).toBe("merged");
    expect(provider.calls.map(({ agent }) => agent)).toEqual(["tester", "reviewer"]);
    expect(git(sample.origin, "ls-tree", "-r", "--name-only", "main")).not.toContain("junk.js");
  });

  it("refuses to open a run twice", async () => {
    const { store, run } = await pipelineFor(sampleRepo());
    const unlock = await store.lock(run.id);
    await expect(store.lock(run.id)).rejects.toThrow("already open");
    await unlock();
    await (await store.lock(run.id))();
  });
});

function pushToMain(sample: { root: string; origin: string }, files: Record<string, string>) {
  const other = `${sample.root}/other`;
  git(sample.root, "clone", "--quiet", sample.origin, other);
  write(other, files);
  git(other, "add", "--all");
  git(other, "-c", "user.name=Other", "-c", "user.email=other@example.com", "commit", "--quiet", "--message", "Other work");
  git(other, "push", "--quiet", "origin", "main");
}
