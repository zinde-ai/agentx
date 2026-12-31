import { expect, it, vi } from "vitest";
import { buildReport, good, pipelineFor, sampleRepo, ScriptedProvider, write } from "./helpers.js";

vi.mock("../src/result.js", async (original) => ({ ...(await original<object>()), showLimit: 1000 }));

it("stops a command that does not end by itself, and goes on", async () => {
  const show = [{ title: "The server", command: "sleep 600" }];
  const provider = new ScriptedProvider({ builder: [({ cwd }) => (write(cwd, { "math.js": good }), { ...buildReport, show, nothingToShow: "" })] });
  const { pipeline, run } = await pipelineFor(sampleRepo(), { provider });
  await pipeline.start();
  expect(run.error).toBeUndefined();
  expect(run.stage).toBe("merged");
  expect(run.gates.result).toMatchObject({ status: "passed", isUnsure: true });
  expect(run.result!.items[0]).toMatchObject({ exitCode: 1, output: expect.stringContaining("It has to end by itself") });
  expect(provider.count("builder")).toBe(2);
});
