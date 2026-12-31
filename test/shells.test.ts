import { mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { afterAll, expect, it, vi } from "vitest";
import { stripVTControlCharacters } from "node:util";
import { Shells, shellKey } from "../src/shells.js";
import { Mouse, TerminalInput } from "../src/ui/mouse.js";

const opened: Shells[] = [];
afterAll(() => opened.splice(0).forEach((shells) => shells.close()));

const prompt = "test> ";
process.env.PS1 = prompt;

function start(shell = "/bin/sh") {
  const shells = new Shells({ shell, onBell: vi.fn() });
  opened.push(shells);
  shells.fit(60, 8);
  const lines = () => shells.current()?.lines.map(({ text }) => stripVTControlCharacters(text)) ?? [];
  const sees = (text: string) => vi.waitFor(() => expect(lines()).toContain(text), { timeout: 10_000, interval: 10 });
  /** Waits for the shell to ask for a command. What is typed before that ends up behind the prompt, as in any terminal. */
  const show = async (folder: string) => {
    const left = shells.show(folder, "a test");
    await vi.waitFor(() => expect(lines().join("\n")).toContain(prompt), { timeout: 10_000, interval: 10 });
    // In an object, because a promise in a promise would be waited for.
    return { left };
  };
  return { shells, lines, sees, show };
}
const folder = () => realpathSync(mkdtempSync(join(tmpdir(), "agentx-test-")));

it("runs a real shell with the user's own access", async () => {
  const { shells, sees, show } = start();
  const at = folder();
  process.env.EXAMPLE_API_KEY = "key-1";
  await show(at);
  delete process.env.EXAMPLE_API_KEY;
  // Something that needs a terminal, the folder, its size, and a variable that agents never get.
  shells.take('test -t 0 && echo "in $PWD"; stty size; echo "[$EXAMPLE_API_KEY]"\r');
  await sees(`in ${at}`);
  await sees("8 60");
  await sees("[key-1]");
  shells.fit(50, 6);
  shells.take("clear; stty size\r");
  await sees("6 50");
});

it("keeps what runs in a shell while the user is elsewhere, one for each folder", async () => {
  const { shells, lines, sees, show } = start();
  const [one, other] = [folder(), folder()];
  const { left } = await show(one);
  shells.take("word=kept\r");
  expect(shells.take(shellKey)).toBe(true);
  await left;
  expect(shells.current()).toBeUndefined();
  // Now the keys are for agentx.
  expect(shells.take("x")).toBe(false);
  await show(other);
  shells.take('echo "other [$word]"\r');
  await sees("other []");
  const { left: again } = await show(one);
  shells.take('echo "one [$word]"\r');
  await sees("one [kept]");
  expect(lines()).not.toContain("other []");
  shells.take("exit 3\r");
  await again;
  expect(shells.current()).toBeUndefined();
  await show(one);
  shells.take('echo "new [$word]"\r');
  await sees("new []");
});

it("shows colours, wide letters, and full lines as one", async () => {
  const { shells, sees, show } = start();
  const at = folder();
  writeFileSync(join(at, "out"), `\u001b[1;31mred\u001b[0m \u001b[38;2;1;2;3mown\u001b[0m 漢👍|\n${"a".repeat(70)}\n\u001b[32mend\u001b[0m\n`);
  await show(at);
  shells.take("cat out\r");
  await sees("a".repeat(60));
  const { lines } = shells.current()!;
  expect(lines.map(({ text }) => text)).toContain("\u001b[1m\u001b[31mred\u001b[0m \u001b[38;2;1;2;3mown\u001b[0m 漢👍|");
  expect(lines.map(({ text }) => text)).toContain("\u001b[32mend\u001b[0m");
  expect(lines.find(({ joins }) => joins)?.text).toBe("a".repeat(10));
});

it("gives programs the keys, pastes, and mouse in the way that they ask for", async () => {
  const { shells, sees, show } = start();
  await show(folder());
  const received = async (modes: string, act: () => void, bytes: number, expected: string) => {
    shells.take(`clear; stty raw -echo; printf '${modes}ready'; head -c ${bytes} | od -An -c | tr -d ' \\n'; stty sane; echo\r`);
    await sees("ready "); // With the cursor behind it.
    act();
    await sees(`ready${expected}`);
  };
  await received("", () => shells.take("\u001b[A\u001b[200~hi\u001b[201~"), 5, "033[Ahi");
  await received("\\033[?1h\\033[?2004h", () => shells.take("\u001b[A\u001b[200~hi\u001b[201~"), 17, "033OA033[200~hi033[201~");
  await received("\\033[?1000h\\033[?1006h", () => shells.click({ x: 2, y: 1 }), 18, "033[<0;3;2M033[<0;3;2m");
});

it("scrolls back, and to the end again with the next key", async () => {
  const { shells, sees, show } = start();
  await show(folder());
  shells.take("seq 50\r");
  await sees("50");
  shells.scroll(-10, { x: 0, y: 0 });
  expect(shells.current()).toMatchObject({ above: 10 });
  await sees("35");
  shells.take(" ");
  await sees("50");
});

it("says when the shell does not start", async () => {
  const { shells } = start("/bin/false");
  await expect(shells.show(folder(), "a test")).rejects.toThrow("Your shell /bin/false did not start.");
});

it("sends keys to where they go once the shell is open, however fast they come", async () => {
  const terminal = new PassThrough();
  const [forShell, forInk]: string[][] = [[], []];
  let isOpen = false;
  const input = new TerminalInput(terminal as unknown as NodeJS.ReadStream, new PassThrough() as unknown as NodeJS.WriteStream, new Mouse(), (keys) => {
    if (isOpen) forShell!.push(keys);
    return isOpen;
  });
  input.on("data", (keys: Buffer | string) => {
    forInk!.push(keys.toString());
    if (keys.toString() === shellKey) isOpen = true;
  });
  input.start();
  terminal.write(`idea${shellKey}git status\r`);
  await vi.waitFor(() => expect(forShell).toEqual(["git status\r"]));
  expect(forInk).toEqual(["idea", shellKey]);
});
