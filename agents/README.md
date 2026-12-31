# The built-in agents

These files are what agentx's agents are told. Changing one here changes that agent for everyone who uses agentx.

| Agent | Its job, which users can change | Its fixed rules |
| --- | --- | --- |
| Spec | [spec.md](spec.md) | [fixed/spec.md](fixed/spec.md) |
| Plan reviewer | [plan-reviewer.md](plan-reviewer.md) | [fixed/plan-reviewer.md](fixed/plan-reviewer.md) |
| Planner | [planner.md](planner.md) | [fixed/planner.md](fixed/planner.md) |
| Builder | [builder.md](builder.md) | [fixed/builder.md](fixed/builder.md) |
| Tester | [tester.md](tester.md) | [fixed/tester.md](fixed/tester.md) |
| Docs writer | [docs-writer.md](docs-writer.md) | [fixed/docs-writer.md](fixed/docs-writer.md) |
| Reviewer | [reviewer.md](reviewer.md) | [fixed/reviewer.md](fixed/reviewer.md) |
| Security reviewer | [security-reviewer.md](security-reviewer.md) | [fixed/security-reviewer.md](fixed/security-reviewer.md) |
| Memory | [memory.md](memory.md) | [fixed/memory.md](fixed/memory.md) |
| Question | [question.md](question.md) | [fixed/question.md](fixed/question.md) |

The plan reviewer only works in auto mode. It reads each plan in place of the user, and either approves it or sends it back to the spec agent once.

The planner only works when a step has a problem and it is not clear who can put it right, or when a fix has not helped. It finds the cause and decides who fixes it, whether the plan has to change, or what only the user can do.

The security reviewer works in large runs, and in medium runs that touch something risky, such as logins or payments. In a large run the reviewer works twice, and the second time starts from how the finished feature is used.

The question agent answers what the user asks about their project, and about the runs in it.

The coordinator reads everything that the user types, and finds out what they mean: it answers what is going on, leaves a question about a project to the question agent, or says which project or run should get the work. It only has fixed rules, in [fixed/coordinator.md](fixed/coordinator.md), because it works across all projects.

When the user asks for a rule, such as "never merge payment changes without me", the agent in [fixed/rules.md](fixed/rules.md) finds the settings that they mean. agentx checks them against the project and saves nothing before the user agrees. This agent has fixed rules too, because it proposes what later decides about a merge.

When a wish is too big for one change, the agent in [fixed/splitter.md](fixed/splitter.md) reads the project and proposes the ideas to keep in the backlog. It only has fixed rules too, and nothing is saved before the user agrees.

In a project that has no code yet, two agents are told more: the spec agent gets [fixed/spec-new-project.md](fixed/spec-new-project.md), and the builder gets [fixed/builder-new-project.md](fixed/builder-new-project.md).

Tests are written before the code by the tester, which gets [fixed/first-tests.md](fixed/first-tests.md) for that turn. In a small run, the builder writes them together with the code, and gets [fixed/own-tests.md](fixed/own-tests.md).

When the planner may put a problem right itself, it also gets [fixed/planner-solves.md](fixed/planner-solves.md).

Every agent in a run also gets [fixed/everyone.md](fixed/everyone.md), and an agent that can run commands gets [fixed/commands.md](fixed/commands.md), or [fixed/commands-in-sandbox.md](fixed/commands-in-sandbox.md) if the user turned on the sandbox. If the user has the context-mode plugin, it gets [fixed/context-mode.md](fixed/context-mode.md) too. [fixed/context-mode-files.md](fixed/context-mode-files.md) is for every agent whose files the plugin cuts.

Some rules are the same for more than one agent, so they are kept once and added by agentx:

- [fixed/commands-always.md](fixed/commands-always.md) comes after both files about commands.
- [fixed/test-files.md](fixed/test-files.md) comes after both files about writing tests.
- [fixed/findings.md](fixed/findings.md) is for both reviewers.
- [fixed/title-rules.md](fixed/title-rules.md) is for the coordinator and for the agent in [fixed/titles.md](fixed/titles.md), which names work that has no title yet.

## Why there are two parts

- **The job** says how an agent works: what it pays attention to, and how it makes choices. In their own project, users add to it or replace it with a file of the same name in `.agentx/agents/`.
- **The fixed rules** are what the rest of agentx relies on, such as what goes into a report and which files an agent may touch. Users cannot change them. The limits themselves are enforced by code, and by the AI tool's safety check or the sandbox, not by these words: the rules are there so that an agent does not waste its time on something that will be refused or undone.

To read everything an agent is told in your project, your own changes included, run `agentx agents builder`.

## Writing for agents

These files follow Anthropic's current advice for [Claude in general](https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/claude-prompting-best-practices), [Opus](https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-opus-5-6), [Sonnet](https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-sonnet-5-6), and [Claude Code](https://code.claude.com/docs/en/best-practices). It applies to your own agents too:

- Say what to do, and why. An agent that knows the reason handles the cases you did not think of.
- Write what the agent cannot know by itself: your standards, your users, and past mistakes. Leave out general advice such as "be careful" or "write good code".
- Use normal words at normal volume. Current models follow instructions closely, so capitals and "never ever" make them rigid.
- Be concrete about where the line is. "Only report important problems" makes a reviewer keep real bugs to itself. "Leave out style and naming" does not.
- Give each agent one job, and only the tools that the job needs.
