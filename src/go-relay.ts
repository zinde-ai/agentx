import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { pipeline } from "node:stream/promises";

/** Where Go gets modules from unless the user chose something else. */
export const publicGoProxy = "https://proxy.golang.org";
const checksums = "sum.golang.org";
const sumsPath = `/sumdb/${checksums}/`;

let address: Promise<string> | undefined;

/**
 * Hands Go modules to commands in the sandbox. On macOS, Go asks a system service whether a certificate is good, and the sandbox
 * leaves that service closed because data could leave through it. So Go asks this server on the user's own machine, and agentx asks the
 * public one. Commands gain nothing by it, because they may reach both addresses anyway. Go still checks every module.
 */
export function goRelay(): Promise<string> {
  address ??= new Promise((resolve, reject) => {
    const server = createServer((request, response) => {
      const [path = ""] = (request.url ?? "").split("?");
      if (request.method !== "GET" || !path.startsWith("/")) return void response.writeHead(405).end();
      // Go asks for checksums here too, if the server says that it has them.
      const sums = path.startsWith(sumsPath) ? path.slice(sumsPath.length) : undefined;
      if (sums === "supported") return void response.end();
      // The host is fixed, whatever the path says.
      fetch(sums === undefined ? `${publicGoProxy}${path}` : `https://${checksums}/${sums}`)
        .then(async ({ status, body }) => {
          response.writeHead(status);
          await pipeline(body ?? [], response);
        })
        .catch((error: unknown) => (response.headersSent ? response.destroy() : response.writeHead(502).end(String(error))));
    });
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`));
    // It ends with agentx.
    server.unref();
  });
  return address;
}
