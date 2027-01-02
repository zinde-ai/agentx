# agentx design

Status: 31 December 2026. agentx is built and in beta. This document keeps what was decided, and why.

Every section separates what is settled from what is not:

- **Decided**: chosen by the maintainer.
- **Suggested**: how it works now, but not confirmed as a decision, so it may still change.

## 1. Vision

**Decided**

- agentx is a software development factory. You give it an idea, and agents turn it into a merged change.
- It can build any kind of software tool.
- The user manages execution and takes the important decisions. Agents do the rest.
- The process matters more than the code, so the product is built around runs, gates, and decisions.
- Users can customise it, because a general assistant is too generic for how each person works.
- It is made for other people to install and use from day one.

## 2. Product basics

**Decided**

| Topic | Decision |
| --- | --- |
| Distribution | Open source, running on the user's own machine. The npm package is `agentx-factory`, because `agentx` was taken, and the command is `agentx` |
| Licence | Apache 2.0 |
| Language | TypeScript |
| Terminal UI | Ink |
| Agent engine | The Claude CLI or the Codex CLI installed on the user's machine, with the user's own login. Claude is the default, and the user can choose for each agent |
| Usage limits | When the plan of an AI tool is used up, another tool or model that the user has chosen takes over the step. Without a choice, agentx asks, because the code then goes to a second provider. When nothing is left, the run goes on by itself once the limit ends |
| Working without the user | When the user closes agentx, one background process without a screen takes over its runs, and ends when no run is at work, waits for an answer, or goes on later. It passes the same questions on to the next window. Ideas from the backlog start by themselves only if the user has turned that on, one at a time, and at most three are open. Auto mode goes further, see [section 5](#5-your-decisions) |
| Models | Claude and OpenAI models. Each AI tool has a small adapter in `src/models`, so others such as the Gemini CLI can be added |
| Projects | Existing repositories, and new projects that start from an empty folder. Several can be open at once: the user picks one from a list of all projects, and types the idea there |
| Local setup | Agents use the tools already installed on the user's machine |
| Isolation | A git worktree for each agent that changes files. Commands run normally after the AI tool's own safety check, or in its built-in sandbox if the user chooses that for a project |

**Constraints from the Claude CLI** (checked on 27 December 2026)

- agentx runs the unmodified CLI that the user installed and signed in to. It must not offer its own Claude login, or collect, store, or pass on Claude credentials. See Anthropic's [legal and compliance page](https://code.claude.com/docs/en/legal-and-compliance).
- That page allows products that run Claude Code when each user signs in to, and is billed by, their own account. It also says developers should use API keys and may not route requests through plan credentials on behalf of their users. It does not spell out how that applies to an open source tool that many people install.
- Plan limits assume ordinary, individual use. A user who runs agentx heavily may need an API key, which the CLI also accepts.
- Apache 2.0 applies to agentx's own code only.
- agentx must have its own branding and must not look like Claude Code.
- The [built-in sandbox](https://code.claude.com/docs/en/sandboxing) works on macOS and Linux and covers the commands agents run. File tools need their own rules to stay inside the worktree.
- In the sandbox, agentx closes the user's home folder to agents, and opens the folders with tools in it for reading. Caches are per run and never shared, because an agent that could change a shared one would reach the user's other projects.
- The sandbox is not the default (**decided** on 28 December 2026). A list of what to open never covers what every project needs, above all on macOS, so agents failed at work that they can do in Claude Code. Claude Code itself comes with its sandbox off, calls it no security boundary, and lets a refused command run outside after its check.
- Without the sandbox, agents run in [auto mode](https://code.claude.com/docs/en/permission-modes), where a second model checks what a command does. By its own rules, it lets an agent push to the project's repository. agentx forbids that, and also makes `git push` fail for agents, because a change needs the user's approval first. On Codex, commands stay in its sandbox, and its automatic review decides about running one outside.
- `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB` would hide the CLI's own keys from commands, but it also turns auto mode off. So agentx removes only the other secrets.
- On macOS, Go checks certificates through a system service that the sandbox blocks. Opening it would give commands a way around the network limits. Instead, agentx fetches public Go modules for them and hands them on from a server on the user's machine. Other Go programs that use the network still fail there.
- On macOS, the sandbox also blocks what uv, tsx, and Nx need: the service with the computer's network settings, and sockets. agentx opens that one service, and sockets only in the run's own temporary folder. Chromium cannot start in the sandbox on macOS, and no setting changes that, so browser tests do not run there.
- The sandboxes of the Claude CLI and of agentx refuse to write some names, such as `.vscode`, below the folder they were started in. For the Claude CLI that is the worktree, where some npm packages bring such a folder. agentx starts its own sandbox in an empty folder, so an install that an agent could not do is tried there before the user is asked.
- A used-up plan comes as a `rate_limit_event` with the time when it ends. With an API key there is no time, so agentx tries the tool again after ten minutes, and a run that waits for it every half hour. With `CLAUDE_CODE_RETRY_WATCHDOG` set, the CLI waits for the limit itself and agentx never hears of it.
- By default, a session also loads the user's and the repository's Claude settings, which can widen permissions or run commands at startup. **Decided** on 28 December 2026: agentx is only the organizer, so without the sandbox the user's own settings count, and Claude's own questions reach the user. The repository's shared settings never count. In the sandbox none do, because a permission would open it.
- In a worktree, Claude reads and writes `.claude/settings.local.json` in the project's main folder. So a permission that the user gives there counts in every run. If the repository itself has that file, agentx leaves it out, because it would not be only the user's.
- Pushing and merging stay closed whatever the user allows: deny rules win over allow rules, and the variables that make `git push` fail are in the settings that agentx passes on, which win over the user's own.
- Claude keeps its own instructions, and agentx adds to them. That is about 2,100 tokens more for each agent than replacing them.

**Constraints from the Codex CLI** (checked with version 0.180 on 28 December 2026)

- It has no separate tools for reading files, so every agent runs commands. agentx gives each call its own [permission profile](https://learn.chatgpt.com/docs/permissions), which limits files and network by what the agent may do.
- **Decided** on 31 December 2026. The setup screen and the guided setup save the same default AI. Each agent can still have its own AI and model.
- Plugin discovery has a deadline because a stalled plugin listing delayed the builder during a live Codex run. The available context-mode installation is used when discovery finds one in time.
- Network limits for commands need its `network_proxy` feature, which OpenAI still calls experimental.
- The user's own `.rules` files count without agentx's sandbox, but only what they forbid. What they allow has no effect, because Codex does not skip its sandbox while a profile closes folders for reading, and agentx closes the ones with logins.
- The profile goes in with `--config`, which the CLI marks as deprecated. There is no other way that does not write to the user's own Codex folder, so a later version may need a change here.
- It reports a used-up plan only in words, so agentx looks for them in `src/models/codex.ts`. New wording in a later version may need a change there.
- It has no names for "the newest model", so `src/models/names.ts` and `src/models/prices.ts` need a look when OpenAI releases one.

## 3. How a run works

A run takes one idea from a sentence to a merged change.

```mermaid
flowchart LR
    idea([One sentence idea]) --> spec[Spec interview]
    spec --> approve{{You approve spec, size, and estimate}}
    approve --> build[Build, task by task]
    build --> gates[Gates]
    gates -- failed, up to 5 retries --> fix[The agent that can fix it]
    fix -- only the tests and that gate again --> gates
    gates -- the fix did not help --> cause[The planner finds the cause]
    cause --> fix
    cause -- the plan has to change --> approve
    cause -- only you can solve it --> inbox
    gates -- still failing --> inbox{{Decision inbox}}
    gates -- passed --> merge{{You approve the merge}}
    merge --> done([Merged change])
```

**Decided**

1. You enter a one sentence idea.
2. The spec agent interviews you and writes a spec with acceptance criteria.
3. You approve the spec, together with the proposed run size and token estimate.
4. A big idea is split into small tasks, and builders carry them out.
5. The result passes through its gates. A failed gate sends it back to the agent that can fix it.
6. agentx opens a pull request on GitHub, or a merge request on GitLab. You approve the final merge (in auto mode, agentx does when nothing in the change needs you), agentx merges it, and the run ends.

**Decided** on 28 December 2026: ideas are divided into small tasks that agents take over, and a backlog keeps them, connected to the idea they come from.

How tasks and the backlog work (**suggested**, except for the above):

- The spec agent splits the work, because it has read the code by then. The planner would have to read it again. The user sees the tasks in the plan and approves them with it.
- A task has a goal, a sentence that says when it is done, the files it is about, and the tasks it waits for. There are at most eight. A small run is never split.
- Each task has a builder of its own, with only that task and one line about each of the others. The commits of the tasks before are in its worktree.
- Up to three builders work at the same time. A builder takes the next task whose waits are done and that shares no file with one being built.
- Each of them has a worktree of its own. It gets a copy of what the setup command has left in that of the run, if that is only `node_modules` or compiled Rust code. Otherwise the setup command runs there on the user's own code, before it gets what other builders wrote, because it has the user's normal access. Packages that a task adds are installed in the sandbox if it is on.
- Runs never write to the same `target` or `node_modules`. Cargo would let them wait for each other, and could take code of one run for that of another. So each gets a copy, which shares its space on most disks. The project's own files count as new after that, because Cargo goes by the time of a file and could otherwise test the user's unfinished code.
- What earlier runs compiled only comes after the setup command, because agents had a hand in it and that command has the user's normal access.
- Finished tasks go into the branch of the run one at a time. If two changed the same lines, the builder of the second one brings them together, because it knows what its part is for. If that fails, it builds the task again on top of the other, and the rest of the tasks go one after the other.
- When one builder stops the run or needs the user, the others finish their task first, so that no work is lost. No new task starts until then.
- When a builder cannot finish a task, the planner finds out why, as it does for a failed check. The other tasks wait, because they may build on it.
- When an approved plan has to change, the tasks that are built stay built, and the user approves the new list.
- Fixes after the last task go to one builder that knows the whole plan.
- All tasks of an idea are tested, reviewed, and merged together. So the user approves once, a half-finished idea never reaches their branch, and the reviewers read the change once.
- Decided on 28 December 2026: the plan and the backlog can be in the repository, not only on the user's machine, and what is finished leaves the backlog. In the repository, agentx saves the backlog by itself on a branch of its own, `agentx/backlog`. A task changes its state many times, so on the main branch each time would be a push that can start CI or a deployment, and as files in the user's folder the backlog would depend on the branch they are on.
- Decided on 30 December 2026: agentx asks for each project before the first idea goes to the repository, because in a public one everybody can read it. The answer that a quick enter gives is the one that pushes nothing. A project that has the branch already is not asked.
- Each idea is one file, and only the person who started it writes it, so two people do not get into conflicts. If somebody else has pushed first, agentx looks again and adds its changes to theirs. An idea for later can be changed by everybody.
- The plan goes into `.agentx/plans` as part of the merged change, and the file on the backlog is removed after the merge. An idea counts as finished once it is merged, because until then a check can still send its tasks back.
- Decided on 31 December 2026: a big intent becomes several ideas in the backlog, connected as a group, and not one run with many tasks. The tasks of a run are built and merged together, and that is too much for a wish such as a table, a checkout, and an admin page: the user would approve and merge one huge change. An idea is the unit that is merged, so the split is made there. A group is a `group` on each idea with an id, a title, and `after`: the ideas of the group that have to be merged first. It is a list of ids on the idea and not a record of its own, because the backlog is one file for each idea and a record of the group would have two writers. The same three keys are in the file of the idea in the repository.
- Decided on 31 December 2026: the coordinator only says that a wish is too big (`split`). Another agent, the splitter, reads the project and proposes the ideas, because the coordinator is a small model that never sees the code. The user reads the list before anything is kept, as for any other place. If the splitter finds one change, or fails, the wish goes to a normal run, so a failure loses nothing. There are at most eight ideas, and each waits only for ideas before it, so a group has no cycle that agentx would have to find.
- Decided on 1 January 2027: a list that the user wrote, such as a pasted plan with "add these to the backlog", is kept as it is (`list`), and is not split again. The coordinator copies the items in the words of the user, and no agent reads the project, because the user has already decided what the ideas are. The coordinator used to choose a run for such a message, which started a plan and a build when the user only wanted to file the work. The list is kept as a group of up to 20 ideas, more than the eight of a split because the user wrote them. The user still reads it before it is kept.
- Decided on 31 December 2026: an idea that waits for others is not started by itself until each of them is merged. An idea that is gone from the backlog counts as merged, because the file of a merged idea is removed. One that is cancelled does not count, because the work after it may make no sense, and the user decides. The user can still start any idea by hand, because agentx would otherwise keep from them what they ask for.
- The state of a run stays under `~/.agentx`: who builds what right now, conversations, logs, and tokens. It changes all the time, and it only makes sense on that machine.
- The user can add, edit, move, and remove tasks until they are built. A task that comes after the build takes the run back to it. An idea can be kept for later, and only the user starts it.

- Decided on 30 December 2026: an AI writes a short title for what the user typed, instead of showing their whole text in the lists. The coordinator reads each message anyway, so it writes the title along with it. Only what does not pass through it, such as an idea typed into the backlog, needs a call of its own, to the smallest model and for several texts at once. Nothing waits for a title, and once there is a plan, its title takes over.
- Decided on 1 January 2027: a title keeps the name or number of the task that the text starts with, such as `T298` or `SHOP-42`. A small model leaves it out when it makes a text short, and the user finds work by that name. The rule is in the instructions of the agents, and `keepName` in `src/titles.ts` adds it to any title that still lacks it, because a prompt alone is not a promise. It looks only at the start of the text, where a name is meant as a name, so that something like `UTF-8` in the middle is left alone.

**Decided** on 30 December 2026: a finished change reaches the merge without manual steps. How that works (**suggested**):

- When the base branch has changed the same lines, the builder brings both together, because it knows what the change is for. It gets two tries before the user is asked. The tests run again, and the reviewer gets only how the marks of git were resolved.
- agentx reads the checks of GitHub or GitLab, but never starts one, because their minutes can be limited. A failed check goes back to the builder like any other. If it also fails on the base branch, or does not end within about an hour, the user decides with that in view.
- Comments count when their author may change the project. Anybody can write on a public pull request, and an agent that follows them could be misled. The review of a bot counts too, but not its answers to others.
- agentx looks for news once a minute while it waits for the approval. When there is something to do, it takes the question back. The user then never approves a change that is about to be different.
- agentx writes no answers there, because they would go out in the user's name.

**Decided** on 31 December 2026: agentx also follows what happens to a pull request that nobody asks about at the moment. How that works (**suggested**):

- A pull request that somebody merged or closed on the host is noticed in the merge step and while the user is asked. Merged ends the run as merged, because otherwise the ideas of a group that wait for it would wait for ever. Closed is a question, because the user may want a new pull request, and agentx does not open one without asking.
- A request for changes is shown to the user but not sent to the builder, because without text there is nothing to do. Its comments in the code are sent like any other. A thread that was marked as solved is left out. Only GraphQL knows that on GitHub, so when it fails, every comment counts, which costs one answer of the builder and no more.
- "Leave open" ends the run, but agentx keeps looking at that pull request while it is open on the machine, once in five minutes and for a month. News that needs work, new comments or commits in the way, takes the run up again at the merge step. The folder was removed at the end, so it is set up again first. The question whether to merge comes back, so the user stays in control. Not in the background: nothing keeps agentx running only for this, because it would spend the user's plan when they are away.

**Decided** on 31 December 2026: work that changes several repositories is one idea in the backlog of the root, and one ordinary run in each repository. The root is the folder where agentx was started, when it is no project itself. Its backlog is plain files in `.agentx/across`, in the format of the backlog of a project, with the folders of the projects at the top. How that works (**suggested**):

- A run is tied to one repository: its worktree, its branch, and its pull request. Changing that would touch every step of the pipeline. So an idea across projects starts one run for each project, and the runs are linked by `run.across`, which holds the idea, the project of the run, and all projects.
- The spec agent of each run is told about the others, so that it plans only its own part and states what the other parts can rely on. It cannot see the other repositories, because each run is limited to its own.
- The user approves each plan and each merge, as before. The runs are not merged together, and one does not wait for another. Merging all of them or none of them would need to hold back a merge until the others pass, and that is not decided.
- The backlog is not in a repository, so it is not shared between people yet. It is on the disk of the root, where a repository of its own or a shared folder can carry it.
- All projects are checked before the first run starts, so that a missing repository leaves nothing half started. If a run cannot start later on, the idea remembers the ones that did.
- Started inside a project, there is no root, and ideas stay in that project.

Deployment is a later or custom stage. A project without an `origin` is merged with local git: agentx moves the branch on your machine and leaves your uncommitted changes alone.

## 4. Agents

**Decided**

| Agent | Job |
| --- | --- |
| Spec | Interviews the user, writes the spec, and splits a big idea into small tasks |
| Plan reviewer | Only in auto mode: reads the plan in place of the user, and approves it or sends it back to the spec agent once |
| Planner | Finds out why a step does not work, and puts it right or decides who can |
| Builder | Carries out one task |
| Tester | Checks the work against the spec |
| Reviewer | Reviews the work independently. A large run has two of them |
| Security reviewer | Looks for ways in which the change makes the project less safe. In large runs, and in medium runs with a risky change |
| Docs writer | Keeps the documentation up to date |
| Coordinator | Finds out what the user means, answers what is going on, and says which project or run gets the work |
| Question | Answers the user's questions about a project, outside of runs |
| Memory | Decides what later runs should know. Only works when something was decided or failed |
| Splitter | Proposes the ideas that a big wish is split into |
| Rules | Finds the settings that a rule in the user's own words means |
| Titles | Writes short titles for the lists |

agentx itself, and not an AI, owns the run and moves the work between the stages.

- Three builders work in parallel by default, and the user can change the number.
- Agents that change files each work in their own git worktree.
- The question agent reads the code and the past runs, and cannot change anything. It has no plan, tests, or merge.
- The user can say anything to the coordinator, in one project or outside of them. An agent works out the meaning, not a list of words. Decided on 28 December 2026.
- When unsure, an agent guesses on small things and records the assumption. It asks only when the choice is costly to undo.

- Spec, tests, and review use the strongest model (Opus), building uses a cheaper one (Sonnet), and documentation and notes use the smallest (Haiku). Decided on 28 December 2026.

**Suggested**

- The docs writer works before the review, so that its changes are reviewed too. It may only change documents. A project without documentation, or a change that touches only tests, skips it and costs nothing.
- The user can save an answer as a document with one key. That needs no agent.
- When a picture explains an answer better, the question agent draws a diagram. agentx shows it in the terminal, or in the browser. There is no separate agent for this.
- The coordinator uses the smallest model. It is told what each unfinished run is doing from agentx's own saved state, so it does not spend tokens on finding out, and it does not read code.
- The user sees where work goes before it starts, except for a new idea inside a project. The coordinator never approves, merges, cancels, or deletes.
- What the user says to a run at work is taken in after its current step, before any more checks are spent on work that is about to change.
- A question that turns out to be a wish can be built with one key.
- Agents do not chat. Each one reads a written handoff (spec, plan, task, or report) and writes the next.
- Builders never judge their own work. What they correct in a test goes to the reviewer. The tester and reviewer do not see the builder's conversation, and cannot change the product code.
- One file defines each agent: its job, tools, and model. What the pipeline relies on, such as the format of its report, is separate and cannot be changed by users.

## 5. Your decisions

**Decided**

A run stops and waits for you at these points by default:

- approving the spec, with the run size and token estimate
- approving the final merge
- adding a new dependency or paid service
- a step that still fails after five retries
- new commits on the base branch that the builder cannot bring together with the change
- a run that goes past its token margin
- a choice that is costly to undo and that the agent is unsure about

Everything waiting on you appears in one decision inbox. Everything else continues without you.

**Auto mode** (**decided** on 31 December 2026, so that agentx does not make the user wait on plans)

- It is off by default. The user turns it on for one project, in the backlog. It is kept in the list of projects on that machine and not in the repository, because it spends the user's plan and decides for them, so another person who can push must not be able to turn it on.
- It turns on starting ideas from the backlog, answers the spec agent's questions with the recommended option, and has the plan reviewer approve the plan.
- The plan reviewer is a separate agent, so that the spec agent does not judge its own plan. It reads the plan, the commands, and the code. When it has concerns, the spec agent writes the plan again once with them. After that the user decides, with the concerns shown, because a loop between two agents costs tokens and may never end.
- It never approves a plan that text from other people may have shaped: one for an idea that somebody else added to the shared backlog, or one for work that Claude or Codex handed over, which can hold the text of a ticket. The user can let auto mode trust their own tools (below).
- **Trust in handed-over work** (**decided** on 1 January 2027, after the user found that auto mode kept asking for every run that Claude started, because all of them count as handed over): a second switch, off by default, only in auto mode, and turned off with it. Claude passes `source` in `start_run`. `own` means the user's own words in the conversation: auto mode treats it like a typed idea. `ticket` has the user approve the plan once, and then the merge is automatic when plain. `source` is required (**changed** on 2 January 2027: Claude left it out, and a run without it counted as a ticket, so the user approved every plan): Claude has to decide each time, and its description says that `own` covers what the user said and what Claude read in the user's own project. An older run without a `source` counts as a ticket when it has a `spec`, and as `own` when it has none. Still, agentx cannot check what Claude says or leaves out, so a Claude that read a hostile ticket could state `own`, or put the ticket in the idea. That is why the switch is the user's choice and why it is not in MCP. Ideas that a tool kept before `source` was required can be marked as `own` by the user in the backlog (key `o`), in one step for all of them. It is not a tool of MCP, because a tool that could mark its own ideas would take the check away. Ideas of the shared backlog are left out. The shared backlog never counts as trusted. A later idea: mark a source such as a private Jira as trusted, but not public GitHub issues.
- What stays with the user, because it is hard to undo or costs money: a new dependency or service, a step that still fails, the token margin, and a merge that is not plain.
- **The merge** (**decided** on 1 January 2027, when the user asked for auto merge and for critical questions to still go to them): auto mode merges by itself, because otherwise it would stop at every run. Plain means that code finds no reason to wait: the change is not from work that another tool handed over, does not edit how agentx works in the project, corrects no test, was not brought together with new commits, touches no file of `alwaysAsk`, has no requested changes on the pull request, and the merge did not fail before. Then the reason is shown next to the question. It is the same list of things for which a person would want to look, and only code decides it. The safeguards setting `practice` is separate, and auto mode does not change it.
- The answers that agentx chooses are not saved as decisions of the user, so the memory of later runs does not take them for rules.
- **Decided** on 1 January 2027, after a security review: an idea that comes in through the shared backlog never counts as the user's own, also when its commit carries the user's email, because git does not check it. And the plan reviewer does not approve a plan whose setup command is more than a plain install, because that command runs with the user's normal access, and an AI that has read the same text as the spec agent is not a strong enough check for it.
- The setting cannot be changed by Claude through the connected tools, only by the user in the backlog, because it takes a safeguard away.

**Telling the user through Claude** (**decided** on 1 January 2027, so that the user does not have to ask for the status)

- agentx pushes a short message into a Claude Code session when a run waits for the user, has ended, or has stopped by a problem. It uses the channel that Claude Code offers to tools, which is a research preview, so it is only a way to be told and never the only one. The desktop message and `agentx runs` stay.
- It only looks at the runs, as `check_runs` does. It changes nothing and cannot answer for the user.
- The message holds the project, the title of the run as one short line, and a fixed status. It holds no question, plan, or error text, because agents and other people write those, and a session could take them for orders. The instructions tell Claude that the title is not one either.
- A run that asks is only news when it still asks at the next look, five seconds later. In auto mode, a question is answered before that, so what reaches the user is what auto mode leaves to them.
- Only a Claude Code session gets it, and only what happens after it has started. Codex and the chat of the Claude app do not take such messages.
- Auto mode merges a plain change by itself, so a run that is ready to merge is only a message when the merge is not plain.

## 6. Run size and cost

**Decided**

- agentx proposes a size and a token estimate. You confirm or change both when you approve the spec.
- Small requests skip some agents, such as the docs writer, and have lighter checks, so they do not pay for the full line-up.
- Token use is tracked for every run.
- A run may pass its estimate by a set margin, for example 50 percent. It then pauses and asks you.

**Decided** on 28 December 2026: an efficient agent is first of all one that uses fewer tokens.

- After a failed gate, the agent that owns the problem fixes it. Then only that gate and the tests run again.
- Each agent starts with a small fixed pack: its task, the handoff, and a limited set of relevant notes and file names. It looks up the rest.
- The reviewers stay separate. They get the changed lines and the acceptance criteria, and open other files on demand.
- The spec agent asks up to three questions at a time, and more only when an answer makes that necessary.
- **Decided** on 31 December 2026: the spec agent has a way to say that something stops the work, such as a ticket that is on hold (`blocked`). Without it, a model that wants to decline writes it in plain words, and the run stops with an error that comes back on every resume. The user sees the reason and chooses: go on, answer in their own words, wait, or cancel. An answer with nothing usable gets one more try in the same conversation before the user is asked. Auto mode does not answer this one, because going on past a stop is the user's call.

**Decided** on 28 December 2026: an agent fixes a problem, and a step is not just repeated.

- When it is clear who can fix something, that agent does it. The planner looks for the cause when a fix did not help, when nothing was changed, or when the output points to the machine.
- When only the user can solve it, such as a missing program, the run asks them. The planner looks once before that, because an agent can give up too early.
- **Decided** on 30 December 2026: agentx finds a solution, also when that means editing a test.
- How that works (**suggested**):
  - The builder and the planner can correct any test, with a reason. Without one, agentx puts the tests of the run back. The reviewer judges each correction by the spec, and the user sees it before the merge.
  - The planner puts a problem right itself. It has just found the cause, and an agent that is only told about it would have to find it again.
  - The retries count for each step on their own. If all failed checks of a run counted together, a run would stop although it gets further.
  - What the user wants fixed although it is older than the change becomes a request. Otherwise the tester or the reviewer has it removed again.
- When a command that agents may not run solves it, agentx offers to run it instead of telling the user what to type (**suggested**). The command comes from an agent that could have been misled, so the user sees all of it.
- **Decided** on 28 December 2026: the user can allow such a command for good, as in Claude Code. It counts for exactly this command in one project, and is kept outside the repository, so that a project cannot bring its own permissions. It does not count once agents have changed what the command could run (**suggested**).
- A plan or a command that changes after the approval needs a new approval.

How that works:

- agentx decides who fixes something by where the problem is: the tester for its own tests, the docs writer for documents, and the builder for everything else. A report that is not complete goes back to the agent that wrote it.
- What agentx runs itself, such as the user's commands and the coverage, is repeated after every fix, because it costs no tokens.
- The risk is that a fix breaks something that a finished review had looked at. The tests catch part of that. A request by the user has everything checked again.
- A reviewer that looks again gets its earlier findings and the changes since then.
- The spec agent names up to 12 files where the work starts, so that the builder and the tester do not search for them again.
- Lock files and other generated files are left out of what agents read, and only named. The security reviewer and the docs writer do not get the tests either.

**Suggested**

| Size | Typical request | Agents after the spec |
| --- | --- | --- |
| Small | Typo, config change, or simple fix | One builder, who also writes the test, and one reviewer |
| Medium | Single feature | One or more builders, tester, reviewer, docs writer, and a security reviewer if the change is risky |
| Large | Several connected features | One or more builders, tester, two reviewers, docs writer, and a security reviewer |

- Limits are set in tokens. The CLI's dollar figures are [estimates, not billing data](https://code.claude.com/docs/en/agent-sdk/cost-tracking), so the board should label them that way.

How sizes work now:

- The spec agent proposes the size, with its reason, because it has read the code by then. Anything that could lose data, or that touches logins, permissions, or payments, is at least medium.
- agentx makes the token estimate itself: what the run has used so far, plus the median of what up to ten finished runs of that size used after their plan. With fewer than three such runs, it uses a fixed guess for each size, unless those runs needed more.
- In a small run no tester works, so the reviewer says for each criterion whether it is met. A criterion that is not met fails the review.
- The checks for each size are in [section 7](#7-gates).
- agentx looks at the token margin before each step that has an agent, so an agent is never cut off in the middle. Past the margin, the user goes on, goes on without being asked again, or cancels. It does not ask when only the merge is left.

## 7. Gates

Gates carry the trust, because the user is not expected to read the code.

**Decided**

| Check | Small | Medium | Large |
| --- | --- | --- | --- |
| Tests pass | Yes | Yes | Yes |
| Independent review | One | One | Two |
| Acceptance tests written from the spec | | Yes | Yes |
| Security check | | If risky | Yes |
| Coverage target | | | Yes |
| The result, run by agentx | If there is something to see | If there is something to see | If there is something to see |

- A medium change is risky when it touches logins, permissions, payments, user data, new packages, or the network. Decided on 28 December 2026.
- A step gets five retries on a failed gate, then goes to the decision inbox.
- Each gate shows one line of evidence, such as "42 tests passed".
- If a repository has no tests, agentx says so at spec approval, and the tester adds tests for the new work only.
- Each gate also shows the spec's acceptance criteria as a checklist, ticked off as they are met.

How test first works:

- Usually, the tester writes the tests from the spec before the code. That needs no extra agent, because the tester works before the build instead of after it. In a new project the tests come after the build, because there is nothing yet to run them in.
- In a small run, the builder writes the test and the code in one turn (**decided** on 28 December 2026). agentx proves the test afterwards: it puts the files of the change back to how they were, keeps the test, and runs it. It has to fail there. If it passes, it goes back to the builder once, and after that the check says that no test shows the change.
- agentx runs each new test file alone, before the build and after it. The results decide, not the report of an agent. The whole suite does not run before the build.
- When the suite or one of the user's commands fails after the build, agentx runs it on the old code to see whether it had failed there (**suggested**). It does not run on the untouched code in every run, because everybody would wait for a case that is rare. The price is that a wrong test command, or a missing package, shows only after the build. What had failed before goes to the user, who can also leave it as it is. The check then counts as unsure, so nothing merges by itself.
- The planner decides the order for each run (**decided** on 31 December 2026). Tests first is the usual one, but it does not suit every change: a screen whose look is found while building, or a clean-up that keeps the behaviour, has nothing yet that a test could say. The spec agent then sets `buildFirst` with a reason, the tester works after the build, and the plan shows it. The user can ask for a change if they want the other order. `testFirst: false` in the settings still turns tests first off for every run, so the setting limits the planner and does not replace it. Once something is built, a new plan cannot move the tests in front of it.
- The new tests stay out of the run's branch at first. Each one comes with the last task that it needs. Otherwise a test for a later task would keep a package in Go from compiling, and with it the tests of every other builder.
- A builder whose tests do not pass gets one more turn in its conversation right away. After that the usual way applies: the failed check goes back, and then the planner looks for the cause.
- The tester works again after the build only for what the first tests do not show: a criterion without a test, a request that came later, or the coverage of a large run.

How the result is shown (**suggested**, 30 December 2026):

- Before the review, agentx runs the finished change and keeps what it printed or the pictures it made. The user sees that in the question about the merge, and the reviewer gets it too.
- The builder names the commands in its report, because it has just built and tried the change. agentx runs them itself, so the user does not have to believe a report. A separate agent for this would cost one more turn in every run.
- It runs again after every fix, and before the merge if the base branch brought something new. That costs no tokens.
- A command that does not work goes back to the builder once. After that the check passes as unsure: a picture that cannot be taken must not stop a finished change, but nothing merges by itself then.
- The output stays out of the pull request. It can have something private in it, and the user has not seen it when the pull request is opened.
- A command that leaves a server running is common here, so agentx stops everything that such a command started once it ends.

How the extra checks work:

- The reviewers work at the same time, because they only read, and none sees what another found. They take turns when the user lets one of them run commands, because all of them are in the same folder. All of them finish before the work goes back, so every problem is fixed at once.
- The whole suite runs after each build, and once more before the merge if anything has changed since. In between, only the tester's own tests run. Agents run only the tests that their work is about, because a suite can take longer than all the rest.
- The two reviewers of a large run share one definition. The second is told to start from how the finished feature is used, so that they do not both read it the same way.
- A change to only documents and tests skips the security review.
- **Decided** on 30 December 2026: not every change needs the whole line. When the plan only touches documents, wiki pages, or comments, the spec agent says so (`docsOnly`), and agentx takes a shorter way: no setup, no tests, no tester, no docs writer, and no security review. The builder, the reviewer, the result, the notes for later runs, and the merge stay, so the run is recorded like any other. Saying so is not enough: agentx looks at every changed line, and if one is not a document or a comment, the run goes the whole way. The user can also choose another size to take the whole way from the start.
- **Decided** on 1 January 2027, after a security review: what counts as a document is decided by the name and the kind of the change, not by what the spec agent says. `README.sh` and `LICENSE.js` are code, `.mdx` is code because it can run, and a new link or a file that can be run is never only text.
- **Decided** on 1 January 2027: before the push, agentx looks at the added lines for the shapes that secrets have (private keys, AWS, GitHub, GitLab, npm, Slack, Stripe, and Google keys) and at new files such as `.env`. It is a fixed check and not an agent, so it also runs for changes to documents only, which skip the security review. It asks the user and shows where, never the text. Only shapes with a clear beginning are in it, because a check that is often wrong gets ignored.
- The spec agent names the risks. agentx also looks for them in the changed lines, and looks again after a fix.
- Code that no test runs goes to the tester, who adds tests.
- The coverage target is 80 percent of the new lines by default. Older code does not count. agentx runs the coverage command and reads the report itself, so it does not rely on what the tester says.
- Where coverage cannot be measured, the run goes on, and the user is told before the merge. No builder could fix that.

## 8. Terminal UI

**Decided**

- The interface is basic and runs in the terminal. Typing `agentx` opens it, and the user can stay in it: start ideas, watch runs, answer questions, pause, and continue.
- The user understands the status at once, without going deep. Each run has one plain status, and stands out when it needs the user.
- One screen lists all projects and the runs that need the user in any of them. From there, the user jumps into a project. Runs go on in all of them at the same time.
- The plan is laid out as a page that is pleasant to read. The user approves it, edits it, or asks for a change on the same screen.
- Agent activity, code, and the cost per agent are folded until the user opens the details. The run itself only shows what was built and one line of evidence for each check.
- Each colour has one meaning: yellow for the user's turn, blue for work, green for done, red for a problem. Text is easy to read on dark and light terminals.
- The details use plain words instead of raw output. Each block of text stands in a box of its own with a title.
- Tokens and an estimated price are always visible, per run and in total.
- The user can archive a run, which hides it and can be undone, or delete it. Deleting asks first, says which work exists nowhere else, and leaves GitHub and GitLab alone.
- The user can delete a question and its answers in the same way. A document that they saved from it stays in the project.
- Everything works with the keyboard. The mouse works too, where the terminal allows it.

![The home screen, with runs in groups](images/home.png)

## 9. Customisation, memory, and setup

**Decided**

- Users can edit the built-in agents.
- Users can add their own agents, gates, and stages through config files.
- After each run, agentx saves lessons from failed gates and user decisions. They are plain files in the user's repository, and future runs read them.
- A decision is saved with its reason. What the code already shows is not saved, and notes that are out of date are dropped.
- Each agent gets only the notes that matter for its task. The details show what context each agent received, and its token cost.
- Agents follow the repository's own guidelines, such as `CLAUDE.md` and `AGENTS.md`, whichever AI tool they run on. What these say about the process, such as which agents to call, is left out: agentx and the user run the process.
- Runs are filed in folders by category, with their intent and jobs, and can be searched.
- agentx includes a guideline that helps users set it up.

How customisation works:

- The built-in agents are readable files in [agents](../agents/README.md). A file with the same name in a project's `.agentx/agents` adds to an agent's job or replaces it.
- Any other file there adds an agent, and `checks` in `agentx.config.json` adds commands. Each one is a step of the run and a gate: it has to pass before the merge.
- Commands learn from variables which commit the change is compared with, and what the run is about. So a repository can bring its own merge rules as a script, instead of agentx having a setting for each of them.
- A step says which step it follows. An agent that changes files says which ones, and runs before the review, so that nothing reaches the merge unreviewed.
- A step between the plan and the build can leave notes for the builder, or bring a problem with the plan to the user.

How memory works:

- Notes are in `.agentx/memory/<category>/`, committed with the change that they come from, so the user sees them before the merge.
- The spec agent gets a list of titles, at most 40, and names the notes that matter. A note can also name the agents that need it. The others never see it.
- A note names the files it is about. It is dropped once they are all gone, and checked again when a run changes one of them.
- Only the memory agent's notes are kept. agentx undoes changes that other agents make there.
- The agent that writes a plan also gets a short list of what earlier runs have merged: what each did, the files it touched, and what it left out. The ones that match the new idea come first, then the newest, up to 12. Every merged run is in it, also one that skipped steps. It is kept on the user's machine, not in the repository, and it is not a note: nobody has to decide that it is worth saving (**decided** on 30 December 2026).
- Apart from its plan and its tasks, everything about a run stays on the user's machine under `~/.agentx`: its full state by id, and a readable page by project and category. Logs can be large or private, so they are not committed.

**Built**

- Setup is a guided screen that looks at the project without an AI, and `agentx doctor` checks that everything is in place.
- Users can change the token margin and the size of a run. The merge and new dependencies always stay with the user. Only auto mode can approve a plan for them.
- agentx looks for a newer version on npm once a day, and asks the user when they close it whether to install it. It asks once for each version, with a plain question on the terminal after the screen is gone, so that no screen changed. Installing without asking is a choice, `agentx update auto`, and is off by default, like auto mode: an install runs code that someone else published, and npm may not be allowed to write where agentx lives. The user chose to be asked (**decided** on 1 January 2027). Nothing is asked or installed while a run is at work, in the background or in another window, because an install replaces files that a run may still read. A version that failed is not tried again by itself. agentx asks npm through its own command, so that the registry and the proxy of the user count, and it installs only a version of the form `1.2.3`.

## 10. Roadmap

**Decided**

Everything that was planned is built: custom agents, gates, and stages, run sizes, memory, new projects that start from an empty folder, the backlog, parallel builders, the decision inbox on the home screen, the guided setup, and agents on Codex (experimental).

| Topic | How it is now |
| --- | --- |
| Gates | Tests, acceptance tests written from the spec, a review, and a security review when a change is risky |
| Merge | Pull request on GitHub or merge request on GitLab (experimental), merged when you approve. Local git for a project without an `origin` |
| Repository without tests | Warn at spec approval, then test only the new work |
| Isolation | A git worktree for each agent that changes files, and the sandbox of the AI tool if the user chooses it |
| Restart | Progress is saved on the machine after each stage, and a run resumes from the last finished one |

Nothing else is planned in this document. New ideas go through agentx like any other.
