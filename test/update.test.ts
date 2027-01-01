import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { RunStore } from "../src/store.js";
import { afterClosing, checkEvery, isNewer, Updates } from "../src/update.js";

function setup(options: { latest?: string | Error; install?: Error } = {}) {
  const home = mkdtempSync(join(tmpdir(), "agentx-update-"));
  let now = Date.parse("2027-01-01T10:00:00Z");
  let latest = options.latest ?? "0.2.0";
  const latestOnNpm = vi.fn(async () => {
    if (latest instanceof Error) throw latest;
    return latest;
  });
  const install = vi.fn(async () => {
    if (options.install) throw options.install;
  });
  const updates = new Updates({ home, name: "agentx-factory", current: "0.1.0", store: new RunStore(home), latestOnNpm, install, now: () => now });
  const lines: string[] = [];
  return { home, updates, latestOnNpm, install, lines, say: (line: string) => lines.push(line), later: (time: number) => (now += time), latest: (version: string) => (latest = version) };
}

it.each([
  ["0.2.0", "0.1.0", true],
  ["0.1.1", "0.1.0", true],
  ["1.0.0", "0.9.9", true],
  ["0.10.0", "0.9.0", true],
  ["0.1.0", "0.1.0", false],
  ["0.1.0", "0.2.0", false],
  ["0.2.0", "0.2.0-beta.1", true],
  ["0.3.0-beta.1", "0.2.0", false],
  ["0.3.0 && rm -rf /", "0.2.0", false],
  ["", "0.2.0", false],
])("knows that %s comes after %s: %s", (latest, current, expected) => {
  expect(isNewer(latest, current)).toBe(expected);
});

describe("Updates", () => {
  it("asks, until the user chooses otherwise", async () => {
    const { updates } = setup();
    expect(await updates.mode()).toBe("ask");
    await updates.setMode("auto");
    expect(await updates.mode()).toBe("auto");
    await updates.setMode("ask");
    expect(await updates.mode()).toBe("ask");
  });

  it("asks npm once a day, and says which version is newer", async () => {
    const { updates, latestOnNpm, later } = setup();
    expect(await updates.newer()).toBe("0.2.0");
    expect(await updates.newer()).toBe("0.2.0");
    expect(latestOnNpm).toHaveBeenCalledTimes(1);
    later(checkEvery + 1);
    await updates.newer();
    expect(latestOnNpm).toHaveBeenCalledTimes(2);
    await updates.newer(true);
    expect(latestOnNpm).toHaveBeenCalledTimes(3);
  });

  it("says nothing when it is up to date, or when npm cannot be reached", async () => {
    expect(await setup({ latest: "0.1.0" }).updates.newer()).toBeUndefined();
    const offline = setup({ latest: new Error("offline") });
    expect(await offline.updates.newer()).toBeUndefined();
    await expect(offline.updates.newer(true)).rejects.toThrow("offline");
  });

  it("does not ask npm when updates are off, unless the user asks", async () => {
    const { updates, latestOnNpm } = setup();
    await updates.setMode("off");
    expect(await updates.newer()).toBeUndefined();
    expect(latestOnNpm).not.toHaveBeenCalled();
    expect(await updates.newer(true)).toBe("0.2.0");
  });

  it("is busy while the background process works", async () => {
    const { updates, home } = setup();
    expect(await updates.isBusy()).toBe(false);
    writeFileSync(join(home, "background.lock"), String(process.pid));
    expect(await updates.isBusy()).toBe(true);
  });

  it("remembers a failure, and forgets it after an update that works", async () => {
    const failing = setup({ install: new Error("EACCES") });
    expect(await failing.updates.install("0.2.0")).toEqual({ ok: false, reason: "EACCES" });
    expect(await failing.updates.hasFailed("0.2.0")).toBe(true);
    expect(await failing.updates.hasFailed("0.3.0")).toBe(false);
    const working = setup();
    await working.updates.install("0.2.0");
    expect(JSON.parse(readFileSync(join(working.home, "update.json"), "utf8")).failed).toBeUndefined();
  });
});

describe("after a window closed", () => {
  const close = (context: ReturnType<typeof setup>, goesOn = false, ask: ((question: string) => Promise<boolean>) | false = false) =>
    afterClosing(context.updates, context.updates.newer(), "0.1.0", { goesOn, say: context.say, ask });

  it("asks whether to install, and installs on a yes", async () => {
    const context = setup();
    const ask = vi.fn(async (_question: string) => true);
    await close(context, false, ask);
    expect(ask).toHaveBeenCalledWith("\nagentx 0.2.0 is out, and this is 0.1.0. Update now? [y/N] ");
    expect(context.install).toHaveBeenCalledWith("agentx-factory", "0.2.0");
    expect(context.lines.join("\n")).toContain("agentx 0.2.0 is installed");
  });

  it("installs nothing on a no, and does not ask again about that version", async () => {
    const context = setup();
    const ask = vi.fn(async (_question: string) => false);
    await close(context, false, ask);
    expect(context.install).not.toHaveBeenCalled();
    expect(context.lines.join("\n")).toContain("Not now. To update later, run: agentx update");
    context.lines.length = 0;
    await close(context, false, ask);
    expect(ask).toHaveBeenCalledTimes(1);
    expect(context.lines).toEqual([]);
  });

  it("asks again when an even newer version is out", async () => {
    const context = setup();
    const ask = vi.fn(async (_question: string) => false);
    await close(context, false, ask);
    context.later(checkEvery + 1);
    context.latest("0.3.0");
    await close(context, false, ask);
    expect(ask).toHaveBeenCalledTimes(2);
  });

  it("only says that a version is out where it cannot ask", async () => {
    const context = setup();
    await close(context);
    expect(context.lines.join("\n")).toContain("agentx 0.2.0 is out, and this is 0.1.0. To update, run: agentx update");
    expect(context.install).not.toHaveBeenCalled();
  });

  it("does not ask while a run is at work, and has not heard a no either", async () => {
    const context = setup();
    const ask = vi.fn(async (_question: string) => true);
    await close(context, true, ask);
    expect(ask).not.toHaveBeenCalled();
    expect(context.install).not.toHaveBeenCalled();
    expect(context.lines.join("\n")).toContain("You can update it once no run is at work");
    expect(await context.updates.hasDeclined("0.2.0")).toBe(false);
  });

  it("says nothing when there is nothing newer", async () => {
    const context = setup({ latest: "0.1.0" });
    await close(context);
    expect(context.lines).toEqual([]);
  });

  it("installs the newer version in auto mode, when nothing is at work", async () => {
    const context = setup();
    await context.updates.setMode("auto");
    const ask = vi.fn(async (_question: string) => true);
    await close(context, false, ask);
    expect(ask).not.toHaveBeenCalled();
    expect(context.install).toHaveBeenCalledWith("agentx-factory", "0.2.0");
    expect(context.lines.join("\n")).toContain("agentx 0.2.0 is installed");
  });

  it("waits while runs go on in the background, or in another process", async () => {
    const goesOn = setup();
    await goesOn.updates.setMode("auto");
    await close(goesOn, true);
    const busy = setup();
    await busy.updates.setMode("auto");
    writeFileSync(join(busy.home, "background.lock"), String(process.pid));
    await close(busy);
    for (const context of [goesOn, busy]) {
      expect(context.install).not.toHaveBeenCalled();
      expect(context.lines.join("\n")).toContain("updates itself once no run is at work");
    }
  });

  it("does not try a version again that failed, so that it does not fail at every exit", async () => {
    const context = setup({ install: new Error("EACCES: permission denied") });
    await context.updates.setMode("auto");
    await close(context);
    expect(context.lines.join("\n")).toContain("Updating failed, so you keep 0.1.0:\nEACCES: permission denied");
    context.lines.length = 0;
    await close(context);
    expect(context.install).toHaveBeenCalledTimes(1);
    expect(context.lines.join("\n")).toContain("Updating by itself failed before");
  });
});
