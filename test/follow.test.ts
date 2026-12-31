import { describe, expect, it, vi } from "vitest";
import type { Remark } from "../src/forges/forge.js";
import { followUp } from "../src/requests.js";
import { statusOf } from "../src/ui/format.js";
import { buildReport, FakeForge, good, pipelineFor, sampleRepo, ScriptedHost, ScriptedProvider, waits, workspaceFor, write } from "./helpers.js";

const remark = (id: string, text: string): Remark => ({ id, by: "sam", text, url: `https://github.com/test/sample/pull/1#${id}`, isTrusted: true });
const built = ({ cwd }: { cwd: string }) => {
  write(cwd, { "math.js": good });
  return buildReport;
};

describe("a pull request that somebody ends on the host", () => {
  it("is noticed while the user is asked, when it was merged", async () => {
    const sample = sampleRepo();
    const forge = new FakeForge(sample.origin);
    const host = new ScriptedHost({
      "Merge into": () => {
        forge.state = "merged";
        return waits;
      },
    });
    const { pipeline, run } = await pipelineFor(sample, { host, forge });
    await pipeline.start();
    expect(run.error).toBeUndefined();
    expect(run.stage).toBe("merged");
    // agentx has not merged anything itself.
    expect(forge.merges).toBe(0);
    expect(host.decisions.map(({ title }) => title)).toEqual(["Build this?", "Merge into main?"]);
    expect(host.lines.some((line) => line.includes("was merged on GitHub"))).toBe(true);
  });

  it("is noticed when agentx is opened again, and the run was waiting for the merge", async () => {
    const sample = sampleRepo();
    const forge = new FakeForge(sample.origin);
    // agentx is closed while the user is asked.
    const first = await pipelineFor(sample, {
      host: new ScriptedHost({
        "Merge into": () => {
          throw new Error("closed");
        },
      }),
      forge,
    });
    await first.pipeline.start();
    expect(first.run.stage).toBe("merge");
    forge.state = "merged";
    const again = await pipelineFor(sample, { run: await first.store.load(first.run.id), host: new ScriptedHost(), forge });
    await again.pipeline.start();
    expect(again.run.stage).toBe("merged");
    expect(forge.merges).toBe(0);
  });

  it("asks what to do when it was closed, and can finish without a merge", async () => {
    const sample = sampleRepo();
    const forge = new FakeForge(sample.origin);
    const host = new ScriptedHost({
      "Merge into": () => {
        forge.state = "closed";
        return waits;
      },
      "The pull request was closed": "leave",
    });
    const { pipeline, run } = await pipelineFor(sample, { host, forge });
    await pipeline.start();
    expect(run.stage).toBe("left-open");
    expect(run.pullRequest?.isClosed).toBe(true);
    expect(statusOf({ run, state: "idle" })).toBe("Pull request closed");
    expect(host.decisions.map(({ title }) => title)).toEqual(["Build this?", "Merge into main?", "The pull request was closed on GitHub. What now?"]);
  });

  it("can be opened again when it was closed", async () => {
    const sample = sampleRepo();
    const forge = new FakeForge(sample.origin);
    const host = new ScriptedHost({
      "Merge into": [
        () => {
          forge.state = "closed";
          return waits;
        },
        "merge",
      ],
      "The pull request was closed": () => {
        forge.state = "open";
        return "open";
      },
    });
    const { pipeline, run } = await pipelineFor(sample, { host, forge });
    await pipeline.start();
    expect(run.stage).toBe("merged");
    expect(forge.merges).toBe(1);
  });
});

describe("a request for changes", () => {
  it("is shown when the user is asked, also without a comment", async () => {
    const sample = sampleRepo();
    const forge = new FakeForge(sample.origin);
    forge.requested = ["sam"];
    const host = new ScriptedHost();
    const { pipeline } = await pipelineFor(sample, { host, forge });
    await pipeline.start();
    expect(host.decisions.at(-1)!.sections).toContainEqual({ title: "Asked for changes on GitHub, and has not approved since", items: ["sam"] });
  });

  it("takes the question back when somebody new asks for changes", async () => {
    const sample = sampleRepo();
    const forge = new FakeForge(sample.origin);
    const host = new ScriptedHost({
      "Merge into": [
        () => {
          forge.requested = ["sam"];
          return waits;
        },
        "merge",
      ],
    });
    const { pipeline, run } = await pipelineFor(sample, { host, forge });
    await pipeline.start();
    expect(run.stage).toBe("merged");
    expect(host.decisions.map(({ title }) => title)).toEqual(["Build this?", "Merge into main?", "Merge into main?"]);
    expect(host.decisions[1]!.sections?.map(({ title }) => title)).not.toContain("Asked for changes on GitHub, and has not approved since");
    expect(host.decisions[2]!.sections?.map(({ title }) => title)).toContain("Asked for changes on GitHub, and has not approved since");
  });
});

describe("what agentx finds out about a pull request that was left open", () => {
  const left = async () => {
    const sample = sampleRepo();
    const forge = new FakeForge(sample.origin);
    const { pipeline, run } = await pipelineFor(sample, { host: new ScriptedHost({ "Merge into": "leave" }), forge });
    await pipeline.start();
    expect(run.stage).toBe("left-open");
    return { sample, forge, run };
  };
  const look = (forge: FakeForge, hasNewBase = false) => async (run: Parameters<typeof followUp>[1]) => followUp(forge, run, async () => hasNewBase);

  it.each([
    ["merged", "merged"],
    ["closed", "closed"],
  ] as const)("is that it was %s", async (state, found) => {
    const { forge, run } = await left();
    forge.state = state;
    expect(await look(forge)(run)).toBe(found);
  });

  it("is new comments", async () => {
    const { forge, run } = await left();
    forge.written = [remark("comment-1", "Say what it does")];
    expect(await look(forge)(run)).toBe("comments");
  });

  it("is nothing for a comment that the builder has answered", async () => {
    const { forge, run } = await left();
    forge.written = [remark("comment-1", "Say what it does")];
    run.remarks = [{ ...remark("comment-1", "Say what it does"), answer: "Done." }];
    expect(await look(forge)(run)).toBeUndefined();
  });

  it.each([
    [true, true, "behind"],
    [true, false, undefined],
    [false, true, undefined],
  ])("is whether new commits are in the way: host says %s, git says %s", async (host, git, found) => {
    const { forge, run } = await left();
    forge.isOutdated = async () => host;
    expect(await look(forge, git)(run)).toBe(found);
  });

  it("is nothing when the host cannot be asked", async () => {
    const { forge, run } = await left();
    forge.stateOf = async () => {
      throw new Error("offline");
    };
    expect(await look(forge)(run)).toBeUndefined();
  });
});

describe("a run that was left open, on the screen", () => {
  const prepare = async (provider?: ScriptedProvider) => {
    const sample = sampleRepo();
    const forge = new FakeForge(sample.origin);
    const { pipeline, run, store } = await pipelineFor(sample, { host: new ScriptedHost({ "Merge into": "leave" }), forge });
    await pipeline.start();
    expect(run.stage).toBe("left-open");
    const screen = workspaceFor(sample, { provider, forge, followEvery: 0, follow: (one) => followUp(forge, one, async () => false) });
    await screen.workspace.refresh();
    return { ...screen, forge, id: run.id, store };
  };
  const stage = (screen: Awaited<ReturnType<typeof prepare>>) => screen.view(screen.id).run.stage;

  it("ends as merged when somebody merges the pull request", async () => {
    const screen = await prepare();
    screen.forge.state = "merged";
    await screen.workspace.takeHandovers();
    await vi.waitFor(() => expect(stage(screen)).toBe("merged"), 10_000);
    expect((await screen.store.load(screen.id)).stage).toBe("merged");
    await screen.workspace.close();
  });

  it("is marked as closed when somebody closes it, and not looked at again", async () => {
    const screen = await prepare();
    screen.forge.state = "closed";
    await screen.workspace.takeHandovers();
    await vi.waitFor(() => expect(screen.view(screen.id).run.pullRequest?.isClosed).toBe(true), 10_000);
    expect(stage(screen)).toBe("left-open");
    const looks = vi.spyOn(screen.forge, "stateOf");
    await screen.workspace.takeHandovers();
    expect(looks).not.toHaveBeenCalled();
    await screen.workspace.close();
  });

  it("is taken up again for a comment, and asks before it merges", async () => {
    const provider = new ScriptedProvider({ builder: [() => ({ ...buildReport, summary: "Added what it does." })] });
    const screen = await prepare(provider);
    screen.forge.written = [remark("comment-1", "Say what it does")];
    await screen.workspace.takeHandovers();
    await vi.waitFor(() => expect(screen.decision(screen.id)?.title).toBe("Merge into main?"), 30_000);
    const { run } = screen.view(screen.id);
    expect(run.reopened).toBeUndefined();
    expect(run.remarks).toEqual([expect.objectContaining({ id: "comment-1", answer: "Added what it does." })]);
    expect(provider.prompt("builder", 0)).toContain("Say what it does");
    // Nothing was merged without the user.
    expect(screen.forge.merges).toBe(0);
    screen.answer(screen.id, "merge");
    await vi.waitFor(() => expect(stage(screen)).toBe("merged"), 20_000);
    await screen.workspace.close();
  });
});
