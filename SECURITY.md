# Security

## Report a problem

Please do not open a public issue for a security problem. Report it privately on GitHub: open the [Security tab](https://github.com/zinde-ai/agentx/security) of this repository and choose **Report a vulnerability**. Only you and the maintainers can read it.

It helps to say:

- what somebody could do with it, and what they need for that, such as a repository that you open in agentx
- the steps to see it yourself
- your version (`agentx --version`), your system, and whether you use Claude or Codex

agentx is a small project, so there is no fixed time for an answer and no reward. If you agree, you are named in the release that has the fix.

## Which versions get fixes

Only the newest one.

## What counts

agentx runs AI agents and the commands of your projects on your computer. [What agents can reach](docs/GUIDE.md#what-agents-can-reach) says what it limits, and [what stays open on purpose](docs/GUIDE.md#what-stays-open-on-purpose).

These are problems that we want to hear about:

- An agent, or a repository that somebody opens, gets past a limit that the guide describes.
- Something is pushed, merged, or published without the approval of the user.
- A key or a login ends up with an agent, in a log, or in the repository.
- A text from somebody else, such as an idea, a file name, or a comment, runs a command or makes a decision for the user.

If the problem is in Claude Code or Codex itself, please report it to Anthropic or OpenAI.
