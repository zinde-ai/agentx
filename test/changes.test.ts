import stringWidth from "string-width";
import { expect, it } from "vitest";
import { ChangesView, parseDiff, themeFor, type Row } from "../src/changes/index.js";
import { languageOf, tokensOf } from "../src/changes/highlight.js";
import { changedWords } from "../src/changes/words.js";

it("reads a diff file by file, with line numbers", () => {
  const files = parseDiff(
    `diff --git a/a.sql b/a.sql
index 1..2 100644
--- a/a.sql
+++ b/a.sql
@@ -3,3 +3,2 @@ head
 select 1;
--- old comment
-select 2;
+select 3;
\\ No newline at end of file
diff --git "a/caf\\303\\251.txt" "b/caf\\303\\251.txt"
new file mode 100644
--- /dev/null
+++ "b/caf\\303\\251.txt"
@@ -0,0 +1 @@
+hello
diff --git a/old name.ts b/new name.ts
similarity index 100%
rename from old name.ts
rename to new name.ts
diff --git a/logo.png b/logo.png
deleted file mode 100644
Binary files a/logo.png and /dev/null differ
`,
  );
  expect(files).toEqual([
    {
      path: "a.sql",
      kind: "changed",
      lines: [
        { kind: "skipped", text: "head", count: 2 },
        { kind: "same", text: "select 1;", number: 3 },
        { kind: "removed", text: "-- old comment", number: 4 },
        { kind: "removed", text: "select 2;", number: 5 },
        { kind: "added", text: "select 3;", number: 4 },
      ],
    },
    { path: "café.txt", kind: "new", lines: [{ kind: "added", text: "hello", number: 1 }] },
    { path: "new name.ts", from: "old name.ts", kind: "changed", lines: [] },
    { path: "logo.png", kind: "deleted", lines: [] },
  ]);
});

const theme = themeFor(3);
const viewOf = (diff: string, width = 60) => new ChangesView(diff, { width, theme });
const all = (view: ChangesView) => view.slice(0, view.length);
const texts = (rows: Row[]) => rows.map(({ text }) => text.trimEnd());
const newFile = (path: string, lines: string[]) =>
  `diff --git a/${path} b/${path}\nnew file mode 100644\n--- /dev/null\n+++ b/${path}\n@@ -0,0 +1,${lines.length} @@\n${lines.map((line) => `+${line}\n`).join("")}`;

const edited = `diff --git a/src/a.ts b/src/a.ts
--- a/src/a.ts
+++ b/src/a.ts
@@ -10,3 +10,3 @@ function total() {
 let sum = 0;
-return sum + 1;
+return sum + 2;
 }
@@ -40,2 +40,1 @@
-old();
 end();
`;

it("shows where code changed, and how much lies between", () => {
  const view = viewOf(edited + newFile("b.txt", ["hello"]));
  expect(texts(all(view))).toEqual([
    `── src/a.ts ${"─".repeat(39)} +1 -2 ──`,
    "   ⋮ 9 unchanged lines, then function total() {",
    " 10   let sum = 0;",
    " 11 - return sum + 1;",
    " 11 + return sum + 2;",
    " 12   }",
    "   ⋮ 27 unchanged lines",
    " 40 - old();",
    " 40   end();",
    "",
    `── b.txt ${"─".repeat(41)} new +1 ──`,
    " 1 + hello",
  ]);
  expect(view.files.map(({ path, added, removed }) => [path, added, removed])).toEqual([["src/a.ts", 1, 2], ["b.txt", 1, 0]]);
  expect(view.startOf(1)).toBe(10);
  expect([0, 8, 10, 11, 99].map(view.fileAt)).toEqual([0, 0, 1, 1, 1]);
});

it("marks only the words that changed", () => {
  const [, , , removed, added] = all(viewOf(edited));
  const marked = ({ parts }: Row, color?: string) => parts.filter(({ backgroundColor }) => backgroundColor === color).map(({ text }) => text);
  expect(marked(removed!, theme.removed.word)).toEqual(["1"]);
  expect(marked(added!, theme.added.word)).toEqual(["2"]);
  expect(changedWords("a completely different line", "nothing = in(common)")).toBeUndefined();
  expect(changedWords("read(file)", "read(file, options)")).toEqual({ before: [], after: [[9, 18]] });
});

it("keeps every row inside the width, and loses nothing of a long line", () => {
  const long = "const text = '日本語のテキスト 🎉 " + "word ".repeat(30) + "end';";
  const rows = all(viewOf(newFile("a-very-long-folder-name/".repeat(5) + "x.ts", [long, "\tshort"]), 40));
  for (const { text } of rows) expect(stringWidth(text)).toBe(40);
  const code = rows.slice(1, -1).map(({ parts }) => parts.slice(1).map(({ text }) => text).join(""));
  expect(code.join("").replace(/\s+/g, " ")).toContain(long.slice(-20));
});

it("shows characters that could mislead as signs", () => {
  const text = texts(all(viewOf(newFile("x.ts", ["a\u001b[2Jb", "if (admin\u202e) {", "zero\u200bwidth"])))).join("\n");
  expect(text).toContain("a�[2Jb");
  expect(text).toContain("if (admin�) {");
  expect(text).toContain("zero�width");
});

it("needs no colour to tell added from removed", () => {
  const simple = new ChangesView(edited, { width: 60, theme: themeFor(1) });
  for (const { parts } of all(simple)) for (const { backgroundColor } of parts) expect(backgroundColor).toBeUndefined();
  expect(texts(all(simple))[4]).toBe(" 11 + return sum + 2;");
});

it.each([
  ["x.ts", "return `a", ["keyword return", "string `a"]],
  ["x.ts", "if (a) call(1); // why", ["keyword if", "name call", "number 1", "comment // why"]],
  ["x.ts", "const quote = /['\"`]/g; a / b / c", ["keyword const", "string /['\"`]/g"]],
  ["x.tsx", "a('it\\'s') /* b */", ["name a", "string 'it\\'s'", "comment /* b */"]],
  ["x.py", "def f(): # no", ["keyword def", "name f", "comment # no"]],
  ["x.json", '{ "a": "b", "c": 12 }', ['name "a"', 'string "b"', 'name "c"', "number 12"]],
  ["x.yml", "on-push: true # x", ["name on-push", "keyword true", "comment # x"]],
  ["x.html", '<a href="b">it\'s</a>', ["name a", 'string "b"', "name a"]],
  ["x.rs", "fn f<'a>(x: &'a str)", ["keyword fn", "keyword str"]],
  ["x.css", "color: #fff; /* c */", ["name color", "number #fff", "comment /* c */"]],
  ["Dockerfile", "RUN npm ci", ["keyword RUN"]],
])("colours %s: %s", (path, text, wanted) => {
  const { tokens } = tokensOf(text, languageOf(path)!, undefined);
  expect(tokens.map(({ kind, from, to }) => `${kind} ${text.slice(from, to)}`)).toEqual(wanted);
});

it("remembers a comment that is still open, separately for the old and the new code", () => {
  const diff = `diff --git a/a.ts b/a.ts
--- a/a.ts
+++ b/a.ts
@@ -1,3 +1,3 @@
-/* old
+/* new */
 let a;
 let b;
`;
  const rows = all(viewOf(diff));
  expect(rows[3]!.parts.find(({ text }) => text === "let")!.color).toBe(theme.code.keyword);
  const open = all(viewOf(newFile("a.ts", ["/* a", "let b;", "*/ let c;"])));
  expect(open[2]!.parts[1]).toMatchObject({ text: "let b;", color: theme.added.code.comment });
  expect(open[3]!.parts.find(({ text }) => text === "let")!.color).toBe(theme.added.code.keyword);
});

it("knows every language it describes", () => {
  for (const path of "a.ts a.py a.go a.rs a.c a.cpp a.java a.kt a.swift a.cs a.php a.dart a.rb a.sh a.sql a.json a.yml a.toml a.css a.html a.md Makefile".split(" ")) {
    expect(languageOf(path), path).toBeDefined();
  }
  expect(languageOf("notes.xyz")).toBeUndefined();
});

it("builds only the rows that are asked for", () => {
  const lines = Array.from({ length: 100_000 }, (_, index) => `const value${index} = compute(${index}, "text"); // note`);
  const view = viewOf(newFile("big.ts", lines), 120);
  const started = performance.now();
  for (let top = 0; top < 1000; top++) view.slice(top, top + 50);
  // Building all rows each time would take minutes.
  expect(performance.now() - started).toBeLessThan(5000);
  expect(view.slice(100_000, 100_001)[0]!.text).toContain("value99999");
});
