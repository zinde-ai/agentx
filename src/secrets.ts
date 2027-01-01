import { createHash } from "node:crypto";

/** Something in a change that looks like a login, a key, or a file that holds one. It never holds the secret itself. */
export interface SecretFinding {
  /** What it looks like, such as "a GitHub token". */
  kind: string;
  file: string;
  /** Where it is in the new file. Not there for a file that is named like one with a secret. */
  line?: number;
  /** The same for the same text, so that the user's answer can hold for it. It does not let anybody get back to the text. */
  id: string;
}

/** The shapes that secrets have. Only those with a clear beginning, because a guess that is often wrong gets ignored. */
const shapes: [string, RegExp][] = [
  ["a private key", /-----BEGIN (?:[A-Z]+ )*PRIVATE KEY(?: BLOCK)?-----/],
  ["an AWS access key", /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/],
  ["a GitHub token", /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{50,})\b/],
  ["a GitLab token", /\bglpat-[A-Za-z0-9_-]{20,}/],
  ["an Anthropic or OpenAI key", /\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{32,}/],
  ["a Slack token", /\bxox[abprs]-[A-Za-z0-9-]{10,}/],
  ["an npm token", /\bnpm_[A-Za-z0-9]{36}\b/],
  ["a Google API key", /\bAIza[0-9A-Za-z_-]{35}\b/],
  ["a Stripe key", /\b[sr]k_live_[0-9A-Za-z]{24,}/],
  ["a token for a registry", /_authToken\s*=\s*(?!\$\{)[^\s$]{8,}/],
];

/** Files that are there to hold a login or a key. */
const secretFile = /(^|\/)(\.env(\.(?!example$|sample$|template$|dist$|defaults$)[\w.-]+)?|id_(?:rsa|dsa|ecdsa|ed25519)|\.netrc|\.git-credentials|\.pypirc|[^/]+\.(?:p12|pfx|jks|keystore))$/i;

const idOf = (...parts: string[]) => createHash("sha256").update(parts.join("\0")).digest("hex").slice(0, 16);

/** Looks at the lines that a diff adds, and at the files that it adds. */
export function secretsIn(diff: string): SecretFinding[] {
  const found: SecretFinding[] = [];
  let file = "";
  let line = 0;
  let isInHunk = false;
  for (const text of diff.split("\n")) {
    if (text.startsWith("diff --git ")) {
      file = /^diff --git a\/.* b\/(.*)$/.exec(text)?.[1] ?? "";
      isInHunk = false;
    } else if (!isInHunk && text.startsWith("new file mode")) {
      if (secretFile.test(file)) found.push({ kind: "a file that holds a login or a key", file, id: idOf("file", file) });
    } else if (text.startsWith("@@")) {
      line = Number(/\+(\d+)/.exec(text)?.[1] ?? 1);
      isInHunk = true;
    } else if (isInHunk && text.startsWith("+")) {
      for (const [kind, shape] of shapes) {
        const match = shape.exec(text.slice(1));
        if (match) found.push({ kind, file, line, id: idOf(kind, file, match[0]) });
      }
      line += 1;
    } else if (isInHunk && text.startsWith(" ")) line += 1;
  }
  return found;
}
