// A stand-in for key-gate on loopback, following key-gate's README ("Using it
// from an app", "Asking whether key-gate holds the key"): it finds the pass in
// its provider's credential place, answers `/key-gate/status`, refuses in
// plain text as key-gate does (401 unknown pass; 503 with
// `x-should-retry: false` for no key or NordVPN down; 400 for no
// Content-Length or credentials in two places) and sends nothing upstream
// then. Otherwise it swaps the pass for `fake-<provider>-key` and relays the
// request to `upstream`, the answer unchanged, one request per connection.
// Exit 1 swaps this body for the real key-gate; keep the interface.
import { randomBytes } from "node:crypto";
import { createServer, request as forward, type IncomingHttpHeaders, type RequestListener, type ServerResponse } from "node:http";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { liveProviders } from "../../shared/provider.ts";

type Provider = keyof typeof liveProviders;
const providers = Object.keys(liveProviders) as Provider[];
const notSent = "No API request was sent.";

/** `keys`: the providers whose key key-gate holds, by default all. `dataDir` holds Relay's pass files. */
export async function startKeyGate(upstream: RequestListener, {keys = providers}: {keys?: Provider[]} = {}) {
  const upstreamServer = createServer(upstream);
  await new Promise<void>(resolve => upstreamServer.listen(0, "127.0.0.1", resolve));
  const upstreamPort = (upstreamServer.address() as AddressInfo).port;
  const dataDir = await mkdtemp(join(tmpdir(), "relay-key-gate-"));
  await mkdir(join(dataDir, "key-gate"));
  const passes = new Map<string, Provider>();
  for (const provider of providers) {
    const pass = `kg-${provider}-${randomBytes(16).toString("hex")}`;
    passes.set(pass, provider);
    await writeFile(join(dataDir, "key-gate", provider), pass + "\n", {mode: 0o600});
  }
  let connected = true;

  const refuse = (response: ServerResponse, status: number, text: string, noRetry: boolean) =>
    response.writeHead(status, {
      "Content-Type": "text/plain; charset=utf-8", Connection: "close", ...(noRetry ? {"x-should-retry": "false"} : {}),
    }).end(text);

  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    if (request.headers["transfer-encoding"])
      return refuse(response, 400, `key-gate could not read this request (body without Content-Length). ${notSent}`, true);
    const bearer = request.headers.authorization?.startsWith("Bearer ") ? request.headers.authorization.slice(7) : undefined;
    const places = [
      ...(request.headers["x-api-key"] ? [{header: "x-api-key", value: request.headers["x-api-key"] as string}] : []),
      ...(bearer !== undefined ? [{header: "authorization", value: bearer}] : []),
    ];
    if (places.length > 1)
      return refuse(response, 400, `key-gate could not read this request (credentials in more than one service's place). ${notSent}`, true);
    const service = places[0] && passes.get(places[0].value);
    if (!service || liveProviders[service].auth.header !== places[0].header)
      return refuse(response, 401, `key-gate does not know this pass: it is wrong or was cancelled. ${notSent}`, false);
    if (new URL(request.url ?? "/", "http://key-gate").pathname === "/key-gate/status") {
      response.writeHead(200, {"Content-Type": "application/json", Connection: "close"})
        .end(JSON.stringify({service, key_set: keys.includes(service)}));
      return;
    }
    if (!keys.includes(service))
      return refuse(response, 503, `key-gate holds no ${service} key yet; set it with: sudo key-gate set-key ${service}. ${notSent}`, true);
    if (!connected)
      return refuse(response, 503, `NordVPN is not connected, so key-gate refused the request. Connect NordVPN and try again. ${notSent}`, true);
    const {auth} = liveProviders[service];
    const headers: IncomingHttpHeaders = {...request.headers, host: `127.0.0.1:${upstreamPort}`, connection: "close",
      [auth.header]: auth.prefix + `fake-${service}-key`};
    const outgoing = forward({host: "127.0.0.1", port: upstreamPort, method: request.method, path: request.url, headers}, answer => {
      response.writeHead(answer.statusCode ?? 502, {...answer.headers, connection: "close"});
      answer.pipe(response);
    });
    response.on("close", () => outgoing.destroy());
    outgoing.on("error", () => {
      if (!response.headersSent) refuse(response, 502, "key-gate could not reach 127.0.0.1 (connection failed).", false);
      else response.destroy();
    });
    outgoing.end(body);
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    dataDir,
    setNordVPN(value: boolean) { connected = value; },
    async close() {
      for (const running of [server, upstreamServer]) {
        running.closeAllConnections();
        await new Promise<void>(resolve => running.close(() => resolve()));
      }
      await rm(dataDir, {recursive: true, force: true});
    },
  };
}
