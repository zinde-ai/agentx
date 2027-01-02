import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineConfig } from "vitest/config";

// Of this run alone, so that another one beside it keeps its files. test/temp-folder.ts makes it and removes it.
const temp = join(tmpdir(), `agentx-${process.pid}`);

export default defineConfig({
  test: {
    include: ["test/**/*.test.{ts,tsx}"],
    globalSetup: "test/temp-folder.ts",
    // Only what goes wrong takes this long. The waits in the tests end as soon as what they wait for is there, and are shorter than this.
    testTimeout: 120_000,
    // Never the user's own runs. Inside a sandbox, their folder is closed as well.
    // Without a size of its own, the screen that the tests draw on makes Ink start `tput` twice on every redraw.
    env: { TMPDIR: temp, AGENTX_HOME: join(temp, "agentx-home"), COLUMNS: "80", LINES: "24" },
    // With one worker for each processor, screens on a busy computer take longer than the tests wait.
    maxWorkers: "50%",
    sequence: { concurrent: true },
    // Clearing happens whenever a test starts, which would wipe the calls that tests beside it are waiting for.
    clearMocks: false,
  },
});
