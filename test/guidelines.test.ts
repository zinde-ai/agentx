import { symlinkSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { Worktree } from "../src/git.js";
import { isCovered, readGuidelines } from "../src/guidelines.js";
import { git, sampleRepo, write } from "./helpers.js";

async function guidelinesOf(files: Record<string, string>, links: Record<string, string> = {}) {
  const { repo, root } = sampleRepo();
  write(root, { "outside.md": "Outside." });
  write(repo, files);
  for (const [path, target] of Object.entries(links)) {
    mkdirSync(join(repo, path, ".."), { recursive: true });
    symlinkSync(target, join(repo, path));
  }
  git(repo, "add", "--all");
  git(repo, "commit", "--quiet", "--message", "More");
  const worktree = await Worktree.open({ repoRoot: repo, path: join(root, "copy"), branch: "copy", base: "HEAD", runDir: root });
  return readGuidelines(await worktree.snapshot("HEAD"));
}

it("are the files of Claude and Codex, from the whole repository to its parts", async () => {
  const found = await guidelinesOf({
    "web/admin/AGENTS.md": "Admin.",
    "web/CLAUDE.md": "Web.",
    "CLAUDE.md": "Root.<!-- for people -->",
    "AGENTS.md": "Not read.",
    "AGENTS.override.md": "Override.",
    ".claude/CLAUDE.md": "Dot.",
    ".claude/rules/any/style.md": "Style.",
    ".claude/rules/api.md": '---\npaths:\n  - "src/api/**/*.{ts,tsx}"\n  - "*.sql"\n---\nApi.',
    ".claude/rules/broken.md": "---\npaths: **/*.ts\n---\nBroken.",
    "web/.claude/rules/css.md": '---\npaths: "/*.css, theme/{a,b}.ts"\n---\nCss.',
    "docs/CONTRIBUTING.md": "People.",
    "NOTCLAUDE.md": "No.",
    ".claude/agents/x.md": "No.",
  });
  expect(found.map(({ file, text, covers }) => [file, text, covers])).toEqual([
    [".claude/CLAUDE.md", "Dot.", undefined],
    ["CLAUDE.md", "Root.", undefined],
    ["AGENTS.override.md", "Override.", undefined],
    [".claude/rules/any/style.md", "Style.", undefined],
    [".claude/rules/broken.md", "Broken.", undefined],
    ["docs/CONTRIBUTING.md", "People.", undefined],
    [".claude/rules/api.md", "Api.", ["src/api/**/*.{ts,tsx}", "**/*.sql"]],
    ["web/CLAUDE.md", "Web.", ["web/**"]],
    ["web/.claude/rules/css.md", "Css.", ["web/*.css", "web/theme/{a,b}.ts"]],
    ["web/admin/AGENTS.md", "Admin.", ["web/admin/**"]],
  ]);
});

it("bring in other files once, and none from outside the repository", async () => {
  const found = await guidelinesOf(
    {
      "CLAUDE.md": "@AGENTS.md\n",
      "AGENTS.md": "See @docs/style.md, and @docs/my\\ rules.md. Not `@docs/code.md`, @../outside.md, or @someone.\n```\n@docs/code.md\n```\n",
      "docs/style.md": "Style. @../CLAUDE.md",
      "docs/my rules.md": "Mine.",
      "docs/code.md": "Code.",
      "web/CLAUDE.md": "@../docs/code.md",
    },
    { "api/CLAUDE.md": "../docs/code.md", "app/CLAUDE.md": "../../outside.md", "lib/AGENTS.md": "../AGENTS.md" },
  );
  expect(found.map(({ file, covers }) => [file, covers])).toEqual([
    ["AGENTS.md", undefined],
    ["docs/style.md", undefined],
    ["docs/my rules.md", undefined],
    ["docs/code.md", ["api/**", "web/**"]],
  ]);
});

it.each([
  ["src/**/*.ts", "src/a.ts", true],
  ["src/**/*.ts", "src/a/b/c.ts", true],
  ["src/**/*.ts", "lib/src/a.ts", false],
  ["src/*.ts", "src/a/b.ts", false],
  ["src/**", "src/a/b.ts", true],
  ["**/*.test.{ts,tsx}", "a.test.tsx", true],
  ["a/[!b]?.md", "a/cd.md", true],
  ["a/[!b]?.md", "a/bd.md", false],
  ["a+(b).md", "a+(b).md", true],
  ["a.md", "aXmd", false],
  ["photos [2024/**", "photos/a", false],
  ["[z-a]/**", "z/a", false],
])("know if the pattern %s is about %s", (pattern, file, expected) => {
  expect(isCovered({ file: "x", text: "", covers: [pattern] }, [file])).toBe(expected);
});
