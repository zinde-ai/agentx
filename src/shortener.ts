import { randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import { appendFileSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { basename, dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

/*
 * Sends long output of tests, builds, and linters through context-mode. This file is also a program of its own, which the AI tools start
 * for an agent, so it uses nothing but Node.js:
 *
 *   shortener hook <settings>    Changes a command that an agent wants to run, so that its output comes here.
 *   shortener <server> <file>    Takes that output, keeps all of it in the file, and prints the part that matters.
 */

/**
 * How many bytes an agent gets at most. Shorter output stays as it is. From 4,096 on, context-mode's own hook would cut it
 * once more, down to a line or two.
 */
const most = 4000;

/** What to look for. The agent did not say, but whoever runs tests, a build, or a linter wants to know this. */
const intent = "errors, failing tests and warnings";

/** How long context-mode may take. After that, the agent gets the output as it is. */
const patience = 20_000;

export interface HookSettings {
  agent: "claude-code" | "codex";
  /** Copies of this file and of the one that starts context-mode, where the commands of an agent can open them. */
  program: string;
  server: string;
  /** Where the whole outputs are kept. */
  folder: string;
  /** The project's own commands, such as the one for its tests. */
  commands: string[];
}

export interface Shortened {
  /** How many bytes the command printed, and how many of them the agent gets. */
  from: number;
  to: number;
}

export const describeSize = (bytes: number) => (bytes < 1000 ? `${bytes} B` : bytes < 1_000_000 ? `${(bytes / 1000).toFixed(1)} KB` : `${(bytes / 1_000_000).toFixed(1)} MB`);
export const describeShortened = ({ from, to }: Shortened) => `context-mode shortened this output from ${describeSize(from)} to ${describeSize(to)}`;

const note = /\n?\[agentx: context-mode shortened this output \((\d+) to (\d+) bytes\)\.[^\n\]]*\]/;
/** What the plugin writes when it runs a command itself, and when it cuts what another tool has returned. */
const ownSigns = [/^exit \d+\b[^\n]* (\d+) B\n/, /\bCut, (\d+) B\. /, /searches the whole output \((\d+) B\)/];

/** Finds out from what an agent got whether context-mode has shortened it. */
export function readShortened(text: string): Shortened | undefined {
  const [, from, to] = note.exec(text) ?? [];
  if (from && to) return { from: Number(from), to: Number(to) };
  const size = Number(ownSigns.map((sign) => sign.exec(text)?.[1]).find(Boolean) ?? 0);
  const left = Buffer.byteLength(text);
  // Otherwise it only says how much there was.
  return size > left ? { from: size, to: left } : undefined;
}

/** Why context-mode could not shorten an output, if it was asked to. */
export const whyNotShortened = (text: string) => /\[agentx: context-mode could not shorten this output: ([^\n]*)\]\s*$/.exec(text)?.[1];

export const withoutNote = (text: string) => text.replace(note, "");

/** Programs that test, build, or check a project, at the start of a command. */
const task = "(test|spec|e2e|build|compile|lint|check|typecheck|type-check|types|coverage|format|verify|validate|ci)";
const programs = [
  `(npm|pnpm|yarn|bun|deno)( run| run-script| task)?( -\\S+)* (t|${task}([:_.-]\\S*)?)`,
  "(vitest|jest|mocha|ava|tap|c8|nyc|playwright test|cypress run|node (\\S+ )*--test|tsc|vue-tsc|eslint|oxlint|biome|prettier|stylelint|webpack|rollup|vite build|next build|knip|markdownlint\\S*)",
  "(pytest|tox|nox|ruff|mypy|pyright|flake8|pylint|black|isort|coverage|unittest)",
  "cargo( \\+\\S+)? (test|t|nextest|build|b|check|c|clippy|fmt|doc)",
  "(go (test|build|vet)|golangci-lint|staticcheck|gofmt)",
  `(make|just|task|rake|bundle exec rake)( -\\S+)*( ${task}([:_.-]\\S*)?|$)`,
  "((\\./)?(gradlew|mvnw)|gradle|mvn|sbt|turbo|nx)( \\S+)*? \\S*(test|build|compile|lint|check|verify|package|assemble)\\S*",
  "(cmake --build|ctest|ninja|bazel (test|build))",
  "(dotnet (test|build|format)|swift (test|build)|xcodebuild|swiftlint|(flutter|dart) (test|analyze|build|format))",
  "(rspec|rubocop|rails test|phpunit|phpstan|psalm|phpcs|mix (test|compile|credo|format)|shellcheck|hadolint)",
];
const starters = "((time|nice|npx( -\\S+)*|bunx|pnpm exec|pnpm dlx|yarn exec|uv run|poetry run|pipenv run|hatch run|bundle exec|python3? -m|(\\./)?node_modules/\\.bin/|(\\./)?vendor/bin/|\\.?venv/bin/) ?)*";
const variables = "(\\w+=[^\\s'\"]* )*";
const isTask = new RegExp(`^${variables}${starters}(${programs.join("|")})(\\s|$)`);
/** What may stand beside it. Anything else could show code, which an agent has to see as it is, or be something that a rule forbids. */
const isBeside = new RegExp(`^${variables}(cd|echo|printf|true|pwd|set -\\w+|export \\w+=\\S*|exit( \\S+)?)(\\s|$)`);
const isFilter = /^(tail|head|grep|egrep|rg|sort|uniq|wc|tee|sed -n)(\s|$)/;

const partsOf = (command: string) => command.split(/(&&|\|\||;|\n|\|&?|(?<![<>])&(?!>))/);
const isPipe = (separator: string | undefined) => separator?.startsWith("|") === true && separator !== "||";

/**
 * Has the output of tests, builds, and linters in a command go through a program. Returns nothing for a command that does anything else as
 * well, or that does not wait for them to end.
 * @param through Gives the program for each of them.
 */
export function pipeChecks(command: string, commands: readonly string[], through: () => string): string | undefined {
  if (/\$\(|`|<<|<\(|>\(|\\\n/.test(command)) return undefined;
  const own = commands.flatMap(partsOf).map((part) => part.trim()).filter((part) => /\w/.test(part));
  const parts = partsOf(command);
  let isInTask = false;
  let hasTask = false;
  for (let index = 0; index < parts.length; index += 2) {
    const raw = parts[index]!;
    const part = raw.trim().replace(/^\(\s*|\s*\)$/g, "").replace(/\s+/g, " ");
    // It goes on in the background, or a quoted text has been cut in two.
    if (parts[index + 1] === "&" || raw.split("'").length % 2 === 0 || raw.split('"').length % 2 === 0) return undefined;
    if (part === "") continue;
    if (!isPipe(parts[index - 1])) {
      isInTask = isTask.test(part) || own.some((one) => part === one || part.startsWith(`${one} `));
      if (!isInTask && !isBeside.test(part)) return undefined;
    } else if (!isFilter.test(part)) return undefined;
    if (!isInTask || isPipe(parts[index + 1])) continue;
    hasTask = true;
    const end = raw.trimEnd();
    parts[index] = `${end} 2>&1 | ${through()}${raw.slice(end.length)}`;
  }
  return hasTask ? parts.join("").trimEnd() : undefined;
}

const quote = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`;

export const self = fileURLToPath(import.meta.url);

/** How an AI tool starts this program before an agent runs a command. */
export const hookCommand = (settings: HookSettings) => [process.execPath, self, "hook", JSON.stringify(settings)].map(quote).join(" ");

const start = "set -o pipefail; ";
const word = "'(?:[^']|'\\\\'')*'";
const detour = new RegExp(` 2>&1 \\| ${word} '(?:[^']|'\\\\'')*/shortener\\.m[jt]s' ${word} ${word}`, "g");

/** The same command, with the output of its tests, builds, and linters going through this program. It still ends with its own exit code. */
export function throughShortener(command: string, { program, server, folder, commands }: Omit<HookSettings, "agent">): string | undefined {
  const changed = pipeChecks(command, commands, () => [process.execPath, program, server, join(folder, `${randomBytes(4).toString("hex")}.txt`)].map(quote).join(" "));
  return changed && `${start}${changed}`;
}

/** What the agent wrote. */
export const withoutShortener = (command: string): string => (command.startsWith(start) && command.search(detour) > 0 ? command.slice(start.length).replace(detour, "") : command);

/** Whether a rule of the user's own for Codex could be about this command. Codex does not find it in a longer one, so it has to stay as it is. */
function hasRule(command: string): boolean {
  try {
    const rules = readFileSync(join(process.env.CODEX_HOME || join(homedir(), ".codex"), "rules", "default.rules"), "utf8");
    return command.split(/[\s;&|()]+/).some((word) => word !== "" && rules.includes(JSON.stringify(word)));
  } catch {
    return false;
  }
}

/** What to tell an AI tool that is about to run a command for an agent. */
function changeCommand(call: { tool_input?: { command?: unknown; run_in_background?: unknown } }, { agent, ...settings }: HookSettings) {
  const { command, run_in_background: isBackground } = call.tool_input ?? {};
  if (typeof command !== "string" || isBackground) return undefined;
  // Codex uses the user's shell, and only these two can tell how the first command of a pipe ended.
  if (agent === "codex" && (hasRule(command) || !/^(ba|z)sh$/.test(basename(userInfo().shell ?? "")))) return undefined;
  const changed = throughShortener(command, settings);
  // Codex only takes a changed command together with a yes. Its rules, its sandbox, and its review still decide about the command.
  return changed && { hookSpecificOutput: { hookEventName: "PreToolUse", ...(agent === "codex" && { permissionDecision: "allow" }), updatedInput: { ...call.tool_input, command: changed } } };
}

/** Has context-mode find the part of a file that matters. */
function askContextMode(program: string, file: string, cwd: string, env: NodeJS.ProcessEnv): Promise<string> {
  return new Promise((resolve, reject) => {
    // With the node on the PATH, as the plugin does. It needs a newer one than agentx.
    const server = spawn("node", [program, "--agent", "claude-code"], { cwd, env, stdio: ["pipe", "pipe", "ignore"] });
    const end = (act: () => void) => {
      clearTimeout(timer);
      server.kill();
      act();
    };
    const fail = (why: string) => end(() => reject(new Error(why)));
    const timer = setTimeout(() => fail("it took too long"), patience);
    const send = (message: object) => server.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
    server.on("error", (error) => fail(error.message));
    server.on("close", () => fail("it ended without an answer"));
    server.stdin.on("error", () => undefined);
    createInterface({ input: server.stdout }).on("line", (line) => {
      let message: { id?: number; result?: { content?: { text?: string }[] }; error?: { message?: string } };
      try {
        message = JSON.parse(line);
      } catch {
        return;
      }
      if (message.error) fail(message.error.message ?? "it gave an error");
      else if (message.id === 1) {
        send({ method: "notifications/initialized" });
        send({ id: 2, method: "tools/call", params: { name: "ctx_execute", arguments: { language: "shell", code: `cat ${quote(file)}`, intent } } });
      } else if (message.id === 2) {
        const text = (message.result?.content ?? []).map((part) => part.text ?? "").join("\n");
        // Its first line says how the command ended. Anything else is a problem of its own, such as a database that it cannot open.
        const found = /^exit 0\b.*\n([\s\S]*)$/.exec(text)?.[1];
        if (found === undefined) fail(/^Tool .* not found$/.test(text) ? "it needs Node.js 24.15 or newer" : text.split("\n")[0]!.slice(0, 200) || "it gave no answer");
        else end(() => resolve(found.replace(/\n?ctx_search\(\{.*\}\)\s*$/, "").trim()));
      }
    });
    send({ id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "agentx", version: "1" } } });
  });
}

/** Whole lines from the start of a text, up to a number of bytes. */
function firstLines(text: string, limit: number): string {
  if (Buffer.byteLength(text) <= limit) return text;
  const start = Buffer.from(text).subarray(0, Math.max(0, limit)).toString("utf8");
  return start.slice(0, Math.max(0, start.lastIndexOf("\n")));
}

/** A line that says that something is wrong, unless it says that nothing is, or belongs to a test that passed. */
const isWrong = (line: string) =>
  /(^|[^\w-])(errors?|fail(ed|ure|ures|s)?|fatal|panic(ked)?|not ok|assert\w*|\w*(Error|Exception))\b|[✗✘×✖]/i.test(line) &&
  !/^\s*([✓✔√]|ok\b|PASS\b|--- PASS)|\b(PASSED|ok)(\s*\[.*\])?$|\b(0|no) (errors?|fail\w*)/i.test(line);

/**
 * The lines that say what is wrong, with those around them, up to a number of bytes. context-mode looks for words, so among
 * thousands of similar lines it can miss the only error, and an agent without it could not fix anything.
 */
function errorsIn(lines: string[], limit: number): string {
  const kept: string[] = [];
  // Many logs repeat a harmless message, and once is enough.
  const seen = new Set<string>();
  let [size, next] = [0, 0];
  for (const [index, line] of lines.entries()) {
    if (!isWrong(line) || seen.has(line)) continue;
    const from = Math.max(next, index - 2);
    const block = from > next && next > 0 ? ["..."] : [];
    for (const one of lines.slice(from, Math.max(next, index + 7))) {
      if (one.trim() !== "" && seen.has(one)) continue;
      seen.add(one);
      block.push(one.length > 300 ? `${one.slice(0, 300)}...` : one);
    }
    size += Buffer.byteLength(block.join("\n")) + 1;
    if (size > limit) break;
    kept.push(...block);
    next = Math.max(next, index + 7);
  }
  return kept.join("\n");
}

/**
 * The part of a long output that matters, with a line that says so. Short output comes back as it is, and so does
 * output that context-mode cannot shorten.
 * @param server The file that starts context-mode.
 * @param file Where to keep all of it.
 */
export async function shortenOutput(output: string, { server, file, cwd, env }: { server: string; file: string; cwd: string; env: NodeJS.ProcessEnv }): Promise<string> {
  const text = output.replace(/\u001b\[[0-9;]*[A-Za-z]/g, "").trimEnd();
  const from = Buffer.byteLength(output);
  if (from <= most) return output;
  try {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, `${text}\n`);
    const found = await askContextMode(server, file, cwd, env);
    const line = (to: number) => `[agentx: context-mode shortened this output (${from} to ${to} bytes). All of it is in ${file}]`;
    const lines = text.split("\n");
    // Totals are at the end, and whoever reads this has to see them.
    const last = lines.slice(-5).join("\n").slice(-800);
    const room = most - Buffer.byteLength(line(from)) - Buffer.byteLength(last) - 20;
    // The rest is for what context-mode finds.
    const errors = errorsIn(lines.slice(0, -5), room * 0.6);
    const shown = new Set(`${errors}\n${last}`.split("\n"));
    const more = firstLines(found.split("\n").filter((one) => !shown.has(one)).join("\n"), room - Buffer.byteLength(errors));
    const part = [errors, more, last].filter((one) => one.trim() !== "").join("\n...\n");
    return `${part}\n${line(Buffer.byteLength(part))}`;
  } catch (error) {
    return `${output.trimEnd()}\n[agentx: context-mode could not shorten this output: ${(error as Error).message}]\n`;
  }
}

async function main([first, second]: string[]) {
  // Kept from the start, because the command can be stopped before it ends, and then this program too.
  const file = first === "hook" ? undefined : second;
  if (file) mkdirSync(dirname(file), { recursive: true });
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(chunk as Buffer);
    if (file) appendFileSync(file, chunk as Buffer);
  }
  const input = Buffer.concat(chunks).toString("utf8");
  if (first === "hook") {
    const change = changeCommand(JSON.parse(input), JSON.parse(second!));
    if (change) process.stdout.write(JSON.stringify(change));
  } else if (first && file) {
    const text = await shortenOutput(input, { server: first, file, cwd: process.cwd(), env: process.env });
    if (text === input) rmSync(file, { force: true });
    process.stdout.write(text);
  }
}

const isProgram = () => {
  try {
    return process.argv[1] !== undefined && realpathSync(process.argv[1]) === realpathSync(self);
  } catch {
    return false;
  }
};
if (isProgram()) await main(process.argv.slice(2));
