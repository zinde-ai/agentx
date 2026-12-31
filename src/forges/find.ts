import { configFile } from "../config.js";
import { run } from "../shell.js";
import { UserError } from "../types.js";
import type { Forge } from "./forge.js";
import { GitHub } from "./github.js";
import { GitLab } from "./gitlab.js";

// What ssh is given starts with a letter or digit, so that it cannot be taken for an option.
const path = String.raw`(?<path>[^/:]+(?:/[^/:]+)*/[^/:]+?)(?:\.git)?/?$`;
const sshRemote = new RegExp(String.raw`^(?<destination>(?:\w[\w.-]*@)?(?<host>\w[\w.-]*)):/?${path}`);
const sshUrl = new RegExp(String.raw`^(?<destination>ssh://(?:\w[\w.-]*@)?(?<host>\w[\w.-]*))(?::\d+)?/${path}`);
const webUrl = new RegExp(String.raw`^(?:https?|git)://(?:[^@/]*@)?(?<host>\w[\w.-]*)(?::\d+)?/${path}`);

const isGitHub = (host: string) => /^(?:www\.|ssh\.)?github\.com$/i.test(host);

/** The GitLab server that a host name clearly belongs to, such as gitlab.example.com. */
function gitLabAt(host: string): string | undefined {
  if (/^(?:www\.|altssh\.)?gitlab\.com$/i.test(host)) return "gitlab.com";
  return /^(?:\w[\w-]*\.)*gitlab\.[\w.-]+$/i.test(host) ? host.toLowerCase() : undefined;
}

/** The server behind a name such as "github-work", which people with several accounts set up in ~/.ssh/config. */
async function sshHostName(destination: string): Promise<string | undefined> {
  // This only prints the settings. It does not connect.
  const result = await run("ssh", ["-G", destination], { cwd: process.cwd() }).catch(() => undefined);
  return /^hostname (\S+)$/m.exec(result?.stdout ?? "")?.[1];
}

/**
 * Finds the adapter for the address of origin.
 * @param gitlabServer From the settings, for a server whose name does not say that it is GitLab.
 */
export async function findForge(url: string, gitlabServer?: string): Promise<Forge> {
  const { host, path, destination } = (sshUrl.exec(url) ?? webUrl.exec(url) ?? sshRemote.exec(url))?.groups ?? {};
  if (host && path) {
    // The name in the SSH settings comes second, because it can stand for anything.
    const isKnown = isGitHub(host) || gitLabAt(host) === "gitlab.com";
    const behind = destination && !isKnown ? await sshHostName(destination) : undefined;
    const hosts = behind ? [behind, host] : [host];
    const [owner, repo, ...more] = path.split("/");
    if (hosts.some(isGitHub) && more.length === 0) return new GitHub(owner!, repo!);
    const server = gitlabServer ?? hosts.map(gitLabAt).find(Boolean);
    if (server && !hosts.some(isGitHub)) return new GitLab(server, path);
  }
  const shown = url.replace(/\/\/[^@/]*@/, "//");
  const problem = `agentx works with GitHub and GitLab, but origin is ${shown}.`;
  if (!host || isGitHub(host)) throw new UserError(problem);
  throw new UserError(
    `${problem} If that is your own GitLab server, add "gitlabServer": "git.example.com" to ${configFile}, with the name it has on the web.` +
      (destination ? ` If ${host} is a name from your SSH settings, its HostName there must be the server's real name.` : ""),
  );
}
