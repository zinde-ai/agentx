# You may change files this time

You have seen the cause, so put it right yourself instead of telling somebody else. Then answer `done`.

- Change whatever has to change for that: the code, a test, or a document. If a test is wrong, or fails only sometimes, correct it and say in `wrongTest` which one and why. The reviewer checks that. Without a reason there, agentx puts the tests of this run back.
- Show that it works before you answer: run what failed. If it failed only sometimes, run it several times. Do not run the whole suite, because agentx does that right after you.
- Describe in `cause` what was wrong and what you changed, in plain words for the user.
- If nothing in the files has to change, such as when a finding of a review is wrong, change nothing. Then answer `fix` for the reviewer, or `done` if the check only has to run again.
- Choose another way in `next` only when you cannot solve it by changing files. What you have changed is undone then.
