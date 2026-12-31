import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { pipeChecks, readShortened, shortenOutput, throughShortener, whyNotShortened, withoutNote, withoutShortener } from "../src/shortener.js";
import { standInForContextMode } from "./helpers.js";

describe("the commands whose output is shortened", () => {
  it.each([
    ["npm test", "npm test 2>&1 | X"],
    ["cd app && CI=1 npm run lint -- --fix", "cd app && CI=1 npm run lint -- --fix 2>&1 | X"],
    ["npx tsc --noEmit; npm run test:unit", "npx tsc --noEmit 2>&1 | X; npm run test:unit 2>&1 | X"],
    ["cargo clippy 2>&1 | tail -50", "cargo clippy 2>&1 | tail -50 2>&1 | X"],
    ["(cd app && make build)", "(cd app && make build) 2>&1 | X"],
    ["uv run pytest -q", "uv run pytest -q 2>&1 | X"],
    ["./node_modules/.bin/eslint src", "./node_modules/.bin/eslint src 2>&1 | X"],
    ["go test ./... &> /dev/null || echo failed", "go test ./... &> /dev/null 2>&1 | X || echo failed"],
    ["make", "make 2>&1 | X"],
    ["./gradlew clean :app:testDebug", "./gradlew clean :app:testDebug 2>&1 | X"],
    ["./ci.sh --fast", "./ci.sh --fast 2>&1 | X"],
  ])("include %s", (command, expected) => {
    expect(pipeChecks(command, ["./ci.sh"], () => "X")).toBe(expected);
  });

  it.each([
    ["shows code", "cat src/app.ts"],
    ["shows code beside a test", "npm test; cat src/app.ts"],
    ["shows a change", "git diff"],
    ["only names a tool", "rg eslint package.json"],
    ["pushes after the tests", "npm test && git push"],
    ["goes on in the background", "npm run build & echo started"],
    ["hides another command", "npm test $(cat list.txt)"],
    ["only quotes a command", 'echo "first; npm test ; then"'],
    ["starts something else", "npm run dev"],
    ["deploys", "make deploy"],
    ["publishes", "./gradlew publish"],
  ])("leave out one that %s", (_what, command) => {
    expect(pipeChecks(command, [], () => "X")).toBeUndefined();
  });

  it("can be turned back into what the agent wrote", () => {
    const settings = { program: "/runs/it's mine/shortener.mjs", server: "/runs/server.mjs", folder: "/runs/output", commands: [] };
    const command = "cd app && npm test; npm run lint | tail -5";
    const changed = throughShortener(command, settings)!;
    expect(changed).toContain("/runs/output/");
    expect(withoutShortener(changed)).toBe(command);
    expect(withoutShortener("npm test 2>&1 | tail")).toBe("npm test 2>&1 | tail");
  });
});

describe("a long output", () => {
  const server = join(standInForContextMode(), "server.mjs");
  const shorten = (output: string, program = server) => {
    const cwd = mkdtempSync(join(tmpdir(), "agentx-output-"));
    const file = join(cwd, "output", "whole.txt");
    return shortenOutput(output, { server: program, file, cwd, env: process.env }).then((text) => ({ text, file }));
  };
  const many = (line: (index: number) => string) => Array.from({ length: 500 }, (_, index) => line(index)).join("\n");

  it("keeps the one error among many lines, and the totals", async () => {
    // context-mode alone goes by words, and misses this one between so many warnings.
    const output = `${many((index) => (index === 200 ? "error[E0308]: mismatched types\n  --> src/lib.rs:14:9" : `warning: unused variable: x${index}`))}\nerror: could not compile\n`;
    const { text, file } = await shorten(output);
    expect(text).toContain("error[E0308]: mismatched types\n  --> src/lib.rs:14:9");
    expect(text).toContain("error: could not compile");
    // From 4,096 bytes on, context-mode's own hook would cut it again.
    expect(Buffer.byteLength(text)).toBeLessThan(4096);
    expect(readFileSync(file, "utf8")).toBe(output);
    expect(readShortened(text)).toMatchObject({ from: output.length });
    expect(withoutNote(text)).not.toContain(file);
  });

  it("is not filled up by a message that comes again and again, or by tests that passed", async () => {
    const { text } = await shorten(`${many((index) => (index % 2 ? "fatal: this happens all the time" : `✓ handles error ${index}`))}\nFAIL adds two numbers\n${many((index) => `ok ${index}`)}`);
    expect(text).toContain("FAIL adds two numbers");
    expect(text.match(/fatal: this/g)!.length).toBeLessThan(3);
  });

  it("arrives whole, with the reason, when context-mode does not work", async () => {
    const output = many((index) => `line number ${index}`);
    const { text } = await shorten(output, "/nowhere/server.mjs");
    expect(text).toContain(output);
    expect(readShortened(text)).toBeUndefined();
    expect(whyNotShortened(text)).toBe("it ended without an answer");
  });

  it("is only one from a certain size on", async () => {
    const { text, file } = await shorten("FAIL\n");
    expect(text).toBe("FAIL\n");
    expect(existsSync(file)).toBe(false);
  });
});
