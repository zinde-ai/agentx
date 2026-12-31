import { it } from "vitest";
import { setBackground } from "../../src/ui/theme.js";
import { WhereScreen } from "../../src/ui/where.js";
import { openPart } from "../window.js";
import { takePicture } from "./render.js";
import { pictureFile } from "./files.js";

setBackground("dark", 3);

it("the question where ideas are kept", async () => {
  const columns = 100;
  const window = await openPart(
    <WhereScreen above={[{ name: "Projects", go: () => undefined }, { name: "shop", go: () => undefined }]} width={columns - 2} height={16} onAnswer={() => undefined} onLater={() => undefined} />,
    { columns, rows: 16 },
  );
  await window.sees("Where should agentx keep your open ideas and plans?");
  takePicture(window.emulator, pictureFile("where.png"), { columns });
});
