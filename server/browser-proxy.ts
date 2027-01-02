import { BlockList, connect, isIP, type Socket } from "node:net";
import { Resolver } from "node:dns/promises";
import { pipeline } from "node:stream";
import { request as httpRequest, type IncomingHttpHeaders, type IncomingMessage, type ServerResponse } from "node:http";
import type { serve } from "@hono/node-server";
import { requireNordVPN } from "./nordvpn.ts";

// The Browser's rule (privateAddress in flutter/lib/pages/browser_route.dart). BlockList
// judges an IPv4-mapped IPv6 address by the IPv4 ranges.
const privateRanges = new BlockList();
for (const [network, prefix] of [["0.0.0.0", 8], ["10.0.0.0", 8], ["127.0.0.0", 8], ["169.254.0.0", 16],
  ["172.16.0.0", 12], ["192.168.0.0", 16], ["100.64.0.0", 10], ["224.0.0.0", 3]] as const)
  privateRanges.addSubnet(network, prefix, "ipv4");
// Also IPv4-compatible, NAT64 and 6to4 forms, which can carry a private IPv4 address.
for (const [network, prefix] of [["::", 96], ["fe80::", 10], ["ff00::", 8], ["fc00::", 7], ["64:ff9b::", 96],
  ["2002::", 16]] as const)
  privateRanges.addSubnet(network, prefix, "ipv6");

export function publicAddress(address: string) {
  const family = isIP(address);
  return family !== 0 && !privateRanges.check(address, family === 4 ? "ipv4" : "ipv6");
}

// WSL's own resolver hands names to Windows, which looks them up over the home
// network. Public name servers are reached through NordVPN instead. WSL has no
// IPv6 route, so only IPv4 addresses are used.
const resolver = new Resolver();
resolver.setServers(["1.1.1.1", "8.8.8.8"]);
const resolveName = async (host: string) => isIP(host) ? [host] : resolver.resolve4(host);

// The name a Mac or Android local tab opens this computer's localhost by:
// macOS never sends localhost or 127.0.0.1 to a proxy, and WebKit sends a
// tab's login only when a 407 asks for it.
const localName = "relay.localhost";
const challenge = 'Basic realm="Relay tabs"';

function refuse(client: Socket, status: string) {
  const asks = status.startsWith("407") ? `Proxy-Authenticate: ${challenge}\r\n` : "";
  client.end(`HTTP/1.1 ${status}\r\n${asks}Content-Length: 0\r\nConnection: close\r\n\r\n`);
}

// Headers about one connection, which a proxy never passes on.
const hopByHop = new Set(["connection", "keep-alive", "proxy-connection", "proxy-authorization",
  "proxy-authenticate", "te", "trailer", "transfer-encoding", "upgrade", "expect"]);
function endToEnd(headers: IncomingHttpHeaders) {
  const named = new Set(String(headers.connection ?? "").toLowerCase().split(",").map((name) => name.trim()));
  return Object.fromEntries(Object.entries(headers).filter(([name]) => !hopByHop.has(name) && !named.has(name)));
}

// What a request's Proxy-Authorization names: Basic credentials' user name.
function login(headers: IncomingHttpHeaders) {
  const basic = /^Basic\s+(\S+)$/i.exec(String(headers["proxy-authorization"] ?? ""));
  return basic ? Buffer.from(basic[1], "base64").toString().split(":")[0] : undefined;
}

// The HTTP proxy for VPN Browser tabs, on the backend's own port. CONNECT
// tunnels (WebKit sends every load this way; Chromium sends https and
// WebSockets) and absolute-form plain http requests (Chromium's http loads,
// answered here and never passed to the app) go through one gate: the NordVPN
// check first, so no name is looked up while it is down; then names through
// NordVPN; then the address rule, connecting to the address checked.
// Destinations are never logged. A failed check, from a new request or from
// the watch that repeats it while connections are open, closes every open
// connection; new ones get 503 until a check passes.
//
// A request whose Proxy-Authorization user is `local` comes from a local
// Browser tab (flutter/lib/pages/routed_web_view.dart). It may reach only
// relay.localhost, any port, which is this computer's localhost, without the
// NordVPN check, and a VPN drop does not close it. A request for
// relay.localhost without a login gets 407 to ask for it. Any other request,
// with any other login or none, gets the gate above. Pages cannot set this
// header; any tailnet device can.
export function attachBrowserProxy(server: ReturnType<typeof serve>, requireNetwork = requireNordVPN,
  resolve = resolveName) {
  // Answered connections leave the HTTP server, so server.close() would wait for them.
  const clients = new Set<Socket>();
  // The connections that passed the check: the ones a failed check closes.
  const passed = new Set<Socket>();
  let closed = false;
  // A page opens many connections at once; 30 parallel checks took 0.45 s, so
  // connections that start while a check runs share it. Nothing is reused after it ends.
  let running: Promise<void> | undefined;
  const checkRoute = () => running ??= requireNetwork()
    .catch((error) => { for (const client of passed) client.destroy(); throw error; })
    .finally(() => { running = undefined; });
  // A drop ends open connections within about 2 s; one check costs about 20 ms.
  let watch: ReturnType<typeof setInterval> | undefined;
  const stopWatch = () => { clearInterval(watch); watch = undefined; };

  // Every connection the proxy answers, refused ones too, so close() ends it.
  const track = (client: Socket) => {
    if (clients.has(client)) return;
    clients.add(client);
    client.on("close", () => clients.delete(client));
  };

  // The gate: the address [client] may connect to for [host], or the status it is refused with.
  const admit = async (host: string, client: Socket, from: string | undefined):
    Promise<{ address: string } | { refusal: string }> => {
    track(client);
    // Node tries both of localhost's addresses when it connects.
    if (from === "local") return host === localName ? { address: "localhost" } : { refusal: "403 Forbidden" };
    if (from === undefined && host === localName) return { refusal: "407 Proxy Authentication Required" };
    try { await checkRoute(); }
    catch { return { refusal: "503 Service Unavailable" }; }
    // A client gone during the check would stay in [passed], and the watch with it.
    if (client.destroyed) return { refusal: "503 Service Unavailable" };
    if (!passed.has(client)) {
      passed.add(client);
      client.on("close", () => { passed.delete(client); if (!passed.size) stopWatch(); });
    }
    watch ??= setInterval(() => void checkRoute().catch(() => {}), 2000).unref();
    const found = await resolve(host).catch(() => []);
    if (!found.length) return { refusal: "502 Bad Gateway" };
    if (!found.every(publicAddress)) return { refusal: "403 Forbidden" };
    // Connect to the address that was checked, never a fresh lookup.
    return { address: found[0] };
  };

  server.on("connect", async (request: IncomingMessage, client: Socket, head: Buffer) => {
    client.on("error", () => {});
    if (closed) return client.destroy();
    track(client);
    const target = /^\[?([^\]]*)\]?:(\d+)$/.exec(request.url ?? "");
    const port = Number(target?.[2]);
    if (!target || port > 65535) return refuse(client, "400 Bad Request");
    const admitted = await admit(target[1], client, login(request.headers));
    if ("refusal" in admitted) return refuse(client, admitted.refusal);
    if (client.destroyed) return;
    let open = false;
    const upstream = connect(port, admitted.address, () => {
      open = true;
      client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (head.length) upstream.write(head);
      upstream.pipe(client).pipe(upstream);
    });
    upstream.on("error", () => open ? client.destroy() : refuse(client, "502 Bad Gateway"));
    client.on("close", () => upstream.destroy());
  });

  // Absolute-form requests are the proxy's; every other request goes to the app.
  const app = server.listeners("request") as ((request: IncomingMessage, response: ServerResponse) => void)[];
  server.removeAllListeners("request");
  server.on("request", (request: IncomingMessage, response: ServerResponse) => {
    if (!request.url?.startsWith("http://")) return app.forEach((listener) => listener.call(server, request, response));
    void forward(request, response);
  });
  const forward = async (request: IncomingMessage, response: ServerResponse) => {
    const client = request.socket;
    client.on("error", () => {});
    if (closed) return client.destroy();
    // One request per connection, so no later request on it skips the gate.
    response.shouldKeepAlive = false;
    const status = (line: string) => {
      const [code, ...text] = line.split(" ");
      response.writeHead(Number(code), text.join(" "),
        { "Content-Length": 0, ...code === "407" && { "Proxy-Authenticate": challenge } }).end();
    };
    const target = URL.canParse(request.url!) ? new URL(request.url!) : undefined;
    const port = Number(target?.port || 80);
    if (!target || target.username || target.password || !target.hostname) return status("400 Bad Request");
    const admitted = await admit(target.hostname.replace(/^\[|\]$/g, ""), client, login(request.headers));
    if ("refusal" in admitted) return status(admitted.refusal);
    if (client.destroyed) return;
    // The path as the page sent it, which URL parsing would re-encode.
    const rest = request.url!.slice(`http://${request.url!.slice(7).split(/[/?#]/)[0]}`.length);
    const path = rest.startsWith("/") ? rest : `/${rest}`;
    const upstream = httpRequest({ host: admitted.address, port, method: request.method, path,
      headers: { ...endToEnd(request.headers), connection: "close" }, agent: false, setHost: false });
    upstream.on("response", (reply) => {
      // Node reads some status lines it will not send on (a code below 100, a
      // control byte in the reason); such a reply ends the connection.
      try { response.writeHead(reply.statusCode ?? 502, reply.statusMessage, endToEnd(reply.headers)); }
      catch { return client.destroy(); }
      // A reply cut short ends the connection too, instead of leaving it open.
      pipeline(reply, response, (error) => { if (error) client.destroy(); });
    });
    upstream.on("error", () => response.headersSent ? client.destroy() : status("502 Bad Gateway"));
    client.on("close", () => upstream.destroy());
    request.pipe(upstream);
  };

  return { close() { closed = true; stopWatch(); for (const client of clients) client.destroy(); } };
}
