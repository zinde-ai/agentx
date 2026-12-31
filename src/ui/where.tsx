import { Box, useInput } from "ink";
import { whereQuestion } from "../backlog.js";
import { DecisionPrompt } from "./decision.js";
import { Header, Keys, type Crumb } from "./parts.js";

interface WhereScreenProps {
  above: Crumb[];
  width: number;
  height: number;
  onAnswer(where: "local" | "repository"): void;
  /** Leaves it open. Nothing goes to the repository until the user has answered. */
  onLater(): void;
}

/** Asks where the ideas of a project are kept, before the first one leaves this computer. */
export function WhereScreen({ above, width, height, onAnswer, onLater }: WhereScreenProps) {
  useInput((_, key) => {
    if (key.escape) onLater();
  });
  return (
    <Box flexDirection="column" height={height} overflow="hidden">
      <Header above={above} title="Your ideas" />
      <Box marginTop={1} flexGrow={1} overflow="hidden">
        <DecisionPrompt decision={whereQuestion} width={width} height={height - 4} onTyping={() => undefined} onAnswer={({ id }) => onAnswer(id === "repository" ? "repository" : "local")} />
      </Box>
      <Keys
        keys={[
          { key: "↑↓", does: "choose" },
          { key: "enter", does: "go on" },
          { key: "esc", does: "decide later", act: onLater },
        ]}
      />
    </Box>
  );
}
