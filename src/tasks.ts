import { sizeOf } from "./size.js";
import { needsTitle } from "./titles.js";
import { isFinished, UserError, type Run, type RunTask, type Spec, type Task } from "./types.js";
import type { RunView } from "./workspace.js";

/** Something that the user changes about the tasks of a run. */
export type TaskChange =
  | { do: "add"; text: string; /** What to call it, when the text is long. */ title?: string }
  | { do: "edit"; id: string; to: Partial<Pick<Task, "title" | "goal" | "doneWhen">> }
  | { do: "remove"; id: string }
  | { do: "move"; id: string; by: -1 | 1 };

/** The tasks as the agents get them: in an order in which each one can be built, named T1, T2, and so on. */
export function orderTasks(tasks: Task[]): Task[] {
  const left = [...tasks];
  const ordered: Task[] = [];
  while (left.length > 0) {
    const ready = left.findIndex((task) => !left.some((other) => other !== task && task.after.includes(other.id)));
    // Tasks that wait for each other could never start, so the first of them does.
    ordered.push(...left.splice(Math.max(0, ready), 1));
  }
  const name = (index: number) => `T${index + 1}`;
  return ordered.map((task, index) => ({
    ...task,
    id: name(index),
    after: [...new Set(task.after)].map((id) => ordered.findIndex((other) => other.id === id)).filter((at) => at !== -1 && at < index).sort((a, b) => a - b).map(name),
  }));
}

/** The same for a whole plan. A single task is no split. */
export const withTasks = (spec: Spec): Spec => ({ ...spec, tasks: spec.tasks.length > 1 ? orderTasks(spec.tasks) : [] });

/** The tasks that the approved plan of a run is built in. */
export function tasksFor({ spec, files }: Pick<Run, "spec" | "files">): RunTask[] {
  const { title, summary, criteria, tasks } = spec!;
  const isSplit = tasks.length > 1 && sizeOf({ spec }) !== "small";
  const whole: Task = { id: "T1", title, goal: summary, doneWhen: "", criteria: criteria.map(({ id }) => id), files: files ?? [], after: [] };
  return (isSplit ? orderTasks(tasks) : [whole]).map((task) => ({ ...task, state: "waiting" }));
}

/** Writes the tasks as they are now back into the plan, before that is changed. The user may have changed them since the approval. */
export function keepTasks(run: Run) {
  if (!isSplit(run)) return;
  run.spec!.tasks = run.tasks!.map(({ id, title, goal, doneWhen, criteria, files, after }) => ({ id, title, goal, doneWhen, criteria, files, after }));
}

/** Gives a run the tasks of the plan that was just approved. After a change of the plan, what is built stays built. */
export function renewTasks(run: Run) {
  const before = run.tasks ?? [];
  run.tasks = tasksFor(run).map((task) => {
    const same = before.find(({ title }) => title === task.title);
    if (!same) return task;
    const { problem, ...kept } = same;
    return { ...kept, ...task, state: same.state };
  });
  // The tasks may have other ids now.
  for (const build of run.builds) {
    if (!build.task) continue;
    const title = before.find(({ id }) => id === build.task)?.title;
    build.task = run.tasks.find((task) => task.title === title)?.id ?? "none";
  }
}

/** Whether a run has no approved plan, or not any more. */
export const isPlanning = ({ stage }: Pick<Run, "stage">) => stage === "prepare" || stage === "spec" || stage === "approve";

/** Whether the tasks of a run can be changed. Before the approval, and while the plan is changed, that is done in the plan. */
export const takesChanges = (run: Pick<Run, "tasks" | "stage">) => run.tasks !== undefined && !isPlanning(run);

/** Whether several builders share the work, each with a task of its own. */
export const isSplit = ({ tasks = [] }: Pick<Run, "tasks">) => tasks.length > 1;

const isDone = (tasks: RunTask[], id: string) => tasks.find((task) => task.id === id)?.state === "done";

/** The unfinished tasks that a task waits for. */
export const waitsFor = ({ after }: Pick<Task, "after">, tasks: RunTask[]) => after.filter((id) => tasks.some((task) => task.id === id) && !isDone(tasks, id));

/** The next task that a builder can take. One that was sent back comes first. */
export function nextTask(tasks: RunTask[] = []): RunTask | undefined {
  const waiting = tasks.filter(({ state }) => state === "waiting");
  return waiting.find(({ fix }) => fix) ?? waiting.find((task) => waitsFor(task, tasks).length === 0) ?? waiting[0];
}

const shareFile = (one: Task, other: Task) => one.files.some((file) => other.files.includes(file));

/** The tasks that builders can take now, while others are at work. Two that are about the same file do not go together. */
export function readyTasks(tasks: RunTask[]): RunTask[] {
  const together = tasks.filter(({ state }) => state === "working");
  const isFree = (task: RunTask) => !together.some((other) => shareFile(task, other));
  const waiting = tasks.filter((task) => task.state === "waiting" && waitsFor(task, tasks).length === 0);
  return waiting
    .toSorted((a, b) => Number(Boolean(b.fix)) - Number(Boolean(a.fix)))
    .filter((task) => isFree(task) && together.push(task));
}

export interface TaskView {
  task: Task;
  state: RunTask["state"] | "blocked";
  /** What it waits for, or why it is blocked. */
  note: string;
}

/** The tasks of a run as the user sees them. Before the approval these are the ones that the plan proposes. */
export function tasksIn({ run, decision }: Pick<RunView, "run" | "decision">): TaskView[] {
  const { spec, tasks } = run;
  if (!tasks) {
    const planned = spec && !isFinished(run) && isPlanning(run) ? tasksFor(run) : [];
    return planned.length > 1 ? planned.map((task) => ({ task, state: "waiting", note: "" })) : [];
  }
  return tasks.map((task) => {
    const { state, problem } = task;
    if ((task.asks || problem) && decision) return { task, state: "blocked", note: "Needs your answer" };
    if (state === "waiting" && problem) return { task, state: "blocked", note: problem.split("\n")[0]! };
    const known = state === "waiting" ? waitsFor(task, tasks) : [];
    // It could start, but somebody is at work on one of its files.
    const inTheWay = state === "waiting" ? tasks.filter((other) => other.state === "working" && shareFile(task, other)).map(({ id }) => id) : [];
    const before = [...new Set([...known, ...inTheWay])];
    return { task, state, note: before.length > 0 ? `After ${before.join(", ")}` : "" };
  });
}

/** How far a run is, such as 2 of 5. */
export const countDone = ({ tasks = [] }: Pick<Run, "tasks">) => tasks.filter(({ state }) => state === "done").length;

/** What a task is about, in one text. */
export const taskText = ({ title, goal, doneWhen }: Pick<Task, "title" | "goal" | "doneWhen">) =>
  [title, goal, doneWhen && `Done when: ${doneWhen}`].filter(Boolean).map((text) => (/[.!?:]$/.test(text) ? text : `${text}.`)).join(" ").replace(/\.$/, "");

/** What the user asked for after they had approved the plan. It wins over the plan. */
export const requestsOf = ({ requests, tasks = [] }: Pick<Run, "requests" | "tasks">): string[] => [
  ...requests,
  ...tasks.filter(({ byUser }) => byUser).map(taskText),
];

/** What was built, in the builders' words, and what was fixed last. With several tasks, one point for each. */
export function builtText(run: Pick<Run, "builds" | "tasks">): string | undefined {
  const { builds, tasks = [] } = run;
  const last = builds.findLast(({ isUnchanged }) => !isUnchanged);
  const fixed = last && !last.task && `**Fixed at the end**: ${last.summary.replace(/\s*\n\s*/g, " ")}`;
  if (!isSplit(run)) {
    // A fix only says what it has put right, so what the change is about comes from the builder that had the task.
    const whole = builds.findLast(({ task, isUnchanged, needsUser }) => task && !isUnchanged && !needsUser);
    return whole && fixed ? `${whole.summary}\n\n${fixed}` : last?.summary;
  }
  const lines = tasks.flatMap(({ id, title, state }) => {
    const summary = builds.findLast(({ task }) => task === id)?.summary;
    return summary && state === "done" ? [`- **${title}**: ${summary.replace(/\s*\n\s*/g, " ")}`] : [];
  });
  // After the tasks, a builder may have fixed something in the whole change.
  if (fixed) lines.push(`- ${fixed}`);
  return lines.join("\n") || undefined;
}

/** Leaves out a task, and the criteria that only this task was going to meet. */
export function withoutTask<T extends Task>(spec: Spec, tasks: T[], id: string): { spec: Spec; tasks: T[] } {
  const removed = tasks.find((task) => task.id === id);
  if (!removed) return { spec, tasks };
  const left = tasks.filter((task) => task !== removed).map((task) => ({ ...task, after: task.after.filter((other) => other !== id) }));
  const isGone = (criterion: string) => removed.criteria.includes(criterion) && !left.some(({ criteria }) => criteria.includes(criterion));
  return { spec: { ...spec, criteria: spec.criteria.filter((criterion) => !isGone(criterion.id)) }, tasks: left };
}

/** Changes the tasks of a run whose plan is approved. Returns what to tell the user. */
export function changeTasks(run: Run, change: TaskChange): string {
  const tasks = run.tasks!;
  if (isFinished(run)) throw new UserError("This run has ended, so its tasks stay as they are.");
  if (!takesChanges(run)) throw new UserError("The plan is not approved yet. Change its tasks there.");
  if (change.do === "add") {
    const id = `T${Math.max(0, ...tasks.map((task) => Number(task.id.slice(1)) || 0)) + 1}`;
    // Nobody knows yet what it builds on, so it waits for what is there. Moving it up changes that.
    const after = tasks.filter(({ state }) => state !== "done").map((task) => task.id);
    const { text, title } = change;
    const named = title && needsTitle(text) ? { title, goal: text } : { title: text, goal: "" };
    tasks.push({ id, ...named, doneWhen: "", criteria: [], files: [], after, state: "waiting", byUser: true });
    return `Added as ${id}.`;
  }
  const at = tasks.findIndex(({ id }) => id === change.id);
  const task = tasks[at];
  if (!task) throw new UserError("This task is not there any more.");
  if (task.state !== "waiting") throw new UserError(`${task.id} is ${task.state === "done" ? "done" : "being built"}, so it stays as it is. You can add a task that changes it.`);
  if (change.do === "edit") {
    Object.assign(task, change.to, { byUser: true });
    return `Changed ${task.id}.`;
  }
  if (change.do === "remove") {
    if (run.problem?.task === task.id) throw new UserError(`${task.id} has a problem that is not solved yet. Open the run to see it.`);
    const left = withoutTask(run.spec!, tasks, task.id);
    if (left.tasks.length === 0 || left.spec.criteria.length === 0) throw new UserError("Nothing would be left to build. Cancel the run instead.");
    run.spec = left.spec;
    // A builder can be at work on one of the others, so each stays the same object.
    tasks.splice(at, 1);
    for (const other of tasks) other.after = other.after.filter((id) => id !== task.id);
    // The others may count on it, and the reviewers should not miss it.
    // A first version is already in the change when the user refused something in it.
    if (task.fix) run.fixes = { ...run.fixes, builder: [run.fixes?.builder, `Take out what was built for "${task.title}". ${task.fix}`].filter(Boolean).join("\n\n") };
    if (!task.byUser) run.requests.push(`Leave this part of the plan out: ${taskText(task)}`);
    return `Removed ${task.id}.`;
  }
  const other = tasks[at + change.by];
  if (!other || other.state !== "waiting") throw new UserError(`${task.id} cannot go further ${change.by < 0 ? "up" : "down"}.`);
  tasks[at] = other;
  tasks[at + change.by] = task;
  const [first, second] = change.by < 0 ? [task, other] : [other, task];
  if (!first.after.includes(second.id)) return `Moved ${task.id}.`;
  first.after = first.after.filter((id) => id !== second.id);
  return `Moved ${task.id}. ${first.id} no longer waits for ${second.id}.`;
}
