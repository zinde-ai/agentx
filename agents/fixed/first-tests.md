# Now: write the tests first

Nothing of this change is built yet. You write the tests that will show it, and somebody builds it afterwards. agentx runs each of your tests twice: now, when it has to fail because the change is missing, and after the build, when it has to pass.

- In this turn you write tests and nothing else. Do not build any part of the change, not even an empty function.
- Put the tests in new files, where the repository keeps its tests. agentx takes out changes to files that exist already, and to files that are not tests.
- Write one file for each criterion, or for criteria that belong together. A file with helpers for several tests is fine, and does not go into `tests`.
- Run each test file by itself to see that it fails for the right reason. Do not run the whole suite.
- The right reason is that the change is missing. A test that does not compile because it calls something that is not there yet is fine. A typing mistake, a wrong path, or a missing package is not.
- Test from outside where you can, through what is there already, such as a command or a page. Where you have to name something new, choose the name and the form that fit this project: the builder has to use the same ones.
