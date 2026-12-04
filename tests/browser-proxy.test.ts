import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { connect, createServer, type AddressInfo, type Socket } from "node:net";
import { createServer as createHttpServer } from "node:http";
import { serve } from "@hono/node-server";
import { WebSocket } from "ws";
import { createBrowser } from "../server/browser.ts";
import { attachBrowserProxy, publicAddress } from "../server/browser-proxy.ts";

test("the Browser proxy allows only public addresses", () => {
  for (const address of ["8.8.8.8", "172.32.0.1", "100.128.0.1", "2606:4700::1", "::ffff:8.8.8.8"])
    assert.equal(publicAddress(address), true, address);
  for (const address of ["0.0.0.0", "10.1.2.3", "127.0.0.1", "172.31.255.255", "192.168.1.1", "100.64.0.1", "169.254.1.1",
    "224.0.0.1", "::", "::1", "fe80::1", "fd00::1", "ff02::1", "::ffff:192.168.1.1", "::ffff:7f00:1",
    "::7f00:1", "64:ff9b::a00:1", "2002:c0a8:101::1"])
    assert.equal(publicAddress(address), false, address);
});

test("the Browser proxy refuses local targets and a failed VPN check without connecting", async (t) => {
  // The watch's own checks stay out of the counts below.
  t.mock.timers.enable({ apis: ["setInterval"] });
  let vpnUp = true;
  let checks = 0;
  const browser = createBrowser();
  const server = serve({ fetch: () => new Response(null, { status: 404 }), hostname: "127.0.0.1", port: 0 });
  browser.attach(server);
  const lookups: string[] = [];
  const proxy = attachBrowserProxy(server, async () => {
    checks++;
    await new Promise((done) => setTimeout(done, 200));
    if (!vpnUp) throw new Error("NordVPN is not connected.");
  }, async (host) => {
    lookups.push(host);
    return host === "mixed.test" ? ["93.184.215.14", "10.0.0.1"] : [host];
  });
  let reached = 0;
  const local = createServer((socket) => { reached++; socket.destroy(); }).listen(0, "127.0.0.1");
  await Promise.all([once(server, "listening"), once(local, "listening")]);
  const port = (server.address() as AddressInfo).port;
  const tunnel = async (target: string) => {
    const socket = connect(port, "127.0.0.1");
    socket.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n\r\n`);
    const [data] = await once(socket, "data");
    socket.destroy();
    return data.toString().split("\r\n")[0];
  };
  try {
    const localPort = (local.address() as AddressInfo).port;
    assert.equal(await tunnel(`127.0.0.1:${localPort}`), "HTTP/1.1 403 Forbidden");
    assert.equal(await tunnel(`[::ffff:127.0.0.1]:${localPort}`), "HTTP/1.1 403 Forbidden");
    // Every address of a name must be public.
    assert.equal(await tunnel("mixed.test:443"), "HTTP/1.1 403 Forbidden");
    assert.equal(reached, 0);
    vpnUp = false;
    assert.equal(await tunnel("down.test:443"), "HTTP/1.1 503 Service Unavailable");
    assert.equal(checks, 4);
    // Tunnels that start while a check runs share it.
    assert.deepEqual(await Promise.all([tunnel("down.test:443"), tunnel("down.test:80")]),
      ["HTTP/1.1 503 Service Unavailable", "HTTP/1.1 503 Service Unavailable"]);
    assert.equal(checks, 5);
    // While NordVPN is down, no name is looked up.
    assert.ok(!lookups.includes("down.test"));

    const client = new WebSocket(`ws://127.0.0.1:${port}/desktop/connect?session=11111111-2222-3333-4444-555555555555`);
    await once(client, "open");
    client.close();
  } finally {
    proxy.close();
    browser.close();
    server.close();
    local.close();
  }
});

test("the Browser proxy closes its open tunnels when NordVPN drops, until it is back", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  let vpnUp = true;
  let checks = 0;
  const server = serve({ fetch: () => new Response(null, { status: 404 }), hostname: "127.0.0.1", port: 0 });
  // A tunnel that passed its check stays open here, at its name lookup.
  let lookedUp = () => {};
  const proxy = attachBrowserProxy(server, async () => {
    checks++;
    if (!vpnUp) throw new Error("NordVPN is not connected.");
  }, () => { lookedUp(); return new Promise<string[]>(() => {}); });
  await once(server, "listening");
  const port = (server.address() as AddressInfo).port;
  const request = (target: string) => {
    const socket = connect(port, "127.0.0.1");
    socket.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n\r\n`);
    return socket;
  };
  // A tunnel the proxy leaves open fails the test instead of hanging it.
  const closes = (socket: Socket) => Promise.race([once(socket, "close"), new Promise((_, fail) =>
    setTimeout(() => fail(new Error("The tunnel stayed open.")), 2000).unref())]);
  const open = async () => {
    const reached = new Promise<void>((done) => { lookedUp = done; });
    const socket = request("open.test:443");
    await reached;
    return socket;
  };
  try {
    // The watch finds the drop: the open tunnel closes without a new request.
    const first = await open();
    vpnUp = false;
    t.mock.timers.tick(2000);
    await closes(first);
    // No tunnel is open, so nothing is checked.
    const before = checks;
    t.mock.timers.tick(2000);
    assert.equal(checks, before);

    // Back up, tunnels open again; a new tunnel's failed check also closes them.
    vpnUp = true;
    const second = await open();
    vpnUp = false;
    const refused = request("down.test:443");
    const [[data]] = await Promise.all([once(refused, "data"), closes(second)]);
    assert.equal(data.toString().split("\r\n")[0], "HTTP/1.1 503 Service Unavailable");
    refused.destroy();
  } finally {
    proxy.close();
    server.close();
  }
});

test("the Browser proxy gates plain http requests as it gates tunnels, and passes the app's own", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  let vpnUp = true;
  const server = serve({ fetch: () => new Response("app", { status: 200 }), hostname: "127.0.0.1", port: 0 });
  const lookups: string[] = [];
  // A forwarded request that passed its check stays open here, at its name lookup.
  let lookedUp = () => {};
  const proxy = attachBrowserProxy(server, async () => {
    if (!vpnUp) throw new Error("NordVPN is not connected.");
  }, async (host) => {
    lookups.push(host);
    if (host === "open.test") { lookedUp(); return new Promise<string[]>(() => {}); }
    return host === "mixed.test" ? ["93.184.215.14", "10.0.0.1"] : [host];
  });
  let reached = 0;
  const local = createServer((socket) => { reached++; socket.destroy(); }).listen(0, "127.0.0.1");
  await Promise.all([once(server, "listening"), once(local, "listening")]);
  const port = (server.address() as AddressInfo).port;
  const send = (url: string, host: string) => {
    const socket = connect(port, "127.0.0.1");
    socket.write(`GET ${url} HTTP/1.1\r\nHost: ${host}\r\n\r\n`);
    return socket;
  };
  const statusOf = async (url: string, host = new URL(url).host) => {
    const socket = send(url, host);
    const [data] = await once(socket, "data");
    socket.destroy();
    return data.toString().split("\r\n")[0];
  };
  try {
    const localPort = (local.address() as AddressInfo).port;
    assert.equal(await statusOf(`http://127.0.0.1:${localPort}/`), "HTTP/1.1 403 Forbidden");
    assert.equal(await statusOf(`http://[::ffff:127.0.0.1]:${localPort}/`), "HTTP/1.1 403 Forbidden");
    // The backend's own address is private too, whatever the Host header says.
    assert.equal(await statusOf(`http://127.0.0.1:${port}/`, `127.0.0.1:${port}`), "HTTP/1.1 403 Forbidden");
    assert.equal(await statusOf("http://mixed.test/"), "HTTP/1.1 403 Forbidden");
    assert.equal(await statusOf("http://user@public.test/", "public.test"), "HTTP/1.1 400 Bad Request");
    assert.equal(reached, 0);
    // An origin-form request is the app's.
    assert.equal(await statusOf("/", `127.0.0.1:${port}`), "HTTP/1.1 200 OK");

    // The watch closes an open forwarded request when NordVPN drops.
    const reachedLookup = new Promise<void>((done) => { lookedUp = done; });
    const held = send("http://open.test/", "open.test");
    await reachedLookup;
    vpnUp = false;
    t.mock.timers.tick(2000);
    await Promise.race([once(held, "close"), new Promise((_, fail) =>
      setTimeout(() => fail(new Error("The request stayed open.")), 2000).unref())]);
    // While NordVPN is down, requests get 503 and no name is looked up.
    assert.equal(await statusOf("http://down.test/"), "HTTP/1.1 503 Service Unavailable");
    assert.ok(!lookups.includes("down.test"));
  } finally {
    proxy.close();
    server.close();
    local.close();
  }
});

test("the Browser proxy's close ends a refused tunnel whose client keeps its side open", async () => {
  const server = serve({ fetch: () => new Response(null, { status: 404 }), hostname: "127.0.0.1", port: 0 });
  const proxy = attachBrowserProxy(server, async () => {}, async (host) => [host]);
  await once(server, "listening");
  const socket = connect({ port: (server.address() as AddressInfo).port, host: "127.0.0.1", allowHalfOpen: true });
  try {
    socket.write("CONNECT nonsense HTTP/1.1\r\nHost: nonsense\r\n\r\n");
    const [data] = await once(socket, "data");
    assert.equal(data.toString().split("\r\n")[0], "HTTP/1.1 400 Bad Request");
    // The server closes only once no connection is left.
    proxy.close();
    await Promise.race([new Promise((done) => server.close(done)), new Promise((_, fail) =>
      setTimeout(() => fail(new Error("The refused tunnel stayed open.")), 2000).unref())]);
  } finally {
    socket.destroy();
    proxy.close();
    server.close();
  }
});

test("a client gone during the Browser proxy's VPN check leaves no check running", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  let checks = 0;
  const server = serve({ fetch: () => new Response(null, { status: 404 }), hostname: "127.0.0.1", port: 0 });
  const proxy = attachBrowserProxy(server, async () => {
    checks++;
    await new Promise((done) => setTimeout(done, 100));
  }, async (host) => [host]);
  await once(server, "listening");
  const port = (server.address() as AddressInfo).port;
  try {
    for (const line of ["CONNECT gone.test:443 HTTP/1.1", "GET http://gone.test/ HTTP/1.1"]) {
      const socket = connect(port, "127.0.0.1");
      socket.write(`${line}\r\nHost: gone.test\r\n\r\n`);
      await new Promise((done) => setTimeout(done, 20));
      socket.destroy();
    }
    await new Promise((done) => setTimeout(done, 200));
    const before = checks;
    t.mock.timers.tick(4000);
    assert.equal(checks, before);
  } finally {
    proxy.close();
    server.close();
  }
});

test("the local login reaches only this computer's localhost, as relay.localhost, without the VPN check", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  let checks = 0;
  const server = serve({ fetch: () => new Response(null, { status: 404 }), hostname: "127.0.0.1", port: 0 });
  // NordVPN is down throughout: only the local login gets through.
  const proxy = attachBrowserProxy(server, async () => { checks++; throw new Error("NordVPN is not connected."); },
    async (host) => [host]);
  const page = createHttpServer((_, response) => response.end("PC page")).listen(0, "127.0.0.1");
  await Promise.all([once(server, "listening"), once(page, "listening")]);
  const port = (server.address() as AddressInfo).port;
  const pagePort = (page.address() as AddressInfo).port;
  const as = (user: string) => `Proxy-Authorization: Basic ${Buffer.from(`${user}:relay`).toString("base64")}\r\n`;
  const open = (line: string, login = as("local")) => {
    const socket = connect(port, "127.0.0.1");
    socket.write(`${line} HTTP/1.1\r\nHost: x\r\n${login}\r\n`);
    return socket;
  };
  const reply = async (line: string, login?: string) => {
    const socket = open(line, login);
    const [data] = await once(socket, "data");
    socket.destroy();
    return data.toString();
  };
  const status = async (line: string, login?: string) => (await reply(line, login)).split("\r\n")[0];
  const local = `relay.localhost:${pagePort}`;
  let tunnel: Socket | undefined;
  try {
    tunnel = open(`CONNECT ${local}`);
    assert.equal((await once(tunnel, "data"))[0].toString().split("\r\n")[0], "HTTP/1.1 200 Connection Established");
    tunnel.write("GET / HTTP/1.1\r\nHost: relay.localhost\r\n\r\n");
    assert.match((await once(tunnel, "data"))[0].toString(), /PC page/);
    assert.equal(await status(`GET http://${local}/`), "HTTP/1.1 200 OK");
    for (const target of [`127.0.0.1:${pagePort}`, `localhost:${pagePort}`, "8.8.8.8:443", "10.0.0.1:80",
      "100.64.0.1:80", "public.test:443"])
      assert.equal(await status(`CONNECT ${target}`), "HTTP/1.1 403 Forbidden", target);
    assert.equal(await status("GET http://public.test/"), "HTTP/1.1 403 Forbidden");
    // Without a login, relay.localhost asks for one, as WebKit needs.
    for (const line of [`CONNECT ${local}`, `GET http://${local}/`])
      assert.match(await reply(line, ""), /^HTTP\/1.1 407 Proxy Authentication Required\r\n[\s\S]*Proxy-Authenticate: Basic realm="Relay tabs"/i);
    assert.equal(checks, 0);

    // Any other login, Android's `vpn` included, or none, gets the VPN gate,
    // and its failed check leaves the local tunnel open.
    assert.equal(await status(`CONNECT ${local}`, as("vpn")), "HTTP/1.1 503 Service Unavailable");
    assert.equal(await status(`CONNECT 127.0.0.1:${pagePort}`, ""), "HTTP/1.1 503 Service Unavailable");
    assert.equal(await status(`GET http://${local}/`, as("direct")), "HTTP/1.1 503 Service Unavailable");
    assert.equal(checks, 3);
    tunnel.write("GET / HTTP/1.1\r\nHost: relay.localhost\r\n\r\n");
    assert.match((await once(tunnel, "data"))[0].toString(), /PC page/);
  } finally {
    tunnel?.destroy();
    proxy.close();
    server.close();
    page.close();
  }
});
