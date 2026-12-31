import { expect, it } from "vitest";
import { decideTrial, noteTrial, recordOf } from "../src/practice.js";
import type { Trial } from "../src/types.js";
import { buildReport, good, pipelineFor, sampleRepo, ScriptedHost, ScriptedProvider, spec, write } from "./helpers.js";

const config = { sandbox: { enabled: false }, autoMerge: { mode: "practice" } };

/** A small run in practice mode. Each build adds a line. */
async function run(replies: ConstructorParameters<typeof ScriptedHost>[0]) {
  const sample = sampleRepo();
  write(sample.repo, { "agentx.config.json": JSON.stringify(config) });
  let builds = 0;
  const provider = new ScriptedProvider({
    spec: [() => ({ spec: { ...spec, size: "small" } })],
    builder: [
      ({ cwd }) => {
        write(cwd, { "math.js": `${good}// ${builds++}\n` });
        return buildReport;
      },
    ],
    reviewer: [() => ({ summary: "Fine", findings: [], criteria: [{ id: "C1", met: true, evidence: "seen" }] })],
  });
  const { pipeline, run } = await pipelineFor(sample, { provider, host: new ScriptedHost(replies), config });
  await pipeline.start();
  expect(run.error).toBeUndefined();
  return run;
}

it("notes each verdict together with what the user decided", async () => {
  const changed = await run({ "Merge into": [{ id: "change", text: "Add a comment" }, "merge"] });
  expect(changed.stage).toBe("merged");
  expect(changed.trials).toMatchObject([
    { wouldMerge: true, decided: "change" },
    { wouldMerge: true, decided: "merge" },
  ]);
  const left = await run({ "Merge into": "leave" });
  expect(left.trials).toMatchObject([{ wouldMerge: true, decided: "leave" }]);
  expect(recordOf([changed, left])).toEqual({
    merged: { all: 3, agreed: 1 },
    waited: { all: 0, agreed: 0 },
    misses: [
      { run: left.id, title: spec.title, decided: "leave" },
      { run: changed.id, title: spec.title, decided: "change" },
    ],
  });
});

const trial = (at: number, change: Partial<Trial> = {}): Trial => ({ at: new Date(at).toISOString(), wouldMerge: true, reasons: [], ...change });

it("forgets a verdict that a newer one replaced before the user decided", () => {
  const one: { trials?: Trial[] } = {};
  noteTrial(one, trial(1));
  noteTrial(one, trial(2));
  decideTrial(one, "merge");
  decideTrial(one, "change");
  expect(one.trials).toEqual([trial(2, { decided: "merge" })]);
});

it("goes by the latest twenty that the user has decided about", () => {
  const runOf = (...trials: Trial[]) => ({ id: "a", idea: "An idea", trials });
  expect(recordOf([runOf(), runOf(trial(1))])).toBeUndefined();
  const old = runOf(trial(0, { decided: "change" }));
  const recent = runOf(...Array.from({ length: 20 }, (_, index) => trial(index + 1, { wouldMerge: index % 2 === 0, decided: "merge" })));
  expect(recordOf([old, recent])).toEqual({ merged: { all: 10, agreed: 10 }, waited: { all: 10, agreed: 10 }, misses: [] });
});
