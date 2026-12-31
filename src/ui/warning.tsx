import { Box, useInput, useWindowSize } from "ink";
import { warning } from "../warning.js";
import { DecisionPrompt } from "./decision.js";
import { Header, Keys, Screen } from "./parts.js";

interface WarningScreenProps {
  rows: number;
  onConfirm(): void;
  onClose(): void;
}

/** What agents can do on this computer. Stands in front of everything else until the user has confirmed it. */
export function WarningScreen({ rows, onConfirm, onClose }: WarningScreenProps) {
  const { columns } = useWindowSize();
  const width = Math.max(40, columns - 2);
  useInput((input, key) => {
    if (key.escape || (key.ctrl && input === "c")) onClose();
  });
  return (
    <Screen width={width} rows={rows}>
      {(height) => (
        <Box flexDirection="column" height={height} overflow="hidden">
          <Header title="Welcome" />
          <Box marginTop={1} flexGrow={1} overflow="hidden">
            <DecisionPrompt decision={warning} width={width} height={height - 4} onTyping={() => undefined} onAnswer={({ id }) => (id === "go on" ? onConfirm() : onClose())} />
          </Box>
          <Keys
            keys={[
              { key: "↑↓", does: "choose" },
              { key: "enter", does: "go on" },
              { key: "esc", does: "close agentx", act: onClose },
            ]}
          />
        </Box>
      )}
    </Screen>
  );
}
