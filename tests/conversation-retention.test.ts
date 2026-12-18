import test from "node:test";
import assert from "node:assert/strict";
import { Store } from "../server/store.ts";
import { createWorkspace } from "../server/app.ts";
import { addConversationPins, conversationsData } from "../server/conversation-retention.ts";
import { browserHistoryData } from "../server/browser-history.ts";
import { addStoredData } from "../server/stored-data.ts";

const day = 24 * 60 * 60 * 1000;

function setup() {
  const store = new Store(":memory:");
  const deleted: string[] = [];
  const workspace = createWorkspace(store, () => [], { mode: "fixture", model: "fixture" });
  workspace.setHarness({
    complete: async () => "",
    async createSession() { return "unused"; }, async deleteSession(id) { deleted.push(id); },
    async prompt() {}, async inspect() { return { status: "idle", messages: [] }; }, async interrupt() {},
  });
  addConversationPins(workspace.app, store);
  const clean = addStoredData(workspace.app, store,
    [conversationsData(store, () => void workspace.purgeTrash()), browserHistoryData(store)]);
  const send = async (method: string, path: string, body?: unknown) => {
    const reply = await workspace.app.request(path, {
      method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body),
    });
    await workspace.purgeTrash(); // waits for a purge the request started
    return reply;
  };
  const limits = async (body: object) => (await send("PUT", "/api/stored-data/conversations", body)).json();
  /** A conversation whose one message was sent now. */
  const chat = (title: string, png?: Uint8Array) => {
    const conversation = store.createConversation(title, `${title} session`);
    const run = store.startRun(conversation.id, title, "device", "tab", undefined, undefined, png);
    store.finishRun(run.id, "completed");
    return conversation;
  };
  const titles = () => store.conversations().map((item) => item.title);
  return { store, deleted, clean, send, limits, chat, titles };
}

test("auto-clean deletes old and surplus conversations at once, keeping pinned and recently used ones", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-01T00:00:00Z") });
  const s = setup();
  const old = s.chat("Old", new Uint8Array(1000));
  const reused = s.chat("Reused");
  const pinned = s.chat("Pinned");
  assert.equal((await s.send("PUT", `/api/conversations/${pinned.id}/pinned`, { pinned: true })).status, 204);
  t.mock.timers.tick(50 * day);
  s.store.finishRun(s.store.startRun(reused.id, "Back again", "device", "tab").id, "completed");
  t.mock.timers.tick(10 * day);
  const fresh = s.chat("New");
  assert.deepEqual(s.titles(), ["Pinned", "New", "Reused", "Old"]);
  const bytes = new Map(s.store.conversationItems().map((item) => [item.id, item.bytes]));
  assert.ok(bytes.get(old.id)! - bytes.get(fresh.id)! >= 1000, "The screenshot counts in the size");

  // Off until the user chooses; then deleted only once the user has agreed.
  const [row] = await (await s.send("GET", "/api/stored-data")).json();
  assert.deepEqual([row.id, row.items, row.autoCleanDays, row.autoCleanKeep], ["conversations", 3, null, null]);
  assert.deepEqual(await s.limits({ autoCleanDays: 30 }), { saved: false, older: 1 });
  assert.deepEqual(await s.limits({ autoCleanDays: 30, deleteOlder: true }), { saved: true, older: 1 });
  assert.deepEqual(s.titles(), ["Pinned", "New", "Reused"]);
  assert.deepEqual(s.deleted, ["Old session"]);
  assert.deepEqual(s.store.trash(), [], "Nothing waits in Trash");

  // Keep the newest one: pinned conversations are kept on top of it.
  assert.deepEqual(await s.limits({ autoCleanKeep: 1, deleteOlder: true }), { saved: true, older: 1 });
  assert.deepEqual(s.titles(), ["Pinned", "New"]);
  // A limit left out of a change keeps its value; the count limit is only for conversations.
  await s.limits({ autoCleanDays: null });
  assert.equal((await (await s.send("GET", "/api/stored-data")).json())[0].autoCleanKeep, 1);
  assert.equal((await s.send("PUT", "/api/stored-data/browser-history", { autoCleanKeep: 5 })).status, 400);
  assert.equal((await s.send("PUT", "/api/stored-data/conversations", { autoCleanKeep: 0 })).status, 400);
  // A conversation past the count until the next clean needs no agreement
  // for a change that would not delete more.
  t.mock.timers.tick(1000);
  s.chat("Extra");
  assert.deepEqual(await s.limits({ autoCleanDays: 30 }), { saved: true, older: 0 });
  assert.deepEqual(s.titles(), ["Pinned", "Extra"]);

  // The hourly clean finds a conversation once its age passes the limit.
  await s.limits({ autoCleanDays: 30, autoCleanKeep: null });
  t.mock.timers.tick(31 * day);
  s.clean();
  await s.send("GET", "/api/trash");
  assert.deepEqual(s.titles(), ["Pinned"]);
});

test("clearing conversations keeps pinned ones and any with a running reply", async () => {
  const s = setup();
  const pinned = s.chat("Pinned");
  s.chat("Done");
  const busy = s.store.createConversation("Busy", "busy session");
  const run = s.store.startRun(busy.id, "Still answering", "device", "tab");
  await s.send("PUT", `/api/conversations/${pinned.id}/pinned`, { pinned: true });
  assert.equal((await s.send("DELETE", "/api/stored-data/conversations")).status, 204);
  assert.deepEqual(s.titles(), ["Pinned", "Busy"]);
  s.store.finishRun(run.id, "completed");
  await s.send("PUT", `/api/conversations/${pinned.id}/pinned`, { pinned: false });
  await s.send("DELETE", "/api/stored-data/conversations");
  assert.deepEqual(s.titles(), []);

  assert.equal((await s.send("PUT", `/api/conversations/${pinned.id}/pinned`, { pinned: true })).status, 404);
  assert.equal((await s.send("PUT", `/api/conversations/${busy.id}/pinned`, { pinned: "yes" })).status, 400);
});
