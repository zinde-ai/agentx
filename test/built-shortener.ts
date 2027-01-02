import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * The hook starts the shortener with node itself, which not every supported Node can do with a .ts file. Not dist/, which other tests rebuild.
 * A test file that runs agents with commands mocks "../src/shortener.js" with this.
 */
export async function shortener(original: () => Promise<unknown>) {
  if (process.features.typescript) return original();
  const { execFileSync } = await import("node:child_process");
  const folder = mkdtempSync(join(tmpdir(), "agentx-built-"));
  execFileSync("npx", ["tsc", "-p", "tsconfig.build.json", "--outDir", folder]);
  writeFileSync(join(folder, "package.json"), '{"type":"module"}');
  return import(join(folder, "shortener.js"));
}
