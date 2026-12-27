import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Store } from "../server/store.ts";
import type { MemoryValue, Message } from "../shared/types.ts";
import { inside } from "./fixtures/memory-inside.ts";

const botInput = (name: string) => ({ name, objective: "Help research", scope: "Saved reports", appIds: ["research"] });
const message = (id: string, text: string, role: Message["role"] = "user"): Message => ({
  id, text, role, createdAt: new Date().toISOString(),
});
/** A conversation with no bot and no project. */
const nobody = { botId: null, projectId: null };
/** What the user said on a day. */
const said = (content: string, day: string, extra: Partial<MemoryValue> = {}): MemoryValue =>
  ({ content, origin: "stated", words: content, statedAt: `${day}T09:00:00.000Z`, ...extra });

test("messages from before each had a project are in the one their conversation had", async () => {
  const directory = await mkdtemp(join(tmpdir(), "relay-memory-")), path = join(directory, "relay.sqlite");
  const legacy = new DatabaseSync(path);
  legacy.exec(`
    CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT NOT NULL, created_at TEXT NOT NULL,
      page TEXT NOT NULL DEFAULT '', page_version INTEGER NOT NULL DEFAULT 0, suggestion TEXT);
    CREATE TABLE conversations (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, title TEXT NOT NULL, created_at TEXT NOT NULL, project_id TEXT REFERENCES projects(id));
    CREATE TABLE messages (id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL REFERENCES conversations(id), data TEXT NOT NULL);
    INSERT INTO projects (id, name, created_at) VALUES ('hand', 'Hand', '2026-12-26'), ('arm', 'Arm', '2026-12-26');
    INSERT INTO conversations VALUES ('old', 'session-old', 'Earlier chat', '2026-12-26', 'hand');
  `);
  legacy.prepare("INSERT INTO messages VALUES (?, ?, ?)").run("m", "old", JSON.stringify(message("m", "The palm is rubber")));
  legacy.close();
  const store = new Store(path);
  try {
    store.setChatProject("old", null);
    const reader = { conversationId: store.createConversation("New", "session-new").id };
    assert.deepEqual(["hand", "arm"].map((projectId) => store.searchHistory({ ...reader, projectId }, "palm").length), [1, 0]);
  } finally {
    store.close();
    await rm(directory, { recursive: true });
  }
});

test("legacy records migrate additively and bot memory, forwards and checkpoint survive reopening", async () => {
  const directory = await mkdtemp(join(tmpdir(), "relay-memory-"));
  const path = join(directory, "relay.sqlite");
  const legacy = new DatabaseSync(path);
  legacy.exec(`
    CREATE TABLE conversations (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, title TEXT NOT NULL, created_at TEXT NOT NULL);
    CREATE TABLE messages (id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL REFERENCES conversations(id), data TEXT NOT NULL);
    INSERT INTO conversations VALUES ('old', 'session-old', 'Earlier chat', '2026-11-01');
  `);
  const original = message("old-message", "Remember the earlier detail");
  legacy.prepare("INSERT INTO messages VALUES (?, ?, ?)").run(original.id, "old", JSON.stringify(original));
  legacy.close();
  let store = new Store(path);
  try {
    assert.equal(store.conversation("old")!.botId, null);
    assert.equal(store.sessionId("old"), "session-old");
    assert.deepEqual(store.snapshot("old")!.messages, [original]);
    const bot = store.saveBot(botInput("Research"));
    const conversation = store.createConversation("Bot chat", "bot-session", bot.id);
    store.message(conversation.id, message("preference", "Use tables"));
    const memory = inside(store).memory.save({ botId: bot.id, key: "format" }, { ...said("Use tables", "2026-12-01"), sourceConversationId: conversation.id, sourceMessageId: "preference" });
    const forgotten = inside(store).memory.save({ botId: bot.id, key: "earlier-goal" }, said("An obsolete goal", "2026-12-01"));
    inside(store).memory.forget(forgotten.id);
    const search = store.startTool(store.startRun(conversation.id, "Which goal?", "device", "tab").id, "memory_search", {});
    store.finishTool(search.id, [{ id: forgotten.id, scope: "bot", key: "earlier-goal", content: "An obsolete goal" }]);
    const forward = store.addForward("old", conversation.id, "Follow up this research");
    const checkpoint = store.saveCheckpoint(conversation.id, "Compare the remaining reports");
    store.close();
    store = new Store(path);
    assert.deepEqual(store.bot(bot.id), bot);
    assert.deepEqual(inside(store).memory.list(bot.id), [{ ...memory, createdAt: memory.savedAt, planned: [], earlier: [] }]);
    assert.deepEqual(inside(store).memory.forgottenKeys(conversation), ["earlier-goal"]);
    const snapshot = store.snapshot(conversation.id)!;
    assert.deepEqual(snapshot.forwards, [forward]);
    assert.deepEqual(snapshot.checkpoint, checkpoint);
    assert.deepEqual(snapshot.tools[0].output, [{ id: forgotten.id, scope: "bot", key: "earlier-goal", forgotten: true }], "Forgotten before records were cleared");
    assert.equal(snapshot.conversation.botId, bot.id);
    assert.deepEqual(store.readHistory({ conversationId: conversation.id }, "old").messages, [original]);
    assert.equal(store.createConversation("New normal chat", "normal-session").botId, null);
  } finally {
    store.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("history stays within a bot or normal-chat scope and direct forwards grant only captured messages", () => {
  const store = new Store(":memory:");
  try {
    const botA = store.saveBot(botInput("A"));
    const botB = store.saveBot(botInput("B"));
    const normal = store.createConversation("Normal", "normal");
    const otherNormal = store.createConversation("Other normal", "other-normal");
    const a = store.createConversation("Bot A", "a", botA.id);
    const aSibling = store.createConversation("Bot A sibling", "a-sibling", botA.id);
    const b = store.createConversation("Bot B", "b", botB.id);
    store.message(normal.id, message("normal", "common normal detail"));
    store.message(otherNormal.id, message("other-normal", "common other detail"));
    store.message(a.id, message("a", "common A secret"));
    store.message(aSibling.id, message("a-sibling", "common A sibling"));
    store.message(b.id, message("b", "common B secret"));
    assert.deepEqual(store.searchHistory({ conversationId: a.id }, "common").map((match) => match.message.id).sort(), ["a", "a-sibling"]);
    assert.deepEqual(store.searchHistory({ conversationId: normal.id }, "common").map((match) => match.message.id).sort(), ["normal", "other-normal"]);
    assert.throws(() => store.readHistory({ conversationId: a.id }, b.id), /outside this scope/);
    assert.throws(() => store.readHistory({ conversationId: a.id }, normal.id), /outside this scope/);

    // A -> normal -> B must not grant B access to A.
    store.addForward(a.id, normal.id);
    const grant = store.addForward(normal.id, b.id, "Use this existing situation");
    assert.deepEqual(grant.messageIds, ["normal"]);
    store.message(normal.id, message("later", "common future private detail"));
    assert.deepEqual(store.readHistory({ conversationId: b.id }, normal.id).messages.map((item) => item.id), ["normal"]);
    assert.equal(store.historyMessage({ conversationId: b.id }, normal.id, "normal")!.text, "common normal detail");
    assert.equal(store.historyMessage({ conversationId: b.id }, normal.id, "later"), undefined);
    assert.deepEqual(store.searchHistory({ conversationId: b.id }, "common").map((match) => match.message.id).sort(), ["b", "normal"]);
    assert.throws(() => store.readHistory({ conversationId: b.id }, a.id), /outside this scope/);
    assert.equal(store.historyMessage({ conversationId: b.id }, a.id, "a"), undefined);
    assert.throws(() => store.readHistory({ conversationId: b.id }, otherNormal.id), /outside this scope/);
    assert.equal(store.searchHistory({ conversationId: b.id }, "future").length, 0);
    assert.deepEqual(store.conversations("B secret").map((conversation) => conversation.id), [b.id]);
    assert.deepEqual(store.conversations("Bot A sibling").map((conversation) => conversation.id), [aSibling.id]);

    for (let index = 0; index < 12; index++) store.message(a.id, message(`page-${index}`, `Page ${index}`));
    const first = store.readHistory({ conversationId: aSibling.id }, a.id, 0, 10);
    assert.equal(first.total, 13);
    assert.equal(first.messages.length, 10);
    assert.equal(first.nextOffset, 10);
    const second = store.readHistory({ conversationId: aSibling.id }, a.id, first.nextOffset, 10);
    assert.equal(second.messages.length, 3);
    assert.equal(second.nextOffset, undefined);
  } finally {
    store.close();
  }
});

test("memories saved before values had a history keep every record, and stay corrected and forgotten", async () => {
  const directory = await mkdtemp(join(tmpdir(), "relay-memory-"));
  const path = join(directory, "relay.sqlite");
  new Store(path).close();
  const legacy = new DatabaseSync(path);
  const row = (id: string, key: string, extra: object) => legacy.prepare("INSERT INTO memories VALUES (?, NULL, ?, ?)").run(id, key,
    JSON.stringify({ id, botId: null, key, content: `Old ${key}`, createdAt: "2026-11-01T00:00:00.000Z", updatedAt: "2026-11-03T00:00:00.000Z", ...extra }));
  try {
    legacy.exec(`
      DROP TABLE memory_versions; DROP TABLE memories; DROP TABLE forgotten_memories;
      CREATE TABLE memories (id TEXT PRIMARY KEY, bot_id TEXT REFERENCES bots(id), key TEXT NOT NULL, data TEXT NOT NULL);
      CREATE UNIQUE INDEX memory_scope_key ON memories (COALESCE(bot_id, ''), key);
      CREATE TABLE forgotten_memories (scope TEXT NOT NULL, key TEXT NOT NULL, PRIMARY KEY (scope, key));
      INSERT INTO forgotten_memories VALUES ('', 'tone');
      INSERT INTO conversations (id, session_id, title, created_at) VALUES ('chat', 'session', 'Chat', '2026-11-02');
    `);
    legacy.prepare("INSERT INTO messages (id, conversation_id, data) VALUES (?, ?, ?)").run("m", "chat", JSON.stringify({ ...message("m", "Use mm"), createdAt: "2026-11-02T00:00:00.000Z" }));
    row("agent", "units", { userEdited: false, sourceConversationId: "chat", sourceMessageId: "m" });
    row("edited", "format", { userEdited: true, sourceConversationId: "chat", sourceMessageId: "m" });
    legacy.close();
    for (let opened = 0; opened < 2; opened++) {
      const store = new Store(path);
      const [units, format] = inside(store).memory.list();
      assert.deepEqual([units.id, units.content, units.origin, units.statedAt, units.sourceMessageId, units.words],
        ["agent", "Old units", "stated", "2026-11-02T00:00:00.000Z", "m", undefined]);
      assert.deepEqual([format.id, format.content, format.origin, format.statedAt, format.createdAt],
        ["edited", "Old format", "hand edit", "2026-11-03T00:00:00.000Z", "2026-11-01T00:00:00.000Z"]);
      assert.deepEqual(inside(store).memory.forgottenKeys(nobody), ["tone"]);
      assert.throws(() => inside(store).memory.save({ botId: null, key: "tone" }, said("Formal", "2026-12-01", { origin: "inferred" })), /forgot/);
      store.close();
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("records from before projects stay as they were, and one key can then stand in each project", async () => {
  const directory = await mkdtemp(join(tmpdir(), "relay-memory-"));
  const path = join(directory, "relay.sqlite");
  new Store(path).close();
  const legacy = new DatabaseSync(path);
  legacy.exec(`
    DROP TABLE memory_versions; DROP TABLE run_memories; DROP TABLE memories; DROP TABLE conversations; DROP TABLE projects;
    CREATE TABLE conversations (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, title TEXT NOT NULL, created_at TEXT NOT NULL);
    CREATE TABLE memories (id TEXT PRIMARY KEY, bot_id TEXT REFERENCES bots(id), key TEXT NOT NULL,
      applies_to TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL DEFAULT '');
    CREATE UNIQUE INDEX memory_name ON memories (COALESCE(bot_id, ''), key, applies_to);
    CREATE TABLE memory_versions (id TEXT PRIMARY KEY, memory_id TEXT NOT NULL REFERENCES memories(id) ON DELETE CASCADE, data TEXT NOT NULL);
    CREATE TABLE run_memories (run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE, model TEXT NOT NULL, versions TEXT NOT NULL,
      characters INTEGER NOT NULL, left_out INTEGER NOT NULL, steps INTEGER NOT NULL);
    INSERT INTO conversations VALUES ('chat', 'session', 'Chat', '2026-12-25');
    INSERT INTO runs VALUES ('run', 'chat', 'completed', '{"id":"run"}');
    INSERT INTO run_memories VALUES ('run', 'model', '["v1"]', 10, 0, 2);
    INSERT INTO memories VALUES ('old', NULL, 'housing', '', '2026-12-25');
    INSERT INTO forgotten_memories VALUES ('', 'tone', '2026-12-25');
  `);
  legacy.prepare("INSERT INTO memory_versions VALUES ('v1', 'old', ?)").run(JSON.stringify({ versionId: "v1", savedAt: "2026-12-25", ...said("18 mm", "2026-12-25") }));
  legacy.close();
  const store = new Store(path);
  try {
    assert.deepEqual(inside(store).memory.list().map(({ id, projectId, content }) => [id, projectId, content]), [["old", null, "18 mm"]]);
    assert.deepEqual([inside(store).memory.forgottenKeys(nobody), store.conversation("chat")!.projectId], [["tone"], null]);
    assert.deepEqual(inside(store).memory.given("run").map(({ steps, at }) => [steps, at]), [[2, null]], "Nobody knows when");
    for (const name of ["Arm", "Hand"]) {
      const { id: projectId } = inside(store).projects.create(name);
      inside(store).memory.save({ projectId, key: "housing" }, said(`${name}: 20 mm`, "2026-12-26"));
      assert.deepEqual(inside(store).memory.visible({ botId: null, projectId }).map((memory) => memory.content), [`${name}: 20 mm`, "18 mm"]);
    }
    assert.deepEqual(inside(store).memory.visible(nobody).map((memory) => memory.content), ["18 mm"]);
  } finally {
    store.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("the user's newest statement stands however late it is saved, over hand edits and forgets too", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-10T09:00:00Z") });
  const store = new Store(":memory:");
  try {
    const units = { botId: null, key: " Drawing   Units " };
    const now = () => inside(store).memory.list().map((memory) => memory.content);
    inside(store).memory.save(units, said("Use mm.", "2026-12-05"));
    assert.throws(() => inside(store).memory.save(units, said("Use inches.", "2026-12-04")), /newer/, "A late check of an older message");
    assert.deepEqual(now(), ["Use mm."]);

    inside(store).memory.save(units, { content: "Use inches.", origin: "hand edit", statedAt: "2026-12-06T09:00:00.000Z" });
    assert.throws(() => inside(store).memory.save(units, said("Use cm.", "2026-12-09", { origin: "inferred" })), /plainer/, "The agent's guess");
    const corrected = inside(store).memory.save(units, said("Actually use mm.", "2026-12-07"));
    assert.deepEqual(now(), ["Actually use mm."]);
    assert.deepEqual(inside(store).memory.list()[0].earlier.map((version) => version.content), ["Use inches.", "Use mm."]);

    inside(store).memory.undo(corrected.versionId);
    assert.deepEqual(now(), ["Use inches."], "Undo brings the earlier value back");
    assert.deepEqual(inside(store).memory.forgottenKeys(nobody), []);

    inside(store).memory.forget(corrected.id);
    assert.deepEqual([now(), inside(store).memory.forgottenKeys(nobody)], [[], ["drawing units"]]);
    assert.throws(() => inside(store).memory.save(units, said("Use mm.", "2026-12-09")), /forgot/, "Said before the forget");
    assert.throws(() => inside(store).memory.save(units, said("Use mm.", "2026-12-11", { origin: "inferred" })), /forgot/);
    const again = inside(store).memory.save(units, said("Use mm.", "2026-12-11"));
    assert.deepEqual([now(), inside(store).memory.forgottenKeys(nobody)], [["Use mm."], []]);
    assert.deepEqual(inside(store).memory.list()[0].earlier, [], "Forgetting removed the earlier values");
    inside(store).memory.undo(again.versionId);
    assert.deepEqual([now(), inside(store).memory.forgottenKeys(nobody)], [[], ["drawing units"]]);
  } finally {
    store.close();
  }
});

test("an exception, a planned value and a reopened decision stand beside or in place of the general value", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-10T12:00:00Z") });
  const store = new Store(":memory:");
  try {
    const limit = { botId: null, key: "housing limit" };
    const stands = () => inside(store).memory.list().map((memory) => [memory.appliesTo, memory.content, memory.planned.map((version) => version.content)]);
    inside(store).memory.save(limit, said("18 mm", "2026-12-01"));
    inside(store).memory.save({ ...limit, appliesTo: "Bench prototype" }, said("20 mm", "2026-12-02"));
    assert.deepEqual(stands(), [["", "18 mm", []], ["bench prototype", "20 mm", []]]);

    inside(store).memory.save(limit, said("20 mm", "2026-12-03", { appliesFrom: "the next prototype" }));
    inside(store).memory.save(limit, said("17 mm", "2026-12-04"));
    assert.deepEqual(stands()[0], ["", "17 mm", ["20 mm"]], "The value in use changes, the plan stays");
    inside(store).memory.save(limit, said("20 mm now", "2026-12-05", { endsPlans: true }));
    assert.deepEqual(stands()[0], ["", "20 mm now", []]);

    inside(store).memory.save(limit, said("22 mm", "2026-12-06", { appliesFrom: "2026-12-20" }));
    inside(store).memory.save(limit, said("24 mm", "2026-12-06", { appliesFrom: "2026-12-30" }));
    assert.deepEqual(stands()[0], ["", "20 mm now", ["22 mm", "24 mm"]]);
    t.mock.timers.setTime(Date.parse("2026-12-21T12:00:00Z"));
    assert.deepEqual(stands()[0], ["", "22 mm", ["24 mm"]], "Its date came");
    inside(store).memory.save(limit, said("Stay with 22 mm", "2026-12-21", { endsPlans: true }));
    t.mock.timers.setTime(Date.parse("2026-12-31T12:00:00Z"));
    assert.deepEqual(stands()[0], ["", "Stay with 22 mm", []], "An ended plan does not start on its date");

    inside(store).memory.save(limit, said("Undecided again; it was 22 mm.", "2026-12-31", { open: true }));
    assert.equal(inside(store).memory.list()[0].open, true);
    inside(store).memory.save({ botId: null, key: "motor" }, said("Order the larger one", "2026-12-31", { appliesFrom: "the budget is approved" }));
    assert.deepEqual(stands()[2], ["", "Order the larger one", []], "A planned value with nothing before it");
    inside(store).memory.save({ botId: null, key: "motor" }, said("Order two", "2027-01-01", { appliesFrom: "The budget  is approved" }));
    assert.deepEqual(stands()[2], ["", "Order two", []], "The same plan in other letters");

    inside(store).memory.save({ botId: null, key: "seal" }, said("Uses rubber", "2026-12-01", { origin: "inferred" }));
    inside(store).memory.save({ botId: null, key: "seal" }, said("Use silicone", "2026-12-02", { appliesFrom: "the next prototype" }));
    assert.deepEqual(stands()[3], ["", "Uses rubber", ["Use silicone"]], "A plan leaves an inferred current value until then");
  } finally {
    store.close();
  }
});

test("a value for a date starts on the user's own day, and what they say that morning still replaces it", (t) => {
  const zone = process.env.TZ;
  process.env.TZ = "Asia/Tokyo";
  t.after(() => { if (zone === undefined) delete process.env.TZ; else process.env.TZ = zone; });
  // 07:00 on 20 December in Tokyo, still the 19th in UTC.
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-19T22:00:00Z") });
  const store = new Store(":memory:");
  try {
    const limit = { botId: null, key: "housing limit" };
    inside(store).memory.save(limit, said("18 mm", "2026-12-01"));
    inside(store).memory.save(limit, said("22 mm", "2026-12-10", { appliesFrom: "2026-12-20" }));
    assert.equal(inside(store).memory.list()[0].content, "22 mm");
    inside(store).memory.save(limit, { content: "19 mm", origin: "stated", statedAt: new Date().toISOString() });
    assert.equal(inside(store).memory.list()[0].content, "19 mm");
  } finally {
    store.close();
  }
});

test("each run records the memory values its model steps were given and when, and loses them with the conversation", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-10T09:00:00Z") });
  const store = new Store(":memory:");
  try {
    const chat = store.createConversation("Chat", "session");
    const run = store.startRun(chat.id, "Hello", "device", "tab");
    for (const [versionIds, leftOut] of [[["a"], 1], [["a"], 1], [["a"], 2], [["a", "b"], 1]] as const) {
      inside(store).memory.recordGiven(run.id, "model", { versionIds: [...versionIds], characters: 10, leftOut });
      t.mock.timers.tick(1000);
    }
    const at = (...seconds: number[]) => seconds.map((second) => `2026-12-10T09:00:0${second}.000Z`);
    const given = { model: "model", characters: 10, leftOut: 1, projectId: null, pageVersion: null };
    const removed = (versionId: string) => ({ versionId, removed: true });
    assert.deepEqual(inside(store).memory.given(run.id), [
      { ...given, steps: 2, at: at(0, 1), memories: [removed("a")] }, { ...given, leftOut: 2, steps: 1, at: at(2), memories: [removed("a")] },
      { ...given, steps: 1, at: at(3), memories: [removed("a"), removed("b")] },
    ]);
    store.deleteConversation(chat.id);
    assert.deepEqual(inside(store).memory.given(run.id), []);
  } finally {
    store.close();
  }
});
