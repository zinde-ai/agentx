import { spawn } from "node:child_process";

interface Program {
  command: string;
  args?: string[];
  env?: NodeJS.ProcessEnv;
  encoding?: BufferEncoding;
}

/** The programs that could reach the user's clipboard, the best one first. */
export function clipboardPrograms(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): Program[] {
  // Over SSH they would fill the clipboard of the other machine.
  if (env.SSH_CONNECTION || env.SSH_TTY) return [];
  // Without this, pbcopy garbles everything but plain letters where the shell has no language set.
  if (platform === "darwin") return [{ command: "pbcopy", env: { ...env, LC_ALL: "en_US.UTF-8" } }];
  if (env.WSL_DISTRO_NAME) return [{ command: "clip.exe", encoding: "utf16le" }];
  return [
    ...(env.WAYLAND_DISPLAY ? [{ command: "wl-copy" }] : []),
    ...(env.DISPLAY ? [{ command: "xclip", args: ["-selection", "clipboard"] }, { command: "xsel", args: ["--input", "--clipboard"] }] : []),
  ];
}

/**
 * Puts a text on the user's clipboard. Resolves to false when only the terminal could be asked to do that,
 * because not every terminal does, and none of them says so.
 */
export async function copyText(text: string, terminal: NodeJS.WritableStream, programs = clipboardPrograms()): Promise<boolean> {
  for (const program of programs) if (await fill(program, text)) return true;
  terminal.write(`\u001b]52;c;${Buffer.from(text).toString("base64")}\u0007`);
  return false;
}

function fill({ command, args = [], env, encoding = "utf8" }: Program, text: string): Promise<boolean> {
  return new Promise((resolve) => {
    // Some of them stay behind to hand the text out, so nothing may wait for their output.
    const child = spawn(command, args, { env, stdio: ["pipe", "ignore", "ignore"] });
    child.on("error", () => resolve(false));
    child.on("exit", (code) => resolve(code === 0));
    child.stdin.on("error", () => undefined); // It may end without reading.
    child.stdin.end(Buffer.from(text, encoding));
  });
}
