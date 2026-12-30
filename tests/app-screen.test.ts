import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import { serve } from "@hono/node-server";
import { WebSocket } from "ws";
import { createWorkspace } from "../server/app.ts";
import { createBrowser } from "../server/browser.ts";
import { Store } from "../server/store.ts";

const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const room = { id: "room", name: "Room", description: "Fixture", integration: {} };

test("app_screen follows the shared window and acknowledged view, keeping pixels out of records and files", async (t) => {
  const browser = createBrowser();
  const server = serve({ fetch: () => new Response(null), hostname: "127.0.0.1", port: 0 });
  browser.attach(server);
  const store = new Store(":memory:");
  t.after(() => { browser.close(); server.close(); store.close(); });
  await once(server, "listening");
  const windowId = randomUUID();
  const port = (server.address() as AddressInfo).port;
  const client = new WebSocket(`ws://127.0.0.1:${port}/desktop/connect?session=${randomUUID()}&window=${windowId}`);
  await once(client, "open");
  const workspace = createWorkspace(store, () => [browser.app, room], { mode: "openai", model: "fixture" }, undefined, browser.readScreen);
  const chat = store.createConversation("Test", "session");
  const run = store.startRun(chat.id, "What is on screen?", "device", windowId, undefined, { appId: room.id, viewToken: "first" });
  const read = () => workspace.toolHandler("session", "app_screen", { windowId: "another", appId: "browser", viewToken: "other" });
  const receive = async () => JSON.parse((await once(client, "message"))[0].toString());
  const first = read();
  const request = await receive();
  assert.deepEqual(request, { id: request.id, type: "screen", appId: "room", viewToken: "first" });
  client.send(JSON.stringify({ id: request.id, data: png }));
  assert.deepEqual(await first, { data: { appId: "room" }, image: { mimeType: "image/png", base64: png } });
  const tool = store.snapshot(chat.id)!.tools[0];
  assert.deepEqual(tool.output, { data: { appId: "room" }, image: { mimeType: "image/png" } });
  assert.ok(!store.toolFile(chat.id, tool.id));

  const command = store.createPresentation(run, "browser", { viewId: "browser" });
  store.acknowledge(command.id, "applied", undefined, "next", { viewId: "browser", generation: 1 });
  const second = read();
  const next = await receive();
  assert.deepEqual(next, { id: next.id, type: "screen", appId: "browser", viewToken: "next" });
  client.send(JSON.stringify({ id: next.id, data: "invalid" }));
  assert.match((await second as {error: string}).error, /valid screen image/);

  const stop = new AbortController();
  const cancelled = browser.readScreen(windowId, "room", "next", stop.signal);
  await receive();
  stop.abort();
  await assert.rejects(cancelled, /cancelled/);
  await assert.rejects(browser.readScreen("missing", "room", "first"), /disconnected/);
});

test("no screen request without shared context, vision support and current bot permission", async (t) => {
  const store = new Store(":memory:");
  t.after(() => store.close());
  let requests = 0;
  const read = async () => { requests++; return { data: {} }; };
  const bot = store.saveBot({ name: "Test", objective: "", scope: "", appIds: ["room"] });
  const chat = store.createConversation("Test", "session", bot.id);
  const call = (mode: "anthropic" | "deepseek") =>
    createWorkspace(store, () => [room], { mode, model: "fixture" }, undefined, read)
      .toolHandler("session", "app_screen", {}) as Promise<{error: string}>;
  const noView = store.startRun(chat.id, "Hello", "device", "window");
  assert.match((await call("anthropic")).error, /No app view/);
  store.finishRun(noView.id, "completed");
  store.startRun(chat.id, "Look", "device", "window", undefined, { appId: room.id, viewToken: "first" });
  assert.match((await call("deepseek")).error, /model cannot view images/);
  store.saveBot({ ...bot, appIds: [] }, bot.id);
  assert.match((await call("anthropic")).error, /outside the bot/);
  assert.equal(requests, 0);
});
