import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { createWorkspace, type AgentHarness } from "../server/app.ts";
import { addMemories, agentMemories } from "../server/memories.ts";
import { Store } from "../server/store.ts";
import type { Inspection } from "../server/harness.ts";
import type { Memory, SavedMemory, Snapshot } from "../shared/types.ts";

async function until(condition: () => boolean) {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (condition()) return;
    await delay(20);
  }
  assert.fail("Expected state did not arrive.");
}

// A chat whose agent replies at once, and whose after-reply check answers with `check`.
function setup(t: TestContext, check: (prompt: string) => Promise<string>) {
  const store = new Store(":memory:");
  const workspace = createWorkspace(store, () => [], { mode: "fixture", model: "fixture" });
  addMemories(workspace.app, store);
  const states = new Map<string, Inspection>();
  const checks: string[] = [];
  let agentCalls: [tool: string, input: Record<string, unknown>] | undefined;
  const harness: AgentHarness = {
    async createSession() {
      const id = `session-${states.size + 1}`;
      states.set(id, { messages: [], status: "idle" });
      return id;
    },
    async deleteSession() {},
    async prompt(sessionId) {
      if (agentCalls) await workspace.toolHandler(sessionId, ...agentCalls);
      states.get(sessionId)!.messages.push({ id: `reply-${sessionId}`, role: "assistant", text: "Done.", createdAt: new Date().toISOString() });
    },
    async inspect(sessionId) { return states.get(sessionId)!; },
    async interrupt() {},
    async complete(prompt) { checks.push(prompt); return check(prompt); },
  };
  workspace.setHarness(harness);
  t.after(async () => { await workspace.close(); store.close(); });
  const request = (path: string, method = "GET", body?: unknown) => workspace.app.request(path, {
    method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body),
  });
  const snapshot = async (id: string) => await (await request(`/api/conversations/${id}`)).json() as Snapshot;
  return {
    checks, request, snapshot, store,
    agentWillCall(tool: string, input: Record<string, unknown>) { agentCalls = [tool, input]; },
    async chat(text: string) {
      const { id } = await (await request("/api/conversations", "POST", {})).json();
      assert.equal((await request(`/api/conversations/${id}/messages`, "POST", { text, deviceId: "desktop", tabId: "chat" })).status, 202);
      await until(() => !store.activeRun(id) && !store.snapshot(id)!.runs.some((run) => run.status === "running"));
      // close waits for the reply's task; these fake checks settle at once,
      // before close aborts them.
      await workspace.close().catch(() => {});
      return snapshot(id);
    },
  };
}

const proposal = (entries: unknown[]) => JSON.stringify({ memories: entries });

test("the after-reply check saves a stated preference as the agent's own save, citing the message", async (t) => {
  const { chat, checks, request, snapshot } = setup(t, async () => "```json\n" + proposal([{ scope: "shared", key: "Answer length",
    content: "Prefers short answers.", words: "i prefer   SHORT answers" }]) + "\n```");
  const after = await chat("Thanks for that. I prefer short answers.");
  assert.equal(checks.length, 1);
  assert.match(checks[0], /I prefer short answers\./);
  assert.equal(after.runs[0].status, "completed");
  const [record] = after.tools;
  assert.equal(record.name, "memory_save");
  assert.equal(record.status, "completed");
  const memory = record.output as SavedMemory;
  assert.equal(memory.key, "answer length");
  assert.equal(memory.content, "Prefers short answers.");
  assert.equal(memory.sourceMessageId, after.messages.find((message) => message.role === "user")!.id);
  assert.deepEqual([memory.origin, memory.words, memory.statedAt], ["stated", "i prefer   SHORT answers", after.runs[0].startedAt]);
  assert.deepEqual(after.memoryVersions, { [memory.versionId]: "stands" });
  assert.deepEqual(after.memoryIds, [memory.id]);
  await request(`/api/memories/${memory.id}`, "DELETE");
  assert.deepEqual((await snapshot(after.conversation.id)).memoryIds, []);
});

test("the check is skipped when the agent already saved or forgot during the reply", async (t) => {
  for (const tool of ["memory_save", "memory_forget"]) {
    const { chat, checks, agentWillCall, request } = setup(t, async () => proposal([]));
    const { id } = await (await request("/api/memories", "POST", { key: "editor", content: "Uses Vim." })).json();
    agentWillCall(tool, { id, scope: "shared", key: "tone", content: "Plain English.", words: "plain English" });
    const after = await chat("Always use plain English, and forget my editor.");
    assert.deepEqual([checks.length, after.tools.map((record) => record.status)], [0, ["completed"]]);
  }
});

test("the check saves what is said again under other conditions, and a hand edit keeps a plan's", async (t) => {
  const { request, store } = setup(t, async () => "");
  const chat = store.createConversation("Chat", "session"), memories = agentMemories(store);
  const check = async (text: string, entry: Record<string, unknown>) => {
    const run = store.startRun(chat.id, text, "desktop", "chat");
    await memories.afterReply(run, store.snapshot(chat.id)!.messages.at(-1)!,
      async () => proposal([{ scope: "shared", key: "Motor（D4）", content: "Use the larger motor.", words: "use the larger motor", ...entry }]),
      new AbortController().signal);
    store.finishRun(run.id, "completed");
    await delay(2);
    return store.snapshot(chat.id)!.tools.filter((tool) => tool.runId === run.id).length;
  };
  const planned = { appliesFrom: "the budget is approved" };
  assert.equal(await check("Once the budget is approved, use the larger motor.", planned), 1);
  assert.equal(await check("As I said, use the larger motor once we have the money.", planned), 0, "Already planned");
  await request(`/api/memories/${store.memory.list()[0].id}`, "POST", { content: "Use the larger motor." });
  assert.equal(store.memory.list()[0].appliesFrom, "the budget is approved", "An edit does not start the plan");
  await delay(2);
  assert.equal(await check("The budget is approved: use the larger motor.", { endsPlans: true }), 1);
  const [motor] = store.memory.list();
  assert.deepEqual([motor.content, motor.appliesFrom, motor.planned], ["Use the larger motor.", undefined, []]);
});

test("a failing or unreadable check saves nothing and leaves the reply completed", async (t) => {
  for (const [answer, warnings] of [[async () => { throw new Error("provider down"); }, 1], [async () => "not json", 0],
    [async () => proposal([{ scope: "shared", key: "tone", content: "Plain.", words: "plain English" }, { scope: "team" }]), 0],
    [async () => proposal([{ scope: "shared", key: "editor", content: "Uses Vim.", words: "I use Vim" }]), 0],
  ] as const) {
    const { chat } = setup(t, answer);
    const warn = t.mock.method(console, "warn", () => {});
    const after = await chat("Always use plain English.");
    assert.equal(after.runs[0].status, "completed");
    assert.deepEqual([after.tools, after.memoryIds], [[], []]);
    assert.equal(warn.mock.callCount(), warnings);
    warn.mock.restore();
  }
});

test("the check never re-creates what the user forgot after the message", async (t) => {
  let during = async () => {};
  const { chat, request } = setup(t, async () => {
    await during();
    return proposal([{ scope: "shared", key: "tone", content: "Plain English.", words: "always use plain English" }]);
  });
  const save = async () => await (await request("/api/memories", "POST", { key: "tone", content: "Formal." })).json() as SavedMemory;
  during = async () => { await request(`/api/memories/${(await save()).id}`, "DELETE"); };
  const forgotten = await chat("Please always use plain English.");
  assert.deepEqual([forgotten.tools, forgotten.memoryIds], [[], []]);
});

test("a forgotten or hand-edited memory changes when the user states it again", async (t) => {
  const { chat, request } = setup(t, async () => proposal([
    { scope: "shared", key: "tone", content: "Plain English.", words: "always use plain English" },
  ]));
  const { id } = await (await request("/api/memories", "POST", { key: "tone", content: "Formal." })).json() as SavedMemory;
  await delay(2);
  const after = await chat("Please always use plain English.");
  assert.deepEqual(after.memoryIds, [id]);
  const [memory] = await (await request("/api/memories")).json();
  assert.deepEqual([memory.content, memory.earlier[0].content], ["Plain English.", "Formal."]);
  assert.equal((await request(`/api/memories/versions/${memory.versionId}`, "DELETE")).status, 200);
  assert.equal((await (await request("/api/memories")).json())[0].content, "Formal.");
});

test("what the check may save: an exception and a plan keep their conditions, and it is told how to read a question", async (t) => {
  const { chat, checks, request } = setup(t, async () => proposal([
    { scope: "shared", key: "housing limit", content: "20 mm is fine.", words: "20 mm is fine for the bench prototype only", appliesTo: "bench prototype" },
    { scope: "shared", key: "housing limit", content: "Use 22 mm.", words: "From the next prototype, use 22 mm", appliesFrom: "the next prototype" },
  ]));
  await request("/api/memories", "POST", { key: "housing limit", content: "18 mm." });
  await delay(2);
  await chat("20 mm is fine for the bench prototype only. From the next prototype, use 22 mm.");
  assert.match(checks[0], /"Could we use 20 mm\?" A question: save nothing/);
  assert.match(checks[0], /"key":"housing limit","content":"18 mm\."/);
  const memories = await (await request("/api/memories")).json();
  assert.deepEqual(memories.map((memory: Memory) => [memory.appliesTo, memory.content, memory.planned.map((version) => version.appliesFrom)]),
    [["", "18 mm.", ["the next prototype"]], ["bench prototype", "20 mm is fine.", []]]);
});

test("the agent is given useful fields only, up to the limit, and told how many are left out", async (t) => {
  const store = new Store(":memory:");
  t.after(() => store.close());
  const chat = store.createConversation("Chat", "session");
  const memories = agentMemories(store);
  const say = (index: number, content: string) => store.memory.save({ botId: null, key: `memory ${index}` },
    { content, origin: "stated", words: content, statedAt: new Date(Date.UTC(2026, 10, 1, 12, index)).toISOString() });
  for (let index = 0; index < 78; index++) say(index, "x".repeat(90));
  const { memories: given, characters, leftOut } = memories.given(chat.id);
  assert.deepEqual([given.length, leftOut], [78, 0], "The 78 memories that once overran the limit");
  assert.ok(characters <= 24_000);
  assert.deepEqual(Object.keys(given[0]), ["id", "scope", "key", "content", "stated"]);
  assert.equal(given[0].key, "memory 77", "Newest first");
  for (let index = 78; index < 100; index++) say(index, "y".repeat(1000));
  const full = memories.given(chat.id);
  assert.equal(full.memories.length + full.leftOut, 100);
  assert.ok(full.leftOut > 0 && full.characters <= 24_000);
});

test("the agent searches a memory's history and takes back a wrong save", async (t) => {
  const store = new Store(":memory:");
  t.after(() => store.close());
  const chat = store.createConversation("Chat", "session");
  const memories = agentMemories(store);
  const say = (id: string, text: string, content: string, minute: number) => memories.save(chat.id,
    { id, text, createdAt: `2026-12-01T09:0${minute}:00.000Z` }, { scope: "shared", key: "housing limit", content, words: text });
  say("first", "Use 18 mm for the housing", "18 mm", 1);
  const { id } = say("second", "Make it 20 mm, the motor grew", "20 mm", 2);
  const [found] = memories.search(chat.id, "why housing limit");
  assert.deepEqual([found.content, found.words, found.earlier[0].content, found.earlier[0].sourceMessageId],
    ["20 mm", "Make it 20 mm, the motor grew", "18 mm", "first"]);
  const asked = "2026-12-01T09:03:00.000Z";
  store.memory.save({ botId: null, key: "housing limit" }, { content: "19 mm", origin: "hand edit", statedAt: "2026-12-01T09:02:30.000Z" });
  assert.deepEqual(memories.forget(chat.id, { id, wrongSave: true }, asked), { takenBack: "20 mm", key: "housing limit", now: "19 mm" },
    "The user's own edit stays");
  assert.deepEqual(memories.forget(chat.id, { id }, asked), { forgotten: true, key: "housing limit" });
  assert.deepEqual(memories.search(chat.id, ""), []);
  assert.throws(() => say("second", "Make it 20 mm, the motor grew", "20 mm", 2), /forgot/);
  say("third", "Forget the housing limit; it is 21 mm", "21 mm", 3);
  assert.equal(memories.search(chat.id, "")[0].content, "21 mm", "The message that asked to forget may say the new value");
});
