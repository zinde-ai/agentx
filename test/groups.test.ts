import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { describePlace, partsText, passOn, placesIn } from "../src/coordinator.js";
import { entryOf, readEntry } from "../src/backlog.js";
import { groupOf, isBlocked, newGroupId, waitsOn } from "../src/groups.js";
import { newRun } from "../src/pipeline.js";
import { partsFrom, type Split } from "../src/split.js";
import type { Run } from "../src/types.js";
import { backlogOf } from "../src/ui/backlog.js";
import { nextIdea, type RunView } from "../src/workspace.js";
import { pass, questionsFor, sampleRepo, ScriptedProvider, workspaceFor } from "./helpers.js";

const until = (check: () => void) => vi.waitFor(check, { timeout: 20_000, interval: 20 });

const idea = (id: string, more: Partial<Run> = {}, state: RunView["state"] = "idle"): RunView => ({
  run: { ...newRun({ id, idea: `Idea ${id}`, repoRoot: "/repo", baseBranch: "main", home: "/home" }), isLater: true, ...more },
  state,
  activity: [],
});
const group = (...after: string[]) => ({ group: { id: "gift-cards-1a2b", title: "Sell gift cards", after } });

const split = (parts: Split["parts"], title = "Sell gift cards"): Split => ({ title, parts });
const part = (title: string, after: number[] = []) => ({ title, idea: `${title} in the shop`, after });

describe("the parts of a big intent", () => {
  it("are what the agent proposed, made safe", () => {
    expect(partsFrom(split([part("Store cards"), part("Add a checkout field", [1]), part("Add an admin page", [1, 2])]))).toEqual({
      title: "Sell gift cards",
      parts: [
        { title: "Store cards", idea: "Store cards in the shop", after: [] },
        { title: "Add a checkout field", idea: "Add a checkout field in the shop", after: [0] },
        { title: "Add an admin page", idea: "Add an admin page in the shop", after: [0, 1] },
      ],
    });
  });

  it("wait only for earlier parts that are there, and an empty part takes nobody's place", () => {
    const parts = [part("First", [1, 2, 3, 9]), { title: "Empty", idea: "  ", after: [] }, part("Third", [1, 2, 3, 3]), part("Fourth", [2])];
    expect(partsFrom(split(parts))!.parts.map(({ title, after }) => [title, after])).toEqual([
      ["First", []],
      ["Third", [0]],
      // The empty part is gone, so the second is the third now.
      ["Fourth", []],
    ]);
  });

  it("are one change, and not a group, when there is only one or no idea in them", () => {
    expect(partsFrom(split([part("Only")]))).toBeUndefined();
    expect(partsFrom(split([part("Only"), { title: "Empty", idea: "", after: [] }]))).toBeUndefined();
  });

  it("are at most eight, and the title of the whole is made safe", () => {
    const parts = Array.from({ length: 12 }, (_, at) => part(`Part ${at + 1}`, at > 0 ? [at] : []));
    const { title, parts: kept } = partsFrom(split(parts, "Sell\u001b[31m gift   cards."))!;
    expect(kept).toHaveLength(8);
    expect(title).toBe("Sell [31m gift cards");
  });

  it("get the group of the whole, and the ids of the runs that they wait for", () => {
    const ids = ["a-1", "b-2", "c-3"];
    expect(groupOf("Sell gift cards", [{ after: [] }, { after: [0] }, { after: [0, 1, 7] }], ids, "gift-1")).toEqual([
      { id: "gift-1", title: "Sell gift cards", after: [] },
      { id: "gift-1", title: "Sell gift cards", after: ["a-1"] },
      { id: "gift-1", title: "Sell gift cards", after: ["a-1", "b-2"] },
    ]);
    expect(newGroupId("Sell gift cards, please")).toMatch(/^sell-gift-cards-[0-9a-f]{4}$/);
  });
});

describe("an idea that waits for others", () => {
  const known = (stage: Run["stage"]) => [{ ...idea("a").run, stage }];

  it("is blocked until the ideas before it are merged, or gone", () => {
    const second = idea("b", group("a")).run;
    expect(waitsOn(second, known("build")).map(({ id }) => id)).toEqual(["a"]);
    expect(isBlocked(second, known("build"))).toBe(true);
    expect(isBlocked(second, known("merged"))).toBe(false);
    // Merged and taken out of the backlog, or deleted.
    expect(isBlocked(second, [])).toBe(false);
    // A cancelled one is not merged, so the user decides.
    expect(isBlocked(second, known("cancelled"))).toBe(true);
    // It cannot wait for itself.
    expect(isBlocked({ id: "b", group: { id: "g", title: "G", after: ["b"] } }, [idea("b").run])).toBe(false);
  });

  it("is not started by itself while it is blocked, and the next free one is", () => {
    const first = idea("a", { ...group(), createdAt: "2026-01-01" });
    const second = idea("b", { ...group("a"), createdAt: "2026-01-02" });
    const third = idea("c", { ...group("a"), createdAt: "2026-01-03" });
    const other = idea("d", { createdAt: "2026-01-04" });
    expect(nextIdea([first, second, third, other])?.id).toBe("a");
    // While the first one is built, nothing starts. Then those that waited are free, one after the other.
    const started = (stage: Run["stage"], state: RunView["state"]): RunView => ({ ...first, state, run: { ...first.run, isLater: undefined, stage } as Run });
    expect(nextIdea([started("build", "working"), second, third, other])).toBeUndefined();
    // Paused, it is still not merged, so what waits for it goes on waiting, and the idea without a group is next.
    expect(nextIdea([started("build", "idle"), second, third, other])?.id).toBe("d");
    expect(nextIdea([started("merged", "idle"), second, third, other])?.id).toBe("b");
    expect(nextIdea([second, other])?.id).toBe("b");
    // The first idea is blocked in turn by a later part, so the one without a group goes first.
    expect(nextIdea([idea("e", { ...group("f"), createdAt: "2026-01-01" }), idea("f", { ...group("e"), createdAt: "2026-01-02" }), other])?.id).toBe("d");
  });

  it("also waits for what somebody else works on", () => {
    const theirs = idea("a", { heldBy: "Sam", isLater: undefined, stage: "build" } as Partial<Run>, "elsewhere");
    const mine = idea("b", group("a"));
    expect(nextIdea([mine])?.id).toBe("b");
    expect(nextIdea([mine], [theirs])).toBeUndefined();
  });
});

describe("in the repository", () => {
  const run = (more: Partial<Run>) => idea("b", more).run;

  it("is an entry with the group and what it waits for, and comes back the same", () => {
    const text = entryOf(run({ title: "Add a checkout field", ...group("a", "c") }), "Ada");
    expect(text).toContain("group: gift-cards-1a2b\ngroupTitle: Sell gift cards\nafter:\n  - a\n  - c\n");
    expect(readEntry(text)).toMatchObject({ isLater: true, idea: "Idea b", group: { id: "gift-cards-1a2b", title: "Sell gift cards", after: ["a", "c"] } });
    expect(entryOf(run({}), "Ada")).not.toContain("group");
    // An idea that has started keeps its group, so that the others see where it belongs.
    expect(entryOf({ ...run(group("a")), isLater: undefined, stage: "build" } as Run, "Ada")).toContain("group: gift-cards-1a2b");
    expect(readEntry(entryOf({ ...run(group("a")), isLater: undefined, stage: "build" } as Run, "Ada"))!.group).toMatchObject({ id: "gift-cards-1a2b", after: ["a"] });
  });

  it("is read with care, because other people write there too", () => {
    const read = (header: string) => readEntry(`---\n${header}\n---\nSomething`)?.group;
    expect(read("group: g-1\ngroupTitle: Sell\nafter: [a, b, a]")).toEqual({ id: "g-1", title: "Sell", after: ["a", "b"] });
    expect(read("group: g-1")).toBeUndefined();
    expect(read("groupTitle: Sell")).toBeUndefined();
    expect(read("group: ../../etc\ngroupTitle: Sell")).toBeUndefined();
    expect(read("group: g-1\ngroupTitle: Sell\nafter: ['../x', 'a/b', 'README.md', ok]")).toEqual({ id: "g-1", title: "Sell", after: ["ok"] });
    expect(read(`group: g-1\ngroupTitle: Sell\nafter: [${Array.from({ length: 30 }, (_, at) => `i${at}`).join(", ")}]`)!.after).toHaveLength(10);
  });
});

describe("the backlog screen", () => {
  it("shows the ideas of a group together, each after the ones that it waits for", () => {
    const [c, b, a] = [idea("c", group("b")), idea("b", group("a")), idea("a", group())];
    const alone = idea("z");
    const rows = backlogOf([c, alone, b, a]);
    expect(rows.map(({ key }) => key)).toEqual(["a", "b", "c", "z"]);
    expect(rows.map(({ group: place }) => place && [place.place, place.of, place.waits])).toEqual([[1, 3, []], [2, 3, ["Idea a"]], [3, 3, ["Idea b"]], undefined]);
  });

  it("does not list what is merged as waited for", () => {
    const merged = { ...idea("a", group()), run: { ...idea("a", group()).run, stage: "merged" as const, isLater: undefined } };
    expect(backlogOf([merged, idea("b", group("a"))]).map(({ group: place }) => place?.waits)).toEqual([[]]);
  });
});

describe("a big intent that is typed", () => {
  const sample = () => sampleRepo();
  const intent = "Sell gift cards";
  const proposal = split([part("Store gift cards"), part("Add a checkout field", [1]), part("Add an admin page", [1])]);
  const scripted = (said: Split = proposal) => new ScriptedProvider({ coordinator: [() => pass(intent, { as: "split", project: "repo" })], splitter: [() => said] });

  it("goes to an agent that reads the project, and the user reads the ideas before they are kept", async () => {
    const { repo, home } = sample();
    const provider = scripted();
    const questions = questionsFor({ repo, home }, provider);
    const { turns, error } = await questions.settled(questions.ask(intent));
    expect(error).toBeUndefined();
    const { to } = turns[0]!.reply!.pass!;
    expect(turns[0]!.reply!.answer).toContain("in the order in which they can start:\n\n1. Store gift cards\n2. Add a checkout field (after 1)\n3. Add an admin page (after 1)");
    expect(to).toHaveLength(1);
    expect(to[0]).toMatchObject({ as: "split", path: repo, groupTitle: "Sell gift cards", parts: [{ title: "Store gift cards", after: [] }, { title: "Add a checkout field", after: [0] }, { title: "Add an admin page", after: [0] }] });
    expect(provider.calls.map(({ agent }) => agent)).toEqual(["coordinator", "splitter"]);
    const { task } = provider.calls[1]!;
    expect(task).toMatchObject({ cwd: repo, tools: [] });
    expect(task.instructions).toContain("at most 7 words");
    expect(task.prompt).toContain(`The user wants:\n${intent}`);
    expect(describePlace(to[0]!, undefined, true)).toBe("Split it into 3 ideas for the backlog, as a group");
    expect(partsText(to[0]!.parts!)).toBe("1. Store gift cards\n2. Add a checkout field (after 1)\n3. Add an admin page (after 1)");
  });

  it("is kept in the backlog as a group, and nothing starts", async () => {
    const sample = sampleRepo();
    const questions = questionsFor(sample, scripted());
    const { turns } = await questions.settled(questions.ask(intent));
    const work = turns[0]!.reply!.pass!;
    const { workspace, view } = workspaceFor(sample);
    const { id, told } = await passOn(workspace, work.to[0]!, work);
    expect(told).toContain("Kept 3 ideas for later");
    const runs = workspace.current().runs.map(({ run }) => run).toSorted((a, b) => a.title!.localeCompare(b.title!));
    expect(runs).toHaveLength(3);
    expect(new Set(runs.map(({ group }) => group!.id)).size).toBe(1);
    expect(runs.every(({ isLater, stage }) => isLater && stage === "prepare")).toBe(true);
    const [checkout, admin, store] = runs;
    expect(store!.group!.after).toEqual([]);
    expect(checkout!.group!.after).toEqual([store!.id]);
    expect(admin!.group!.after).toEqual([store!.id]);
    expect(view(id).run.id).toBe(store!.id);
    // Saved on disk, so it is still there in the next window.
    const next = workspaceFor(sample);
    await next.workspace.refresh();
    expect(next.workspace.current().runs.map(({ run }) => run.group?.id)).toEqual(runs.map(({ group }) => group!.id));
    await next.workspace.close();
    await workspace.close();
  });

  it("is a run of its own when the agent finds that it is one change", async () => {
    const sample = sampleRepo();
    const questions = questionsFor(sample, scripted(split([part("Only one")])));
    const { turns } = await questions.settled(questions.ask(intent));
    expect(turns[0]!.reply!.pass!.to).toMatchObject([{ as: "build", path: sample.repo }]);
    expect(turns[0]!.reply!.pass!.to[0]!.parts).toBeUndefined();
  });

  it("is a run of its own when the agent cannot split it, and the user loses nothing", async () => {
    const sample = sampleRepo();
    const provider = new ScriptedProvider({
      coordinator: [() => pass(intent, { as: "split", project: "repo" })],
      splitter: [
        () => {
          throw new Error("No answer");
        },
      ],
    });
    const questions = questionsFor(sample, provider);
    const { turns, error } = await questions.settled(questions.ask(intent));
    expect(error).toBeUndefined();
    expect(turns[0]!.reply!.pass!.to).toMatchObject([{ as: "build" }]);
  });
});

describe("a list that the user pasted", () => {
  const pasted = "1. Add a coupon field\n2. Show coupons on the receipt\n3. Add an admin page for coupons";
  const said = (items: Split["parts"], as: "list" | "build" = "list") => ({ ...pass(pasted, { as, project: "repo" }), title: "Coupons", items });
  const items = [part("Add a coupon field"), part("Show coupons on the receipt", [1]), part("Add an admin page for coupons")];

  it("is kept as the user wrote it, with no agent that reads the project and no run", async () => {
    const sample = sampleRepo();
    const provider = new ScriptedProvider({ coordinator: [() => said(items)] });
    const questions = questionsFor(sample, provider);
    const { turns, error } = await questions.settled(questions.ask(`add these to the backlog\n${pasted}`));
    expect(error).toBeUndefined();
    expect(provider.calls.map(({ agent }) => agent)).toEqual(["coordinator"]);
    const work = turns[0]!.reply!.pass!;
    expect(work.to).toMatchObject([{ as: "list", path: sample.repo, groupTitle: "Coupons", parts: [{ title: "Add a coupon field", after: [] }, { title: "Show coupons on the receipt", after: [0] }, { title: "Add an admin page for coupons", after: [] }] }]);
    expect(turns[0]!.reply!.answer).toContain("1. Add a coupon field\n2. Show coupons on the receipt (after 1)\n3. Add an admin page for coupons");
    expect(describePlace(work.to[0]!, undefined, true)).toBe("Keep 3 ideas in the backlog, as a group, and start nothing");
    const { workspace } = workspaceFor(sample);
    const { told } = await passOn(workspace, work.to[0]!, work);
    expect(told).toContain("Kept 3 ideas for later");
    const runs = workspace.current().runs.map(({ run }) => run);
    expect(runs).toHaveLength(3);
    expect(runs.every(({ isLater, stage }) => isLater && stage === "prepare")).toBe(true);
    await workspace.close();
  });

  it("keeps more ideas than an agent proposes", () => {
    const many = Array.from({ length: 12 }, (_, number) => part(`Idea ${number + 1}`));
    const { to } = placesIn({ ...said(many) }, pasted, [{ path: "/repo", name: "repo", runs: [] } as never]);
    expect(to[0]!.parts).toHaveLength(12);
  });

  it("is a single idea for later when there are no items to keep apart", () => {
    const { to } = placesIn(said([part("Only one")]), pasted, [{ path: "/repo", name: "repo", runs: [] } as never]);
    expect(to).toMatchObject([{ as: "later" }]);
    expect(to[0]!.parts).toBeUndefined();
  });
});

describe("a group between two people", () => {
  it("reaches the other machine with what each idea waits for", async () => {
    const sample = sampleRepo();
    const mine = workspaceFor(sample, { isShared: true });
    const ids = await mine.workspace.keepGroup("Sell gift cards", [
      { title: "Store gift cards", idea: "Store gift cards in the shop", after: [] },
      { title: "Add a checkout field", idea: "Add a checkout field for gift cards", after: [0] },
    ]);
    await mine.workspace.share(true);
    const theirs = workspaceFor({ ...sample, home: join(sample.root, "other-home") }, { isShared: true });
    await theirs.workspace.share(true);
    await until(() => expect(theirs.workspace.current().runs.map(({ run }) => run.id).toSorted()).toEqual([...ids].toSorted()));
    expect(theirs.view(ids[1]!).run.group).toEqual({ id: mine.view(ids[0]!).run.group!.id, title: "Sell gift cards", after: [ids[0]] });
    await mine.workspace.close();
    await theirs.workspace.close();
  });
});
