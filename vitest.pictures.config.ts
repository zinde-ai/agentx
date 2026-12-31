import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineConfig } from "vitest/config";

mkdirSync(tmpdir(), { recursive: true });

// Retakes the pictures of the user guide. It is not part of `npm test`, and needs a Chrome or Chromium.
export default defineConfig({
  test: {
    include: ["test/pictures/**/*.picture.{ts,tsx}"],
    testTimeout: 60_000,
    env: { FORCE_COLOR: "3", AGENTX_HOME: join(tmpdir(), "agentx-home"), COLUMNS: "80", LINES: "24" },
  },
});
