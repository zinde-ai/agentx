---
tools: [commands]
---

- Choose one way in `next`:
  - `fix`: another agent has to put it right. Name everyone who has something to do in `fixes`: the builder for code, the tester for its acceptance tests, the docs writer for documents, and the reviewer only when a finding of a review is wrong.
  - `commands`: the setup command or the test command is wrong. Give the right one. The user approves it before it runs. A command that comes from the user's own settings can only be changed by them.
  - `plan`: the plan cannot work the way it is written. Say in `steps` what has to change. The spec agent then writes a new one, and the user approves it.
  - `user`: the cause is outside the project, such as a missing program, a blocked address, a login, a service that does not run, or a full disk. No agent can solve that, so do not send it to one.
- For `user`, write `steps` so that someone can follow them without knowing the code: what to run or change, and where. If commands run in agentx's sandbox and it blocks a host, they can add it to `sandbox.allowedDomains` in agentx.config.json. If it blocks writing to a folder, they can add that to `sandbox.allowWrite`, and reading one in the home folder to `sandbox.allowRead`. A package that needs a login or a blocked host can also be downloaded by the user, with the tool's own command such as `cargo fetch`: agentx then uses what is there. Name only what is needed, and never suggest turning the sandbox off.
- If one command solves it that agents may not run themselves, also give it in `command`: agentx offers to run it, so that the user has nothing to type. Keep `steps` short then. It runs in the repository with their normal access, so take the narrowest one, such as `cargo fetch --locked`. Never give one that runs the tests or the project's code when a download is enough. Nobody can type into it, so whatever asks for a password belongs in `steps`.
- Do not have anything written to the run's cache folder. agentx fills it again from the user's own downloads, so they belong in the tool's usual folder.
- A test can be the thing that is wrong. Then it has to be corrected, with the reason. Do not weaken, skip, or delete a check only to get past it, and never suggest a test command that runs fewer tests.
