import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { serve } from "@hono/node-server";
import { WebSocket } from "ws";
import { createBrowser } from "../server/browser.ts";

test("the built-in Browser relays page reads, transcripts and form fills to the connected client and refuses web-page sockets", async () => {
  const browser = createBrowser();
  const server = serve({ fetch: () => new Response(null, { status: 404 }), hostname: "127.0.0.1", port: 0 });
  browser.attach(server);
  await once(server, "listening");
  const port = (server.address() as AddressInfo).port;
  const call = (operation: string, args: Record<string, unknown>) => browser.app.integration.call!(operation, args, {});
  const failure = (operation: string, args: Record<string, unknown>) =>
    call(operation, args).then(() => assert.fail("expected an error"), (error: Error) => error.message);
  const session = "11111111-2222-3333-4444-555555555555";
  try {
    assert.match(await failure("browser.read", { sessionId: session, tabId: "tab" }), /disconnected/);
    assert.match(await failure("browser.write", {}), /Unknown/);

    const page = new WebSocket(`ws://127.0.0.1:${port}/desktop/connect?session=${session}`, { origin: "https://example.com" });
    await once(page, "error");

    const client = new WebSocket(`ws://127.0.0.1:${port}/desktop/connect?session=${session}`);
    await once(client, "open");
    client.on("message", (raw) => {
      const request = JSON.parse(raw.toString());
      if (request.type === "read")
        client.send(JSON.stringify({ id: request.id, data: { tabId: request.tabId, text: "Page text" } }));
      else if (request.type === "form")
        client.send(JSON.stringify({ id: request.id, data: { fields: [{ id: "f1", type: "email", label: "Email" }] } }));
      else if (request.type === "fill")
        client.send(JSON.stringify({ id: request.id, data: { token: request.token, asked: request.fields } }));
      else if (request.offset === 0)
        client.send(JSON.stringify({ id: request.id, data: { text: "[0:01] Hello", nextOffset: 13 } }));
      else client.send(JSON.stringify({ id: request.id, error: "This video has no captions, so it has no transcript." }));
    });
    assert.deepEqual(await call("browser.read", { sessionId: session, tabId: "tab" }), { data: { tabId: "tab", text: "Page text" } });
    assert.deepEqual((await call("browser.transcript", { sessionId: session, tabId: "tab" })).data,
      { text: "[0:01] Hello", nextOffset: 13 });
    assert.match(await failure("browser.transcript", { sessionId: session, tabId: "tab", offset: 13 }), /no captions/);
    assert.deepEqual((await call("browser.form", { sessionId: session, tabId: "tab" })).data,
      { fields: [{ id: "f1", type: "email", label: "Email" }] });
    assert.deepEqual((await call("browser.fill", { sessionId: session, tabId: "tab", token: "read-1",
      fields: [{ id: "f1", value: "ada@example.com" }, { id: "f2", value: true }, { id: 3, value: 4 }] })).data,
    { token: "read-1", asked: [{ id: "f1", value: "ada@example.com" }, { id: "f2", value: true }, { id: "3", value: "4" }] });
    assert.match(await failure("browser.fill", { sessionId: session, tabId: "tab", fields: [] }), /browser\.form/);
    assert.deepEqual((await call("browser.open", { url: "https://example.com/a" })).data,
      { presentation: { viewId: "browser", state: { url: "https://example.com/a" } } });
    client.close();
  } finally {
    browser.close();
    server.close();
  }
});

// A 1×1 PNG, valid to its checksums, and the start of a JPEG file.
const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const jpeg = (size: number) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(size)]);

test("a copied image comes back as the model's PNG and the chat's file, typed by its own bytes", async (t) => {
  const browser = createBrowser();
  const server = serve({ fetch: () => new Response(null, { status: 404 }), hostname: "127.0.0.1", port: 0 });
  browser.attach(server);
  await once(server, "listening");
  const port = (server.address() as AddressInfo).port;
  const session = "11111111-2222-3333-4444-555555555555";
  const copy = (imageId: string) => browser.app.integration.call!("browser.copyImage", { sessionId: session, tabId: "tab", imageId }, {});
  const client = new WebSocket(`ws://127.0.0.1:${port}/desktop/connect?session=${session}`);
  await once(client, "open");
  const answers: Record<string, unknown> = {
    photo: { name: "photo", width: 4000, height: 3000, file: jpeg(400 * 1024).toString("base64"), png },
    text: { name: "notes", width: 1, height: 1, file: Buffer.from("hello").toString("base64"), png },
    broken: { name: "photo", width: 1, height: 1, file: jpeg(10).toString("base64"), png: "iVBORw0KGgo=" },
  };
  const asked: Record<string, unknown>[] = [];
  client.on("message", (raw) => {
    const request = JSON.parse(raw.toString());
    asked.push(request);
    if (request.imageId === "late") return;
    client.send(JSON.stringify({ id: request.id, data: answers[request.imageId] }));
  });
  try {
    const result = await copy("photo");
    assert.equal(asked[0].type, "copyImage");
    assert.equal(asked[0].imageId, "photo");
    assert.deepEqual(result.data, { name: "photo.jpg", mimeType: "image/jpeg", width: 4000, height: 3000, size: 400 * 1024 + 4 });
    assert.deepEqual(result.image, { mimeType: "image/png", base64: png });
    assert.equal(result.file?.mimeType, "image/jpeg");
    assert.equal(result.file?.name, "photo.jpg");
    assert.deepEqual(result.file?.bytes, jpeg(400 * 1024), "A reply past the old 256 KB limit arrives whole");
    await assert.rejects(copy("text"), /not a PNG, JPEG, GIF or WebP/);
    await assert.rejects(copy("broken"), /invalid PNG/);

    t.mock.timers.enable({ apis: ["setTimeout"] });
    let settled = false;
    const late = copy("late").then(() => "answered", (error: Error) => { settled = true; return error.message; });
    await once(client, "message");
    t.mock.timers.tick(8001);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(settled, false, "A copy waits longer than a read");
    t.mock.timers.tick(22_000);
    assert.match(await late, /did not answer in time/);
  } finally {
    client.close();
    browser.close();
    server.close();
  }
});

test("the Browser searches the web and reads a page by its address on the server, without a client", async () => {
  const asked: unknown[][] = [];
  const browser = createBrowser({
    search: async (...args) => { asked.push(["search", ...args]); return "Title: Result\nURL: https://example.com/r"; },
    read: async (...args) => { asked.push(["read", ...args]); return "# Page"; },
  });
  const call = (operation: string, args: Record<string, unknown>) => browser.app.integration.call!(operation, args, {});
  try {
    assert.deepEqual((await call("browser.search", { query: " boiling point " })).data,
      { results: "Title: Result\nURL: https://example.com/r" });
    assert.deepEqual((await call("browser.readUrl", { url: "https://example.com/r", offset: 2998 })).data, { text: "# Page" });
    await assert.rejects(call("browser.search", { query: " " }), /search query/);
    await assert.rejects(call("browser.readUrl", { url: "file:///etc/passwd" }), /public HTTP or HTTPS/);
    assert.deepEqual(asked, [["search", "boiling point", undefined], ["read", "https://example.com/r", 2998, undefined]]);
  } finally {
    browser.close();
  }
});
