import { homedir } from "node:os";
import { join } from "node:path";
import { Text } from "ink";
import { it } from "vitest";
import type { Projects } from "../../src/projects.js";
import { look } from "../../src/ui/theme.js";
import { ProjectsScreen } from "../../src/ui/projects.js";
import { mergedRun, shoot, shopRun } from "./shop.js";

const nothing = () => undefined;

it("the list of all projects, with ideas that change several of them", async () => {
  const code = join(homedir(), "code");
  const view = {
    projects: [
      { path: join(code, "shop"), name: "shop", isMissing: false, runs: [shopRun("calories", { title: "Show the calories of a recipe", cost: 0.12, run: { stage: "spec", across: { idea: "calories", part: "shop", projects: ["recipes", "shop"] } }, decision: { title: "Where do the calories go?", options: [] } })] },
      { path: join(code, "recipes"), name: "recipes", isMissing: false, runs: [mergedRun("soup", "Add a soup page", 0.92, 480)] },
      { path: join(code, "admin"), name: "admin", isMissing: false, runs: [] },
    ],
    found: { folder: code, paths: [] as string[] },
    root: code,
    across: [
      { id: "calories", idea: "Show the calories of a recipe in the shop", title: "Show the calories of a recipe", projects: ["recipes", "shop"], runs: { recipes: "calories-r", shop: "calories" } },
      { id: "gift-cards", idea: "Sell gift cards", title: "Sell gift cards", projects: ["shop", "admin"] },
    ],
  };
  const projects = { subscribe: () => () => undefined, current: () => view, search: async () => undefined } as unknown as Projects;
  await shoot(
    "across.png",
    <>
      <ProjectsScreen
        projects={projects} questions={[]} width={108} height={20} onSelect={nothing} onOpen={nothing} onSay={nothing}
        onOpenQuestion={nothing} onDeleteQuestion={nothing} onForget={nothing} onShell={nothing} onQuit={nothing}
      />
      <Text color={look.good}>✓ Kept for later in the backlog of the root, for shop and admin.</Text>
    </>,
    { columns: 110, rows: 21, sees: "Across projects" },
  );
});
