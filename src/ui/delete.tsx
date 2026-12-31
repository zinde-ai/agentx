import { Box, Text, useInput } from "ink";
import { useEffect, useState } from "react";
import { shortPath } from "../files.js";
import type { UnsavedWork } from "../git.js";
import type { Decision, Section } from "../pipeline.js";
import { wantedIn, type QuestionView } from "../question.js";
import { isFinished, titleOf, requestOn, type Run } from "../types.js";
import type { RunView } from "../workspace.js";
import { DecisionPrompt } from "./decision.js";
import { clean } from "./page.js";
import { Header, Keys, type Crumb } from "./parts.js";
import { look } from "./theme.js";

interface ScreenProps {
  /** The way back, for the header. */
  above: Crumb[];
  width: number;
  height: number;
  onDelete(): void;
  onKeep(): void;
}

interface DeleteScreenProps extends ScreenProps {
  item: RunView;
  /** Finds out what exists nowhere else. */
  loadUnsaved(): Promise<UnsavedWork>;
  onArchive(): void;
}

/** Asks before a run is deleted, and says what goes and what stays. */
export function DeleteScreen({ item, loadUnsaved, onArchive, ...rest }: DeleteScreenProps) {
  const [unsaved, setUnsaved] = useState<UnsavedWork | "unknown">();
  useEffect(() => {
    void loadUnsaved().then(setUnsaved, () => setUnsaved("unknown"));
  }, []);
  return <AskFirst title={titleOf(item.run)} decision={unsaved && deleteDecision(item, unsaved)} onArchive={onArchive} {...rest} />;
}

interface DeleteQuestionScreenProps extends ScreenProps {
  item: QuestionView;
  /** Where it is kept. */
  folder: string;
}

/** Asks before a question is deleted. */
export function DeleteQuestionScreen({ item, folder, ...rest }: DeleteQuestionScreenProps) {
  return <AskFirst title={clean(item.question.turns[0]!.text)} decision={deleteQuestionDecision(item, folder)} {...rest} />;
}

/** @param decision Not there while agentx still finds out what would be lost. */
function AskFirst({ title, decision, above, width, height, onDelete, onArchive, onKeep }: ScreenProps & { title: string; decision?: Decision; onArchive?(): void }) {
  useInput((_, key) => {
    if (key.escape) onKeep();
  });
  const act: Record<string, (() => void) | undefined> = { keep: onKeep, archive: onArchive, delete: onDelete };
  return (
    <Box flexDirection="column" height={height} overflow="hidden">
      <Header above={above} title={title} />
      <Box marginTop={1} flexGrow={1}>
        {decision ? (
          <DecisionPrompt
            decision={decision}
            width={width}
            height={height - 3}
            onTyping={() => undefined}
            onAnswer={({ id }) => act[id]?.()}
          />
        ) : (
          <Text {...look.quiet}>Looking for work that would be lost</Text>
        )}
      </Box>
      <Keys
        keys={[
          { key: "enter", does: "choose" },
          { key: "esc", does: "keep it", act: onKeep },
        ]}
      />
    </Box>
  );
}

export function deleteDecision({ run, state }: Pick<RunView, "run" | "state">, unsaved: UnsavedWork | "unknown"): Decision {
  const stays = whatStays(run);
  return {
    title: "Delete this run?",
    sections: [
      {
        title: "Gone for good",
        items: [
          ...(state === "idle" ? [] : ["The work that is going on. It is stopped first."]),
          ...lostWork(unsaved),
          "The run's plan, activity, and cost",
          ...(isFinished(run) ? [] : ["Its place in the backlog, also for others who share that"]),
        ],
        tone: "bad",
      },
      ...(stays ? [stays] : []),
    ],
    options: [
      { id: "keep", label: "Keep it" },
      ...(run.archivedAt ? [] : [{ id: "archive", label: "Archive it instead, to only hide it" }]),
      { id: "delete", label: "Delete it for good" },
    ],
  };
}

export function deleteQuestionDecision({ question: { turns, document }, work }: QuestionView, folder: string): Decision {
  const answers = turns.filter(({ reply }) => reply).length;
  const stays = [
    ...(document ? [`Your document \`${document.path}\` in the project`] : []),
    ...(turns.some(({ reply }) => reply?.idea || wantedIn(reply)?.sent) ? ["Any run, task, or rule that came out of it"] : []),
  ];
  return {
    title: "Delete this question?",
    sections: [
      {
        title: "Gone for good",
        items: [
          ...(work ? ["The answer that an agent is working on. It is stopped first."] : []),
          `The question${answers === 0 ? "" : answers === 1 ? ", its answer," : `, its ${answers} answers,`} and its cost, kept in \`${shortPath(folder)}\``,
        ],
        tone: "bad",
      },
      ...(stays.length > 0 ? [{ title: "Stays", items: stays }] : []),
    ],
    options: [
      { id: "keep", label: "Keep it" },
      { id: "delete", label: "Delete it for good" },
    ],
  };
}

function lostWork(unsaved: UnsavedWork | "unknown"): string[] {
  if (unsaved === "unknown") return ["**Its code changes.** agentx could not find out if they are saved anywhere else."];
  const { commits, files } = unsaved;
  const count = (number: number, what: string) => `${number} ${what}${number === 1 ? "" : "s"}`;
  return [
    ...(commits > 0 ? [`**Code changes that are not merged and not pushed** (${count(commits, "commit")})`] : []),
    ...(files > 0 ? [`**Unfinished changes** in ${count(files, "file")}`] : []),
  ];
}

function whatStays({ stage, baseBranch, pullRequest }: Run): Section | undefined {
  if (stage === "merged") return { title: "Stays", items: [`The change itself, which is already merged into ${baseBranch}`] };
  return pullRequest && { title: "Stays", items: [`The ${requestOn(pullRequest.forge)} on ${pullRequest.forge ?? "GitHub"}: ${pullRequest.url}`] };
}
