import { expect, it } from "vitest";
import { newLineCoverage, readLcov } from "../src/coverage.js";

const added = (path: string, from: number, count: number) =>
  `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -${from},0 +${from},${count} @@\n${"+x\n".repeat(count)}`;

it("reads reports with full and short paths, and adds up several about one file", () => {
  const report = "TN:\nSF:/work/src/a.ts\nDA:1,0\nDA:2,3\nend_of_record\nSF:./src/a.ts\r\nDA:1,2,abc\r\nend_of_record\nSF:/other/b.ts\nDA:1,1\n";
  const coverage = readLcov(report, ["/link", "/work"]);
  expect([...coverage.keys()]).toEqual(["src/a.ts", "/other/b.ts"]);
  expect([...coverage.get("src/a.ts")!]).toEqual([[1, 2], [2, 3]]);
});

it("counts only the new lines that can run, and leaves tests, documents, and other languages out", () => {
  const coverage = readLcov("SF:src/a.ts\nDA:1,0\nDA:5,1\nDA:6,0\nDA:7,0\nDA:9,0\nend_of_record\nSF:test/a.test.ts\nDA:1,0\n", ["/work"]);
  const diff = [added("src/a.ts", 4, 6), added("test/a.test.ts", 1, 1), added("README.md", 1, 3), added("style.css", 1, 2), added("src/b.ts", 1, 9)].join("");
  expect(newLineCoverage(diff, coverage)).toEqual({ covered: 1, total: 4, missed: ["src/a.ts: lines 6-7, 9"], unmeasured: ["src/b.ts"] });
});
