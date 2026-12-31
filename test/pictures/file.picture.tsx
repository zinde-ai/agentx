import { Box, Text } from "ink";
import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "vitest";
import { WithFiles } from "../../src/ui/files.js";
import { write } from "../helpers.js";
import { openWindow } from "../window.js";
import { takePicture } from "./render.js";
import { pictureFile } from "./files.js";
import "./shop.js";

const code = `import { page, filterBar, table } from "./page.js";

/** The orders that a report shows, newest first. */
export function rowsFor(orders, filters) {
  return orders
    .filter((order) => matches(order, filters))
    .sort((a, b) => b.date.localeCompare(a.date));
}

export function reportsPage(orders, filters) {
  const rows = rowsFor(orders, filters);
  return page("Reports", [
    filterBar(filters),
    table(rows),
  ]);
}

export const columns = ["Date", "Total", "Customer", "Products"];

export function totals(rows) {
  return rows.reduce((sum, row) => sum + row.total, 0);
}
`;

it("a file of the project, opened at the line that an agent named", async () => {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), "agentx-picture-")));
  write(folder, { "src/reports.js": code });
  const columns = 110;
  const window = await openWindow(
    (display) => (
      <Box flexDirection="column" paddingX={1} height={17} overflow="hidden">
        <WithFiles display={display} folders={[folder]} openEditor={async () => undefined} openOutside={async () => true} width={columns - 2} height={17}>
          <Text>The rows are sorted in src/reports.js:7</Text>
        </WithFiles>
      </Box>
    ),
    { columns, rows: 17 },
  );
  await window.sees("src/reports.js:7");
  // The names are underlined a moment later.
  await new Promise((resolve) => setTimeout(resolve, 300));
  await window.type("\u000f");
  await window.sees("src/reports.js, line 7");
  takePicture(window.emulator, pictureFile("file.png"), { columns });
  window.close();
});
