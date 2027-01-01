import { describe, expect, it } from "vitest";
import { secretsIn } from "../src/secrets.js";

const add = (path: string, lines: string[], mode = "") => `diff --git a/${path} b/${path}\n${mode}--- a/${path}\n+++ b/${path}\n@@ -1,1 +1,${lines.length + 1} @@\n keep\n${lines.map((line) => `+${line}`).join("\n")}\n`;

describe("secretsIn", () => {
  it("finds keys and tokens in the lines that are added, with their place and without their text", () => {
    const token = `ghp_${"a1B2".repeat(9)}`;
    const found = secretsIn(add("src/a.ts", ["const x = 1;", `const t = "${token}";`, "-----BEGIN OPENSSH PRIVATE KEY-----", "key AKIAABCDEFGHIJKLMNOP"]));
    expect(found.map(({ kind, file, line }) => [kind, file, line])).toEqual([
      ["a GitHub token", "src/a.ts", 3],
      ["a private key", "src/a.ts", 4],
      ["an AWS access key", "src/a.ts", 5],
    ]);
    expect(JSON.stringify(found)).not.toContain(token);
  });

  it("gives the same text the same fingerprint, and other text another", () => {
    const [one] = secretsIn(add("a.txt", [`npm_${"x".repeat(36)}`]));
    const [same] = secretsIn(add("a.txt", ["other", `npm_${"x".repeat(36)}`]));
    const [other] = secretsIn(add("a.txt", [`npm_${"y".repeat(36)}`]));
    expect(same!.id).toBe(one!.id);
    expect(other!.id).not.toBe(one!.id);
  });

  it("finds files that are made to hold a login", () => {
    for (const file of [".env", "app/.env.production", "deploy/id_ed25519", "cert/site.p12", ".netrc"]) {
      expect(secretsIn(add(file, ["x=1"], "new file mode 100644\n")).map((found) => found.kind), file).toContain("a file that holds a login or a key");
    }
    for (const file of [".env.example", "src/environment.ts", "docs/idea.md"]) expect(secretsIn(add(file, ["x=1"], "new file mode 100644\n")), file).toEqual([]);
  });

  it("leaves alone what is removed, what was there before, and plain text", () => {
    const key = "-----BEGIN RSA PRIVATE KEY-----";
    expect(secretsIn(`diff --git a/a b/a\n--- a/a\n+++ b/a\n@@ -1,2 +1,1 @@\n-${key}\n keep\n`)).toEqual([]);
    expect(secretsIn(add("a.md", ["The sk-ant key is set in the settings.", "Use _authToken=${NPM_TOKEN} here."]))).toEqual([]);
  });
});
