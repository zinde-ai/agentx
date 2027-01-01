import { clisOf, loadConfig } from "./config.js";
import { findForge } from "./forges/find.js";
import { originUrl } from "./git.js";
import { clis } from "./models/clis.js";
import type { CliName } from "./models/provider.js";
import { sandboxProblem } from "./shell.js";
import { UserError } from "./types.js";

export interface Check {
  name: string;
  ok: boolean;
  /** What was found, or how to fix the problem. */
  detail: string;
  /** Set when runs work without it. */
  isOptional?: true;
}

/** Whether runs have to wait until this is put right. */
export const isInTheWay = ({ ok, isOptional }: Check) => !ok && !isOptional;

/** Looks at everything agentx needs on this machine before it can work on a repository. */
export async function runChecks(repoRoot: string): Promise<Check[]> {
  // Only what the agents run on has to be there. Broken settings are reported below, and until then it is unknown.
  const config = await loadConfig(repoRoot).catch(() => undefined);
  const needed = config ? clisOf(config) : [];
  // They only help out when another one is used up, so a run can start without them.
  const spare = [...new Set(config?.backups?.map(({ runWith }) => runWith))].filter((name) => !needed.includes(name));
  const cli = (name: CliName): [string, () => Promise<string>] => [clis[name].label, clis[name].check];
  const checks: [string, () => Promise<string>][] = [
    ["Settings", async () => (await loadConfig(repoRoot), "")],
    ...needed.map(cli),
    ...spare.map(cli),
    [
      "Sandbox",
      async () => {
        if (!(await loadConfig(repoRoot)).sandbox.enabled) return "off (the normal level). Agents run commands with your access, and only the AI tool's safety check looks at them. Turn the strict level on for code that you do not trust";
        const problem = sandboxProblem();
        if (problem) throw new UserError(problem);
        return "";
      },
    ],
    [
      "Code hosting",
      async () => {
        const url = await originUrl(repoRoot);
        if (!url) return "not needed, because this project has no origin. Changes are merged on this machine.";
        return (await findForge(url, (await loadConfig(repoRoot)).gitlabServer)).check();
      },
    ],
  ];
  return Promise.all(
    checks.map(async ([name, check]) => {
      try {
        return { name, ok: true, detail: await check() };
      } catch (error) {
        const isOptional = spare.some((spare) => clis[spare].label === name);
        return { name, ok: false, detail: (error as Error).message, ...(isOptional && { isOptional }) };
      }
    }),
  );
}
