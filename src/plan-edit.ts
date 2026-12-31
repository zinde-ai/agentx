import { categoryOf } from "./category.js";
import { taskText, withoutTask, withTasks } from "./tasks.js";
import { UserError, type Spec, type Task } from "./types.js";

// What the user can change in a plan: line by line in the editor, or by name through another AI tool. Both always give a valid plan.

/** A place in a text of several parts that can be edited. */
export interface Field<T> {
  /** What this line is called where there is no screen to select it on. */
  name: string;
  /** The heading that this field comes under, shown before the first of its kind. */
  section: string;
  text: string;
  /** Stands for a new line at the end of a list. */
  isNew?: boolean;
  /** Puts a changed text in the plan. Nothing removes the line. */
  change(text: string | undefined): T;
  canRemove: boolean;
}

/** What a user can change about a task. */
export type TaskWords = Pick<Task, "title" | "goal" | "doneWhen">;
export const taskFields = (task: TaskWords): Field<TaskWords>[] =>
  ([["Title", "title"], ["What to do", "goal"], ["Done when", "doneWhen"]] as const).map(([section, key]) => ({
    name: section.toLowerCase(),
    section,
    text: task[key],
    change: (text) => ({ ...task, [key]: text ?? "" }),
    canRemove: key !== "title" && task[key] !== "",
  }));

export function planFields(spec: Spec): Field<Spec>[] {
  const list = (section: string, key: "outOfScope" | "assumptions"): Field<Spec>[] => {
    const items = spec[key];
    const withItems = (next: string[]) => ({ ...spec, [key]: next });
    return [
      ...items.map((text, index) => ({
        name: `${section} ${index + 1}`,
        section,
        text,
        change: (next: string | undefined) => withItems(items.flatMap((item, at) => (at !== index ? [item] : next === undefined ? [] : [next]))),
        canRemove: true,
      })),
      { name: `new ${section}`, section, text: "", isNew: true, change: (next) => withItems(next === undefined ? items : [...items, next]), canRemove: false },
    ];
  };
  const { criteria } = spec;
  /** The criteria go too that only this task was going to meet. */
  const without = (id: string): Spec => {
    const left = withoutTask(spec, spec.tasks, id);
    return { ...left.spec, tasks: left.tasks };
  };
  const newId = `C${Math.max(0, ...criteria.map(({ id }) => Number(/\d+$/.exec(id)?.[0] ?? 0))) + 1}`;
  return [
    { name: "Title", section: "Title", text: spec.title, change: (title) => ({ ...spec, title: title ?? spec.title }), canRemove: false },
    { name: "Summary", section: "Summary", text: spec.summary, change: (summary) => ({ ...spec, summary: summary ?? spec.summary }), canRemove: false },
    ...criteria.map(({ id, text }, index) => ({
      name: `Done when ${index + 1}`,
      section: "Done when",
      text,
      change: (next: string | undefined) => ({
        ...spec,
        criteria: criteria.flatMap((item) => (item.id !== id ? [item] : next === undefined ? [] : [{ id, text: next }])),
      }),
      // A plan without any criterion could not be checked.
      canRemove: criteria.length > 1,
    })),
    {
      name: "new Done when",
      section: "Done when",
      text: "",
      isNew: true,
      change: (text) => (text === undefined ? spec : { ...spec, criteria: [...criteria, { id: newId, text }] }),
      canRemove: false,
    },
    ...spec.tasks.flatMap((task): Field<Spec>[] =>
      taskFields(task).map(({ name, text, change }, index) => ({
        name: `${task.id} ${name}`,
        section: `Task ${task.id}`,
        text,
        change: (next) => (next === undefined ? without(task.id) : { ...spec, tasks: spec.tasks.map((other) => (other === task ? { ...task, ...change(next) } : other)) }),
        canRemove: index === 0 && without(task.id).criteria.length > 0,
      })),
    ),
    ...list("Not included", "outOfScope"),
    ...list("Chosen for you", "assumptions"),
    { name: "Folder", section: "Folder", text: categoryOf({ spec }), change: (category) => ({ ...spec, category: category ?? spec.category }), canRemove: false },
  ];
}

/** A new text for one line of a plan. Null takes the line out. */
export interface PlanEdit {
  line: string;
  text: string | null;
}

/** What the lines of a plan are called, for whoever edits it without the editor. */
export const lineNames = (spec: Spec): string => planFields(spec).map(({ name }) => name).join(", ");

/** Changes a plan by the names of its lines, as the user saw them. */
export function editPlan(spec: Spec, edits: PlanEdit[]): Spec {
  const names = planFields(spec).map(({ name }) => name);
  const placeOf = ({ line }: PlanEdit) => names.findIndex((name) => name.toLowerCase() === line.trim().toLowerCase());
  const seen = new Set<string>();
  for (const edit of edits) {
    const name = names[placeOf(edit)];
    if (name === undefined) throw new UserError(`The plan has no line called "${edit.line}". There are: ${lineNames(spec)}.`);
    if (seen.has(name) && !name.startsWith("new ")) throw new UserError(`"${name}" is in the edits twice.`);
    seen.add(name);
  }
  // Taking a line out renames the ones after it, so that comes last, and from the end. A task can take lines of "Done when" along, so it goes after those.
  const texts = edits.filter(({ text }) => text !== null);
  const isTask = (edit: PlanEdit) => /^T\d/.test(names[placeOf(edit)]!);
  const removals = edits.filter(({ text }) => text === null).toSorted((a, b) => Number(isTask(a)) - Number(isTask(b)) || placeOf(b) - placeOf(a));
  let now = spec;
  for (const edit of [...texts, ...removals]) {
    const name = names[placeOf(edit)]!;
    // Another line can have gone together with a task.
    const field = planFields(now).find((one) => one.name === name);
    const text = edit.text === null ? undefined : edit.text.trim();
    if (!field || text === "" || (text === undefined && !field.canRemove)) throw new UserError(text === "" ? `"${name}" needs a text. Null takes a line out.` : `"${name}" cannot be taken out. ${/^T\d/.test(name) ? "To take out a task, take out its title." : "Give it another text instead."}`);
    now = field.change(text);
  }
  return withTasks(now);
}

/** Exactly what some edits do to a plan, for the user to confirm. */
export function editLines(spec: Spec, edits: PlanEdit[]): string[] {
  const after = editPlan(spec, edits);
  const fields = planFields(spec);
  const lines = edits.map(({ line, text }) => {
    const { name, text: old, isNew } = fields.find((field) => field.name.toLowerCase() === line.trim().toLowerCase())!;
    return text === null ? `${name} taken out: "${old}"` : isNew ? `${name}: "${text.trim()}"` : `${name}: "${old}" → "${text.trim()}"`;
  });
  const named = edits.map(({ line }) => line.trim().toLowerCase());
  const lost = spec.criteria.filter(({ id }, index) => !after.criteria.some((criterion) => criterion.id === id) && !named.includes(`done when ${index + 1}`));
  return [...lines, ...lost.map(({ text }) => `no longer to be done: "${text}"`)];
}

/** What the user changed in a plan, in lines. */
export function describeEdit(before: Spec, after: Spec): string[] {
  const lines = ({ title, summary, criteria, tasks, outOfScope, assumptions }: Spec) => [
    title,
    summary,
    ...criteria.map(({ text }) => text),
    ...tasks.map((task) => `Task: ${taskText(task)}`),
    ...outOfScope.map((text) => `Not included: ${text}`),
    ...assumptions,
  ];
  const [old, now] = [lines(before), lines(after)];
  const removed = old.filter((line) => !now.includes(line)).map((line) => `took out: ${line}`);
  const added = now.filter((line) => !old.includes(line)).map((line) => `put in: ${line}`);
  return [...removed, ...added];
}
