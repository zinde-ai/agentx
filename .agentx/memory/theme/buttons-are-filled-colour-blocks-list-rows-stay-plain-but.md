---
title: Buttons are filled colour blocks; list rows stay plain but light up on hover
kind: decision
files:
  - src/ui/theme.ts
  - src/ui/mouse.tsx
agents: []
date: 2026-12-30
---
Things that do one action (bottom keys, tabs, sizes, Details, the way back) get a filled block of colour like web buttons. List rows keep their look and only light up under the mouse, and buttons light up too. Text that does nothing on click never looks like a button, and the open tab and chosen size keep their own look.
