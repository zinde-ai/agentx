import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Box } from "ink";
import { useSyncExternalStore } from "react";
import { it } from "vitest";
import { Shells } from "../../src/shells.js";
import { RunScreen } from "../../src/ui/run.js";
import { ShellPanel, shellHeight } from "../../src/ui/shell.js";
import type { Activity } from "../../src/types.js";
import { openWindow } from "../window.js";
import { takePicture } from "./render.js";
import { pictureFile } from "./files.js";
import { shopRun, task, toShop } from "./shop.js";
import { emptyReport } from "./coupons.js";

const nothing = () => undefined;
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** The run's own copy of the shop: a branch with one commit, in a folder under the home folder. */
function copyOfTheShop() {
  const home = mkdtempSync(join(tmpdir(), "agentx-home-"));
  process.env.HOME = home;
  // A pager would wait for a key and hide the prompt.
  process.env.GIT_PAGER = "cat";
  const folder = join(home, ".agentx", "worktrees", "show-the-login-error-cb2a");
  mkdirSync(folder, { recursive: true });
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=shop", "-c", "user.email=shop@example.com", ...args], { cwd: folder, stdio: "ignore" });
  git("init", "--quiet", "--initial-branch=agentx/show-the-login-error-cb2a");
  mkdirSync(join(folder, "src"));
  writeFileSync(join(folder, "src", "show-the-login-error-cb2a.js"), "export const loginError = 'Check your password and try again.';\n");
  git("add", "--all");
  git("commit", "--quiet", "--message", "Show login errors in plain words");
  return folder;
}

function Below({ shells, columns, rows }: { shells: Shells; columns: number; rows: number }) {
  const view = useSyncExternalStore(shells.subscribe, shells.current);
  const height = shellHeight(rows);
  const since = (seconds: number) => new Date(Date.now() - seconds * 1000).toISOString();
  const item = shopRun("login", {
    title: "Show login errors in plain words", cost: 0.46, state: "working",
    run: {
      stage: "test", tasks: [task("T1", "Show login errors in plain words", "done")],
      builds: [{ ...emptyReport, task: "T1", summary: "Login errors now say what to do next instead of showing a code." }] as never,
    },
  });
  item.activity = [{ at: since(4), who: "tester", task: "", line: "Starting", action: { kind: "search", target: "" } } as Activity];
  return (
    <Box flexDirection="column" height={rows} overflow="hidden">
      <Box flexDirection="column" paddingX={1} height={rows - height} overflow="hidden">
        <RunScreen item={item} above={toShop} width={columns - 2} height={rows - height} loadDiff={async () => ""} onAnswer={nothing} onToggle={nothing} folders={[]} onMove={nothing} onTasks={nothing} onShell={nothing} onBack={nothing} />
      </Box>
      {view && <ShellPanel shells={shells} view={view} width={columns} top={rows - height} height={height} />}
    </Box>
  );
}

it("the user's own shell below a run, in the run's copy of the project", async () => {
  const folder = copyOfTheShop();
  const [columns, rows] = [110, 31];
  const shells = new Shells({ shell: "/bin/sh", onBell: nothing });
  shells.fit(columns, shellHeight(rows) - 1);
  const window = await openWindow(() => <Below shells={shells} columns={columns} rows={rows} />, { columns, rows, takes: (keys) => shells.take(keys) });
  await window.sees("Working now");
  void shells.show(folder, "this run's copy of the project");
  await window.sees("Your shell");
  shells.take("PS1='shop $ '; clear\r");
  await wait(500);
  shells.take("git status --short --branch\r");
  await window.sees("## agentx/show-the-login-error-cb2a");
  shells.take("git show --stat --oneline\r");
  await window.sees("1 file changed");
  await wait(500);
  takePicture(window.emulator, pictureFile("shell.png"), { columns });
  shells.close();
  window.close();
});
