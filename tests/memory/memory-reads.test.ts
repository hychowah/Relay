import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test, { type TestContext } from "node:test";
import { createWorkspace } from "../../server/app.ts";
import { stepNamed } from "../../server/run-steps.ts";
import { Store } from "../../server/store.ts";
import { addWrongAnswers } from "../../server/wrong-answers.ts";
import type { SavedMemory } from "../../shared/types.ts";

function setup(t: TestContext, store = new Store(":memory:")) {
  t.after(() => store.close());
  const workspace = createWorkspace(store, () => [], { mode: "fixture", model: "model" });
  workspace.app.route("/", store.memory.routes());
  addWrongAnswers(workspace.app, store);
  const request = async (method: string, path: string, body?: object) => {
    const response = await workspace.app.request(path, { method, headers: { "Content-Type": "application/json" }, body: body && JSON.stringify(body) });
    assert.ok(response.ok, await response.clone().text());
    return response.status === 204 ? undefined : response.json();
  };
  return {
    store, request,
    /** What the agent asks for before each request to the model. Gives the name of the step. */
    step: (session: string) => workspace.agentContext(session)!.step,
    tool: (session: string, step: string | undefined, name: string, input: object, messageId?: string) => workspace.toolHandler(session, name, input, { step, messageId }) as Promise<any>,
    byHand: (key: string, content: string, owner = {}) => request("POST", "/api/memories", { key, content, ...owner }) as Promise<SavedMemory>,
    /** Relay runs with this model from now on. */
    use: (model: string) => { store.releases.use({ provider: "deepseek", model, effort: "default", prompt: "" }, store.memory.describe()); return store.releases.current()!; },
  };
}

test("each step names what it was given and in which state, also when that is the same twice, and each tool call its step", async (t) => {
  const { store, step, tool, byHand, use } = setup(t), release = use("deepseek-flash");
  const chat = store.createConversation("Chat", "session"), limit = await byHand("housing limit", "18 mm");
  const run = store.startRun(chat.id, "The cover is 3 mm", "device", "tab");
  const names = [step("session"), step("session")];
  const saved = await tool("session", names[1], "memory_save", { scope: "shared", key: "cover", content: "3 mm", words: "The cover is 3 mm" }, "first text");
  names.push(step("session"));
  await tool("session", names[2], "memory_search", { query: "housing" });
  await tool("session", names[2], "history_search", { query: "housing" });
  await tool("session", "another run/7", "memory_search", { query: "cover" }, "another text");
  store.steps.completed(run.id, "last text");
  store.finishRun(run.id, "completed");

  assert.deepEqual(names.map((name) => stepNamed(name)), [1, 2, 3].map((step) => ({ runId: run.id, step })));
  const { reads, saves, missing } = store.memory.record(run.id);
  const ids = (values: Array<{ versionId: string }>) => values.map(({ versionId }) => versionId);
  assert.deepEqual(reads.map(({ step, path, position, returned, memories, leftOut }) => [step, path, position, returned, ids(memories), leftOut]), [
    [1, "context", 2, [limit.versionId], [limit.versionId], []],
    [2, "context", 2, [limit.versionId], [limit.versionId], []],
    [3, "context", 3, [saved.versionId, limit.versionId], [saved.versionId, limit.versionId], []],
    [3, "memory_search", 3, [limit.versionId], [limit.versionId], []],
    [null, "memory_search", 3, [saved.versionId], [saved.versionId], []],
  ]);
  assert.ok(reads.every(({ at, releaseId }) => at && releaseId === release));
  assert.deepEqual(saves.map(({ value, position, releaseId, ended }) => [value.versionId, position, releaseId, ended]), [[saved.versionId, 3, release, null]]);
  assert.deepEqual(missing, []);
  const { tools } = store.snapshot(chat.id)!;
  assert.deepEqual(tools.map(({ name, step, seq }) => [name, step, seq]),
    [["memory_save", 2, 2], ["memory_search", 3, 3], ["history_search", 3, 3], ["memory_search", undefined, 3]]);
  assert.equal(reads[3].toolId, tools[1].id);
  assert.deepEqual(store.steps.of(run.id).map(({ step, seq, delivered, messageId }) => [step, seq, delivered, messageId]),
    [[1, 2, null, null], [2, 2, null, "first text"], [3, 3, null, "last text"]]);
});

test("a step names the memories that did not fit", async (t) => {
  const { store, step, byHand } = setup(t), chat = store.createConversation("Chat", "session");
  const all: string[] = [];
  for (let index = 0; index < 13; index++) all.push((await byHand(`memory ${index}`, "x".repeat(2000))).versionId);
  const run = store.startRun(chat.id, "Hello", "device", "tab");
  step("session");
  const [{ returned, memories, leftOut, characters }] = store.memory.record(run.id).reads;
  const given = memories.map(({ versionId }) => versionId);
  assert.deepEqual([returned!.toSorted(), returned!.filter((id) => !given.includes(id)), [...given, ...leftOut as string[]].toSorted()], [all.toSorted(), leftOut, all.toSorted()]);
  assert.ok((leftOut as string[]).length > 0 && characters <= 24_000);
});

test("a save names the release of its run after the model is switched, and a check that runs again later names its own", async (t) => {
  const { store, step, tool, use, request } = setup(t), chat = store.createConversation("Chat", "session");
  const { id: hand } = await request("POST", "/api/projects", { name: "Hand" }) as { id: string };
  const words = "The cover is 3 mm", save = JSON.stringify({ memories: [{ scope: "project", project: "Hand", key: "cover", content: "3 mm", words }] });
  const first = use("deepseek-flash"), run = store.startRun(chat.id, words, "device", "tab");
  assert.deepEqual([store.run(run.id)!.releaseId, store.run(run.id)!.effort], [first, "default"]);
  const saved = await tool("session", step("session"), "memory_save", { scope: "shared", key: "screws", content: words, words });
  store.finishRun(run.id, "completed");

  const second = use("deepseek-v4-pro");
  assert.notEqual(second, first);
  await request("DELETE", `/api/memories/versions/${saved.versionId}`);
  store.memory.correct(run.id, hand);
  await store.memory.afterReply(run.id, async () => save, new AbortController().signal, true);
  const { reads, saves } = store.memory.record(run.id);
  assert.deepEqual(reads.map(({ step, path, releaseId }) => [step, path, releaseId]), [[1, "context", first], [null, "check", second]]);
  assert.deepEqual(saves.map(({ value, releaseId, ended }) => [value.versionId === saved.versionId, releaseId, ended?.how]), [[true, first, "undone"], [false, second, undefined]]);
  assert.equal(store.releases.manifest(first)!.model, "deepseek-flash");
});

test("a deleted chat takes its readings along in the same transaction, and neither refers to a table of the other", async (t) => {
  const { store, step, byHand } = setup(t), db = store["db"];
  await byHand("housing limit", "18 mm");
  const [chat, other] = ["session", "other"].map((session) => store.createConversation(session, session));
  const [run, stays] = [chat, other].map(({ id }) => store.startRun(id, "Hello", "device", "tab"));
  step("session");
  step("other");
  const count = (id: string) => [store.memory.record(id).reads.length, store.steps.of(id).length];
  assert.throws(() => store.transaction(() => { store.deleteConversation(chat.id); throw new Error("stop"); }), /stop/);
  assert.deepEqual(count(run.id), [1, 1]);
  store.deleteConversation(chat.id);
  assert.deepEqual([count(run.id), count(stays.id)], [[0, 0], [1, 1]]);

  const own = (table: unknown) => /^(memor|ended_memories|forgotten_memories|project)/.test(table as string);
  for (const { name } of db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table'").all())
    for (const key of db.prepare(`PRAGMA foreign_key_list(${name})`).all()) assert.equal(own(key.table), own(name), `${name} refers to ${key.table}`);
});

test("what an older release recorded of its steps is carried over, also when it runs again in between, and Marked wrong shows the same", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "relay-reads-")), path = join(directory, "relay.sqlite");
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const old = new Store(path), chat = old.createConversation("Chat", "session"), gone = old.createConversation("Gone", "gone");
  const [run, goneRun] = [chat, gone].map(({ id }) => old.startRun(id, "What is the limit?", "device", "tab"));
  old.steps.begin(goneRun.id, 1);
  old.memory.context({ runId: goneRun.id, step: 1 });
  old.message(chat.id, { id: "answer", role: "assistant", text: "20 mm", createdAt: new Date().toISOString() });
  old.finishRun(run.id, "completed");
  old.evaluation.flag(chat.id, "answer", "user", "");
  old.close();
  /** As a release from before this one leaves it: its own table, and a chat it deleted. */
  const olderRelease = (work: (db: DatabaseSync) => void) => {
    const db = new DatabaseSync(path);
    db.exec(`PRAGMA foreign_keys = ON;
      CREATE TABLE IF NOT EXISTS run_memories (run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE, model TEXT NOT NULL, versions TEXT NOT NULL,
        characters INTEGER NOT NULL, left_out INTEGER NOT NULL, steps INTEGER NOT NULL, page_version INTEGER, project_id TEXT, times TEXT)`);
    work(db);
    db.close();
  };
  olderRelease((db) => {
    const add = db.prepare("INSERT INTO run_memories VALUES (?, 'old-model', ?, 10, ?, ?, 0, NULL, ?)");
    add.run(run.id, '["v1"]', 0, 2, '["2026-12-26T09:00:00.000Z","2026-12-26T09:00:01.000Z"]');
    add.run(run.id, '["v1","v2"]', 3, 2, null);
    db.exec(`DELETE FROM messages WHERE conversation_id = '${gone.id}'; DELETE FROM runs WHERE conversation_id = '${gone.id}'; DELETE FROM conversations WHERE id = '${gone.id}'`);
  });
  const one = new Store(path);
  assert.equal(one["db"].prepare("SELECT * FROM memory_reads").all().length, 4, "Without that of the deleted chat");
  one.close();
  olderRelease((db) => db.prepare("INSERT INTO run_memories VALUES (?, 'old-model', '[]', 0, 0, 1, 0, NULL, '[\"2026-12-26T10:00:00.000Z\"]')").run(run.id));

  const { store, request } = setup(t, new Store(path));
  const { reads, saves, missing } = store.memory.record(run.id);
  assert.deepEqual(reads.map(({ step, path, position, releaseId, leftOut, returned }) => [step, path, position, releaseId, leftOut, returned]), [
    ...Array(2).fill([null, null, null, null, 0, ["v1"]]), ...Array(2).fill([null, null, null, null, 3, null]), [null, null, null, null, 0, []]]);
  assert.deepEqual([saves, missing], [[], ["steps", "saves"]]);
  assert.deepEqual(store.steps.of(run.id), []);
  await store.memory.afterReply(run.id, async () => '{"memories":[{"scope":"shared","key":"limit","content":"Asked","words":"What is the limit?"}]}', new AbortController().signal, true);
  const again = store.memory.record(run.id);
  assert.deepEqual([again.reads.at(-1)!.path, again.saves.length, again.missing], ["check", 1, ["steps", "saves"]], "A check that runs again tells nothing of the steps");
  const [{ given }] = await request("GET", "/api/wrong-answers") as Array<{ given: object[] }>;
  const removed = (versionId: string) => ({ versionId, removed: true }), same = { model: "old-model", page: null };
  assert.deepEqual(given, [
    { ...same, memories: [removed("v1")], characters: 10, leftOut: 0, steps: 2, at: ["2026-12-26T09:00:00.000Z", "2026-12-26T09:00:01.000Z"] },
    { ...same, memories: [removed("v1"), removed("v2")], characters: 10, leftOut: 3, steps: 2, at: "not recorded" },
    { ...same, memories: [], characters: 0, leftOut: 0, steps: 1, at: ["2026-12-26T10:00:00.000Z"] },
  ]);
  assert.equal(store["db"].prepare("SELECT 1 FROM sqlite_schema WHERE name = 'run_memories'").get(), undefined);
});
