import { describe, expect, it } from "vitest";
import { surveyProject } from "../src/survey.js";
import { emptyFolder, sampleRepo } from "./helpers.js";

const survey = (files: Record<string, string>) => surveyProject(sampleRepo(files).repo);
const scripts = (scripts: Record<string, string>) => JSON.stringify({ scripts });

describe("what agentx finds in a project", () => {
  it("is nothing in an empty folder", async () => {
    expect(await surveyProject(emptyFolder().repo)).toEqual({ code: 0, tests: undefined, checks: [], areas: [] });
  });

  it("are the scripts of a Node project, with its own package manager", async () => {
    const all = { test: "vitest run", lint: "eslint .", "lint:fix": "eslint --fix .", typecheck: "tsc", build: "x" };
    expect(await survey({ "package.json": scripts(all), "pnpm-lock.yaml": "" })).toMatchObject({
      tests: "pnpm test",
      checks: [
        { name: "Lint", command: "pnpm run lint" },
        { name: "Types", command: "pnpm run typecheck" },
      ],
    });
  });

  it.each([
    ["never ends", scripts({ test: "jest --watch" })],
    ["only fails", scripts({ test: 'echo "Error: no test specified" && exit 1' })],
    ["cannot be read", "{"],
  ])("is no test command that %s", async (_name, manifest) => {
    expect(await survey({ "package.json": manifest })).toMatchObject({ tests: undefined, checks: [] });
  });

  it.each([
    [{ "pyproject.toml": "[tool.pytest]\n[tool.ruff]\n", "uv.lock": "", "tests/test_a.py": "" }, "uv run pytest", ["uv run ruff check ."]],
    [{ "a.py": "", "test_a.py": "" }, "python3 -m unittest", []],
    [{ "go.mod": "", "a_test.go": "" }, "go test ./...", ["go vet ./..."]],
    [{ Makefile: "test: build\n\tgo test\nlint:\n\tx\n", "go.mod": "" }, "make test", ["make lint", "go vet ./..."]],
    [{ Makefile: "test := 1\n" }, undefined, []],
  ] as [Record<string, string>, string | undefined, string[]][])("are the usual commands of other languages: %o", async (files, tests, checks) => {
    const found = await survey(files);
    expect(found.tests).toBe(tests);
    expect(found.checks.map(({ command }) => command)).toEqual(checks);
  });

  it("are the delicate places, without tests, documents, and names that only look like them", async () => {
    const names = [
      "src/payments/card.js",
      "src/payments/auth/token.js",
      "src/payments/README.md",
      "src/userLogin.ts",
      "src/sign-in/form.js",
      "src/author.ts",
      "test/login/a.test.js",
      "db/migrations/1.sql",
      "db/migrations/2.sql",
      ".github/workflows/ci.yml",
    ];
    expect((await survey(Object.fromEntries(names.map((name) => [name, "x"])))).areas).toEqual([
      { pattern: "src/payments/**", about: "payments", files: 2 },
      { pattern: "src/sign-in/**", about: "logins", files: 1 },
      { pattern: "src/userLogin.ts", about: "logins", files: 1 },
      { pattern: "db/migrations/**", about: "database changes", files: 2 },
      { pattern: ".github/workflows/**", about: "deployment", files: 1 },
    ]);
  });
});
