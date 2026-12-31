import { it } from "vitest";
import { SetupScreen } from "../../src/ui/setup.js";
import { shoot, tempProject } from "./shop.js";

const nothing = () => undefined;

/** A project called bakery, with tests and two more checks. */
const bakery = () =>
  tempProject("bakery", {
    files: {
      "tsconfig.json": "{}\n",
      "eslint.config.js": "export default [];\n",
      "test/bread.test.js": 'import { test } from "node:test";\ntest("bakes", () => {});\n',
    },
  });

const screen = (repo: string, height: number) => (
  <SetupScreen
    repoRoot={repo} project="bakery" above={[{ name: "Projects", go: nothing }, { name: "bakery", go: nothing }]} width={108} height={height}
    checks={[]} onCheck={nothing} findTools={async () => ["claude"]} onDone={nothing} isUndecided={false} onAgreeToShare={async () => undefined}
  />
);

it("the guided setup, with what agentx found in a project", async () => {
  await shoot("setup.png", screen(bakery(), 20), { columns: 110, rows: 20, sees: "Set up agentx for bakery?" });
});

it("one of the questions, with the default selected", async () => {
  const down = "\u001b[B";
  await shoot("setup-question.png", screen(bakery(), 18), {
    columns: 110, rows: 18, sees: "Set up agentx for bakery?",
    then: async (window) => {
      await window.type(down, "\r");
      await window.sees("question 1 of");
      // Each answer keeps what counts now, until the question about builders.
      for (let question = 1; question < 9; question += 1) {
        await window.type("\r");
        await window.sees(`question ${question + 1} of`);
      }
    },
    sees2: "How many builders",
  });
});
