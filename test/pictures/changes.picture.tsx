import { it } from "vitest";
import { RunScreen } from "../../src/ui/run.js";
import { shoot, shopRun, toShop } from "./shop.js";

const nothing = () => undefined;

/** A change of one file, as git prints it. The counts of the hunk are worked out from its lines. */
const file = (path: string, start: number, lines: string[], isNew = false) => {
  const old = lines.filter((line) => !line.startsWith("+")).length;
  const added = lines.filter((line) => !line.startsWith("-")).length;
  const header = isNew ? `new file mode 100644\n--- /dev/null\n+++ b/${path}\n@@ -0,0 +1,${added} @@` : `--- a/${path}\n+++ b/${path}\n@@ -${start},${old} +${start},${added} @@`;
  return `diff --git a/${path} b/${path}\n${header}\n${lines.join("\n")}\n`;
};

const reports = file("src/reports.js", 1, [
  '+import { toCsv } from "./csv.js";',
  ' import { matches } from "./filters.js";',
  " ",
  " /** The orders that a report shows, newest first. */",
  " const byDate = (a, b) => b.date.localeCompare(a.date);",
  " const inRange = (order, { from, to }) => order.date >= from && order.date <= to;",
  " const visible = (orders, filters) => orders.filter((order) => matches(order, filters));",
  " const rowsFor = (orders, filters) =>",
  "   visible(orders, filters)",
  "     .filter((order) => inRange(order, filters))",
  "     .toSorted(byDate);",
  " export function reportsPage(orders, filters) {",
  "   const rows = rowsFor(orders, filters);",
  '   return page("Reports", [',
  "     filterBar(filters),",
  '+    link("Download CSV", "/reports.csv", filters),',
  '     table(["Date", "Customer", "Total"], rows),',
  "   ]);",
  " }",
  " ",
  "+/** The same rows as on the page, as a file. */",
  "+export function reportsCsv(orders, filters) {",
  "+  const rows = rowsFor(orders, filters);",
  '+  return toCsv(["Date", "Customer", "Total"], rows.map(({ date, customer, total }) => [date, customer, total]));',
  "+}",
  "+",
  '+const link = (text, to, filters) => `<a href="${to}?${new URLSearchParams(filters)}">${text}</a>`;',
]);
const diff = [
  file("src/csv.js", 1, ["+export function toCsv(headings, rows) {", "+  const quote = (cell) => (/[;\"\n]/.test(cell) ? `\"${cell.replaceAll('\"', '\"\"')}\"` : String(cell));", "+  return [headings, ...rows].map((row) => row.map(quote).join(\";\")).join(\"\n\");", "+}"], true),
  file("src/filters.js", 3, [" export const matches = (order, filters) =>", "   Object.entries(filters).every(([key, value]) => !value || String(order[key]) === value);", "+export const isEmpty = (filters) => Object.values(filters).every((value) => !value);", " ", " export const filterBar = (filters) => `<form>${Object.keys(filters).join(\", \")}</form>`;"]),
  reports,
  file("src/server.js", 9, [" app.get(\"/reports\", (request, response) => response.send(reportsPage(orders, request.query)));", "+app.get(\"/reports.csv\", (request, response) => {", "+  response.type(\"text/csv\");", "+  response.send(reportsCsv(orders, request.query));", "+});", " app.listen(3000);"]),
  file("test/csv.test.js", 1, ['+import assert from "node:assert";', '+import { test } from "node:test";', '+import { toCsv } from "../src/csv.js";', '+test("quotes a cell with a semicolon", () => assert.equal(toCsv(["a"], [["x;y"]]), `a\\n"x;y"`));'], true),
  file("docs/reports.md", 1, [" # Reports", " ", "+The page has a **Download CSV** button. The file has the same rows as the page, and Excel opens it right away.", " The reports page shows the orders of a month."]),
].join("");

it("the changed code of a run", async () => {
  const item = shopRun("csv", {
    title: "Add a CSV export to the reports page", cost: 0.94, state: "working", run: { stage: "merge", builds: [{ summary: "x" }] as never },
    decision: { title: "Merge into main?", options: [{ id: "merge", label: "Merge" }] },
  });
  await shoot(
    "changes.png",
    <RunScreen item={item} above={toShop} width={108} height={40} loadDiff={async () => diff} onAnswer={nothing} onToggle={nothing} folders={[]} onMove={nothing} onTasks={nothing} onShell={nothing} onBack={nothing} />,
    {
      columns: 110, rows: 40, sees: "Merge into main?",
      then: async (window) => {
        await window.type("c");
        await window.sees("File 1 of 6");
        await window.type("n", "n");
      },
      sees2: "File 3 of 6",
    },
  );
});
