import { Box, useInput } from "ink";
import type { Hint } from "../hints.js";
import type { Decision } from "../pipeline.js";
import { sectionsOf, type Difference } from "../rules.js";
import type { Proposal } from "../rules-agent.js";
import { DecisionPrompt } from "./decision.js";
import { clean } from "./page.js";
import { Header, Keys, type Crumb } from "./parts.js";

const asleep = "This counts once practice mode is on. For now, you approve every merge anyway.";

/** Asks before a rule is saved that an agent found in the user's words. */
export const askToSave = ({ project, differences, isAsleep }: Proposal, isInside: boolean): Decision => ({
  title: isInside ? "Save this rule?" : `Save this rule in ${clean(project)}?`,
  body: isAsleep ? asleep : undefined,
  sections: sectionsOf(differences),
  options: [
    { id: "save", label: "Save it" },
    { id: "say", label: "Something else: say what you mean", asksForText: true },
    { id: "leave", label: "Leave everything as it is" },
  ],
});

interface HintScreenProps {
  hint: Hint;
  /** What would be different, when it is about the rules. */
  differences: Difference[];
  /** The way back, for the header. */
  above: Crumb[];
  width: number;
  height: number;
  /** Does what the hint offers. */
  onAgree(): void;
  onHide(): void;
  onBack(): void;
}

/** Says exactly what agentx would do about a hint, and does nothing before the user agrees. */
export function HintScreen({ hint: { fix, text }, differences, above, width, height, onAgree, onHide, onBack }: HintScreenProps) {
  useInput((_, key) => {
    if (key.escape) onBack();
  });
  if (fix.as === "guide") return null;
  const isRun = fix.as === "run";
  const decision: Decision = {
    title: fix.title,
    body: fix.about,
    sections: isRun ? [{ title: "The run gets this idea", text: fix.idea }] : sectionsOf(differences),
    options: [
      { id: "yes", label: isRun ? "Start the run. It shows you a plan before it builds anything" : "Save it" },
      { id: "later", label: "Not now" },
      { id: "never", label: "Do not suggest this again" },
    ],
  };
  return (
    <Box flexDirection="column" height={height} overflow="hidden">
      <Header above={above} title={text} />
      <Box flexDirection="column" marginTop={1} flexGrow={1} overflow="hidden">
        <DecisionPrompt decision={decision} width={width} height={height - 3} onTyping={() => undefined} onAnswer={({ id }) => (id === "yes" ? onAgree() : id === "never" ? onHide() : onBack())} />
      </Box>
      <Keys
        keys={[
          { key: "↑↓", does: "choose" },
          { key: "enter", does: "go on" },
          { key: "esc", does: "back", act: onBack },
        ]}
      />
    </Box>
  );
}
