import { homedir } from "node:os";
import { join } from "node:path";
import { Text } from "ink";
import { it } from "vitest";
import type { Projects } from "../../src/projects.js";
import { look } from "../../src/ui/theme.js";
import { ProjectsScreen } from "../../src/ui/projects.js";
import { finishedRuns, mergedRun, shoot, shopRun } from "./shop.js";

const nothing = () => undefined;

it("the list of all projects, with what waits in each", async () => {
  const code = join(homedir(), "code");
  const view = {
    projects: [
      {
        path: join(code, "shop"), name: "shop", isMissing: false,
        runs: [
          shopRun("csv", { title: "Add a CSV export to the reports page", cost: 0.16, run: { stage: "spec" }, decision: { title: "Which format?", options: [] } }),
          shopRun("search", { title: "Remember the last search", cost: 0.15, minutes: 60, run: { stage: "build" } }),
          ...finishedRuns(),
        ],
      },
      { path: join(code, "recipes"), name: "recipes", isMissing: false, runs: [mergedRun("soup", "Add a soup page", 0.92, 480)] },
    ],
    found: { folder: code, paths: ["bakery", "blog", "invoices"].map((name) => join(code, name)) },
  };
  const projects = { subscribe: () => () => undefined, current: () => view, search: async () => undefined } as unknown as Projects;
  await shoot(
    "projects.png",
    <>
      <ProjectsScreen
        projects={projects} questions={[]} width={108} height={27} onSelect={nothing} onOpen={nothing} onSay={nothing}
        onOpenQuestion={nothing} onDeleteQuestion={nothing} onForget={nothing} onShell={nothing} onQuit={nothing}
      />
      <Text color={look.good}>✓ Started in shop. It asks you before it builds anything.</Text>
    </>,
    { columns: 110, rows: 28, sees: "Found in ~/code" },
  );
});
