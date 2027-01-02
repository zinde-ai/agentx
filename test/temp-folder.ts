import { mkdirSync, rmSync } from "node:fs";
import type { TestProject } from "vitest/node";

// Everything that the tests make is in one folder, which goes when they end. Left behind, it fills /tmp after a few runs.
export default function setup({ config }: TestProject): () => void {
  const folder = config.env.TMPDIR!;
  mkdirSync(folder, { recursive: true });
  return () => rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
