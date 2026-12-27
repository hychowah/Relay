import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { liveProviders } from "../shared/provider.ts";
import { type ProviderConnection, type LiveMode, refusal } from "./provider-connection.ts";
import { type Delivery, stepHeader } from "./run-steps.ts";

/** Passes a streamed answer on as it comes, and gives the model that its first event names, if it does. */
async function* namingModel(parts: AsyncIterable<Uint8Array>, named: (model: string) => void) {
  const decoder = new TextDecoder();
  // OpenAI's first event repeats the instructions and the tools, so it can be long.
  let start: string | undefined = "";
  for await (const part of parts) {
    yield part;
    if (start === undefined) continue;
    start += decoder.decode(part, { stream: true });
    const event = start.match(/^data:(.*)\r?\n/m)?.[1];
    if (event === undefined && start.length < 1_000_000) continue;
    start = undefined;
    try {
      const { model, message, response } = JSON.parse(event ?? "");
      const name = model ?? message?.model ?? response?.model;
      if (typeof name === "string") named(name);
    } catch { /* It names none. */ }
  }
}

// The agent's provider endpoint for one agent start: the adapter sends here
// with a random token where its key would go, so the agent holds neither key
// nor pass (R16). Each POST under the provider's base path goes through
// the backend connection. Refusals get the adapters' JSON error shape,
// with 403 when a retry cannot help. `answered` gets what the provider answered
// to a request that names its step; that name stays here.
export async function startProviderGateway(mode: LiveMode, connection: ProviderConnection, answered: (step: string, delivery: Delivery) => void = () => {}) {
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
      const step = request.headers[stepHeader];
      delete request.headers[stepHeader];
      const headers = Object.fromEntries(Object.entries(request.headers)
        .filter((entry): entry is [string, string] => typeof entry[1] === "string"));
      const answer = await connection.send(mode, target.pathname + target.search, {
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
      const record = (delivery: Omit<Delivery, "status">) => {
        try { if (typeof step === "string") answered(step, { status: answer.status, ...delivery }); }
        catch { console.warn("Relay could not record what the provider answered."); }
      };
      record({});
      if (answer.body) await pipeline(Readable.fromWeb(answer.body as import("node:stream/web").ReadableStream),
        (parts: AsyncIterable<Uint8Array>) => namingModel(parts, (model) => record({ model })), response);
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
