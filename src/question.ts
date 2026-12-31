import { randomBytes } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { instructionsFor } from "./agents.js";
import type { Config } from "./config.js";
import { coordinatorTask, partsText, placesIn, projectCalled, type Pass, type Place } from "./coordinator.js";
import { diagramPage } from "./diagram.js";
import { partsFrom, splitTask } from "./split.js";
import { recentCommits } from "./git.js";
import { enginesFor, onFirstFree, type AiTools } from "./limits.js";
import { LimitReached, type AgentTask, type CliName } from "./models/provider.js";
import { ongoingIn } from "./ongoing.js";
import type { ProjectView } from "./projects.js";
import { recall, type Recall } from "./recall.js";
import { saveRules } from "./rules.js";
import { proposalFrom, rulesTask, type Proposal } from "./rules-agent.js";
import { savedIn } from "./setup.js";
import type { RunStore } from "./store.js";
import { addUsage, noUsage, subtractUsage, UserError, type Usage } from "./types.js";

const replySchema = z.object({
  answer: z.string().min(1).describe("The answer, in markdown"),
  diagram: z.string().nullable().describe("Mermaid source of a diagram that makes the answer clearer, or null"),
  sources: z.array(z.string()).describe("What the answer relies on, most important first: files such as src/login.ts, or titles of past runs"),
  idea: z
    .string()
    .nullable()
    .describe("Only if the user asked for a change: that change in one sentence, as an idea agentx can build. Otherwise null."),
});
export interface Reply extends z.infer<typeof replySchema> {
  /** Set when the user wants something done. */
  pass?: Pass;
  /** Set when the user wants another rule for a project. */
  rules?: Proposal;
}

/** What the user said, and what came after it. */
export interface Question {
  id: string;
  /** Not there when it was said outside of a project. */
  repoRoot?: string;
  createdAt: string;
  updatedAt: string;
  /** The last one has no reply while the agent works, or when it was stopped. */
  turns: { text: string; reply?: Reply }[];
  /** The question agent's conversation, which a follow-up continues, with what it has used so far. */
  session?: string;
  sessionUsage?: Usage;
  /** The AI tool that knows this conversation. Not there in older questions. */
  sessionWith?: CliName;
  /** The project that this conversation is in, when the question itself belongs to none. */
  sessionIn?: string;
  usage: Usage;
  /** Why the last turn has no reply. */
  error?: string;
  /** Where the user saved it as a document, and what agentx wrote there. */
  document?: { path: string; text: string };
}

export interface QuestionView {
  question: Question;
  /** Set while the agent works. */
  work?: { since: string; doing: string };
  /** Whether it was asked since agentx was opened. */
  isRecent: boolean;
}

interface Connected {
  config: Config;
  provider: AiTools;
}

export interface QuestionsOptions {
  /** The project that the user is in. Without one, they can mean any project. */
  repoRoot?: string;
  home: string;
  store: RunStore;
  /** The projects as they are at this moment, the one opened last first. Only one when the user is in it. */
  projects(): Promise<ProjectView[]>;
  /** Puts together what an agent needs, with the settings of a project. The folder is the question's own. */
  connect(folder: string, repoRoot?: string): Promise<Connected>;
}

/** What the user still has to agree to, or what became of it. */
export const wantedIn = (reply: Reply | undefined): { sent?: string } | undefined => reply?.pass ?? reply?.rules;

/** Whether all of it became work or a rule, so that there is nothing left to read here. */
export const isPassedOn = ({ turns }: Question) => turns.every(({ reply }) => wantedIn(reply)?.sent);

/** The agent reads the user's own folder, where such files are, and not a fresh copy of the repository. */
const secrets = [".env", ".env.*", "*.pem", "*.key", "*.p12", "*.pfx", "id_rsa*", "id_ed25519*", ".npmrc", ".netrc", ".git-credentials"];

/** Everything that the user says to agentx, in one project or outside of them. Works on several at once and tells the screens what changes. */
export class Questions {
  private readonly views = new Map<string, QuestionView>();
  private readonly active = new Map<string, { abort: AbortController; done: Promise<void> }>();
  private readonly listeners = new Set<() => void>();
  private list: QuestionView[] = [];
  private closed = false;

  constructor(private readonly options: QuestionsOptions) {}

  // Shaped for React's useSyncExternalStore.
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  /** Newest first. */
  current = () => this.list;

  private patch(id: string, change: Partial<QuestionView>) {
    this.views.set(id, { ...this.views.get(id)!, ...change });
    this.emit();
  }

  private emit() {
    this.list = [...this.views.values()].sort((a, b) => b.question.updatedAt.localeCompare(a.question.updatedAt));
    for (const listener of this.listeners) listener();
  }

  /** Reads the questions that were asked before. */
  async load(): Promise<void> {
    const ids = await readdir(join(this.options.home, "questions")).catch(() => [] as string[]);
    const found = await Promise.all(
      ids.map(async (id) => {
        try {
          return JSON.parse(await readFile(join(this.folder(id), "question.json"), "utf8")) as Question;
        } catch {
          return undefined;
        }
      }),
    );
    for (const question of found) {
      if (!question || question.repoRoot !== this.options.repoRoot || this.views.has(question.id)) continue;
      this.views.set(question.id, { question, isRecent: false });
    }
    this.emit();
  }

  /**
   * Takes anything that the user says, new or after something earlier. Returns its id right away.
   * @param isQuestion Set when the user has said so. No agent then has to find out what they mean.
   */
  ask(text: string, id?: string, { isQuestion = false } = {}): string {
    const now = new Date().toISOString();
    const known = id === undefined ? undefined : this.views.get(id)!.question;
    const question: Question = known
      ? { ...known, turns: [...known.turns.filter(({ reply }) => reply), { text }], updatedAt: now }
      : { id: randomBytes(4).toString("hex"), repoRoot: this.options.repoRoot, createdAt: now, updatedAt: now, turns: [{ text }], usage: noUsage };
    if (this.active.has(question.id) || this.closed) return question.id;
    delete question.error;
    const abort = new AbortController();
    this.views.set(question.id, { question, work: { since: now, doing: "" }, isRecent: true });
    this.active.set(question.id, { abort, done: this.answer(question, abort.signal, isQuestion) });
    this.emit();
    return question.id;
  }

  /** Asks the last one again, after it was stopped or went wrong. */
  retry(id: string) {
    const last = this.views.get(id)!.question.turns.at(-1)!;
    if (!last.reply) this.ask(last.text, id);
  }

  stop(id: string) {
    this.active.get(id)?.abort.abort(new Error("Stopped by the user"));
  }

  /** Saves the rules that the user has agreed to. Returns what to tell them. */
  async saveRules(id: string): Promise<string> {
    const { path, project, change, sent } = this.views.get(id)!.question.turns.at(-1)!.reply!.rules!;
    if (sent) return sent;
    await saveRules(path, change);
    const told = this.options.repoRoot === undefined ? `${project}: ${savedIn}` : savedIn;
    await this.markSent(id, told);
    return told;
  }

  /** Notes what became of what the user wanted, so that it is not offered again. */
  async markSent(id: string, sent: string): Promise<void> {
    const question = this.views.get(id)?.question;
    // The user can delete it while its work is passed on.
    if (!question) return;
    const last = question.turns.at(-1)!;
    if (!last.reply || !wantedIn(last.reply)) return;
    const { pass, rules } = last.reply;
    const reply = { ...last.reply, ...(pass && { pass: { ...pass, sent } }), ...(rules && { rules: { ...rules, sent } }) };
    const changed = { ...question, turns: [...question.turns.slice(0, -1), { ...last, reply }] };
    this.patch(id, { question: changed });
    await this.save(changed);
  }

  /** Resolves when the agent is done with a question. */
  async settled(id: string): Promise<Question> {
    await this.active.get(id)?.done;
    return this.views.get(id)!.question;
  }

  /** Writes the page of a turn's diagram. Returns its path. */
  async page(id: string, turn: number): Promise<string> {
    const { text, reply } = this.views.get(id)!.question.turns[turn]!;
    const path = join(this.folder(id), `diagram-${turn + 1}.html`);
    await writeFile(path, await diagramPage(text, reply!.diagram!));
    return path;
  }

  /** Saves the answers as a document in the project, without an agent. Returns its path there. */
  async saveDocument(id: string): Promise<string> {
    const { question } = this.views.get(id)!;
    const { repoRoot } = this.options;
    if (repoRoot === undefined) throw new UserError("Open the project first to save an answer as a document in it.");
    const { document: saved } = question;
    const text = documentText(question);
    const folder = join(repoRoot, documentFolder);
    await mkdir(folder, { recursive: true });
    // A document that the user has not touched since is brought up to date. Any other file stays as it is.
    const isUntouched = saved && (await readFile(join(repoRoot, saved.path), "utf8").catch(() => undefined)) === saved.text;
    let path = saved?.path ?? "";
    if (isUntouched) await writeFile(join(repoRoot, path), text);
    else path = `${documentFolder}/${await writeNew(folder, fileName(question.turns[0]!.text), text)}`;
    const changed = { ...question, document: { path, text } };
    await this.save(changed);
    this.patch(id, { question: changed });
    return path;
  }

  /** Removes a question, its answers, and its diagrams for good. The agent is stopped first. A document that the user saved from it stays. */
  async delete(id: string): Promise<void> {
    this.stop(id);
    await this.active.get(id)?.done;
    await rm(this.folder(id), { recursive: true, force: true });
    this.views.delete(id);
    this.emit();
  }

  /** Stops everything. What was answered is saved. */
  async close(): Promise<void> {
    this.closed = true;
    for (const id of this.active.keys()) this.stop(id);
    await Promise.all([...this.active.values()].map(({ done }) => done));
  }

  /** Where everything about a question is kept. */
  folder = (id: string) => join(this.options.home, "questions", id);

  private async answer(asked: Question, signal: AbortSignal, isQuestion: boolean): Promise<void> {
    const { id, turns } = asked;
    const question = { ...asked };
    const { text } = turns.at(-1)!;
    try {
      await mkdir(this.folder(id), { recursive: true });
      const reply = await this.replyTo(question, signal, isQuestion);
      question.turns = [...turns.slice(0, -1), { text, reply }];
    } catch (error) {
      question.error = signal.aborted ? "Stopped." : error instanceof UserError ? error.message : `Unexpected error: ${(error as Error).message}`;
    }
    question.updatedAt = new Date().toISOString();
    await this.save(question).catch((error: Error) => (question.error = `Could not save the answer: ${error.message}`));
    this.active.delete(id);
    this.patch(id, { question, work: undefined });
  }

  /** Finds out what the user means. Then the coordinator has the answer, a project has it, or it is work for somebody. */
  private async replyTo(question: Question, signal: AbortSignal, isQuestion: boolean): Promise<Reply> {
    const { repoRoot, store } = this.options;
    const projects = await this.options.projects();
    signal.throwIfAborted();
    if (isQuestion && repoRoot !== undefined) return this.look(question, projects[0]!, signal);

    const { text } = question.turns.at(-1)!;
    const connected = await this.connectAny(question, projects);
    const task = await coordinatorTask(connected.config.agents.question!.runWith, {
      store,
      projects,
      repoRoot,
      turns: question.turns.slice(0, -1).map((turn) => ({ text: turn.text, said: saidIn(turn.reply!) })),
      text,
    });
    await mkdir(task.cwd, { recursive: true });
    const { output, usage } = await this.run(question, connected, task, signal);
    question.usage = usage;
    const reply = { answer: output.answer, diagram: null, sources: [], idea: null };
    if (output.does === "pass") {
      const pass = placesIn(output, text, projects);
      const to = await Promise.all(pass.to.map((place) => this.split(question, place, pass.text, projects, signal)));
      // The user reads the ideas before they agree to keep them.
      const proposed = to.flatMap(({ parts, project }) => (parts ? [`The ideas for the backlog of ${project}, in the order in which they can start:\n\n${partsText(parts)}`] : []));
      return { ...reply, answer: [reply.answer, ...proposed].filter(Boolean).join("\n\n"), pass: { ...pass, to } };
    }
    if (output.does === "answer") return reply;
    const project = projectCalled(output.project, projects);
    if (!project || project.isMissing) return { ...reply, answer: output.answer || "Which project do you mean?" };
    if (output.does === "rule") return { ...reply, ...(await this.rule(question, project, output.text.trim() || text, signal)) };
    const found = await this.look(question, project, signal);
    if (repoRoot !== undefined || !found.idea) return found;
    // Outside of a project, a wish has to say where it goes.
    return { ...found, idea: null, pass: { text: found.idea, to: [{ as: "build", path: project.path, project: project.name, why: "You asked about this project" }] } };
  }

  /** Has an agent read the project and propose the ideas that a big intent is made of. When it is one change, it goes to a run of its own. */
  private async split(question: Question, place: Place, text: string, projects: ProjectView[], signal: AbortSignal): Promise<Place> {
    if (place.as !== "split") return place;
    const { store } = this.options;
    const project = projects.find(({ path }) => path === place.path)!;
    try {
      const [connected, now] = [await this.options.connect(this.folder(question.id), place.path), await ongoingIn(store, place.path, project.runs)];
      signal.throwIfAborted();
      const { output, usage } = await this.run(question, connected, splitTask(connected.config.agents.question!.runWith, place.path, now, text), signal);
      question.usage = usage;
      const split = partsFrom(output);
      return split ? { ...place, parts: split.parts, groupTitle: split.title } : { ...place, as: "build" };
    } catch (error) {
      // Nobody has lost anything: the user can still start it as one run.
      if (signal.aborted) throw error;
      return { ...place, as: "build" };
    }
  }

  /** Has an agent find the setting that the user means. */
  private async rule(question: Question, { path, name }: ProjectView, text: string, signal: AbortSignal): Promise<Pick<Reply, "answer" | "rules">> {
    const connected = await this.options.connect(this.folder(question.id), path);
    const task = await rulesTask(connected.config.agents.question!.runWith, path, text);
    signal.throwIfAborted();
    const { output, usage } = await this.run(question, connected, task, signal);
    question.usage = usage;
    const { answer, proposal } = await proposalFrom(output, { path, name });
    return { answer, ...(proposal && { rules: proposal }) };
  }

  /** Has the question agent read a project. */
  private async look(question: Question, { path, runs }: ProjectView, signal: AbortSignal): Promise<Reply> {
    const { store, connect } = this.options;
    const { text } = question.turns.at(-1)!;
    const [connected, now, past, commits] = await Promise.all([connect(this.folder(question.id), path), ongoingIn(store, path, runs), recall(store, path, text), recentCommits(path)]);
    signal.throwIfAborted();
    const { config } = connected;
    const { runWith, model, effort, tools } = config.agents.question!;
    const before = question.session && (question.sessionIn ?? this.options.repoRoot) === path ? question.session : undefined;
    const promptWith = (session?: string) => promptFor(question, session, now, past, commits);
    const task = {
      instructions: instructionsFor("question", config),
      prompt: promptWith(before),
      output: replySchema,
      runWith,
      model,
      effort,
      tools,
      cwd: path,
      readable: past.folders,
      session: before,
    };
    const { output, session, sessionWith, sessionUsage, usage } = await this.run(question, connected, task, signal, promptWith);
    Object.assign(question, { session, sessionWith, sessionUsage, sessionIn: path, usage });
    return output;
  }

  /**
   * Runs one agent and shows what it does. Returns what the question has used with it.
   * @param promptWith Writes the prompt for an AI tool that does not know the conversation.
   */
  private async run<T>(
    question: Question,
    { config, provider }: Connected,
    task: Omit<AgentTask<T>, "unreadable" | "signal" | "onActivity" | "onUsage">,
    signal: AbortSignal,
    promptWith = (_session?: string) => task.prompt,
  ) {
    const { id } = question;
    const engines = enginesFor({ runWith: task.runWith, model: task.model }, config.backups ?? []);
    return onFirstFree(provider, engines, async (engine) => {
      const before = question.usage;
      const isKnown = task.session !== undefined && (question.sessionWith ?? task.runWith) === engine.runWith;
      const known = isKnown ? { session: task.session } : { session: undefined, prompt: promptWith() };
      const result = await provider.run({
        ...task,
        ...engine,
        ...known,
        unreadable: secrets,
        signal,
        onActivity: (line, action) => {
          if (action) this.patch(id, { work: { ...this.views.get(id)!.work!, doing: line } });
        },
        onUsage: (_session, used) => {
          question.usage = addUsage(before, used);
          this.patch(id, { question: { ...question } });
        },
      });
      // A continued conversation reports its total again. Older questions had nothing else to count.
      const counted = isKnown && result.session === task.session ? (question.sessionUsage ?? before) : noUsage;
      return {
        output: result.output,
        session: result.session,
        sessionWith: engine.runWith,
        sessionUsage: result.usage,
        usage: addUsage(before, subtractUsage(result.usage, counted)),
      };
    }).catch((error: unknown) => {
      if (!(error instanceof LimitReached) || config.backups) throw error;
      throw new UserError(`${error.message} To have another AI tool take over next time, choose that in Setup, under "Usage limits".`);
    });
  }

  /** The coordinator runs on the AI tool of the project that the user is in, or of the one opened last. */
  private async connectAny({ id }: Question, projects: ProjectView[]) {
    const { repoRoot, connect } = this.options;
    if (repoRoot !== undefined) return connect(this.folder(id), repoRoot);
    // A mistake in the settings of one project must not get in the way of the others.
    return connect(this.folder(id), projects.find(({ isMissing }) => !isMissing)?.path).catch(() => connect(this.folder(id)));
  }

  private async save(question: Question) {
    const file = join(this.folder(question.id), "question.json");
    // Write then rename, so a crash never leaves half a file.
    await writeFile(`${file}.tmp`, JSON.stringify(question, null, 2));
    await rename(`${file}.tmp`, file);
  }
}

/** A reply as the agents read it later. */
const saidIn = ({ answer, pass, rules }: Reply): string =>
  [answer, rules && `(This is a rule: ${rules.differences.map(({ text }) => text).join(". ")}. ${rules.sent ?? "The user has not agreed."})`, pass && `(This is work: "${pass.text}". ${pass.sent ?? `You proposed: ${pass.to.map(({ as, project, run }) => `${as} ${run?.title ?? ""} in ${project}`).join(", ") || "no place"}. The user has not agreed.`})`].filter(Boolean).join("\n");

function promptFor({ turns }: Question, session: string | undefined, now: string, { index }: Recall, commits: string): string {
  const earlier = turns.slice(0, -1).map(({ text, reply }) => `The user: ${text}\nYou: ${saidIn(reply!)}`);
  return [
    // A conversation that goes on has these already.
    ...(session ? [] : [index && `What agentx did in this project before:\n${index}`, commits && `The newest commits:\n${commits}`]),
    earlier.length > 0 && `Your conversation so far:\n${earlier.join("\n\n")}`,
    // Runs move on between two questions, so this comes with each of them.
    now,
    `The user asks:\n${turns.at(-1)!.text}`,
  ]
    .filter(Boolean)
    .join("\n\n");
}

/** Where answers are saved in a project. */
const documentFolder = "docs";

const fileName = (question: string) => (question.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? ["answer"]).slice(0, 8).join("-").slice(0, 80);

/** Writes a file under the first name that is free. Returns that name. */
async function writeNew(folder: string, name: string, text: string): Promise<string> {
  for (let number = 1; ; number++) {
    const file = `${name}${number > 1 ? `-${number}` : ""}.md`;
    try {
      await writeFile(join(folder, file), text, { flag: "wx" });
      return file;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
  }
}

/** The first question is the title, and each follow-up gets a heading. */
function documentText({ turns }: Question): string {
  const blocks = turns.flatMap(({ text, reply }, index) => {
    if (!reply) return [];
    const { answer, diagram, sources } = reply;
    return [
      `${index === 0 ? "#" : "##"} ${text}`,
      answer.trim(),
      ...(diagram ? [`\`\`\`mermaid\n${diagram.trim()}\n\`\`\``] : []),
      ...(sources.length > 0 ? [`Based on ${sources.map((source) => `\`${source}\``).join(", ")}.`] : []),
    ];
  });
  return `${blocks.join("\n\n")}\n`;
}
