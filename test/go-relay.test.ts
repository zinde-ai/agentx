import { request } from "node:http";
import { afterEach, describe, expect, it, vi } from "vitest";
import { goRelay } from "../src/go-relay.js";

afterEach(() => vi.unstubAllGlobals());

/** Sends a path as it is, unlike fetch, which would tidy it. */
async function ask(path: string, method = "GET") {
  const { port } = new URL(await goRelay());
  return new Promise<{ status?: number; text: string }>((resolve, reject) => {
    request({ host: "127.0.0.1", port, path, method }, (response) => {
      let text = "";
      response.on("data", (chunk) => (text += chunk)).on("end", () => resolve({ status: response.statusCode, text }));
    }).on("error", reject).end();
  });
}

describe("the server for Go modules", { concurrent: false }, () => {
  it("hands on modules and checksums from Go's public servers, and reaches no other", async () => {
    const asked: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      asked.push(new URL(url).host);
      return url.includes("missing") ? new Response("not found", { status: 404 }) : new Response(`from ${url}`);
    });
    expect(await ask("/rsc.io/quote/@v/list")).toEqual({ status: 200, text: "from https://proxy.golang.org/rsc.io/quote/@v/list" });
    expect(await ask("/sumdb/sum.golang.org/latest")).toEqual({ status: 200, text: "from https://sum.golang.org/latest" });
    expect(await ask("/missing/@v/list")).toEqual({ status: 404, text: "not found" });
    expect(await ask("/sumdb/sum.golang.org/supported")).toEqual({ status: 200, text: "" });
    for (const path of ["//evil.example/x", "/sumdb/sum.golang.org.evil.example/x", "/sumdb/sum.golang.org@evil.example/x", "/@evil.example/x"]) await ask(path);
    expect(await ask("http://evil.example/x")).toMatchObject({ status: 405 });
    expect(await ask("/x", "POST")).toMatchObject({ status: 405 });
    expect(new Set(asked)).toEqual(new Set(["proxy.golang.org", "sum.golang.org"]));
  });

  it("says that it could not reach them", async () => {
    vi.stubGlobal("fetch", async () => Promise.reject(new Error("offline")));
    expect(await ask("/rsc.io/quote/@v/list")).toEqual({ status: 502, text: "Error: offline" });
  });
});
