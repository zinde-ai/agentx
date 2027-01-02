# agentx user guide

Everything you need to set up agentx and to work with it. The [README](../README.md) is the short version.

**Before your first run**, read [what agents can reach](#what-agents-can-reach). They run commands on your computer with your access.

**Start here**
- [Set it up](#set-it-up)
- [Your first run](#your-first-run)

**Every day**
- [The home screen](#the-home-screen)
- [How well your runs finish](#how-well-your-runs-finish)
- [Close agentx while it works](#close-agentx-while-it-works)
- [The backlog](#the-backlog)
- [Keys](#keys)
- [Your own shell](#your-own-shell)
- [Commands](#commands)
- [The coordinator](#the-coordinator)
- [Ask a question](#ask-a-question)
- [See the changed code](#see-the-changed-code)
- [Work on several projects](#work-on-several-projects)
- [Hand work over from Claude or Codex](#hand-work-over-from-claude-or-codex)
- [Use agentx from your phone](#use-agentx-from-your-phone)
- [Start a new project](#start-a-new-project)
- [Find earlier work](#find-earlier-work)

**How a run works**
- [The steps](#the-steps)
- [From the pull request to the merge](#from-the-pull-request-to-the-merge)
- [Tests before the code](#tests-before-the-code)
- [See the result before you merge](#see-the-result-before-you-merge)
- [When a step has a problem](#when-a-step-has-a-problem)
- [The size of a run](#the-size-of-a-run)
- [When the security review runs](#when-the-security-review-runs)
- [What agentx remembers](#what-agentx-remembers)
- [What runs take over](#what-runs-take-over)

**Make it yours**
- [The guided setup](#the-guided-setup)
- [Safeguards and practice mode](#safeguards-and-practice-mode)
- [Say a rule in your own words](#say-a-rule-in-your-own-words)
- [What agentx suggests](#what-agentx-suggests)
- [Your repository's own guidelines](#your-repositorys-own-guidelines)
- [Change an agent](#change-an-agent)
- [Add an agent](#add-an-agent)
- [Use Codex instead of Claude](#use-codex-instead-of-claude)
- [When a usage limit is reached](#when-a-usage-limit-is-reached)
- [Use your context-mode plugin](#use-your-context-mode-plugin)
- [Add a command, and other settings](#add-a-command-and-other-settings)

**Good to know**
- [Projects on GitLab](#projects-on-gitlab)
- [Cost](#cost)
- [What agents can reach](#what-agents-can-reach)
- [When something goes wrong](#when-something-goes-wrong)
- [Work on agentx itself](#work-on-agentx-itself)

## Set it up

### 1. Install what agentx needs

You need macOS, Linux, or WSL2.

| What | Why | How |
| --- | --- | --- |
| Node.js 22.12 or newer, and git | agentx runs on them | [nodejs.org](https://nodejs.org) |
| The Claude CLI | It is what the agents run on | [Install it](https://code.claude.com/docs/en/setup), then run `claude` once to sign in |
| The Codex CLI (experimental), only if you [choose it](#use-codex-instead-of-claude) | Agents can run on it too | [Install it](https://learn.chatgpt.com/docs/codex/cli), then run `codex login` |
| The GitHub CLI | For the pull requests of projects that are on GitHub | [Install it](https://cli.github.com), then run `gh auth login` |
| The GitLab CLI (experimental) | For the merge requests of projects that are on GitLab | [Install it](https://docs.gitlab.com/cli/), then run `glab auth login`. [More about GitLab](#projects-on-gitlab) |
| Sandbox tools, only on Linux and WSL2 | For projects where you turn on the [strict level](#how-commands-run), and for agents on Codex | `sudo apt-get install bubblewrap socat ripgrep` |

agentx uses your own login through the CLI, and never sees or stores it.

A project without an `origin` stays on your machine and needs neither GitHub nor GitLab.

### 2. Install agentx

Install it from npm:

```sh
npm install -g agentx-factory
```

The package is called `agentx-factory`, and the command is `agentx`. The package called `agentx` on npm is a different project. To run your own copy of the source code instead, see [Work on agentx itself](#work-on-agentx-itself).

To update the published version later, run:

```sh
npm install -g agentx-factory@latest
```

`agentx doctor` shows which version you have, and how to update it.

You do not have to remember that. agentx asks npm once a day, while you work, whether a newer version is out. When you close agentx and there is one, it asks you:

```
agentx 0.2.0 is out, and this is 0.1.0. Update now? [y/N]
```

Type `y` to install it. It is used the next time you open agentx. Anything else leaves it, and agentx does not ask about that version again. To update later, run `agentx update`.

agentx only asks, and only installs, while no run is at work, in the background or in another window, because the files of agentx would change under it. Until then it says so. `agentx update` does the same as a yes at any time. Close agentx and run `agentx stop` first if a run is at work.

If the install fails, for example because npm may not write to its folder, agentx says why and keeps the version you have.

| Command | What agentx does |
| --- | --- |
| `agentx update ask` | Asks you when you close agentx, once for each newer version. This is the default |
| `agentx update auto` | Installs it without asking, when you close agentx and nothing is at work. If that fails, it does not try the same version again by itself |
| `agentx update off` | Does not look for a newer version |

The choice is kept on your computer, in `~/.agentx/update.json`. A copy of the source code is not looked after this way. Update it with `git pull && npm install`.

### 3. Choose what pays for it

agentx uses your Claude plan, unless `ANTHROPIC_API_KEY` is set. In that case the Claude CLI [uses that key](https://support.claude.com/en/articles/11145838-use-claude-code-with-your-pro-max-or-ultra-plan) and bills it. Run `unset ANTHROPIC_API_KEY` first if you want to use your plan.

Agents that run on Codex use your ChatGPT plan in the same way, unless `CODEX_API_KEY` is set or you signed in to Codex with a key.

### 4. Check it

Go to one of your projects and run:

```sh
agentx doctor
```

Every line should have a green ✓. A red ✗ says what is wrong and how to fix it. A yellow ! is about an AI tool that only takes over when a limit is reached. Runs work without it.

### 5. Confirm what agentx found

Run `agentx`. The first time on a computer, it tells you what agents can do there, and nothing starts before you confirm that. The first time in a project, the [guided setup](#the-guided-setup) looks at it and shows what it found on one screen. If that is right, press `enter`. You can skip it.

## Your first run

Pick something small for the first time, such as a text or a simple button. This example adds a CSV export to a made-up shop. The numbers in the pictures are examples.

### 1. Type your idea

Start agentx in your project:

```sh
cd ~/code/shop
agentx
```

Type what you want in a sentence, and press `enter`. Say what you want to have, not how to build it. If the Claude or Codex CLI is not signed in, agentx says so and keeps your words in the box. Fix it, then press `enter` again.

A run starts from your local branch, including commits you have not pushed. Uncommitted changes are left out, so commit what the run should know about.

### 2. Answer questions

An agent reads your project first. It only asks what it cannot find out, up to three questions at a time. The first answer is the one it recommends. Choose **Something else** to write your own.

![A question from an agent, with a recommended answer](images/question.png)

Sometimes the agent cannot plan at all, for example when your idea or ticket says that the work is on hold. It then tells you why and asks whether to go on anyway. You can go on, write your own answer, wait, or cancel. If you wait, the run stops with the reason, and you resume it when you want it planned.

### 3. Approve the plan

![A plan with its acceptance criteria, its size, and the choices below it](images/plan.png)

- **Done when** is the list that the result is checked against. Read this part most carefully.
- **Built in tasks** shows how a bigger idea is split. [More about tasks](#the-backlog)
- **Chosen for you** has the small choices that the agent made without asking.
- **Size** says how thorough the run is, and about how many tokens it will use. Change it with `←` and `→`. [More about sizes](#the-size-of-a-run)
- **Approving also runs this** names the setup command, which runs with your normal access.

Then approve the plan, edit it line by line, or ask for a change in your own words. Nothing is built before you approve.

### 4. Let it work

![A run at work, with what each agent does right now, what was built, and the checks so far](images/working.png)

**Working now** has one line for each agent: which AI and model it works with, what it does at this moment, and how long it has been at work. The AI is the one that really runs it. If another one took over because a limit was reached, you see that one. If an agent does nothing new for 3 minutes, its line turns yellow and says so. That can be a slow command, or an agent that is stuck. If it stays that way, press `p` to pause the run, and `p` again to let it go on.

You can watch, go back with `esc` and start another idea, or do something else. When a run needs you, agentx rings the bell of your terminal. agentx also asks before it adds a new dependency or starts to use a new service.

You can also close agentx. Its runs [go on in the background](#close-agentx-while-it-works).

### 5. Approve the merge

![The question whether to merge, with what was built and the checks that passed](images/merge.png)

- **Under the question**, a green line says how many checks passed, so you see it even in a small window where the list of checks is further down. Scroll with `j` and `k` to read them.
- **Right below what was built**, you see what the change does now: agentx has started the finished change, and shows what it printed, or a picture that you can click. [More about it](#see-the-result-before-you-merge)
- **Small remarks, not fixed** are what the reviewers noticed and did not find important enough to stop the merge. Read them, and choose **Ask for a change** if one matters to you.
- **Merge** puts the change into your branch: through the pull request, or on your machine if the project has no `origin`. After a pull request, run `git pull` to get the change on your machine.
- **Ask for a change** sends the work back with your words. Everything after the build is checked again.
- **Leave the pull request open** ends the run without merging, for example when a colleague should look at it first.

## The home screen

![The home screen, with runs in groups](images/home.png)

Your runs are in groups: the ones that need you come first, then the ones at work, your questions, the paused ones, and the finished ones.

Each colour has one meaning everywhere:

| Colour | Meaning |
| --- | --- |
| Yellow | It is your turn |
| Blue | Agents are at work |
| Green | Done, or a check that passed |
| Red | A problem |
| Purple | agentx and its agents |
| Turquoise | Keys, links, and what is selected |

agentx asks your terminal if its background is dark or light and picks colours that are easy to read on it. A very dark background becomes a little softer while agentx is open, and your terminal gets its own colours back afterwards. If the terminal does not say, agentx uses the terminal's own colours, and turquoise also stands for blue.

**Details** in a run has everything else: what the agents are doing, the plan, the checks, the changed code, what each agent was given, the time, and the cost. The pages use the whole window, so a wider one shows more side by side.

**Activity** has one line for each time that an agent, agentx, or you did something. Choose a line with `↑` and `↓`, or click it, to see all of it: first the result, then how the agent got there. Above it, the AI and model of that agent are named. Each command has one line, and `…` stands for the rest of a long one. In a wide window it opens beside the list, and `j` and `k` scroll it. In a narrow one, `enter` opens and closes it below its line.

![The activity of a run, with one entry open beside the list](images/activity.png)

**To tidy up**, select a run and press `a` to archive it or `x` to delete it.

- An archived run is only hidden. Unfold the archived runs below the list and press `a` to bring it back. A run that is at work or waits for you is only archived when you press `a` twice.
- Deleting removes the run, its folder, and its local branch for good, so agentx first shows you what would be lost. Pull requests and branches on GitHub or GitLab are never touched.
- `x` also [deletes a question](#ask-a-question). It asks first too.

## How well your runs finish

The last line of the finished runs says how many of them needed no help, such as `▸ 5 of 7 runs finished without your help`. Click it, or select it and press `enter`, to see more. `agentx runs` prints the same.

![The finished runs, with what they needed help for and how long they usually take](images/outcomes.png)

- **Without your help** means that the run only asked you for the decisions that are always yours: the plan and the questions about it, new packages and services, and the merge. Everything else counts as help: a permission, your choice at a usage limit, a problem that agentx could not solve, an error, or a change that you ask for at the end.
- **Which runs count**: the latest 20 that have ended after you approved their plan. A cancelled run counts as never finished, and so does one that you archive before its end. A deleted run is gone from the count.
- **Usual work** is the time in which agentx worked, for the whole run and for each step. **Usual wait** is the time in which nothing went on until you answered. Both are the middle one of your finished runs, so a single unusual run hardly changes them.

A finished run says how it went right below its result. **Details** has the time of each step under **Time**, and what the run needed you for. Time in which a run is paused, waits for the end of a usage limit, or your computer sleeps does not count.

Runs that started before agentx measured this are left out.

## Close agentx while it works

Press `ctrl+c` twice, or close the window. What was at work goes on in the background, and the agent continues from where it was.

- **You still decide.** A run in the background stops at the same questions: the plan, a new dependency, the merge. Your desktop shows a message when one waits for you.
- **To see it again**, open agentx. Its runs are there with what they do and ask, and you can answer, pause, or change them like any other.
- **To pause instead**, press `ctrl+c` and then `ctrl+z`. To pause what is already in the background, run `agentx stop`.
- **It ends by itself** when no run is at work, waits for your answer, or goes on later.
- **Your computer has to be on and awake.** While it sleeps, nothing goes on. After a restart, open agentx once, and the runs that were at work continue.

On Linux, the message needs the program `notify-send`. What the background process did last is in `~/.agentx/background.log`.

## The backlog

A bigger idea is split into small tasks, and up to three builders work on them at the same time. Each builder starts fresh and gets only its own task, so it does not carry the whole idea along. When one is done, the next task that is ready starts by itself. A small idea stays in one piece.

Press `t` in a run to see its tasks, or in the list on the home screen. While you type there, it is `ctrl+t`.

![The backlog: an idea with its tasks, ideas for later, and a group of ideas](images/backlog.png)

- **Each idea has its tasks below it**: ready, waiting for another task, being worked on, blocked, or done. A blocked one says why, and the tasks after it wait until that is solved. Select a task to see its goal, when it is done, and the files it is about.
- **You can change the tasks** from the moment you approve the plan: `a` adds one, `e` edits one, `u` and `d` move it, and `x` pressed twice removes it. A task that is being built or is done stays as it is. Before the approval, use **Edit it yourself** or **Ask for a change** on the plan.
- **A task that you add** is built last. Move it up if it does not need the others. If the run is already past the build, it goes back there, and everything is checked again.
- **A task that you remove** takes along the points under **Done when** that only this task was for.
- **Builders do not get in each other's way.** Each one works in its own copy of the project. Tasks that need another one, or that are about the same file, wait for it. If two of them still change the same lines, the second builder brings both together.
- **Another number of builders**: set [`builders`](#add-a-command-and-other-settings). More of them finish sooner, but reach the limit of your plan sooner too. With `1`, the tasks are built one after the other.
- **Ideas for later**: press `n` and type one. Nothing starts until you select it and press `p`. `x` deletes it.
- **A big wish becomes a group of ideas**: type it in the box on the home screen, such as "sell gift cards, with a table for them, a checkout field, and an admin page". If it is more than one change, an agent reads the project and proposes ideas that can each be merged on their own. You read them, in the order in which they can start, before anything is kept. They then wait in the backlog **as a group**, and nothing starts. If it is one change, agentx offers a normal run instead. [More about groups](#groups-of-ideas)
- **Titles**: you can type as much as you want. In the lists, agentx shows a short title for it that a small model writes, in the background and for several ideas in one go. Select the idea to read all of your own words, which are also what the agents work with. If your words start with the name or number of a task, such as `T298`, `SHOP-42`, `#12`, or `3.`, it stays at the start of the title, also in the title of the plan and of the pull request. An idea that is short already stays as it is.
- **Ideas can start by themselves**: press `s` twice in the backlog. agentx then starts one idea after the other, the oldest first, also [in the background](#close-agentx-while-it-works). You approve each plan and each merge as always. It begins an idea only when no other run is at work, and stops when three of these ideas are open. This is off until you turn it on, because it uses tokens, and it counts only for you and this project. Ideas that other people have added are left out. Press `s` again to turn it off. While auto mode is on, `s` does nothing: press `m` first.
- **Auto mode**: press `m` twice in the backlog, and agentx works through your backlog without waiting for you. It starts the ideas by itself, like `s`. It answers the questions of the spec agent with the answer that agent recommends. A plan reviewer, an agent that reads the plan in place of you, then checks it against the idea, the code, and the commands. If it approves, the run goes on to build. If it has concerns, the spec agent gets them once and writes the plan again. If the reviewer is still not satisfied, or does not work, agentx asks you as usual and shows the concerns next to the plan. Plans that other people's text may have shaped wait for you: those for ideas that others added to the shared backlog, and, unless you press `c`, those for work that [Claude or Codex handed over](#hand-work-over-from-claude-or-codex). **It also merges by itself** when nothing in the change needs you. It waits for you, and says why next to the question, when the change edits how agentx works in the project, corrects a test, was brought together with new commits, or touches a file that you always want to see (`alwaysAsk` in your [safeguards](#safeguards-and-practice-mode)). It also waits for work that came through the shared backlog, for a merge that did not go through, and while somebody has asked for changes on the pull request. Every other critical question, such as a new dependency, a step that still fails, or the token margin, stays with you. **Work from Claude or Codex**: press `c` while auto mode is on, and auto mode also acts on what your own tools hand over. It is off until you press it, and turning off auto mode turns it off too. Claude has to say where the work came from, in `source`, each time. If it is your own idea, or what Claude read in your project, the plan reviewer approves the plan like for an idea that you typed, and a plain change merges by itself. If it is from a ticket, an issue, a pull request, or anything else that others can write, you approve the plan once, and a plain change then merges by itself. agentx depends on Claude for this, so keep `c` off if you let Claude read tickets that anyone can write. Ideas that Claude kept before it had to say this have no source, and the backlog says so: press `o` twice to mark them as your own. Only you can do that, in agentx, and not Claude. The shared backlog stays with you in both cases. Auto mode is off until you turn it on, because it uses tokens and decides in your place. It counts only for you and this project. Press `m` again to turn it off. This is not the same as the [auto mode of Claude Code](#how-commands-run), which only checks commands.
- **You can also just say it** in the box on the home screen, such as "for later: gift cards" or "the coupons also need a last day". See [the coordinator](#the-coordinator).

All tasks of an idea are tested, reviewed, and merged together, so you approve once and no half-finished idea reaches your branch.

### Groups of ideas

An idea is one change that is merged on its own. A big wish is several of them, so agentx keeps them together as a group.

![A big wish that agentx proposes to split into three ideas](images/split.png)

![A pasted plan that agentx keeps as three ideas, without starting anything](images/list.png)

- **In the backlog**, the ideas of a group are next to each other, each after the ones it needs, with the name of the group and its place, such as `Sell gift cards 2/3`. Select one to see which group it belongs to and what it waits for.
- **An idea that builds on others** says `After ...` and the name of the idea, until that one is merged. Ideas that start by themselves skip it until then. You can still start it yourself, with `p`, if you know better.
- **One that is cancelled or left open does not count as merged.** The ideas after it keep waiting. Once you merge a pull request that was left open, on GitHub or GitLab, agentx sees that and lets them go on. Or delete the idea, or start them yourself.
- **Your team sees the group** too, if the backlog is [in the repository](#where-the-backlog-and-the-plans-are-kept). Each idea has the name of its group and the ideas it waits for in its file, in the lines `group`, `groupTitle`, and `after`.
- **Your own list becomes a group too.** If you paste a plan and say "add these to the backlog", the coordinator does not plan or split it again. It keeps one idea for each item that you wrote, up to 20, and starts nothing. If an item has to wait for another one, say so in the list.
- **Claude and Codex can fill a group** when you [hand work over](#hand-work-over-from-claude-or-codex): "split ticket SHOP-42 into ideas for agentx".

### Where the backlog and the plans are kept

**You decide.** If your project has a remote repository, agentx asks you right after your first idea there. If you decide later, it asks again after a new idea the next time you open the project. Until you answer, all ideas are only on your computer. You are not asked if the repository has the branch `agentx/backlog` already, because the project keeps its backlog there then.

- **Only on this computer** saves `"backlog": "local"` in the [settings](#add-a-command-and-other-settings). Plans are then left out of your changes too.
- **In the repository** shares ideas and plans with everybody who can read it. In a public repository, that is everybody.
- **Decide later** with `esc`. Press `w` in the backlog when you want to answer.

![The question where ideas are kept, with the answer that pushes nothing first](images/where.png)

In the repository, both are text that you can read without agentx:

| What | Where | How long |
| --- | --- | --- |
| Open ideas, each with its title, its plan, and its tasks | The branch `agentx/backlog`, one file for each idea | Until the idea is merged, left on its branch, or cancelled |
| The plan of a finished idea, with your decisions | `.agentx/plans` in your code | It is part of the merged change and stays |

- **agentx saves by itself.** It commits and pushes to `agentx/backlog` when something changes, and looks every minute for what others have changed. Your main branch, your folder, and the branch that you are on are not touched. The backlog screen says when something could not be saved, and agentx tries again.
- **Everybody who can read the repository can read the backlog.** An idea is there as soon as you have typed it, before you approve anything. To change your mind, set `backlog` to `local` in the [settings](#add-a-command-and-other-settings). What was pushed before stays on the branch until you delete it.
- **You can share it.** An idea for later is there for everybody who uses agentx in this project, and any of them can start it. An idea that somebody else has started says who has it, and only they can change it.
- **You can also write there yourself**, for example on GitHub: add a file such as `gift-cards.md` with the idea in it. agentx shows it as an idea for later.
- **What stays on your machine** is the work itself: the state of each run, its logs, and the conversations with the agents. A run that you have started goes on only on that machine.
- **A project without a remote repository** has the branch on your machine only. In an empty one, the backlog waits for the first commit.

## Keys

The keys that work are always at the bottom of the screen. In a narrow window some of them are left out, but never the way back. A line such as `↓ 12 below` says that a list or page goes on. You can also use the mouse. Things that do one thing when you click them, such as a key at the bottom, a tab, or **Details**, sit on a filled block like a button. Rows in a list light up when the mouse is over them, so you can see what a click will hit. Keys that only work from the keyboard, such as `enter` while you type an idea, do not look like buttons.

**To open a file** that agentx names, click it. See [Open a file](#open-a-file).

**To copy text**, drag over it. agentx copies it when you let go, without frames, line numbers, or what stands beside it, and puts lines that were only broken to fit the window back together. You can select what is on screen, so scroll or make the window bigger for more.

Over SSH, or on Linux without `wl-copy`, `xclip`, or `xsel`, agentx asks your terminal to copy. Not every terminal does that, and iTerm2 first needs **Settings > General > Selection > Applications in terminal may access clipboard**. You can always select with the terminal itself: hold Shift while you drag, Option in iTerm2, or Fn in the macOS Terminal.

| Where | Key | What it does |
| --- | --- | --- |
| Home | `enter` | Send what you typed, or open the selected run |
| | `↓` `↑` | Go to the list and through it |
| | `n` | Go back to the box for a new idea |
| | `p` | Pause or continue the selected run |
| | `a` | Archive the selected run, or bring an archived one back |
| | `x` | Delete the selected run or question |
| | `t`, or `ctrl+t` in the box | The backlog |
| | `ctrl+f`, or `/` in the list | Find earlier work |
| | `ctrl+g` | Look at what [agentx suggests](#what-agentx-suggests) |
| | `tab` | Setup: agents, steps, safeguards, and the guided setup |
| | `ctrl+p` | All projects |
| | `q` in the list | Quit |
| A question with choices | `1` to `9` | Choose that answer |
| A run | `d` | Open or close the details |
| | `c` | Open or close the changed code |
| | `p` | Pause or continue |
| | `t` | Its tasks in the backlog |
| | `m` | Move it to another folder, once it is paused or finished |
| Details of a run | `←` `→`, or `tab` | Go to another page of the details |
| | `↑` `↓`, `j` `k`, or Page Up and Page Down | Scroll. In **Activity**, the arrows choose a line |
| An answer | `s` | Stop the agent that is answering |
| | `r` | Try again after an error |
| The backlog | `enter` | Open the run |
| | `n` | Keep an idea for later |
| | `p` | Start an idea, or pause or continue its run |
| | `a` / `e` | Add a task, or edit a task or an idea that has not started |
| | `u` / `d` | Move a task up or down |
| | `x` | Remove a task, or delete an idea that has not started |
| | `s` | Let ideas [start by themselves](#the-backlog), or stop that |
| | `m` | Turn [auto mode](#the-backlog) on or off |
| | `o` | Say that the ideas that [Claude or Codex kept for you](#the-backlog) are your own |
| | `c` | In auto mode, let it also act on [work that Claude or Codex handed over](#the-backlog), or stop that |
| | `w` | Say [where ideas are kept](#where-the-backlog-and-the-plans-are-kept), if you have not done that yet |
| Anywhere | `esc` | Go back |
| | `ctrl+o` | [Open a file](#open-a-file) that the screen names |
| | `ctrl+s` | Open or hide [your own shell](#your-own-shell) |
| | `ctrl+c` | Quit. Runs at work [go on in the background](#close-agentx-while-it-works), or press `ctrl+z` after it to pause them |

## Open a file

Answers, plans, reviews, and error messages often name a file, such as `src/reports.js:12`. When there is such a file, its name is underlined. Click it to read the file inside agentx, at the line that was named. `esc` brings you back to where you were.

![A file of the project, open at the line that the answer named](images/file.png)

- **With the keyboard**, press `ctrl+o`. If the screen names several files, you choose one.
- **To change the file**, press `e`. It opens in the editor that git uses, at the same line in VS Code, Cursor, Vim, Nano, and most others. To use another one, run `git config --global core.editor "code --wait"`.
- **Pictures** open right away in the program that your computer has for them. **Other files that are not text** open there when you press `v`.
- **In a run**, you see the run's own copy of the file, with what the agents have changed, and the title says so. Once that copy is gone, you see the file in your project.

A name in a row that already does something when you click it, such as a run in a list, is not underlined. The row then does what it always does. Names inside [your own shell](#your-own-shell) do not open either, because clicks there go to the shell.

## Your own shell

Press `ctrl+s` on any screen to open your normal shell below it, for git or anything else. It is the shell you always use, with your aliases, your logins, and programs such as vim. agentx limits nothing in it, and agents cannot use it.

![A shell below a run that is at work](images/shell.png)

- **`ctrl+s` again** hides it. What runs in it goes on, and is still there when you come back.
- **A click** above the shell gives the keys back to agentx, with the shell still open. A click into the shell, or `ctrl+s`, goes back to it.
- **`exit`**, or `ctrl+d`, ends it. Quitting agentx ends all shells and what runs in them.
- **The wheel** scrolls back, and dragging copies text as everywhere else.

| Where you press it | Where the shell opens |
| --- | --- |
| A run | The run's own copy of the project, on the run's branch. Once that is gone, your project |
| Anywhere else in a project | Your project |
| The list of all projects | The selected project, or the folder where you started agentx |

Each folder has a shell of its own. While a run is at work, its agents change files in the run's copy too. Pause the run with `p` first if you want to change something there.

All keys go to the shell, except `ctrl+s`. On a computer where agentx cannot show a shell inside its own screen, the shell gets the whole terminal until you type `exit`.

## Commands

```sh
agentx                                  # open agentx
agentx "Add a CSV export"               # open agentx and start this idea
agentx ask "How does the login work?"   # print the answer to a question
agentx ask "What needs me?"             # outside a project, this is about all of your projects
agentx setup                            # see and change how this project is set up
agentx resume                           # open agentx and continue the newest unfinished run
agentx resume <id>                      # continue this run
agentx stop                             # pause what goes on in the background
agentx runs                             # list this project's runs by folder
agentx runs csv export                  # find the runs that have these words
agentx agents                           # list the steps and agents
agentx agents builder                   # show everything one agent is told
agentx connect claude                   # let Claude hand work to agentx, or codex
agentx phone                            # use agentx from the Claude app on your phone
agentx update                           # install the newest version from npm
agentx update auto                      # install newer versions without asking, or ask, or off
agentx doctor                           # check that everything is in place
agentx --base develop                   # start from this branch and merge into it
agentx --version                        # print the version
agentx --help                           # show all of this
```

A command word with more words after it, such as `agentx stop now`, is refused, so that a typo does not start a run. To give agentx an idea that starts with a command word, put it in quotes: `agentx "stop the server from crashing"`.

## The coordinator

Type anything into the box, in a project or on the list of all projects, in your own words and in any language. A small, fast agent, the coordinator, reads it and finds out what you mean. It goes by the meaning, so typos and a missing question mark do not matter.

| You type | What happens |
| --- | --- |
| "what needs me", "why is the export stuck" | It answers right away, from what agentx itself keeps track of |
| "how does login work in the shop" | The question agent reads that project and answers |
| "add a dark mode to the shop" | It becomes a new run in that project |
| "the csv should use commas after all" | It goes to the run that makes the CSV export |
| "remember for later: sell gift cards" | It goes to [the backlog](#the-backlog), and nothing starts |
| "sell gift cards, with a table, a checkout field, and an admin page" | An agent reads the project and proposes [a group of ideas](#groups-of-ideas) for the backlog. You read them before they are kept |
| A plan or list that you paste, with "add these to the backlog" | Each item is kept as an idea in the backlog, as a [group](#groups-of-ideas), in your own words and in your order. You read the list before it is kept. No plan, no tests, and no build start |
| "the coupons also need a last day" | It becomes a task of the run that builds the coupons |
| "semicolons" | It answers the question that a run waits with |
| "never merge payment changes without me" | It becomes a [rule](#say-a-rule-in-your-own-words), once you agree |

![A message that can go to two places, with the best one first](images/coordinator.png)

- **You see where it goes first.** On the list of all projects, and for a change to a run, agentx shows the place and starts once you press `enter`. If two places fit, you choose. **Something else** lets you correct it in your own words. A new idea inside a project starts right away, because nothing is built before you approve the plan.
- **Only you decide.** The coordinator cannot approve a plan, merge, cancel, or delete. If you ask for that, it opens the run for you.
- **A run at work** takes your change in when its current step is done. A paused one continues with it. A finished one cannot change any more, so it becomes a new run.
- **What it sees**: the names of your projects, the runs in them, and the pages about those runs. Inside a project it only sees that project. It never reads your code.
- **Cost**: it uses the smallest model, on the AI tool of the question agent in the project you are in, or the one you opened last. Every message costs a little, also when it only starts a run.

If the coordinator cannot be reached, press `b` to start a run with your exact words.

## Ask a question

Type a question in the same box, such as "How does the login work?" or "Why did we choose SQLite?". You do not have to mark it as a question: see [the coordinator](#the-coordinator).

![An answer with a diagram below it](images/answer.png)

You get a short answer, with a diagram when that explains it better. Lists, tables, links, and code are laid out for reading, and code that you select with the mouse is copied without its frame. Press `v` to see the diagram in your browser, or `enter` to ask more. If you asked for a change after all, `b` builds it.

Press `d` to keep an answer that you asked for inside a project: agentx saves it with its diagram as a file in `docs`, for you to commit. From then on the docs writer keeps it true, like the rest of your documentation.

The agent that answers reads your project as it is now, the notes, your past runs, and the newest commits. It cannot change anything or run commands, and files such as `.env` are closed to it. There is no plan, test, or merge, so an answer costs much less than a run.

agentx keeps your questions on your machine. Press `x` on one, in the list or while you read its answer, to delete it for good. On the list of all projects it is `ctrl+x`. A file that you saved with `d` stays, and so does any run that came out of the question.

## See the changed code

Press `c` in a run to see what it changed, while it is being built or after it is merged. Press `c` again to go back.

You see the code in colour, with the words that changed marked. `n` goes to the next file and `N` to the one before. In a wide window, the files are listed beside the code, and you can click them.

![The changed code of a run](images/changes.png)

## Work on several projects

Start agentx in any folder that is not a project itself, such as the one that holds all of them:

```sh
cd ~/code
agentx
```

![All projects, with the runs in each](images/projects.png)

You see your projects, what waits for you in each of them, and the other git repositories below that folder. Type a part of a name and press `enter` to open one. Anything else that you type goes to [the coordinator](#the-coordinator), which finds the right project or run for it. For a project somewhere else, type its folder, such as `~/work/shop`.

Press `ctrl+p` in a project, or click **Projects** at the top, to get back to the list. Runs go on in every project while you look at another one, and agentx tells you when one of them needs you. From the list, you can also go straight to the run that waits.

- **Your projects** are the ones you have opened before. `ctrl+x` takes one off the list. Its folder and its runs stay, and opening it again brings it back.
- **The search** goes four folders deep and leaves out hidden folders and packages. In `/`, it looks in your home folder.
- **Each project keeps its own** settings, agents, notes, and sandbox. A domain that one project allows is not open to another.
- **Commands**: outside a project, `agentx runs` and `agentx resume` look at all of your projects. With an idea, as in `agentx "Add a CSV export"`, agentx shows which project it would go to, and you confirm.

### Work that changes several projects

Some work cannot stay in one repository, such as a new field that the API of one project sends and the page of another shows. Start agentx in the folder that holds the projects, and say it as you would say any idea. If the work needs a change in more than one project, the coordinator offers **Start a run in each of recipes and shop**, or **Keep it for later in the backlog of the root**.

![The list of projects, with two ideas that change several of them](images/across.png)

- **The root** is the folder where you started agentx, the one that holds your projects. Its backlog is not in any one repository. Each idea is a file in `.agentx/across` below the root, with the idea and the folders of its projects at the top. You can read it, change it, or add one by hand.
- **Each project gets a run of its own**, with its own plan, branch, and pull request. You approve each plan and each merge, as always. The spec agent of a run is told which other projects the idea has, so that it plans only its own part, and writes down what the others can rely on, such as a name or a message format.
- **The ideas are in the list** under **Across projects**. Press `enter` on one that is kept for later to start a run in each project. On one that has started, `enter` opens the first of its runs. `ctrl+x` deletes an idea that has not started.
- **The runs do not wait for each other** and are not merged together. If one part has to be merged first, approve it first.
- **Only in the root.** Started inside a project, agentx cannot see the others, so such an idea is a plain run in that project.

## Hand work over from Claude or Codex

You can stay in Claude or Codex on your computer and let it pass the work on. That helps when the idea is in a ticket or a document: Claude reads it with its own connectors, and agentx does not need access to them.

Set it up once for each tool, then start a new session there:

```sh
agentx connect claude
agentx connect codex
```

This adds agentx to the tool's own settings as a local MCP server, for all of your projects. Nothing listens on the network.

| You say in Claude or Codex | What happens |
| --- | --- |
| "Read ticket SHOP-42 and give it to agentx" | It passes on the idea with the text of the ticket, and agentx starts a run and plans it |
| "Split ticket SHOP-42 into ideas for agentx" | It keeps each change as an idea in the backlog, in one [group](#groups-of-ideas), with the ones that have to come first named |
| "What is agentx doing?" | It tells you what is running, what waits for you, and what was finished |
| "What does agentx want to know?" | It shows you the question about the plan and passes your answer on |
| "Show me the plan" | It shows you the whole plan, with its tasks, commands, and sizes. While agentx builds, it shows where each task stands |
| "Approve it", or "Merge it" | It asks you to confirm, and passes your decision on |
| "Change the second point to ..., leave out T3, and make it a large run" | It shows you the plan with that. You confirm the edits and the approval in one go, or only save the edits |
| "Show me the code", "What did the reviewer say?", or "How long did it take?" | It shows what **Details** in agentx shows: the changed code, every check with its remarks, what happened, the time, and the tokens |
| "Which run was about invoices?" | It finds runs by their words, also finished and archived ones |
| "Keep this for later: ...", or "Start that idea" | It puts the idea in [the backlog](#the-backlog), or starts one from there |
| "Pause it", "Go on with it", "Archive it", or "Delete it" | It does that with the run. Before it deletes one, you see what would be lost |
| "Tell the builder to ...", or "Leave out task T3" | It passes on what you say, and adds, changes, removes, or moves tasks |
| "How is agentx set up here?" | It shows the settings, the safeguards, the steps, and the agents |
| "Use Codex for the reviewer", or "Changes to src/login always wait for me" | It shows you what gets different, and saves it once you agree. The files are in your project, for you to commit |
| "Let ideas start by themselves", or "Work in ~/code/shop too" | It turns that on for [the backlog](#the-backlog), or adds the project to your list, once you agree |

- **agentx does not have to be open.** If it is closed, it starts [in the background](#close-agentx-while-it-works) and ends again when nothing is left to do. You only have to open it once on each computer, to confirm what it says about agents.
- **A project that is new to agentx** waits until you have opened it or agreed to it in Claude, because a project's settings decide what agents may do in it.
- **Only you decide.** Claude Code asks you to confirm every decision, every change to a run or its tasks, and every change to the setup, also when you let it do everything else by itself. For that, `agentx connect claude` adds three `ask` rules to `~/.claude/settings.json`. Without them, agentx refuses. What you confirm names the run, your choice, your edits to the plan, and the setup command that would run.
- **You decide about what you saw.** If the plan, the change, or the settings are different by then, agentx refuses, and Claude has to show you the new state.
- **Less careful settings are named.** If a change turns off the sandbox, adds, changes, or removes a check, gives an agent other instructions, or lets more through without you, the text that you confirm says **LESS CAREFUL THAN NOW** and why.
- **Only in agentx**: [your own shell](#your-own-shell), and turning [auto mode](#the-backlog) on or off.
- **In Codex and in the chat of the Claude app**, you can start work, look at everything, and answer questions, but not decide or change anything, because nothing there makes sure that you are asked.
- **A ticket is not an order.** The first agent is told that the text came through another tool and may be from somebody else. The plan says so too, so read it with that in mind. You approve this plan yourself, also in [auto mode](#the-backlog), unless you have let auto mode trust your tools with `c`, and Claude says that the work is your own idea.
- **What it sees**: the names of your projects, and the runs in them with their pages.
- **Being asked first**: Claude asks before it uses the other tools too, until you allow them. Codex can use them without asking. To change that, add `default_tools_approval_mode = "writes"` below `[mcp_servers.agentx]` in `~/.codex/config.toml`.

To undo it, run `claude mcp remove --scope user agentx`, or `codex mcp remove agentx`. You can then also take the rules that start with `mcp__agentx__` out of `~/.claude/settings.json`.

## Let Claude tell you what agentx needs

> **Experimental**: Claude Code takes messages from tools like this only as a research preview, and agentx was tested with stand-ins for it. If something does not work, please [report it](https://github.com/zinde-ai/agentx/issues).

So that you do not have to ask "What is agentx doing?", agentx can tell the Claude Code session that you have open when a run needs you, has ended, or has stopped because of a problem. Claude then says so in the session. Start the session like this, after `agentx connect claude`:

```sh
claude --dangerously-load-development-channels server:agentx
```

Claude Code asks once if you are sure. Claude Code calls the flag "development" because agentx is not on its list of approved tools yet. In a Team or Enterprise plan, an admin has to allow channels first.

- **What you hear about**: a plan or a question that waits for you, a run that is ready to merge, a run that ended, and a run that stopped because of a problem. Each message has the name of the project and the run, and what it needs. Ask Claude for more, and it looks at the run.
- **With [auto mode](#the-backlog) on**, that is almost only what stays with you: a merge that is not plain, a new package or service, a problem that agentx cannot solve, and the token margin. A question that auto mode answers is not a message.
- **Only the run's title is passed on**, as one short line. What the agents wrote is not, because somebody else may have shaped it. Claude is told that the title is no order.
- **Claude only tells you.** It cannot decide for you. For that, it asks you to confirm each time, as [above](#hand-work-over-from-claude-or-codex).
- **Only while the session is open.** A message that comes while no session is open is not kept. `agentx runs` and the [desktop message](#close-agentx-while-it-works) still show it.
- **What was there when the session started** is not told again. Ask "What does agentx need from me?".
- **Without the flag**, nothing changes. Claude Code drops the messages, and agentx works as before. Codex and the Claude app do not get them.

## Use agentx from your phone

> **Experimental**: using agentx from a phone was tested only with stand-ins for the real service. If something does not work, please [report it](https://github.com/zinde-ai/agentx/issues).

Claude Code's [Remote Control](https://code.claude.com/docs/en/remote-control) shows a session on your computer in the Claude app on your phone. That session has agentx, so you can start work, read plans, and approve them from anywhere. It needs a paid Claude plan, and nothing on your computer is open to the internet.

1. On your computer, open `agentx` once if you have never done that.
2. In your project, run `agentx phone`, and leave that window open.
3. Press `space` for a QR code, and scan it with your phone. Later, you find the session in the Claude app under **Code**, with the name agentx.
4. On your phone, ask "What does agentx need from me?"

`agentx phone` connects agentx to Claude, and then starts `claude remote-control` for you. The first time, Claude asks you if you trust the folder and want Remote Control.

- **You can do almost everything from there**: start work, edit and approve plans, look at code, merge, change tasks and settings. The table [above](#hand-work-over-from-claude-or-codex) has examples. Claude asks you to confirm every change on your phone.
- **agentx itself can be closed.** It starts in the background when you ask for something, also after a restart of the computer.
- **Keep the computer awake.** While it sleeps, agentx does not work, and your phone cannot reach it. On Linux, `systemd-inhibit --what=idle:sleep agentx phone` keeps it awake for as long as the window is open. On a Mac, that is `caffeinate -i agentx phone`.
- **If the computer has no internet for about 10 minutes**, Claude ends the connection. Run `agentx phone` again.
- **To be told when Claude asks you something**, run `/config` in Claude on your computer and turn on **Push when actions required**. agentx itself does not send anything to your phone. To have Claude tell you what agentx needs, see [Let Claude tell you what agentx needs](#let-claude-tell-you-what-agentx-needs).

## Start a new project

Make an empty folder, and run agentx in it:

```sh
mkdir recipes && cd recipes
agentx "A small website that keeps my recipes"
```

- **Technology**: if your idea does not name one, the first agent asks, and recommends what fits and is already on your machine.
- **Git**: agentx makes the folder a git repository when the first run starts. After you approve the merge, the files are in your folder.
- **GitHub**: nothing is uploaded. If you want the project there later, run `gh repo create --source . --private --push`, and agentx uses pull requests from then on. You can also start in a clone of an empty GitHub repository.

## Find earlier work

Every run is filed in a folder, such as `reports` or `login`. The first agent picks the folder and reuses the ones you have. You can change it with **Edit it yourself** while you read the plan, or later: open the run and press `m`.

Press `ctrl+f` on the home screen to see the folders, and type to search. The search looks through ideas, plans, your answers, results, and notes, also in archived runs.

agentx also keeps a readable page about each run: what you wanted, the jobs that were done, the checks, and your decisions. The pages are on your machine only, in `~/.agentx/history/<project>/<folder>/`. Deleting a run deletes its page.

### Where agentx keeps its records

| What | Where | How to delete it |
| --- | --- | --- |
| Questions and answers | `~/.agentx/questions/` | `x` on the question |
| Runs, with their plan, activity, and cost | `~/.agentx/runs/` | `x` on the run |
| The readable pages about runs | `~/.agentx/history/` | Goes with the run |
| Notes for later runs | `.agentx/memory/` in your project | Delete the file |
| Answers that you saved with `d` | `docs/` in your project | Delete the file |
| Packages and compiled code for [later runs](#what-runs-take-over) | `~/.agentx/reuse/` | Goes after two weeks, or delete the folder |

Claude and Codex also keep their own logs of what they did for agentx, in their own folders such as `~/.claude` and `~/.codex`. agentx does not delete those.

## The steps

| Step | What happens | What you do |
| --- | --- | --- |
| Plan | An agent reads your project, asks what it cannot find out, writes acceptance criteria, splits a bigger idea into [tasks](#the-backlog), and proposes a [size](#the-size-of-a-run) | Answer, then approve the plan and its size |
| Write tests | The tester writes tests for the acceptance criteria before there is any code, and agentx checks that they [fail first](#tests-before-the-code). A small run has no such step, because the builder writes them with the code | |
| Build | The builder makes the change until those tests pass, in a git worktree of its own, a separate copy of your project. With several tasks, a new builder starts on each | Approve any new dependency |
| Test | agentx runs all tests. The tester checks the acceptance criteria that no test could show before the build, and then only its own tests run | |
| Docs | The docs writer corrects what the change made wrong in your documentation, and leaves the rest alone | |
| Review | agentx runs the finished change to [show what it does](#see-the-result-before-you-merge). An independent reviewer looks for problems, and a security reviewer for ways in which a risky change makes your project less safe. They work at the same time, unless you let one of them [run commands](#change-an-agent) | |
| Merge | If anything has changed since all tests passed, they run once more. agentx opens a pull request, or merges on your machine if the project has no `origin` | Approve the merge |

- **When a check fails**, the problem goes to the agent that can fix it: the builder for code, the tester for its own tests, and the docs writer for documentation. Then only the tests, your own commands, and the check that failed run again. If that does not help, agentx [looks for the cause first](#when-a-step-has-a-problem).
- **When the base branch has moved on**, agentx takes in the new commits before the merge. Then the tests and your own commands run again, because they passed on older code. If the new commits changed the same lines, the builder [brings both together](#from-the-pull-request-to-the-merge).
- **All of these checks run on your machine.** agentx needs neither GitHub Actions nor GitLab pipelines. If your project has some, agentx [waits for them and reads their results](#from-the-pull-request-to-the-merge).
- **The docs writer** does nothing in a small run or in a project without documentation. You can turn it off with `"docs": false` in `agentx.config.json`.
- **Progress is saved** after every step, so nothing is lost when you pause or quit.

## From the pull request to the merge

agentx takes a finished change to the merge by itself. You only approve it.

- **New commits that changed the same lines**: the builder brings them together with your change. Then the tests run again, and the reviewer looks at how it was done. You see it in the question whether to merge. If such commits come in while you are asked, the question goes away until this is done. The builder may correct a test that only both together make wrong, if it says why. If it cannot bring them together, you can tell it how, solve it yourself in a shell, or change the plan.
- **Checks on GitHub or GitLab**: agentx waits for them, up to about an hour. If one fails because of your change, the builder gets what it printed and fixes it. A check that also fails on the base branch does not hold up the run, and you see it before you merge. If nobody here can solve it, for example because your GitHub Actions minutes are used up, you can go on without these checks.
- **Comments on the pull request**: the builder works on new ones, also while agentx waits for your decision. The question whether to merge then goes away for a while, and comes back with what the builder did. Only comments of people who may change the project count, and the reviews of tools such as a review bot. You see the others, but no agent does. A thread that somebody marked as solved on GitHub is not sent to the builder.
- **A request for changes**: when somebody asks for changes on GitHub and has not approved since, you see their name in the question whether to merge, also if they wrote nothing. The builder only gets what they wrote. A new request takes the question back for a moment, so that you see it.
- **A pull request that somebody merged or closed**: if you merge it on GitHub or GitLab yourself, agentx sees that, ends the run as merged, and the ideas that waited for it can start. If somebody closes it, agentx asks you whether to open a new one or to finish without a merge.
- **After you leave the pull request open**, agentx keeps looking at it for a month, as long as it is open on your computer. If somebody merges it, the run ends as merged. If somebody closes it, the run says so. If somebody writes a comment, or new commits on your base branch are in the way, agentx takes the run up again: it sets the project up once more, the builder works on the comments or brings the commits together with the change, and then you are asked again whether to merge. It never merges without you.

agentx never starts a check and never writes a comment. But each fix is a new push, which can start your checks again.

## Tests before the code

agentx works test first unless the planner decides otherwise. It runs the tests itself, so it does not rely on what an agent says:

1. **The new tests are written** from the acceptance criteria, in new files. Each one has to fail now, because nothing is built yet. A test that does not compile because a function is missing counts as a failure too. You see "The new tests fail as expected".
2. **The builder** gets the tests for its task and builds until they pass. If one of them is wrong, the builder corrects it and says why. agentx then runs it on the old code again, the reviewer checks the reason, and you see it before the merge. A change without a reason is put back.
3. **After the build**, the same tests run again, together with all others. You see "The new tests failed before the build and pass now".

- **Your existing tests and your own commands**, such as a linter, wait until something is built. When one fails then, agentx looks whether it [had failed before](#when-a-check-had-failed-before).
- **What fails here is no problem**, so it does not use up a retry, and the planner does not look into it.
- **A test that passes too early** shows nothing, so it goes back once. If a criterion says that something stays as it is, its test may pass from the start.
- **In a small run** the builder writes the test together with the code, which saves an AI turn. agentx then runs the test on the code from before the change, where it has to fail, and with the change, where it has to pass. You see "The new test fails without the change and passes with it" under **Checks**. The reviewer checks that the test fits the criterion.
- **The planner chooses the order** for each change. Tests first is the usual one. When it finds that a change is better built first, for example a screen whose look is found while building, or a clean-up that keeps the behaviour, the plan says "The code is built first, and the tests come after it" and gives the reason. The tester then writes its tests after the build. A small run built first gets no separate tests. If you want tests first anyway, ask for a change in the plan.
- **It is skipped** when no new test can show the change, such as for documentation only. The plan then says why. A new project gets its tests after the build, because there is nothing yet that could run them.
- **To turn it off for every run**, set `"testFirst": false` in `agentx.config.json`. The planner then cannot choose it, the tester writes its tests after the build, and a small run gets no tests of its own.

## See the result before you merge

"758 tests passed" does not say what you get. So agentx also runs the finished change, and you see what came out when it asks you to merge:

- **For a command or a library** you see what it prints, such as the first lines of the new export.
- **For something with a screen** you get a picture. Click its name, or press `ctrl+o`, and it opens in the program that your computer has for pictures.

How it works:

- **The builder only names the commands**, at most three, or five for a change with several tasks. agentx runs them itself after the last fix, so you see what the change really does. This needs no extra agent.
- **The reviewer gets the same result**, and compares it with what the plan says.
- **When a command does not work**, the builder gets one chance to put right the change or the command. If it still does not work, the run goes on, and you see in red what could not be shown.
- **When there is nothing to see**, such as after a clean-up or a change of documents only, nothing runs, and **Checks** says why.
- **A picture needs something that can take one**, such as Playwright in your project or a Chrome on your computer. agentx does not install anything for it. Without it, the builder shows what the page has as text.
- **All of it stays on your computer.** What the change prints does not go into the pull request. After the merge you still find it in the run's details, under **Checks**.
- The commands run like your tests, on the [level](#how-commands-run) that you chose. Builders are told to use made-up data, and to send nothing to anybody. A command is stopped after five minutes, and so is a server that it leaves running.

## When a step has a problem

agentx does not repeat a step when nothing has changed. What happens depends on who can solve the problem:

| Problem | What happens |
| --- | --- |
| It is clear who can fix it | That agent fixes it, and the check runs again |
| The fix did not help, an agent changed nothing, or the output points to the machine | The planner finds the cause and puts it right itself, in the code, a test, or a document. The check then runs again |
| A test is wrong, or fails only sometimes | Whoever has the problem corrects the test and says why. The reviewer checks that the test does not simply check less |
| The setup command or the test command is wrong | The planner corrects it, and you approve the plan with the new command |
| The plan cannot work the way it is written | The spec agent changes it, and you approve it again. What is already built stays, unless the setup command changes |
| Something outside the project is in the way, such as a missing program or a blocked address | If one command solves it, agentx offers to run it. Otherwise the planner looks for another way first, once. If there is none, agentx asks you, and says what is wrong and what to do. Once you have done it, only the step that had the problem runs again |
| A command hangs | agentx stops it once it has printed nothing for 20 minutes, and treats it like a failed one. An agent that does nothing for 30 minutes is stopped too, and goes on from where it was |

- **After five retries of the same step** agentx asks you, and shows what the planner took for the cause. A step that passes starts from zero, so a run that gets further is not stopped. The [token margin](#the-size-of-a-run) still counts.
- **The planner** works only when it is needed, so a run without problems does not pay for it. You can [change it](#change-an-agent) like the other agents.

### When a check had failed before

agentx starts to build right after you approve the plan, without a run of your tests or your linter on the unchanged code. When your tests or one of your own commands fail after the build, agentx runs the same command once on the code from before the change:

- **It passed before**: the change broke it, and the builder fixes it.
- **It failed before too**: the planner compares the two. What the change broke gets fixed. If all of it is from before, you choose: have the builder fix that too, which then counts as part of the change, leave it as it is, or fix it yourself and have it run again.

If you leave it, the run goes on, and **Checks** says that the command fails, as it did before the change. It no longer stops this run then, also if something else breaks in it later. New tests that were written for the change still have to pass.

## The size of a run

Not every change needs every step. With the plan, agentx proposes a size and says about how many tokens the whole run will use. Change the size with `←` and `→`, or a click, before you approve.

| Size | Meant for | What it does |
| --- | --- | --- |
| Small | A text, a setting, a simple fix | The builder writes the code and its test, agentx checks that the test fails without the change, your existing tests run, and one review also checks the acceptance criteria. No tester and no docs step |
| Medium | A feature, or behaviour that needs its own tests | Every step, with one review, and a [security review](#when-the-security-review-runs) if the change is risky |
| Large | Several connected features | Like medium, always with a security review, a second reviewer, and tests that run at least 80% of the new lines |

- **Your own steps** run in every size.
- **Changes to documentation or comments** take a shorter way, whatever their size. When the plan only touches documents, wiki pages, or comments, agentx installs nothing, runs no tests, and skips the tester, the docs writer, and the security review. The builder, the reviewer, the result, the notes for later runs, and the merge stay, so the run is recorded like any other. agentx checks the changed lines: if one is not a document or a comment, the run starts again the whole way. Choose another size on the plan to take the whole way from the start.
- **Documentation** in a small run is up to the builder, who corrects what the change made wrong.
- **The estimate** goes by up to ten finished runs of the same size in this project. Until there are three, it is a first guess, unless the runs so far needed more than that. **Details**, under **Cost**, shows it next to what the run has used.
- **When a run needs more**, agentx asks you once it is 50% past the estimate. You can go on, go on without being asked again, or cancel. An agent that is at work finishes first, so a run can go somewhat further than that.
- **Coverage** counts only the lines that the change adds. The tester finds the command that measures it with what your project has. If nothing there can, the run goes on, and you see "Coverage was not measured" before you merge.
- **In a project without tests**, a run brings tests for its own change. Older code stays untested.

## When the security review runs

In a medium run, it runs when the change touches logins, permissions, payments, user data, new packages, or the network. The first agent names these risks in the plan, and agentx also looks for them in the changed lines and file names, before the review and after every fix. It rather runs once too often. The checks say so when it was not needed, and the normal reviewer looks for security problems in every run.

## What agentx remembers

When a run is ready to merge, agentx looks at what you decided and which checks failed. If later runs should know about it, it saves a note of a few lines in your project:

```markdown
---
title: CSV files use semicolons, because customers open them in Excel
kind: decision
files:
  - src/export
agents:
  - builder
  - tester
date: 2026-12-27
---
Applies to every file that a customer downloads.
```

- **Where**: in `.agentx/memory/<folder>/`, as part of the change. You see the titles before you merge. You can edit a note, delete it, or write one yourself. Only the text is required.
- **What**: decisions with their reasons, and lessons that the code does not show. Most runs save one note or none, and this step costs nothing when nothing was decided, no check failed, and the change touches nothing that a note is about.
- **Who gets it**: the first agent sees a list of the titles and picks the notes that matter. The others get only those, and only if the note is meant for them.
- **Out of date**: a note goes away when none of its `files` exist any more, or when a change makes it untrue.
- **What was done**: the agent that writes a plan also gets a short list of what earlier runs of the project have merged, with what each did, the files it touched, and what it left out. The ones that match the new idea come first, then the newest, up to 12. Every merged run is in it, also one that skipped steps, such as a run for documents. This list is kept by agentx on your computer, and is not part of the repository.

**Details** has a **Context** page that shows what each agent was given, which files it opened itself, and what it cost.

Notes are part of the repository, so everyone who can read it can read them. To turn them off, set `"memory": false` in `agentx.config.json`.

## Make it yours

Press `tab` on the home screen to see every step of a run and who does it.

![The steps of a run and the agent of each one](images/agents.png)

- `enter` opens a step's file in your editor.
- `a` chooses the [AI](#use-codex-instead-of-claude) of an agent.
- **Default AI** changes which AI the project uses for agents that inherit the project setting.
- `r` shows everything an agent is told.
- `n` adds an agent.
- `s` opens the [safeguards](#safeguards-and-practice-mode), and `g` the [guided setup](#the-guided-setup).

The files are part of your project, so commit them to share them.

### The guided setup

It comes up the first time you open a project that has code. Later you find it with `tab` and then `g`, or with `agentx setup`.

![The guided setup, with what agentx found in a project](images/setup.png)

agentx looks at your files, without an AI and without using tokens, and shows what it found:

| Line | What it means |
| --- | --- |
| AI | Which AI does the work |
| At a usage limit | What happens [when a usage limit is reached](#when-a-usage-limit-is-reached), if both Claude and Codex are ready |
| Tests | How your tests are run |
| Also has to pass | Your own commands that have to pass before a merge, such as a linter |
| Practice merging | If agentx [says what it would have merged](#safeguards-and-practice-mode). Off unless you turn it on |

If all of it is right, press `enter`. To change a line, choose it. Nothing is saved before you say so, and then only in `agentx.config.json`.

**To see everything you can choose**, pick **Go through every setting, one by one**. agentx then asks about each of these lines, and about how commands run, tests before the code, documentation, notes, where your ideas are kept, builders, the token estimate, and merging. What counts now is already selected, so `enter` keeps it, and `esc` goes back one question. At the end you see your changes, and save them all at once.

![One of the questions, with the default selected](images/setup-question.png)

### Safeguards and practice mode

You approve every merge. agentx cannot merge without you, and safeguards do not change that yet. They are the rules for when a change would be safe enough, and **practice mode** shows you how well they work: before each merge, agentx says if it would have merged by itself, and why.

![The question whether to merge, with what agentx would have done](images/practice.png)

**Is it good enough?** The Safeguards screen compares the latest 20 changes with what you decided: how many agentx would have merged, and how many of those you merged as they were built. A change that it would have merged and that you sent back or left open is listed there, and `enter` opens it. That is the one to learn from, for example by protecting its folder.

Press `tab` and then `s` to change the rules:

![The safeguards of a project](images/safeguards.png)

| Rule | Without a setting | Meaning |
| --- | --- | --- |
| Size of the run | Only small | The [sizes](#the-size-of-a-run) that could go through |
| Changed lines | At most 200 | Added and removed lines together, tests included |
| New packages | None | Any package that is added, removed, or changes its version |
| Always waits for you | Nothing | Folders and files that you want to see first |
| Has to pass in every run | Tests and reviews | Your own commands, such as a linter. They count in every run, also without practice mode |

**These are always on**

- A check that failed, was skipped, or did not really check anything waits for you. An example is a project without tests.
- A change to `agentx.config.json` or to `.agentx` waits for you, apart from the notes and plans that agentx writes.
- Code decides, not an AI.
- A change is never judged by rules that it brings along. agentx reads them from the branch it would merge into and from your own folder, and both have to agree. If it cannot read them, it waits for you.

The rules are in `agentx.config.json`, so commit it to share them. The same rules as a file:

```json
{
  "autoMerge": {
    "mode": "practice",
    "sizes": ["small"],
    "maxChangedLines": 200,
    "newDependencies": false,
    "alwaysAsk": ["src/payments/**", "src/login.js"]
  }
}
```

`mode` is `off` or `practice`. `"maxChangedLines": null` means any number of lines. In `alwaysAsk`, `**` stands for everything below a folder, and small and capital letters count as the same.

### Say a rule in your own words

You do not have to look for the setting. Type what you want into the box on the home screen, or on the list of all projects:

- "never merge payment changes without me"
- "the linter always has to pass"
- "practice mode, but only for changes below 100 lines"

![A rule that agentx found in the user's words, before it is saved](images/rule.png)

A small, fast agent finds the setting that you mean and the files in your project. agentx then shows what would be different, and marks what would be less careful than now. **Nothing is saved before you agree.** If it got you wrong, **Something else** lets you correct it.

This works for the safeguards, for practice mode, and for the commands that have to pass. Other settings are in [the settings file](#add-a-command-and-other-settings).

### What agentx suggests

When something is missing in your project, the home screen says so in one line:

![The home screen with a suggestion below the box](images/hint.png)

Press `ctrl+g`, or click it, to see exactly what agentx would do. It starts once you agree. **Do not suggest this again** hides it for good. You only see one at a time, the most useful first.

| What is missing | What agentx offers |
| --- | --- |
| The project is not set up, and you have not seen the guided setup | To show you what it found |
| In practice mode, files that sound like payments, logins, and the like are not protected | To always show you their changes first |
| No tests | A run in which agents add them |
| A linter or a type check that does not have to pass | To require it in every run |
| No linter, in a project with ten files or more | A run in which agents set one up |

Code finds these, not an AI, so a suggestion costs nothing. Only a run that you start from one uses tokens.

### Your repository's own guidelines

If your repository already tells AI tools how to work in it, agentx's agents follow that, on Claude and on Codex alike. There is nothing to set up. They get:

| File | When |
| --- | --- |
| `CLAUDE.md`, `.claude/CLAUDE.md`, `AGENTS.md` | Always. `AGENTS.override.md` takes the place of an `AGENTS.md` beside it, as in Codex |
| The same files in a folder, such as `web/CLAUDE.md` | When the run is about files in that folder |
| `.claude/rules/*.md` | Always, or for the files that its `paths` name |
| `CONTRIBUTING.md`, also in `.github` or `docs` | Always |

- **The reviewer checks them.** A change that clearly breaks a rule goes back to be fixed before you are asked to merge.
- **Files they bring in** with `@docs/style.md` count too, as long as they are in the repository.
- **Only what is committed counts**, as it is on the branch that the run starts from. `CLAUDE.local.md` does not reach the agents, and a change is not judged by guidelines that it brings along.
- **Long ones** are named instead of shown once an agent has 32 KB of them. It then opens them itself.

**If your repository has its own agents or process.** The agents follow what your guidelines say about the code, and leave out what they say about the process: which agents to call, when to ask for approval, and how to commit or open a pull request. agentx does that part, and your approvals and safeguards always come first. Your repository's own Claude or Codex agents, skills, and hooks do not run in agentx, and neither do its git hooks. If a git hook checks something that matters, [add its command as a step](#add-a-command-and-other-settings).

To see what an agent got, open **Details** in a run and go to **Context**.

### Change an agent

Each agent has a file in `.agentx/agents`. This `.agentx/agents/builder.md` gives the builder two rules of your own:

```markdown
---
model: opus
---
Use our components from src/ui instead of new ones.
Every text on screen goes through the translation files.
```

The files `spec.md`, `planner.md`, `builder.md`, `tester.md`, `docs-writer.md`, `reviewer.md`, `security-reviewer.md`, `memory.md`, `question.md`, and `plan-reviewer.md` (only at work in [auto mode](#the-backlog)) change the built-in agents. What these agents do by default is in [agents](../agents/README.md), with advice on writing for them.

| Setting | Meaning |
| --- | --- |
| `runWith` | The AI tool it runs on: `claude` or `codex`. [More about this](#use-codex-instead-of-claude) |
| `model` | Any model name that its AI tool accepts. With Claude, `opus`, `sonnet`, and `haiku` follow the newest versions |
| `effort` | `low`, `medium`, or `high` |
| `tools` | Extra tools: `[commands]` to run [commands](#how-commands-run), `[web]` to search and read the web. The question agent can only get `web` |
| `replaceRole` | `true` uses your text in place of the agent's own job, instead of adding to it |

You cannot break the pipeline this way. The format of an agent's report, the files it may touch, and the limits on commands stay as they are.

### Add an agent

Any other file name adds an agent, which is also a step of every run. This is `.agentx/agents/accessibility.md`:

```markdown
---
after: test
---
Check that every page works with the keyboard alone, and that images have a description.
```

If it finds a problem, the work goes back to the builder, and the agent looks again after the fix. Once it is content, it does not work again when a later check fails. An agent that runs after `plan` works before anything is built: it can leave notes for the builder, or ask you to change the plan.

| Setting | Meaning |
| --- | --- |
| `after` | The step it follows: `plan`, `first-tests` (only while `testFirst` is on), `build`, `test` (the default), `docs-writer` (only while `docs` is on), `review`, or one of your own |
| `changes` | The files it may change, such as `["docs/**"]`. Without it, the agent can only look. It has to run before the review |
| `runWith`, `model`, `effort`, `tools` | As above. The defaults are `opus`, `medium`, and no extra tools |

### Use Codex instead of Claude

> **Experimental**: agentx has verified repository questions and a small idea-to-merge run with a signed-in Codex CLI on Linux. If a Codex run fails, please [report it](https://github.com/zinde-ai/agentx/issues).

Agents run on the Claude CLI unless you choose the Codex CLI, version 0.170 or newer. To switch the project, press `tab` on the home screen, open **Default AI**, and choose **Codex**. To set the AI and model for one agent, select its step and press `a`.

![Choosing the AI of the builder](images/choose-ai.png)

You can also write it in `agentx.config.json`. This runs all agents on Codex, except the reviewer:

```json
{
  "runWith": { "default": "codex", "reviewer": "claude" }
}
```

`default` also counts for the agents you add. You can name any built-in agent beside it, or write `runWith: codex` at the top of an agent's own file. agentx only needs the tools that your agents use, and `agentx doctor` checks those.

**Models.** On Codex, `opus` means `gpt-6.3-astra`, `sonnet` means `gpt-6.2-sol`, and `haiku` means `gpt-6-luna`. Choose others with the setting `model` of an agent, or for several at once with `"models": { "tester": "gpt-6.1-terra" }`. Your OpenAI plan decides which ones you can use.

**What is different on Codex**

- Codex reads files by running commands. So even an agent that should only read can run them, but in a stricter sandbox: it can change nothing, has no network, and sees only the worktree, the files it was given, and the system's own programs. An agent that may only edit gets the same, and can write in the worktree.
- Commands start in Codex's own sandbox on both [levels](#how-commands-run). On the normal one, an agent can ask to run a command outside of it, and Codex reviews that first. So the lists under `sandbox` always count on Codex, and files with credentials stay closed.
- agentx cannot stop an agent after a number of turns, as it does with Claude.
- Tokens and the price show up when an agent is done, not while it works. An agent that you stop halfway is not counted. A model that agentx has no price for shows $0.00, and a very long conversation can cost more than the estimate.
- Of your Codex settings, agentx only uses `openai_base_url` and where your login is kept. Your general instructions in `~/.codex/AGENTS.md` still reach the agents, because Codex has no way to leave them out.

### When a usage limit is reached

Claude and ChatGPT plans have limits for some hours or a week. When an agent reaches one, another AI can take over the step, and the run carries on. agentx asks you about it in the [guided setup](#the-guided-setup), and otherwise in the first run that reaches a limit. To change it later, press `tab` and open **Usage limits**, or write it in `agentx.config.json`:

```json
{
  "ifLimitReached": ["codex", { "runWith": "claude", "model": "sonnet" }]
}
```

agentx tries them in this order. Without a `model`, the agent gets the one that is closest to its own, so `opus` becomes `gpt-6.3-astra`. With `[]`, the run waits instead until the limit ends.

- **The other AI sees your code.** That is why nothing goes to a second one before you have chosen it.
- **Both have to be ready.** agentx only uses an AI tool that is installed and signed in. `agentx doctor` shows a yellow **!** for one that is not.
- **Work is kept.** The next agent gets the files as they are, and is told which ones are half finished. A limit does not count as a failed try.
- **You can see it.** The run says who works with which AI, and why. **Details** has it for every step under **Context**, and the tokens of each AI under **Cost**.
- **It goes back by itself.** Once the limit is over, the next step uses the AI you chose for it again.
- **When everything is used up**, the run keeps its work, names the time, and goes on by itself then, also [in the background](#close-agentx-while-it-works). If the AI tool does not say when, agentx tries every half hour, for about a day. Press `p` if the run should stay paused.
- **If you do not answer** whether the other AI may take over, the run waits for the end of the limit as well.
- **Several runs** share what agentx knows about a limit while it is open.

This is about the limits of your plan. The [token estimate of a run](#the-size-of-a-run) is something else, and going past it never changes the AI.

### Use your context-mode plugin

[context-mode](https://github.com/mksglu/context-mode) is a free plugin by somebody else for Claude and Codex. It gives an agent only the part of a long output that matters, which saves tokens. If it is on in your Claude or your Codex, the agents of agentx use it too, whichever of the two they run on. There is nothing to set in agentx. To stop using it, turn it off where you installed it.

With the plugin on:

- **Tests, builds, and linters always go through it.** An agent runs `npm test` or `npm run lint` as usual, and gets the errors and the totals instead of everything. This also counts for the commands under `checks` and for the ones that agentx found itself. Output under 4 KB stays as it is.
- **So do failed checks.** When a check that agentx runs fails, the agent that has to fix it gets the same short version.
- **Nothing is lost.** The whole output stays in the folder of the run, and the agent is told where. It can also search in it.
- **You can see it.** The run says, for example, "context-mode shortened this output from 45.7 KB to 3.8 KB". **Details** has the sum for every agent under **Context**.
- **Errors come first.** The search of context-mode goes by words, and in some of our samples it missed the one error between many similar lines. So agentx puts the lines that name an error at the top.

**Files that agents open.** On Claude's normal [level](#how-commands-run), the plugin works as in your own sessions, so it also cuts files and other output over 4 KB. An agent has to see the code that it changes or reviews, so agentx tells it to open that by line numbers, which the plugin never cuts.

**Limits**

- What an agent runs with a tool of the plugin goes through the same safety check or sandbox as [its other commands](#how-commands-run). What the plugin stores for a run stays in the folder of that run.
- On the normal level with Claude, agents that run no commands, such as the reviewer, only get its search. On the strict level and on Codex, they work without the plugin. One that you let search the web, but not run commands, works without the plugin. It would need a tool of the plugin that can also open any file on your computer.
- A command that does something else as well, such as `npm test && git push`, is left as it is.
- On Codex, a command also stays as it is if one of its words is in your own rules in `~/.codex/rules/default.rules`, so that they still apply.
- The plugin needs Node.js 24.15 or newer as the `node` on your `PATH`. With an older one, agents get the whole output, with a line that says why.
- agentx uses the hooks of your other Claude plugins on the normal level, but not yet their tools and skills.

### Add a command, and other settings

The settings of a project are in `agentx.config.json`, at the top of its folder. To open it, press `tab` on the home screen and choose **Settings**.

- **A new file has every setting with its default in it**, so you can see what there is and change it. agentx makes the file when you first open it there, or when you first save something in agentx. A file that you have already stays as it is.
- **Every setting is optional.** One that you take out has its default. That is also how you get a new default if a later version of agentx changes one, because a value in the file always counts.
- **A few have no default**, so a new file leaves them out: `baseBranch`, `setupCommand`, `testCommand`, `coverageCommand`, `ifLimitReached`, and `gitlabServer`.
- **A change counts** for new runs. A run at work uses it once you pause and continue it.

This example has commands that have to succeed under `checks`, and most of the other settings:

```json
{
  "checks": [
    { "name": "Lint", "command": "npm run lint" },
    { "name": "Bundle size", "command": "npm run size", "after": "test" }
  ],
  "baseBranch": "main",
  "setupCommand": "npm ci",
  "testCommand": "npm test",
  "coverageCommand": "npm run coverage",
  "coverageTarget": 80,
  "tokenMargin": 50,
  "builders": 3,
  "backlog": "repository",
  "mergeMethod": "squash",
  "memory": true,
  "docs": true,
  "testFirst": true,
  "runWith": { "default": "claude" },
  "ifLimitReached": ["codex", "claude"],
  "sandbox": {
    "enabled": true,
    "allowedDomains": ["packages.example.com"],
    "allowWrite": ["~/.cache/my-tool"],
    "allowRead": ["~/my-tools"]
  }
}
```

A check runs after `build` unless you say otherwise. agentx finds the setup and test commands itself and shows them with the spec. Set them here if it picks the wrong ones.

These commands are told about the run, for a script that compares the change with where it started, or that has to know which ticket it is about:

| Variable | What is in it |
| --- | --- |
| `AGENTX_BASE` | The commit that the change is compared with. It moves along when the run takes in new commits of the base branch |
| `AGENTX_BRANCH` | The branch of the run |
| `AGENTX_TITLE` | The title of the plan, which is also that of the pull request. An agent wrote it, so put it in quotes: `"$AGENTX_TITLE"` |

They are set when agentx runs a command, but not for the setup command, or when an agent runs the same command itself.

- `coverageCommand` has to run the tests and write an LCOV report to `agentx-coverage.lcov`, at the top of your project. Only large runs use it.
- `coverageTarget` is how many percent of the new lines the tests have to run in a large run.
- `autoMerge` has the [safeguards](#safeguards-and-practice-mode).
- `tokenMargin` is how many percent a run may go past its token estimate before agentx asks you.
- `builders` is how many builders may work on the tasks of one run at the same time, from 1 to 8. Each run has its own.
- `backlog` is `repository` or `local`. With `repository`, agentx still asks you once before it pushes the first idea. See [where the backlog is kept](#where-the-backlog-and-the-plans-are-kept).
- `sandbox` has the [strict level](#how-commands-run) in `enabled`, which is off by default, and what the sandbox lets through.
- `ifLimitReached` is which AI goes on [when a usage limit is reached](#when-a-usage-limit-is-reached). Each agent skips the one that it runs on anyway.
- `gitlabServer` is only needed for [your own GitLab server](#projects-on-gitlab), if no part of its name is `gitlab`.

## Projects on GitLab

> **Experimental**: working with GitLab was tested only with stand-ins for the real service. If something does not work, please [report it](https://github.com/zinde-ai/agentx/issues).

agentx looks at the address of `origin` to see where a project is. On GitLab it opens a merge request where it would open a pull request on GitHub, and everything else stays the same. In the rest of this guide, "pull request" means both.

Run `glab auth login` once to sign in. For your own server, run `glab auth login --hostname gitlab.example.com`. This login is separate from SSH. `agentx doctor` checks it.

- **Your own server** works without a setting if one part of its name is `gitlab`, as in `gitlab.example.com`. For any other name, add the one that you see in the browser to `agentx.config.json`:

  ```json
  { "gitlabServer": "git.example.com" }
  ```

- **A name from your `~/.ssh/config`**, such as `git@gitlab-work:me/app.git`, works too. agentx looks up the server behind it.
- **Your project's rules count.** agentx waits for the pipeline before it asks you. If somebody has to approve first, it tells you so when you merge. Try again later, or leave the merge request open and merge it on GitLab.
- **`mergeMethod`** decides whether the commits are squashed. Whether GitLab also adds a merge commit is up to the project's settings there.

## Cost

The dollar figures are estimates of what the tokens would cost at API prices, also while an agent is still working. On a Claude or ChatGPT plan you are not billed that way: a run counts towards your plan's limits. The spec agent, the planner, the tester, and the reviewers use Opus, the builder and the question agent use Sonnet, and the docs writer, the notes, and the titles use Haiku, which costs the least. Each agent you add makes every run cost more.

To use less, choose a smaller size when you approve the plan, and ask a question instead of starting a run when you only want to know something.

## What runs take over

Each run works in its own copy of your project. So that it does not install and compile everything again, it gets copies of what is there already:

- **Compiled Rust code** comes from the `target` folder in your own checkout. Only your project's own code is compiled again. If you have compiled nothing there, a finished run leaves its `target` folder for the next ones, for up to two weeks. So `cargo build` in your checkout from time to time makes runs faster.
- **`node_modules`** comes from an earlier run, if the setup command only installs and nothing that decides about the packages has changed. If your `package.json` has an install script such as `postinstall`, the whole project has to be the same.
- **Builders that work at the same time** get both from the folder of their run.

On most Macs, and on Linux with Btrfs or XFS, a copy takes almost no space until one of the two changes. On other disks, agentx copies compiled code only if it takes less than a tenth of the free space, and keeps no `node_modules` for later runs.

Everything else is installed in each run, such as Python environments, which only work in the folder where they were made. On the strict [level](#how-commands-run), only builders of the same run share.

## What agents can reach

**In short**: agents run commands on your computer with your access, so they can do what you can do there. A safety check by an AI looks at most of these commands first, and it can be wrong. You approve the merge, and the plan too, unless you turn on [auto mode](#the-backlog), but not every command. Use agentx only on projects you trust.

Agents work in the run's worktree in `~/.agentx`, and their file tools can only write there. They use the tools already installed on your machine. That includes the ones in your home folder, such as Cargo, nvm, or pyenv, and everything on your `PATH`.

### How commands run

There are two levels. To change it for a project, press `tab` and open **Commands**, or set `"sandbox": { "enabled": true }` for the strict one in `agentx.config.json`.

| | Normal (the default) | Strict |
| --- | --- | --- |
| How commands run | On your computer, like yours do. On Codex, in its own sandbox first | In a sandbox |
| What decides | Claude or Codex checks what a command would do, and refuses it if it looks harmful | Fixed limits on folders and addresses |
| Your own tools, local servers, browser tests | Mostly just work | Some cannot work, above all on macOS |
| Good for | Projects you trust | Code or tickets from people you do not know |

**On the normal level**

- The check is the one behind [auto mode](https://code.claude.com/docs/en/permission-modes) in Claude Code, or the automatic review in Codex. It is an AI that reads the command, so it can be wrong in both directions. It does not look inside the scripts and programs that a command starts.
- It costs some extra tokens. Your plan and the model have to support it.
- It covers what agents run. The tests, checks, coverage command, and the commands that [show the result](#see-the-result-before-you-merge), which agentx runs itself, are not checked, and they run the code that agents wrote.
- Agents cannot push, merge, or open pull requests, whatever your own rules allow. agentx makes `git push` fail in their commands, and gives them no login of `gh` or `glab`. Only a push to a folder on your computer can still work, because many tests need it. This prevents mistakes, not a determined attack.
- API keys, tokens, and passwords in your environment are hidden from commands. agentx goes by the names of the variables, such as `STRIPE_API_KEY`, `DB_PASSWORD`, or `PGPASSWORD`, so one with an unusual name, or an address with a password in it, stays visible. The exception on Claude are the ones that the Claude CLI may need itself, whose names start with `ANTHROPIC_`, `CLAUDE_`, `AWS_`, `AZURE_`, or `GOOGLE_`.
- Files with credentials are closed to an agent that opens them directly. On Claude, a program that it runs could still read them.
- Downloads go to the usual folders of your tools.

**Your own rules count on the normal level**

- **On Claude**, agentx uses your own settings: the ones for all projects in `~/.claude/settings.json`, and the ones for this project in `.claude/settings.local.json`, unless that file is in git. What you allowed there runs without a check. The exception is a rule that allows every command, which Claude still checks. What you denied stays closed, and what you want to be asked about comes to you. Your hooks run too, and so does your own `~/.claude/CLAUDE.md`.
- **When Claude wants to ask you something**, the question comes up in agentx, with the whole command. This happens for your own `ask` rules, and when the check has refused several commands in a row. You can allow it once, have Claude remember it for this project, or say no and tell the agent what to do instead. Claude keeps what it remembers in its own `.claude/settings.local.json`.
- **On Codex**, what your rules in `~/.codex/rules` forbid stays closed. What they allow still goes through the automatic review, because agentx keeps the folders with your logins closed. The rest of your Codex settings is not used.
- **A rule for editing everywhere**, such as `Edit(//**)`, also lets commands write files outside the worktree without a check.

**On the strict level**

- Commands can write only to the worktree and to the run's own folders for caches and temporary files, not to the git folder of your project, and reach only package registries and the domains you allow. They cannot see your Claude or Codex login, API keys, or your usual credential files, and `ssh` cannot reach a server.
- Of your home folder, commands on Claude see only the folders with tools. If one is in an unusual place, add it to `allowRead`. Files with credentials stay closed even then.
- What a tool downloads goes into the run's own folder, so an agent cannot change the packages that your other projects use. Cargo, Go, Maven, and Gradle use what you have downloaded before.
- The tests and checks that agentx runs itself are in the sandbox too. They, and the commands of agents on Codex, can read the rest of your home folder, but not your usual credential files.

Neither level is a guarantee against a hostile repository.

### What stays open on purpose

agentx cannot close these without getting in the way of normal work. You should know them, above all before you open a project of somebody else:

- **On the normal level, tested code can do what you can do.** Tests, checks, and the commands that show the result run what agents wrote, and nothing looks at that code first. It could read a file with a login, or change what agentx itself keeps in `~/.agentx`. Turn on the strict level if you do not want that.
- **A project brings its own agentx settings.** `agentx.config.json` and `.agentx/agents` count as soon as you use agentx there, also before you approve a plan. They can give agents other instructions and more tools, and they decide the level. The plan says when they open the sandbox to more folders or addresses. The usual safety check still looks at the commands of agents. In a project that you do not know, read these two first.
- **Text from other people can mislead an agent.** The code, the guidelines, tickets, web pages, and ideas in the backlog all end up in front of an AI. So read the plan before you approve it, and the change before you merge it.
- **Whoever can push to your repository can write to your backlog**, also in your name, because git does not check who the author is. So every idea that comes in through the repository counts as text from other people, also when it carries your own email. It does not start by itself, and [auto mode](#the-backlog) does not approve its plan. You read the plan when you start it. Keep auto mode for projects whose repository only people you trust can write to, because it approves the plans of ideas that you typed yourself.
- **Codex can hand work to agentx without asking you**, if you [connected it](#hand-work-over-from-claude-or-codex), and so can Claude once you have allowed that. They can start a run and answer its questions. Approving stays with you, also in [auto mode](#the-backlog) unless you pressed `c` there, and so does the merge of such work: Claude has you confirm it each time, and Codex cannot do it at all.
- **On the normal level, agents can read `~/.agentx`**, so an agent in one project can read the plans and changes of your other projects. The strict level closes it.
- **The SSH agent stays visible to commands**, because private packages are often fetched over SSH. Commands can use your keys through it. Pushes are still stopped, but an `ssh` login is not.
- **Other people on this computer** cannot open `~/.agentx`. If you have moved it with `AGENTX_HOME`, you decide who can.

If you find a way past a limit that this guide describes, please [report it privately](../SECURITY.md).

### What else to know

- You approve the setup command with the spec. In [auto mode](#the-backlog), the plan reviewer does that in your place, but only when the setup command is a plain install such as `npm ci`. Any other setup command is left to you. Under **Commands**, the plan also lists the tests, the coverage command, and your own checks, which agentx runs later. The setup command runs before any agent has changed the code, with your normal access. Each builder that works at the same time as others gets its own copy of the project, with a copy of what the command installed. If a copy might not work there, the command runs once more, also before any agent's code is there. On the strict level, what a task adds is installed in the sandbox.
- When an agent may not run a command that is needed, it can propose it to you. On the strict level, agentx first tries it in its own sandbox. If that does not work, and always on the normal level, it shows you the whole command, the folder it runs in, and the changed files that it names, and runs it after you agree. If it fails, the planner looks at why.
- You can **always allow** a command in a project, if it only installs or downloads what the project names, such as `npm ci`, `pip install -r requirements.txt`, or `cargo fetch`. Publishing, logging in, changing a tool's settings, and installing a package by its name or its address cannot be allowed for good. agentx then runs exactly that command without asking. Once agents have changed the project, it asks again, because the command could run what they wrote. The permission stays on your computer and not in the repository. To take it back, open **Setup** with `tab` and choose **Always allowed**.
- `cargo fetch` and `go mod download` only download packages. agentx runs them in a fresh copy of the project: without asking before any agent has written tests or code. After that it asks, unless you always allow them. It still asks then if the change touches links or files that steer the download, such as `.cargo/config.toml`.
- The run's details show under **Checks** which of these commands ran, and why they could.
- Claude and Codex keep their own instructions. agentx only adds the job of the agent, its rules, and what the run is about.
- The settings, hooks, and MCP servers that a repository brings for Claude or Codex are never loaded, so it cannot change how its own agents run. Your own MCP servers are not loaded either.
- On the strict level, your own settings are not loaded, because a permission in them would open the sandbox. If you use Claude through Amazon Bedrock or another cloud provider there, set that up with environment variables instead of `settings.json`.
- That also goes for agentx itself: if you [connected it](#hand-work-over-from-claude-or-codex) to Claude or Codex, the agents in a run do not get it, so they cannot start runs or answer questions.
- Agents also work while agentx is closed, because runs [go on in the background](#close-agentx-while-it-works). The same limits and questions count there.
- What other people write can reach agents: the files of the project, the output of checks on GitHub or GitLab, [comments on the pull request](#from-the-pull-request-to-the-merge) by people who may change the project or by review bots, and a ticket that you hand over. Such a text could try to mislead an agent.
- Before it pushes, agentx looks at the added lines for keys and tokens with a clear shape, such as a private key, an AWS or GitHub token, and for new files such as `.env` or `id_rsa`. If it finds one, it asks you, and shows where it is but not the text. You can have the builder take it out, or say that it is no secret. This is a check of the text and not an agent, so it also runs for changes to documents only. It cannot find a secret that has no such shape.
- agentx itself pushes the run's branch and opens the pull request before it asks you to merge. That can start your checks on GitHub or GitLab, with the agents' code in them.
- An agent you give the `web` tool can read any address on the web, on both levels. A page could try to mislead it, and it could send out what it knows about your project, so give that tool only where it helps.
- A change that edits `.agentx` or `agentx.config.json` itself is pointed out before you merge it.

## When something goes wrong

Run `agentx doctor` in your project first. It finds most problems.

| What you see | What to do |
| --- | --- |
| `agentx: command not found` | Add the `bin` folder inside the one that `npm prefix -g` prints to your `PATH`. If you work on agentx itself, run `npm link` again in its folder first |
| `EACCES` when you install agentx | npm may not write to its folder for global packages. [Install Node.js with a version manager](https://docs.npmjs.com/resolving-eacces-permissions-errors-when-installing-packages-globally), and do not use `sudo` |
| `EEXIST` when you install agentx | There is an `agentx` command already, for example from its source code. Run `npm uninstall -g agentx-factory`, then install it again |
| `permission denied: agentx` | Install agentx again. If you work on agentx itself, run `git pull` and `npm install` in its folder |
| The Claude CLI is not signed in | Run `claude` once and sign in there |
| Your Claude CLI is too old | Run `claude update` |
| The usage limit of Claude or Codex is reached | Nothing. The run goes on by itself at the time it names. Or let [another AI go on](#when-a-usage-limit-is-reached) |
| The Codex CLI is not signed in, or too old | Run `codex login`, or `codex update` |
| The Codex CLI cannot start its sandbox | If Codex was installed by a version manager, install it directly, for example with `npm install --global @openai/codex` |
| context-mode could not shorten an output | Check that `node --version` says 24.15 or newer, and that the plugin works in your own Claude or Codex |
| The sandbox cannot start | On Linux and WSL2, run `sudo apt-get install bubblewrap socat ripgrep`, or choose the [normal level](#how-commands-run) |
| The safety check refuses a command that you want | Allow it in your own [Claude settings](#how-commands-run), as you would for Claude Code |
| Your plan or model has no auto mode | Choose the [strict level](#how-commands-run), where fixed limits decide instead |
| Something works in your terminal, but not in the sandbox | Choose the [normal level](#how-commands-run) if you trust the project |
| GitHub refused the request | Run `gh auth status`. With several GitHub accounts, `gh auth switch` chooses the one for pull requests |
| GitLab refused the request, or glab is not signed in | Run `glab auth status`, and `glab auth login` with the `--hostname` of your server |
| agentx works with GitHub and GitLab, but origin is something else | For your own GitLab server, set [`gitlabServer`](#projects-on-gitlab). A name from your `~/.ssh/config`, such as `git@github-work:me/app.git`, works if its `HostName` is the real name of the server. A project without an `origin` works too |
| The folder has files, but it is not a git repository | Commit your files to a git repository first, or use an empty folder |
| An agent cannot reach a website or a private package registry from the sandbox | Add its domain to `allowedDomains` in the [settings](#add-a-command-and-other-settings) |
| An agent cannot find a tool that you have installed | Start agentx in a terminal where the tool works. If its files are in an unusual folder in your home folder, add that to `allowRead` in the [settings](#add-a-command-and-other-settings) |
| Maven cannot download a new package, or Go on macOS when you set `GOPROXY` or `GOPRIVATE` | Only on the strict level: they cannot do that from inside the sandbox. Download it yourself once in your project, for example with `mvn dependency:go-offline` or `go mod download`. agentx then uses it |
| **Stopped by a problem** | Open the run to read why, then press `p` to try again. It continues from the last finished step |
| **This needs you, because no agent can fix it** | Do what the question says, then choose **I have done it, go on**. **Open a shell there** gives you [your own shell](#your-own-shell) in the folder of the run. You can also ask for another way |
| **Run this with your normal access?** | An agent needs a command that it may not run itself. Read [what it can touch](#what-agents-can-reach), then choose **Run it, and go on**, or do it yourself |
| **"npm test" failed before this change too** | Your project had this problem already. Have the builder fix it too, or [leave it as it is](#when-a-check-had-failed-before) |
| A run asks what to do after five retries | Tell the builder what to do, have the planner look again, change the plan, or cancel the run |
| agentx picked the wrong test or setup command | Set `testCommand` or `setupCommand` in the [settings](#add-a-command-and-other-settings) |
| Claude or Codex does not know agentx | Run `agentx connect claude` or `agentx connect codex`, and start a new session. In Claude, `/mcp` shows if it is connected. A desktop app may not find the `agentx` command: use the tool in a terminal then |
| Claude says that you can only do something in agentx | Run `agentx connect claude` again, and start a new session in Claude Code |
| Work from Claude or Codex says **Waiting to start** | Open agentx in that project |
| The run is already open in another terminal | Go on in that terminal, or quit agentx there first |

## Work on agentx itself

Install agentx from its source code:

```sh
git clone https://github.com/zinde-ai/agentx.git
cd agentx
npm install
npm link
```

The `agentx` command now uses this folder. After each change, run `npm run build`. To update it, run `git pull` and `npm install`. To go back to the published version, run `npm uninstall -g agentx-factory`, then `npm install -g agentx-factory`.

### Check a change

```sh
npm run typecheck
npm test
npm run build
```

GitHub checks every push to a pull request that is not a draft. It does not check a change to documents only. Run the checks yourself before each push too, because a run takes a few minutes. You can also start the CI workflow by hand on GitHub.

### Retake the pictures

The pictures in `docs/images` show the screens of agentx in a made-up shop. A change that touches a screen, its text, or its colours has to retake the pictures that show it, in the same pull request. Each picture has a short test in `test/pictures` that draws the screen in a terminal emulator and saves it as a png:

```sh
npm run pictures
```

This needs Chrome or Chromium (set `CHROME` to its path if it is not found), and the font [JetBrains Mono](https://www.jetbrains.com/lp/mono/). With another font, the lines of the boxes have gaps. A new screen gets a new `*.picture.tsx` file there, and a picture in the guide. Look at each picture before you commit it. [How it works](../CLAUDE.md).

The tests need no login. They play the agents from a script, and check the sandbox and the safety check with the real Claude CLI against a stand-in for the API. They do the same with the Codex CLI and with context-mode if they are installed, and skip those parts if they are not.

A sandbox cannot start inside another one. When the tests already run in a sandbox, the test that keeps a writing agent inside its worktree is skipped, and so are the ones with the Codex CLI. A smaller test checks that no command runs at all. Run `npm test` outside a sandbox to check the full protection.

### Publish a new version

Only for those who may publish `agentx-factory` on npm. A version cannot be changed after it is published, and it can only be taken back [under strict conditions](https://docs.npmjs.com/policies/unpublish).

1. Start from an up-to-date `main` without changes of your own: `git switch main && git pull && npm ci`.
2. Add the new version to `CHANGELOG.md`, then raise the version with `npm version patch`, or with `minor` for something new. This changes `package.json`, makes a commit, and adds a tag. Leave the version step out for the very first version, which is already 0.1.0.
3. Look at what will be published: `npm pack --dry-run`. It should only list `agents`, `dist`, `LICENSE`, `README.md`, and `package.json`.
4. Try the package as a user would. Install it into an empty folder, and start it from there:

   ```sh
   npm pack --pack-destination /tmp
   npm install -g --prefix /tmp/agentx-try /tmp/agentx-factory-*.tgz
   /tmp/agentx-try/bin/agentx --version
   /tmp/agentx-try/bin/agentx doctor
   rm -r /tmp/agentx-try /tmp/agentx-factory-*.tgz
   ```

5. Sign in with `npm login`, then run `npm publish`. It runs the type check and all tests first, and stops if one fails.
6. Send the commit and the tag to GitHub: `git push --follow-tags`.
