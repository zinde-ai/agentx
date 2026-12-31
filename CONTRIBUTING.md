# Contributing to agentx

Thank you for helping. Small fixes and big ideas are both welcome.

## Report a problem or an idea

Open an [issue](https://github.com/zinde-ai/agentx/issues). Say what you did, what you expected, and what happened instead. Include your version (`agentx --version`), your system, and whether you use Claude or Codex.

Please do not report a security problem in an issue. [SECURITY.md](SECURITY.md) says how to report it privately.

## Send a change

1. Fork the repository, then clone your fork and run `npm install`.
2. Make your change on a branch.
3. Run both checks before you push. GitHub checks a pull request only once, when it opens or stops being a draft. It does not check a change to documents only.

   ```sh
   npm run typecheck
   npm test
   ```

   Two tests in `test/claude.test.ts` fail on a machine without bubblewrap. That is the machine, not your change.
4. If your change alters what a screen shows, retake the pictures with `npm run pictures`, look at each one that changed, and commit them. [CLAUDE.md](CLAUDE.md) has the steps.
5. If a user can see or set your change, describe it in [docs/GUIDE.md](docs/GUIDE.md). If it is a decision with a reason, put it in [docs/DESIGN.md](docs/DESIGN.md), with its date.
6. Open a pull request and say what it changes and why.

## Good to know

- Write for the user, in plain words and short sentences.
- [docs/DESIGN.md](docs/DESIGN.md) says why agentx is built the way it is. Please read it before a big change.
- By sending a change, you agree that it is licensed under the [Apache License 2.0](LICENSE), like the rest of agentx.
