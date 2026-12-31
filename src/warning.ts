import { access, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Decision } from "./pipeline.js";

// What everybody has to know before agents work on their computer. It is asked once for each computer, not for each project.
// The README says the same above the install commands, and the guide has all of it under "What agents can reach".

export const warning: Decision = {
  title: "Before you start: agents work with your access",
  body: `AI agents run commands on this computer like you do. They can read, change, and delete your files, and use the internet. Claude or Codex checks most commands first, but that check is an AI and can be wrong.

Use agentx only on projects that you trust. For stricter limits, turn on the sandbox in a project: press tab on its home screen and open Commands.`,
  options: [
    { id: "go on", label: "I understand, open agentx" },
    { id: "close", label: "Close agentx" },
  ],
};

const file = (home: string) => join(home, "saw-warning");

export const hasSeenWarning = (home: string): Promise<boolean> => access(file(home)).then(() => true, () => false);

/** Remembers that the user has confirmed the warning, so that it does not come up again. */
export async function sawWarning(home: string): Promise<void> {
  await mkdir(home, { recursive: true });
  await writeFile(file(home), `${new Date().toISOString()}\n`);
}
