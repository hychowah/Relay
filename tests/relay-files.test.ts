import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { HttpIntegration } from "../server/integrations/http.ts";
import { createWorkspace, type RegisteredApp } from "../server/app.ts";
import type { Screenshot } from "../server/harness.ts";
import { Store } from "../server/store.ts";

const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=";
const jpeg = Uint8Array.of(255, 216, 255, 224, 0, 16, 74, 70, 73, 70, 0, 1, 2, 3);

// A stub app: notes.draft records the arguments it receives; notes.snap returns a PNG.
async function stubApp() {
  const calls: { operation: string; arguments: Record<string, any> }[] = [];
  const server = createServer(async (request, response) => {
    const url = new URL(request.url!, "http://stub");
    const json = (body: unknown) => response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(body));
    if (url.pathname === "/_relay/manifest")
      json({ version: 2, id: "notes", name: "Notes", description: "Stub", view: { path: "/_relay/view" } });
    else if (url.pathname === "/_relay/operations") json({ operations: ["notes.draft", "notes.snap"].map((name) =>
      ({ name, description: name, inputSchema: { type: "object" } })) });
    else if (url.pathname === "/_relay/call") {
      let text = "";
      for await (const part of request) text += part;
      const call = JSON.parse(text);
      calls.push(call);
      const result = call.operation === "notes.snap" ? { data: { snapped: true }, image: { mimeType: "image/png", base64: png } } : { data: { saved: true } };
      response.writeHead(200, { "Content-Type": "application/x-ndjson" }).end(JSON.stringify({ type: "result", result }) + "\n");
    } else response.writeHead(404).end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const integration = new HttpIntegration({ id: "notes", name: "Notes",
    serverUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, browserUrl: "https://notes.test" });
  return { calls, integration, close: () => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }) };
}

async function setup(provider: Parameters<typeof createWorkspace>[2] = { mode: "anthropic", model: "fixture" }) {
  const app = await stubApp();
  const store = new Store(":memory:");
  const browser: RegisteredApp = { id: "browser", name: "Browser", description: "Fixture", integration: {
    call: async () => ({ data: { name: "photo.jpg" }, image: { mimeType: "image/png", base64: png },
      file: { name: "photo.jpg", mimeType: "image/jpeg", bytes: jpeg } }) } };
  const workspace = createWorkspace(store, () => [browser, { id: "notes", name: "Notes", description: "Stub", protocolVersion: 2, integration: app.integration }],
    provider);
  const prompts: (Screenshot | undefined)[] = [];
  workspace.setHarness({ complete: async () => "", deleteSession: async () => {}, createSession: async () => "session",
    prompt: async (_session, _text, _context, _appContext, _effort, image) => { prompts.push(image); },
    inspect: async () => ({ status: "running", messages: [] }), interrupt: async () => {} });
  const call = (appId: string, operation: string, args: Record<string, unknown>) =>
    workspace.toolHandler("session", "app_call", { appId, operation, arguments: args }) as Promise<Record<string, any>>;
  return { app, store, workspace, prompts, call, async close() { await workspace.close(); store.close(); await app.close(); } };
}

const send = (workspace: ReturnType<typeof createWorkspace>, path: string, body: unknown) =>
  workspace.app.request(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

test("an app call carries a Browser copy, another app's result image and a screenshot by relayFile id", async () => {
  const { app, store, workspace, prompts, call, close } = await setup();
  try {
    const { id } = await (await send(workspace, "/api/conversations", {})).json();
    const sent = await send(workspace, `/api/conversations/${id}/messages`,
      { text: "Add this to a note", deviceId: "mac", tabId: "tab", capture: { appId: "notes", png } });
    assert.equal(sent.status, 202);
    await new Promise((resolve) => setTimeout(resolve, 10));
    const screenshot = prompts[0]!;
    assert.equal(screenshot.relayFile, store.snapshot(id)!.messages[0].id, "The agent learns the screenshot's id");

    const copy = await call("browser", "browser.copyImage", {});
    const snap = await call("notes", "notes.snap", {});
    const [copyTool, snapTool] = store.snapshot(id)!.tools;
    assert.equal(copy.relayFile, copyTool.id);
    assert.equal(snap.relayFile, snapTool.id);
    assert.equal(snapTool.output && (snapTool.output as any).relayFile, snapTool.id, "The record keeps the id too");
    assert.deepEqual(copyTool.file, { name: "photo.jpg", mimeType: "image/jpeg" }, "A Browser copy still shows in the chat");
    assert.equal(snapTool.file, undefined, "An app's result image stays out of the chat");

    const answer = await call("notes", "notes.draft", { front: "Cat", images: [
      { relayFile: copy.relayFile }, { relayFile: snap.relayFile }, { relayFile: screenshot.relayFile }] });
    assert.deepEqual(answer.data, { saved: true });
    const received = app.calls.at(-1)!.arguments;
    assert.equal(received.front, "Cat");
    assert.deepEqual(received.images.map(({ name, mimeType }: Record<string, string>) => ({ name, mimeType })), [
      { name: "photo.jpg", mimeType: "image/jpeg" }, { name: "image.png", mimeType: "image/png" }, { name: "screenshot.png", mimeType: "image/png" }]);
    assert.deepEqual(new Uint8Array(Buffer.from(received.images[0].base64, "base64")), jpeg, "The app gets the copied file's bytes");
    assert.equal(received.images[1].base64, png);
    assert.equal(received.images[2].base64, png);
    assert.ok(!JSON.stringify(store.snapshot(id)!.tools[2].input).includes(png), "The record keeps the id, not the bytes");
  } finally {
    await close();
  }
});

test("an unknown relayFile id, or one from another chat, fails the call before the app is called", async () => {
  const { app, store, workspace, call, close } = await setup();
  try {
    const other = store.createConversation("Other", "other-session");
    store.startRun(other.id, "Copy", "mac", "tab");
    const foreign = await workspace.toolHandler("other-session", "app_call",
      { appId: "browser", operation: "browser.copyImage", arguments: {} }) as Record<string, string>;
    const conversation = store.createConversation("Notes", "session");
    store.startRun(conversation.id, "Draft", "mac", "tab");
    for (const relayFile of ["missing", foreign.relayFile, 7]) {
      const answer = await call("notes", "notes.draft", { image: { relayFile } });
      assert.match(answer.error, /no image with relayFile/);
    }
    assert.equal(app.calls.length, 0);
  } finally {
    await close();
  }
});

test("a screenshot goes to deepseek-flash, and for deepseek-v4-pro nothing is sent and the user is told what to choose", async () => {
  for (const [model, takes] of [["deepseek-flash", true], ["deepseek-v4-pro", false]] as const) {
    const { workspace, prompts, close } = await setup({ mode: "deepseek", model });
    try {
      assert.equal((await (await workspace.app.request("/api/config")).json()).provider.supportsImageInput, takes, model);
      const { id } = await (await send(workspace, "/api/conversations", {})).json();
      const sent = await send(workspace, `/api/conversations/${id}/messages`, { text: "What is this?", deviceId: "mac", tabId: "tab", capture: { appId: "notes", png } });
      await new Promise((resolve) => setTimeout(resolve, 10));
      assert.deepEqual([sent.status, prompts.map((image) => image?.png)], takes ? [202, [png]] : [400, []], model);
      if (!takes) assert.match(await sent.text(), /This model takes no pictures\. Choose deepseek-flash, Claude or OpenAI/);
    } finally { await close(); }
  }
});
