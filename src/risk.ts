import { sizeOf } from "./size.js";
import type { RiskKind, Run } from "./types.js";

/**
 * Words in the changed lines and file names that hint at a risk. One that says too much only costs a review,
 * so when in doubt a word belongs here. The spec agent also names the risks it knows of.
 */
const hints: [RiskKind, RegExp][] = [
  ["logins", /log[-_ ]?in\b|sign[-_ ]?in\b|passw(or)?d|passphrase|passkey|credential|authenticat|oauth|\bauth\b|\bjwt\b|\bsso\b|cookie|session[-_ ]?(id|key|token)|(api|access|refresh|secret|private)[-_ ]?(key|token)|bearer/i],
  ["permissions", /permission|authori[sz]|is[-_ ]?admin|\bacl\b|(user|has|require)[-_ ]?roles?\b|\broles\b|sudo|chmod|sandbox/i],
  ["payments", /payment|billing|invoice|refund|stripe|paypal|credit[-_ ]?card|\biban\b/i],
  ["user data", /e-?mail|phone[-_ ]?number|birth[-_ ]?(date|day)|date[-_ ]?of[-_ ]?birth|(home|street|postal|billing|ip)[-_ ]?address|personal[-_ ]?data|social[-_ ]?security/i],
  [
    "network",
    /\bfetch\(|XMLHttpRequest|axios|WebSocket|EventSource|sendBeacon|createServer|\.listen\(|\bcors\b|\bsockets?\b|\bcurl\b|\bwget\b|https?\.(get|post|request|client|server|listen)|\b(app|router|server)\.(get|post|put|patch|delete|use|route)\(|\brequests\.(get|post|put|patch|delete|session)|urllib|httpx|aiohttp|net\/http|reqwest|HttpClient|node:(http|https|net|tls|dgram)/i,
  ],
];

/** The lines that a diff adds or removes, with the names of its files. Taking a safeguard away is a risk too. */
const changedLines = (diff: string) => diff.split("\n").filter((line) => /^([+-]|rename )/.test(line)).join("\n");

/** What makes this change risky. Goes by the plan, by the packages that the user allowed, and by the changed lines. */
export function risksOf({ spec, approvedAdditions }: Pick<Run, "spec" | "approvedAdditions">, diff: string): RiskKind[] {
  const lines = changedLines(diff);
  const found = new Set<RiskKind>([
    ...(spec?.risks ?? []),
    ...(approvedAdditions.length > 0 ? (["new packages"] as const) : []),
    ...hints.flatMap(([kind, words]) => (words.test(lines) ? [kind] : [])),
  ]);
  return [...found];
}

/** Whether a medium or large change gets a security review. A large one always does. */
export const needsSecurityReview = (run: Run, diff: string) => sizeOf(run) === "large" || risksOf(run, diff).length > 0;

/** How the evidence of a security review begins that a change does not need. */
export const notNeeded = "Not needed";
