# Changelog

What changed in each version of agentx. The newest is on top.

## Unreleased

- Claude has to say in `source` whether handed-over work is your own or from a ticket. It was left out, so every run counted as a ticket and asked for your approval.
- Key `o` in the backlog marks the ideas that Claude or Codex kept for you, without saying where they came from, as your own, in one step. Only you can do this.
- The backlog says in a line of its own whether auto mode acts on work from Claude or Codex, so that it is not cut off on a narrow window.

## 0.3.0

- In auto mode, key `c` in the backlog lets auto mode also act on work that Claude or Codex hand over. Claude says in `source` whether it is your own idea, which is approved like a typed one, or from a ticket, for which you approve the plan once. A plain change then merges by itself. It is off until you press it.
- The plan says why auto mode left it to you, when work was handed over.
- Turning auto mode on for one project no longer turns it off for the others.
- The name or number that a task starts with, such as `T298`, `SHOP-42`, or `#12`, stays at the start of its title and of the plan and pull request title.

## 0.2.0

- Auto mode merges a plain change by itself. When something in the change needs you, agentx still asks and says why.
- Claude Code can be told when a run waits for you, has ended, or was stopped by a problem.
- A list that you paste can go into the backlog as it is, without planning or building it.
- "Always allow" covers only plain installs of what the project names. It no longer covers publishing, signing in, changing settings, or installing something by name or address.
- agentx looks for secrets in the added lines before it pushes, also in runs that skip the reviews. It hides more variables with passwords from commands.
- Auto mode leaves the plan to you when the setup command does more than a plain install. An idea from the shared backlog always counts as text from others.
- Scripts, links, and files that can be run no longer count as documentation, so they get the full checks.
- The plan shows when the settings of the project open the sandbox.
- A wrong option or a mistyped command gives a clear sentence, and no longer starts a run by mistake.
- A question or an idea is not sent while the Claude or Codex CLI is not signed in. Your words stay in the box.
- Errors on the answer screen are shown in full, and the merge question shows at the top how many checks passed.
- agentx asks you when you close it, and a newer version is on npm, whether to install it. `agentx update` installs it at any time. `agentx update auto` installs without asking, and `agentx update off` turns the check off.

## 0.1.0

The first version on npm. Install it with `npm install -g agentx-factory`, then run `agentx doctor` and `agentx`.

- Turns an idea into a merged change: agents plan it, build it, test it, and review it, and you approve the plan and the merge.
- Runs on the Claude CLI, or on the Codex CLI (experimental).
- Works with projects on GitHub, and on GitLab (experimental).
- Keeps ideas, plans, and a memory of earlier tasks, either on your computer or in the repository.
- Shortens the flow for changes to documents only, and still records the run.
- Can be used from a phone with `agentx phone` (experimental).
