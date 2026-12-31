#!/usr/bin/env node

// React loads a much slower build, meant for developers, unless NODE_ENV says otherwise at the moment it loads.
const before = process.env.NODE_ENV;
process.env.NODE_ENV = "production";
await import("react/jsx-runtime");
await import("ink");
// Put back, because the user's own commands inherit it. With "production", npm install would leave out their test tools.
if (before === undefined) delete process.env.NODE_ENV;
else process.env.NODE_ENV = before;

await import("./main.js");
