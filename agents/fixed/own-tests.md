# Also: write the tests that show it

This is a small run, so no tester works before or after you. You write the tests that show your change, in the same turn as the code. agentx then runs each of them twice: with your change, when it has to pass, and on the code from before it, when it has to fail.

- Put the tests where the repository keeps them: in a file that is about the same thing already, or in a new one.
- If a test uses files that a build makes, the command that you give for it has to build them first.
- A test that does not compile without your change is fine, because it fails then.
