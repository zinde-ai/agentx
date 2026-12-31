import { describe, expect, it } from "vitest";
import { addedDependencies, changedDependencies, countPassedTests, isTestFile, testEvidence } from "../src/gates.js";

it.each([
  ["Vitest", " Test Files  3 passed (3)\n      Tests  42 passed (42)\n", 42],
  ["Vitest with failures", "      Tests  2 failed | 40 passed (42)\n", 40],
  ["Jest", "Test Suites: 1 passed, 1 total\nTests:       1 failed, 5 passed, 6 total\n", 5],
  ["node --test", "ℹ tests 3\nℹ pass 3\nℹ fail 0\n", 3],
  ["node --test, TAP", "# tests 0\n# pass 0\n", 0],
  ["pytest", "===== 7 passed, 1 warning in 0.12s =====\n", 7],
  ["pytest -q", "7 passed in 0.12s\n", 7],
  ["unittest", "Ran 4 tests in 0.001s\n\nOK\n", 4],
  ["Cargo", "test result: ok. 2 passed; 0 failed;\ntest result: ok. 3 passed; 0 failed;\n", 5],
  ["Mocha", "  12 passing (30ms)\n", 12],
  ["go test -v", "--- PASS: TestA (0.00s)\n    --- PASS: TestA/x (0.00s)\n", 2],
  ["with colours", "\u001b[2m      Tests \u001b[22m \u001b[1m\u001b[32m4 passed\u001b[39m\u001b[22m (4)\n", 4],
  ["something else", "all good\n", undefined],
])("counts the tests of %s", (_name, output, count) => {
  expect(countPassedTests(output)).toBe(count);
});

it("does not pass a suite that ran nothing", () => {
  expect(testEvidence("npm test", 0, "# pass 0\n")).toEqual({ passed: false, evidence: '"npm test" ran no tests' });
  expect(testEvidence("npm test", 1, "Tests  3 passed (3)").passed).toBe(false);
});

it.each(["test/a.js", "src/__tests__/a.ts", "src/a.test.ts", "a_test.go", "test_a.py", "tests/conftest.py", "src/ATest.java", "spec/a_spec.rb"])(
  "lets the tester change %s",
  (path) => expect(isTestFile(path)).toBe(true),
);
it.each(["src/a.ts", "src/latest.js", "contest/a.py", "package.json", "src/testing.ts", "src/attest.py"])(
  "does not let the tester change %s",
  (path) => expect(isTestFile(path)).toBe(false),
);

it("names added dependencies", () => {
  const before = JSON.stringify({ dependencies: { a: "1" } });
  const after = JSON.stringify({ version: "2", dependencies: { a: "2" }, devDependencies: { b: "1" } });
  expect(addedDependencies("package.json", before, after)).toEqual(["b"]);
  expect(addedDependencies("requirements.txt", "a==1\n", "# note\na==1\nb==2\n")).toEqual(["b==2"]);
});

describe("Cargo.toml", () => {
  const before = `[package]
name = "shop"
version = "0.1.0"

[dependencies]
serde = "1"
`;

  it.each([
    ["a new program", '\n[[bin]]\nname = "replay"\npath = "src/replay.rs"\n', []],
    ["a feature", '\n[features]\nkorean = ["store/korean"]\n', []],
    ["a crate of the project itself", 'store = { path = "../store", features = ["korean"] }\n', []],
    ["a crate that the workspace lists", "tokio.workspace = true\n", []],
    ["a new crate", 'jieba-rs = { version = "0.12", optional = true }\n', ["jieba-rs"]],
    ["a list over several lines", 'tokio = { version = "1", features = [\n  "rt",\n  "net",\n] }\n', ["tokio"]],
    ["a table of its own", '\n[dependencies.tokio]\nversion = "1"\n', ["tokio"]],
    ["another name for it", 'json = { package = "serde_json", version = "1" }\n', ["serde_json"]],
    ["the workspace", '\n[workspace.dependencies]\nhttp = "1"\n', ["http"]],
    ["one platform", "\n[target.'cfg(unix)'.dev-dependencies]\nnix = \"0.30\"\n", ["nix"]],
    ["another source for a crate", '\n[patch.crates-io]\nserde = { git = "https://example.com/serde" }\n', ["serde from https://example.com/serde"]],
  ])("asks about packages from outside only: %s", (_name, added, names) => {
    expect(addedDependencies("crates/shop/Cargo.toml", before, before + added)).toEqual(names);
    expect(changedDependencies("crates/shop/Cargo.toml", before + added, before)).toEqual(names);
  });

  it("notices another version, and says too much rather than too little about a file that it cannot read", () => {
    const newer = before.replace('serde = "1"', 'serde = "2"');
    expect(addedDependencies("Cargo.toml", before, newer)).toEqual([]);
    expect(changedDependencies("Cargo.toml", before, newer)).toEqual(["serde"]);
    expect(addedDependencies("Cargo.toml", before, `${before}tokio = \n`)).toEqual(["tokio ="]);
  });
});
