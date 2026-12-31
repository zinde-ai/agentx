import { Text } from "ink";
import { expect, it } from "vitest";
import { show } from "./terminal.js";

it("hands on colours, but no commands to the terminal that are in a text", async () => {
  const text = "start\u001b]52;c;aGFja2Vk\u0007 \u001b[31mred\u001b[39m \u001b]8;;https://example.com\u001b\\link\u001b]8;;\u001b\\ \u009d0;title\u009c \u001b]0;never ends";
  const { raw, written } = await show(<Text>{text}</Text>);
  const all = written.join("");
  expect(all).toContain("\u001b[31mred");
  expect(raw().join("")).toMatch(/start .*link/);
  // The terminal is asked for its colours with 10 and 11, by agentx itself.
  expect(all.match(/(?:\u001b\]|\u009d)(?!1[01];)[^\u0007]*/g)).toBeNull();
});
