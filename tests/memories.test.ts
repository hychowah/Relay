import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { createWorkspace, type AgentHarness } from "../server/app.ts";
import { addMemories, agentMemories } from "../server/memories.ts";
import { type SavedRun, Store } from "../server/store.ts";
import type { Inspection } from "../server/harness.ts";
import type { Memory, SavedMemory, Snapshot } from "../shared/types.ts";

async function until(condition: () => boolean) {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (condition()) return;
    await delay(20);
  }
  assert.fail("Expected state did not arrive.");
}

type AgentCall = [tool: string, input: Record<string, unknown>];

/** A run of a conversation outside any project, as the memory rules read it. */
const runOf = (conversationId: string, startedAt = "") => ({ conversationId, startedAt }) as SavedRun;

// A chat whose agent replies at once, and whose after-reply check answers with `check`.
function setup(t: TestContext, check: (prompt: string) => Promise<string>) {
  const store = new Store(":memory:");
  const workspace = createWorkspace(store, () => [], { mode: "fixture", model: "fixture" });
  addMemories(workspace.app, store);
  const states = new Map<string, Inspection>();
  const checks: string[] = [];
  let agentCalls: Array<AgentCall | (() => Promise<unknown>)> = [];
  const harness: AgentHarness = {
    async createSession() {
      const id = `session-${states.size + 1}`;
      states.set(id, { messages: [], status: "idle" });
      return id;
    },
    async deleteSession() {},
    async prompt(sessionId) {
      for (const call of agentCalls) await (typeof call === "function" ? call() : workspace.toolHandler(sessionId, ...call));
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
    /** What happens during the next reply: the agent's calls, and what the user does meanwhile. */
    agentWillCall(...calls: typeof agentCalls) { agentCalls = calls; },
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
  assert.deepEqual(after.runs[0].memoryChecks!.map((check) => check.outcome), ["saved"]);
  await request(`/api/memories/${memory.id}`, "DELETE");
  assert.deepEqual((await snapshot(after.conversation.id)).memoryIds, []);
});

test("the check is skipped when the agent already saved or forgot during the reply", async (t) => {
  for (const tool of ["memory_save", "memory_forget"]) {
    const { chat, checks, agentWillCall, request } = setup(t, async () => proposal([]));
    const { id } = await (await request("/api/memories", "POST", { key: "editor", content: "Uses Vim." })).json();
    agentWillCall([tool, { id, scope: "shared", key: "tone", content: "Plain English.", words: "plain English" }]);
    const after = await chat("Always use plain English, and forget my editor.");
    assert.deepEqual([checks.length, after.tools.map((record) => record.status), after.runs[0].memoryChecks!.map((check) => check.outcome)],
      [0, ["completed"], ["skipped"]]);
  }
});

test("the check still runs when a save the agent tried was refused and not made good, unless it was also asked to forget", async (t) => {
  const call = (words: string, more = {}): AgentCall => ["memory_save", { scope: "shared", key: "tone", content: "Plain English.", words, ...more }];
  const refused = call("plain words"), saved = call("plain English");
  for (const [calls, outcome] of [
    [[refused], "saved"],
    [[refused, saved], "skipped"],
    [[saved, call("plain words", { key: "editor" })], "saved"],
    [[saved, call("plain words", { appliesTo: "letters" })], "saved"],
    [[refused, ["memory_forget", { id: "none" }]], "skipped"],
  ] as Array<[AgentCall[], string]>) {
    const { chat, checks, agentWillCall, store } = setup(t, async () => proposal([
      { scope: "shared", key: "tone", content: "Use plain English.", words: "plain English" },
      { scope: "shared", key: "editor", content: "Uses Vim.", words: "I use Vim" }]));
    agentWillCall(...calls);
    const after = await chat("Always use plain English. I use Vim.");
    assert.deepEqual([checks.length, after.runs[0].memoryChecks!.map((check) => check.outcome)], [outcome === "saved" ? 1 : 0, [outcome]]);
    if (outcome === "saved") assert.deepEqual(store.memory.list().map((memory) => [memory.key, memory.earlier.length]).sort(),
      [["editor", 0], ["tone", 0]], "Each once, whoever saved it");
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
  assert.equal(await check("Would we use the larger motor then?", { ...planned, inferred: true }), 0, "The agent's own reading of it");
  assert.equal(await check("As I said, use the larger motor once we have the money.", planned), 1);
  const between = new Date(Date.parse(store.snapshot(chat.id)!.runs.at(-1)!.startedAt) - 1).toISOString();
  assert.throws(() => memories.save(runOf(chat.id), { id: "late", text: "the smaller one", createdAt: between },
    { scope: "shared", key: "Motor（D4）", content: "Use the smaller motor.", words: "the smaller one", ...planned }), /newer/, "Said before that, saved after it");
  await request(`/api/memories/${store.memory.list()[0].id}`, "POST", { content: "Use the larger motor." });
  assert.equal(store.memory.list()[0].appliesFrom, "the budget is approved", "An edit does not start the plan");
  await delay(2);
  assert.equal(await check("The budget is approved: use the larger motor.", { endsPlans: true }), 1);
  const [motor] = store.memory.list();
  assert.deepEqual([motor.content, motor.appliesFrom, motor.planned], ["Use the larger motor.", undefined, []]);
});

test("a check that saves nothing leaves the reply completed and says how it ended", async (t) => {
  for (const [answer, warnings, outcome, refused] of [[async () => { throw new Error("provider down"); }, 1, "failed"], [async () => "not json", 0, "failed"],
    [async () => { throw new Error("aborted"); }, 1, "timed out"],
    [async () => proposal([]), 0, "nothing"],
    [async () => proposal([{ scope: "shared", key: "tone", content: "Plain.", words: "plain English" }, { scope: "team" }]), 0, "failed"],
    [async () => proposal([{ scope: "shared", key: "editor", content: "Uses Vim.", words: "I use Vim" }]), 0, "refused", /copied exactly/],
  ] as const) {
    const late = outcome === "timed out" ? t.mock.method(AbortSignal, "timeout", () => AbortSignal.abort()) : undefined;
    const { chat } = setup(t, answer);
    const warn = t.mock.method(console, "warn", () => {});
    const after = await chat("Always use plain English.");
    assert.equal(after.runs[0].status, "completed");
    assert.deepEqual([after.tools, after.memoryIds], [[], []]);
    assert.equal(warn.mock.callCount(), warnings);
    warn.mock.restore();
    late?.mock.restore();
    const [check, ...more] = after.runs[0].memoryChecks!;
    assert.deepEqual([check.outcome, check.refused?.length, more], [outcome, refused && 1, []]);
    if (refused) assert.match(check.refused![0], refused);
    assert.ok(after.runs[0].finishedAt! <= check.startedAt && check.startedAt <= check.endedAt);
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

test("the check never saves again what the user took back during the reply or the check", async (t) => {
  for (const during of ["reply", "check"]) {
    const takeBack = () => request(`/api/memories/versions/${store.memory.list()[0].versionId}`, "DELETE");
    const { chat, checks, agentWillCall, request, store } = setup(t, async () => {
      if (during === "check") await takeBack();
      return proposal([{ scope: "shared", key: "tone", content: "Use plain English.", words: "plain English" }]);
    });
    await request("/api/memories", "POST", { key: "tone", content: "Formal." });
    await delay(2);
    agentWillCall(["memory_save", { scope: "shared", key: "tone", content: "Plain English.", words: "plain English" }],
      ["memory_save", { scope: "shared", key: "editor", content: "Uses Vim.", words: "uses Vim" }],
      async () => { if (during === "reply") await takeBack(); });
    await chat("Always use plain English. I use Vim.");
    assert.deepEqual([checks.length, store.memory.list().map((memory) => memory.content)], [1, ["Formal."]], during);
  }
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
  const { memories: given, characters, leftOut } = memories.given(runOf(chat.id));
  assert.deepEqual([given.length, leftOut], [78, 0], "The 78 memories that once overran the limit");
  assert.ok(characters <= 24_000);
  assert.deepEqual(Object.keys(given[0]), ["id", "scope", "key", "content", "stated"]);
  assert.equal(given[0].key, "memory 77", "Newest first");
  for (let index = 78; index < 100; index++) say(index, "y".repeat(1000));
  const full = memories.given(runOf(chat.id));
  assert.equal(full.memories.length + full.leftOut, 100);
  assert.ok(full.leftOut > 0 && full.characters <= 24_000);
});

test("the agent searches a memory's history and takes back a wrong save", async (t) => {
  const store = new Store(":memory:");
  t.after(() => store.close());
  const chat = store.createConversation("Chat", "session");
  const memories = agentMemories(store);
  const say = (id: string, text: string, content: string, minute: number) => memories.save(runOf(chat.id),
    { id, text, createdAt: `2026-12-01T09:0${minute}:00.000Z` }, { scope: "shared", key: "housing limit", content, words: text });
  say("first", "Use 18 mm for the housing", "18 mm", 1);
  const { id } = say("second", "Make it 20 mm, the motor grew", "20 mm", 2);
  const [found] = memories.search(runOf(chat.id), "why housing limit");
  assert.deepEqual([found.content, found.words, found.earlier[0].content, found.earlier[0].sourceMessageId],
    ["20 mm", "Make it 20 mm, the motor grew", "18 mm", "first"]);
  const asked = "2026-12-01T09:03:00.000Z";
  store.memory.save({ botId: null, key: "housing limit" }, { content: "19 mm", origin: "hand edit", statedAt: "2026-12-01T09:02:30.000Z" });
  assert.deepEqual(memories.forget(runOf(chat.id, asked), { id, wrongSave: true }), { takenBack: "20 mm", key: "housing limit", now: "19 mm" },
    "The user's own edit stays");
  assert.deepEqual(memories.forget(runOf(chat.id, asked), { id }), { forgotten: true, key: "housing limit" });
  assert.deepEqual(memories.search(runOf(chat.id), ""), []);
  assert.throws(() => say("second", "Make it 20 mm, the motor grew", "20 mm", 2), /forgot/);
  say("third", "Forget the housing limit; it is 21 mm", "21 mm", 3);
  assert.equal(memories.search(runOf(chat.id), "")[0].content, "21 mm", "The message that asked to forget may say the new value");
  const corrected = say("fourth", "I was only asking, the limit is 22 mm", "22 mm", 4), takeBack = { id: corrected.id, wrongSave: true };
  assert.deepEqual(memories.forget(runOf(chat.id, corrected.statedAt), takeBack), { takenBack: "21 mm", key: "housing limit", now: "22 mm" },
    "So may the message that takes one back");
  assert.throws(() => memories.forget(runOf(chat.id, corrected.statedAt), takeBack), /in or after this message/);
});

test("a request to forget reaches only what was said before it, and clears that from the records of past runs", async (t) => {
  const { request, snapshot, store } = setup(t, async () => "");
  const memories = agentMemories(store), key = "answer length";
  const chat = store.createConversation("Chat", "session"), other = store.createConversation("Other", "other");
  const at = (minute: number) => `2026-12-01T09:0${minute}:00.000Z`;
  /** One reply, in which the agent calls a memory tool. */
  const call = (id: string, name: string, input: Record<string, unknown>, act: () => unknown) => {
    const run = store.startRun(id, "Hello", "desktop", "chat"), tool = store.startTool(run.id, name, input);
    let output: unknown;
    try { output = act(); } catch (error) { output = { error: (error as Error).message }; }
    store.finishTool(tool.id, output);
    store.finishRun(run.id, "completed");
    return output as SavedMemory;
  };
  const say = (id: string, content: string, minute: number, extra = {}) => {
    const input = { scope: "shared", key, content, words: content, ...extra };
    const saved = call(id, "memory_save", input, () => memories.save(runOf(id), { id: "message", text: content, createdAt: at(minute) }, input));
    call(id, "memory_search", {}, () => memories.search(runOf(id), ""));
    return saved;
  };
  const forget = (input: Record<string, unknown>, minute: number) =>
    call(chat.id, "memory_forget", input, () => memories.forget(runOf(chat.id, at(minute)), input));
  const records = async () => JSON.stringify([await snapshot(chat.id), await snapshot(other.id)].flatMap(({ tools }) => tools));

  const { id } = say(chat.id, "Short answers", 2);
  say(chat.id, "Only tables", 1, { key: "format" });
  assert.match(JSON.stringify(say(chat.id, "One-line answers", 1)), /newer/);
  say(other.id, "Long answers", 5);
  assert.match(JSON.stringify(forget({ id, wrongSave: true }, 1)), /after this message/);
  assert.deepEqual(forget({ id, wrongSave: true }, 4), { takenBack: "Short answers", key, now: "Long answers" });

  store.memory.save({ botId: null, key }, { content: "Medium answers", origin: "hand edit", statedAt: at(7) });
  assert.deepEqual(forget({ id }, 6), { forgotten: true, key, now: "Medium answers" }, "The later edit stays");
  assert.deepEqual(store.memory.list()[0].earlier, []);
  assert.doesNotMatch(await records(), /Short answers|One-line answers|"content":"Long answers/);

  await request(`/api/memories/${id}`, "DELETE");
  assert.deepEqual(store.memory.list().map((memory) => memory.key), ["format"], "By hand, all of it goes");
  assert.equal(((await snapshot(chat.id)).tools[0].output as SavedMemory).content, key, "The chat's line then names the memory");
  const typo = say(chat.id, "Loud answers", 8, { key: "tone" });
  forget({ id: typo.id, wrongSave: true }, 9);
  assert.doesNotMatch(await records(), /(Short|One-line|Long|Medium|Loud) answers/);
  assert.match(await records(), /Only tables/);
});
