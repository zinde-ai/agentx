import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineConfig } from "vitest/config";

// A sandbox can point TMPDIR at a folder that nobody has made yet. The tests need it to exist.
mkdirSync(tmpdir(), { recursive: true });

export default defineConfig({
  test: {
    include: ["test/**/*.test.{ts,tsx}"],
    // Only what goes wrong takes this long. The waits in the tests end as soon as what they wait for is there, and are shorter than this.
    testTimeout: 120_000,
    // Never the user's own runs. Inside a sandbox, their folder is closed as well.
    // Without a size of its own, the screen that the tests draw on makes Ink start `tput` twice on every redraw.
    env: { AGENTX_HOME: join(tmpdir(), "agentx-home"), COLUMNS: "80", LINES: "24" },
    // With one worker for each processor, screens on a busy computer take longer than the tests wait.
    maxWorkers: "50%",
    sequence: { concurrent: true },
    // Clearing happens whenever a test starts, which would wipe the calls that tests beside it are waiting for.
    clearMocks: false,
  },
});
