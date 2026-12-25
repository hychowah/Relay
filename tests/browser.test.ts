import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { resolve } from "node:path";
import { serve } from "@hono/node-server";
import { WebSocket } from "ws";
import { createWorkspace } from "../server/app.ts";
import { createBrowser } from "../server/browser.ts";
import { Harness } from "../server/harness.ts";
import { createKeyGate } from "../server/key-gate.ts";
import { startProviderGateway } from "../server/provider-gateway.ts";
import { createPublicWeb, freeSend } from "../server/public-web.ts";
import { Store } from "../server/store.ts";
import { startKeyGate } from "./fixtures/key-gate.ts";
import { found, page, startParallel } from "./fixtures/parallel.ts";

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

test("the Browser's published search and page read reach Parallel as its own tools' arguments, without a client", async (t) => {
  const parallel = await startParallel(({ name }) => name === "web_search" ? found(page("https://example.com/r", "Rated 4 Nm"))
    : { data: { results: [page("https://example.com/r", "Rated 4 Nm", { full_content: "# Whole page" })], errors: [] } });
  const browser = createBrowser(createPublicWeb({ requireNetwork: async () => {}, send: freeSend(parallel.origin) }));
  t.after(async () => { browser.close(); await parallel.close(); });
  const { instructions, operations } = await browser.app.integration.discover!();
  const schema = (name: string) => operations.find((operation) => operation.name === name)!.inputSchema as
    { properties: Record<string, unknown>; required: string[] };
  assert.deepEqual([Object.keys(schema("browser.search").properties), schema("browser.search").required],
    [["objective", "queries"], ["objective", "queries"]]);
  assert.deepEqual([Object.keys(schema("browser.readUrl").properties), schema("browser.readUrl").required],
    [["url", "question", "fullText", "offset"], ["url"]]);
  assert.match(instructions!, /go to Parallel/);

  const call = (operation: string, args: Record<string, unknown>) => browser.app.integration.call!(operation, args, {});
  const url = "https://example.com/r";
  assert.deepEqual((await call("browser.search", { objective: "Rated torque", queries: ["motor torque"] })).data,
    { results: [{ title: `Page at ${url}`, url, text: "Rated 4 Nm" }] });
  await call("browser.search", { objective: "Rated torque", queries: "motor torque" });
  await call("browser.readUrl", { url, question: "Rated torque?" });
  assert.deepEqual((await call("browser.readUrl", { url, fullText: true })).data, { title: `Page at ${url}`, url, text: "# Whole page" });
  await assert.rejects(call("browser.search", { query: "motor torque" }), /objective.*one to three related queries/);
  await assert.rejects(call("browser.readUrl", { url: "file:///etc/passwd" }), /public HTTP or HTTPS/);
  assert.deepEqual(parallel.calls.map(({ name, arguments: args }) => [name, args]), [
    ...Array(2).fill(["web_search", { objective: "Rated torque", search_queries: ["motor torque"] }]),
    ["web_fetch", { urls: [url], objective: "Rated torque?" }],
    ["web_fetch", { urls: [url], full_content: true }],
  ]);
});

test("a question reaches a cited answer through the agent, its evidence is there for a follow-up, and a bot without the Browser sends nothing",
  { timeout: 30_000 }, async (t) => {
  await mkdir(resolve("tmp"), { recursive: true });
  const dir = await mkdtemp(resolve("tmp/web-search-"));
  const url = "https://example.com/ro100";
  const parallel = await startParallel(() => found(page(url, "Standard: rated 4 Nm, 2000 rpm; peak 12 Nm.")));
  const browser = createBrowser(createPublicWeb({ requireNetwork: async () => {}, send: freeSend(parallel.origin) }));

  // The scripted model searches when it has no evidence yet, then answers from the tool result it was sent.
  const search = { appId: "browser", operation: "browser.search",
    arguments: { objective: "Rated torque of the RO100 KV55 Standard", queries: ["RO100 KV55 Standard torque"] } };
  const keyGate = await startKeyGate(async (request, response) => {
    let raw = "";
    for await (const part of request) raw += part;
    const { messages, tools, model } = JSON.parse(raw);
    const evidence = messages.findLast((message: { role: string }) => message.role === "tool");
    const question = JSON.stringify(messages.findLast((message: { role: string }) => message.role === "user").content);
    const source = evidence && JSON.parse(evidence.content).data?.results?.[0];
    const text = !source ? "I could not check this." :
      `${question.includes("speed") ? /\d+ rpm/.exec(source.text) : /\d+ Nm/.exec(source.text)} ([${source.title}](${source.url}))`;
    response.writeHead(200, { "Content-Type": "text/event-stream" });
    const chunk = (delta: object, finish: string | null = null) => response.write(`data: ${JSON.stringify({ id: "chat", object: "chat.completion.chunk",
      created: 1, model, choices: [{ index: 0, delta, finish_reason: finish }],
      ...(finish ? { usage: { prompt_tokens: 20, completion_tokens: 12, total_tokens: 32 } } : {}) })}\n\n`);
    const name = tools?.find((tool: { function: { name: string } }) => tool.function.name.endsWith("app_call"))?.function.name;
    if (!evidence && name) chunk({ role: "assistant", tool_calls: [{ index: 0, id: "call_1", type: "function", function: { name, arguments: JSON.stringify(search) } }] });
    else chunk({ role: "assistant", content: text });
    chunk({}, !evidence && name ? "tool_calls" : "stop");
    response.end("data: [DONE]\n\n");
  });
  const gateway = await startProviderGateway("deepseek", createKeyGate(keyGate.dataDir, keyGate.url));
  const store = new Store(":memory:");
  const notes = { id: "notes", name: "Notes", description: "Synthetic app", integration: {} };
  const workspace = createWorkspace(store, () => [browser.app, notes], { mode: "deepseek", model: "deepseek-flash" });
  let harness: Harness | undefined;
  t.after(async () => {
    await workspace.close(); await harness?.close(); await gateway.close(); await keyGate.close();
    browser.close(); await parallel.close(); store.close();
    await rm(dir, { recursive: true, force: true });
  });
  harness = await Harness.start({ dataDir: dir, mode: "deepseek", model: "deepseek-flash", gateway: { url: gateway.url, token: gateway.token },
    toolHandler: workspace.toolHandler, contextHandler: workspace.agentContext });
  workspace.setHarness(harness);
  const post = async (path: string, body: unknown) => (await workspace.app.request(path, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })).json();
  const ask = async (id: string, text: string) => {
    await post(`/api/conversations/${id}/messages`, { text, deviceId: "device", tabId: "tab" });
    while (store.activeRun(id)) await new Promise((wait) => setTimeout(wait, 50));
    return store.snapshot(id)!;
  };

  const chat = await post("/api/conversations", {});
  let saved = await ask(chat.id, "What is the RO100 KV55 Standard rated torque?");
  assert.equal(saved.messages.at(-1)!.text, `4 Nm ([Page at ${url}](${url}))`);
  assert.deepEqual(parallel.calls.map((call) => call.arguments),
    [{ objective: search.arguments.objective, search_queries: search.arguments.queries }]);
  saved = await ask(chat.id, "What speed?");
  assert.equal(saved.messages.at(-1)!.text, `2000 rpm ([Page at ${url}](${url}))`);
  assert.equal(parallel.calls.length, 1, "The first answer's evidence was still in the model's context");

  const bot = await post("/api/bots", { name: "Notes helper", objective: "Help with notes", scope: "Notes", appIds: ["notes"] });
  const botChat = await post("/api/conversations", { botId: bot.id });
  saved = await ask(botChat.id, "What is the RO100 KV55 Standard rated torque?");
  assert.equal(saved.messages.at(-1)!.text, "I could not check this.");
  assert.match(JSON.stringify(saved.tools[0].output), /outside the bot's scope/);
  assert.equal(parallel.calls.length, 1, "A bot without the Browser sends no search");
});
