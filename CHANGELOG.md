# Changelog

What changed in each version of agentx. The newest is on top.

## Unreleased

- agentx tells you when a newer version is on npm, and `agentx update` installs it. `agentx update auto` does it by itself when you close agentx and no run is at work, and `agentx update off` turns the check off.

## 0.1.0

The first version on npm. Install it with `npm install -g agentx-factory`, then run `agentx doctor` and `agentx`.

- Turns an idea into a merged change: agents plan it, build it, test it, and review it, and you approve the plan and the merge.
- Runs on the Claude CLI, or on the Codex CLI (experimental).
- Works with projects on GitHub, and on GitLab (experimental).
- Keeps ideas, plans, and a memory of earlier tasks, either on your computer or in the repository.
- Shortens the flow for changes to documents only, and still records the run.
- Can be used from a phone with `agentx phone` (experimental).
