---
title: Screen tests can time out under load, so a failing npm test may not be
  the app's fault
kind: lesson
files:
  - test/ui.test.tsx
  - test/claude.test.ts
agents:
  - tester
date: 2026-12-29
---
In this run, npm test failed on screen tests (test/ui.test.tsx) because they ran out of time while the computer was busy, and each redraw started extra programs to ask for the terminal size. Before blaming the app's code, rerun those tests on their own and check the timeouts. This may not hold after test/claude.test.ts was changed, so verify it first.
