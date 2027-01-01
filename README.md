# agentx

**Your own software factory, in your terminal.** You describe what you want in a sentence. Agents plan it, build it, test it, and review it. You approve the plan and the merge, and you do not have to read the code.

> [!WARNING]
> **agentx runs commands on your computer, with your access.** The agents run some, and agentx runs your tests and checks, which start the code that the agents wrote. An AI checks most of the agents' commands first, and it can be wrong. You approve the plan and the merge (unless you turn on auto mode), not every command. Use agentx only on projects that you trust, and read [what agents can reach](docs/GUIDE.md#what-agents-can-reach) before your first run. The [strict level](docs/GUIDE.md#how-commands-run) limits commands more.

agentx is a **beta**, and some parts are [experimental](#beta-and-experimental-parts).

![The home screen: one plan waits for you, one run is at work, and three are merged](docs/images/home.png)

- **Runs on your machine**, with the Claude CLI or the Codex CLI, and the login you already have.
- **Asks before it matters**: new dependencies are always up to you. So are the plan and the merge, unless you turn on [auto mode](docs/GUIDE.md#the-backlog), which still asks about what is critical.
- **Keeps your ideas where you say**: only on your computer, or in the repository for your team. agentx [asks once](docs/GUIDE.md#where-the-backlog-and-the-plans-are-kept) before it pushes the first one.
- **Checks its own work** with tests, a review, and a security review when a change is risky.
- **Is yours to change**: edit the agents, or add your own agents and checks.

## Get started

You need macOS, Linux, or WSL2, with:

- [Node.js](https://nodejs.org) 22.12 or newer, and git
- the [Claude CLI](https://code.claude.com/docs/en/setup), signed in (run `claude` once), or the [Codex CLI](https://learn.chatgpt.com/docs/codex/cli) (experimental) with [one setting](docs/GUIDE.md#use-codex-instead-of-claude)
- the [GitHub CLI](https://cli.github.com), signed in (`gh auth login`), for projects that are on GitHub
- the [GitLab CLI](https://docs.gitlab.com/cli/), signed in (`glab auth login`), for projects that are on GitLab (experimental)
- on Linux and WSL2, only for the [strict level](docs/GUIDE.md#how-commands-run) or for Codex: `sudo apt-get install bubblewrap socat ripgrep`

Install agentx from npm. The package is called `agentx-factory`, and the command is `agentx`.

```sh
npm install -g agentx-factory
```

Then go to one of your projects, check that everything is in place, and start:

```sh
cd ~/code/shop
agentx doctor
agentx
```

If something is missing, `agentx doctor` tells you how to fix it.

## How to use it

### 1. Say what you want

Type an idea, such as "Add a CSV export to the reports page", and press `enter`. If something is unclear, an agent asks you first.

### 2. Approve the plan

You see what will change, what counts as done, and about how many tokens it will use. Approve it, edit it, or ask for a change.

![A plan with its acceptance criteria, its size, and the choices below it](docs/images/plan.png)

### 3. Let it work

Agents build, test, and review the change in a separate copy of your project. Start more ideas in the meantime. agentx tells you when a run needs you.

### 4. Approve the merge

You see what was built and which checks passed. On GitHub or GitLab, agentx merges a pull request or merge request. Without either, it merges on your machine.

![The question whether to merge, with what was built and the checks that passed](docs/images/merge.png)

## What else it can do

| You want to | Do this |
| --- | --- |
| Ask about your code | Type a question, such as "How does the login work?" |
| Ask what is going on, or pass work to any project | Type it in your own words on the list of all projects. [The coordinator](docs/GUIDE.md#the-coordinator) finds the right place |
| Keep ideas for later, and see the small tasks that a big one is split into | Open [the backlog](docs/GUIDE.md#the-backlog): press `ctrl+t` |
| See the changed code | Press `c` in a run |
| Work on several projects | Start `agentx` in the folder that holds them |
| Hand over a ticket from Claude or Codex | Run `agentx connect claude` once, then tell Claude to give it to agentx. [How it works](docs/GUIDE.md#hand-work-over-from-claude-or-codex) |
| Manage runs, plans, and settings from Claude or your phone | Run `agentx phone`. [How it works on a phone](#use-it-from-your-phone), and [how to set it up](docs/GUIDE.md#use-agentx-from-your-phone) |
| Start a new project | Start `agentx` in an empty folder |
| Find earlier work | Press `ctrl+f` |
| Read a file that agentx names | Click its name, or press [`ctrl+o`](docs/GUIDE.md#open-a-file) |
| Run git or any other command yourself | Press `ctrl+s` for [your own shell](docs/GUIDE.md#your-own-shell) |
| Set a project up, on one screen | It comes up the first time, and later with `agentx setup` |
| Say which changes you always want to see | Type it, such as "never merge payment changes without me", or press `tab`, then `s`. [More about safeguards](docs/GUIDE.md#safeguards-and-practice-mode) |
| Change or add agents | Press `tab` |
| Use Codex for some agents, or for all (experimental) | Press `tab` and open **Default AI** for the project, or select a step and press `a`. [How it works](docs/GUIDE.md#use-codex-instead-of-claude) |
| Go on when your Claude or Codex limit is reached | Nothing, the run waits and continues. Or [let the other one take over](docs/GUIDE.md#when-a-usage-limit-is-reached) |
| Close agentx while it works | Press `ctrl+c` twice. The runs [go on in the background](docs/GUIDE.md#close-agentx-while-it-works) until they need you |
| Let agentx work through your ideas | Press `s` in [the backlog](docs/GUIDE.md#the-backlog). It is off until you turn it on |
| Spend fewer tokens on tests and builds that print a lot | Have the context-mode plugin on in Claude or Codex. [agentx uses it by itself](docs/GUIDE.md#use-your-context-mode-plugin) |

**The [user guide](docs/GUIDE.md) explains all of this step by step**, with settings, costs, safety, and help when something goes wrong.

## Use it from your phone

agentx can be driven from the Claude app on your phone with Claude Code's [Remote Control](https://code.claude.com/docs/en/remote-control) (**experimental**). The session runs on your own computer, and your phone is only a window into it. Nothing is opened to the internet, and your code does not leave your computer.

1. On your computer, open `agentx` once, then go to your project and run `agentx phone`. Leave that window open, and the computer awake.
2. Press `space` for a QR code, and scan it with your phone. The session is in the Claude app under **Code**.
3. Ask Claude, such as "What does agentx need from me?", or tell it an idea to build.

What works, and what does not:

- **You can**: start ideas, answer questions, read and approve plans, look at the changed code, and approve the merge. Claude asks you to confirm each decision, each change to a run, and each change to the setup, so nothing is decided by Claude alone.
- **You see text, not the agentx screens.** Claude tells you what agentx shows, and the pictures above are for the terminal only.
- **You are not called.** agentx sends nothing to your phone. Turn on **Push when actions required** in `/config` in Claude on your computer, or ask from time to time.
- **It needs a Claude plan** (Pro, Max, Team, or Enterprise, not an API key). On Team and Enterprise, an owner has to turn Remote Control on first.
- **Cloud sessions do not work here.** Claude Code on the web runs on Anthropic's servers and cannot reach agentx on your computer. Only Remote Control can.

[All the steps, and how to keep the computer awake](docs/GUIDE.md#use-agentx-from-your-phone)

## Good to know

- **Cost**: runs count towards your Claude or ChatGPT plan. The dollar amounts on screen are estimates at API prices. If `ANTHROPIC_API_KEY` is set, the Claude CLI bills that key instead. The same goes for `CODEX_API_KEY` and the Codex CLI.
- **Your own Claude settings count**: a command that you always allow there runs without the safety check, and what you deny stays closed. [More about this](docs/GUIDE.md#how-commands-run)

The pictures show a made-up shop, and the numbers in them are examples.

### Beta and experimental parts

agentx is young. Expect rough edges, and changes from one version to the next. So far, much of it has been tested more with scripted agents than with real ones.

These parts are **experimental**:

- Agents that run on Codex: tried with a real login on Linux, for questions and one small run
- Projects on GitLab: tested only with stand-ins for the real service
- Using agentx from your phone: tested only with stand-ins for the real service

If you try one of them, [tell us how it went](https://github.com/zinde-ai/agentx/issues), above all when something does not work.

## Work on agentx

Clone this repository, then run `npm install` and `npm link` in it. That makes the `agentx` command use your copy. [CONTRIBUTING.md](CONTRIBUTING.md) says how to send a change, and [CHANGELOG.md](CHANGELOG.md) lists what changed in each version.

```sh
npm run typecheck
npm test
npm run build
```

The tests need no login. Run them before each push. GitHub checks every push to a pull request that is not a draft, but a run takes a few minutes. [More about the tests, and how to publish a new version](docs/GUIDE.md#work-on-agentx-itself), the [design](docs/DESIGN.md), and [how the agents are written](agents/README.md).

## Security

If you have found a security problem, please [report it privately](SECURITY.md) and not in an issue.

## Licence

[Apache 2.0](LICENSE), for agentx's own code. Copyright 2026 Ahmet Aşık. The Claude CLI and the Codex CLI are not part of agentx. You install them yourself, and your use of them follows the terms of [Anthropic](https://code.claude.com/docs/en/legal-and-compliance) and [OpenAI](https://openai.com/policies/). agentx is not made or endorsed by either. The same goes for [context-mode](https://github.com/mksglu/context-mode), which is optional and has the Elastic License 2.0.
