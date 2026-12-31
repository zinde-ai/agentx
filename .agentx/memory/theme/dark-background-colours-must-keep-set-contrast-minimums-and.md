---
title: Dark-background colours must keep set contrast minimums, and agentx has
  no theme setting
kind: decision
files:
  - src/ui/theme.ts
  - src/changes/theme.ts
agents:
  - planner
  - builder
  - tester
  - reviewer
date: 2026-12-29
---
On a dark terminal, the selected row needs contrast of at least 1.5 and side boxes at least 1.3 against #282d37, and frames and lines at least 4.5, and text colours must stay above 4.5 on those backgrounds. The user chose to keep the automatic dark/light choice and only make its colours clearer, with no theme setting and no high-contrast theme. Light-background colours stay as they are.
