import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { liveProviders } from "../shared/provider.ts";
import { type KeyGate, type LiveMode, refusal } from "./key-gate.ts";

// The agent's provider endpoint for one agent start: the adapter sends here
// with a random token where its key would go, so the agent holds neither key
// nor pass (R16). Each POST under the provider's base path goes through
// key-gate with Relay's pass; answers return unchanged except that key-gate's
// refusals get the adapters' JSON error shape, with 403 when a retry cannot
// help.
export async function startProviderGateway(mode: LiveMode, keyGate: KeyGate) {
  const {auth, basePath} = liveProviders[mode];
  const token = randomBytes(32).toString("hex");
  const server = createServer(async (request, response) => {
    const abort = new AbortController();
    response.on("close", () => abort.abort());
    if (request.headers[auth.header] !== auth.prefix + token) {
      response.writeHead(403).end();
      return;
    }
    // Node takes some targets, such as `//`, that URL cannot parse.
    const target = URL.canParse(request.url ?? "", "http://gateway") ? new URL(request.url!, "http://gateway") : undefined;
    if (request.method !== "POST" || !target?.pathname.startsWith(basePath + "/")) {
      response.writeHead(400).end();
      return;
    }
    try {
      // Buffered, because key-gate needs Content-Length and Node streams a body chunked.
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(chunk);
      const headers = Object.fromEntries(Object.entries(request.headers)
        .filter((entry): entry is [string, string] => typeof entry[1] === "string"));
      const answer = await keyGate.send(mode, target.pathname + target.search, {
        method: "POST", headers, body: Buffer.concat(chunks), signal: abort.signal,
      });
      const refused = await refusal(answer);
      if (refused) {
        response.writeHead(refused.retry ? answer.status : 403, {"Content-Type": "application/json"}).end(JSON.stringify({
          type: "error", error: {type: refused.retry ? "api_error" : "permission_error", message: refused.reason},
        }));
        return;
      }
      response.writeHead(answer.status, {
        "Content-Type": answer.headers.get("content-type") || "application/json",
        "Cache-Control": "no-store",
      });
      if (answer.body) await pipeline(Readable.fromWeb(answer.body as import("node:stream/web").ReadableStream), response);
      else response.end();
    } catch {
      if (abort.signal.aborted) return;
      if (response.headersSent) { response.destroy(); return; }
      response.writeHead(502, {"Content-Type": "application/json"}).end(JSON.stringify({
        type: "error", error: {type: "api_error", message: "The provider connection failed."},
      }));
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}${basePath}`,
    token,
    close: () => new Promise<void>((resolve, reject) => {
      server.closeAllConnections();
      server.close(error => error ? reject(error) : resolve());
    }),
  };
}
