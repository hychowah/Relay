import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { createWorkspace, type AgentHarness } from "../../server/app.ts";
import { type SavedRun, Store } from "../../server/store.ts";
import type { Inspection } from "../../server/harness.ts";
import type { Memory, SavedMemory, Snapshot } from "../../shared/types.ts";
import { open } from "../fixtures/invented-cases.ts";
import { inside } from "../fixtures/memory-inside.ts";

async function until(condition: () => boolean) {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (condition()) return;
    await delay(20);
  }
  assert.fail("Expected state did not arrive.");
}

type AgentCall = [tool: string, input: Record<string, unknown>];

/** A run of a conversation outside any project, as the memory rules read it. */
const runOf = (conversationId: string, startedAt = "") => ({ id: "run", conversationId, startedAt }) as SavedRun;

// A chat whose agent replies at once, and whose after-reply check answers with `check`.
function setup(t: TestContext, check: (prompt: string) => Promise<string>) {
  const store = new Store(":memory:");
  const workspace = createWorkspace(store, () => [], { mode: "fixture", model: "fixture" });
  workspace.app.route("/", store.memory.routes());
  const states = new Map<string, Inspection>();
  const checks: string[] = [];
  let agentCalls: AgentCall[] = [];
  const harness: AgentHarness = {
    async createSession() {
      const id = `session-${states.size + 1}`;
      states.set(id, { messages: [], status: "idle" });
      return id;
    },
    async deleteSession() {},
    async prompt(sessionId) {
      for (const call of agentCalls) await workspace.toolHandler(sessionId, ...call);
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
    agentWillCall(...calls: AgentCall[]) { agentCalls = calls; },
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

test("a misquoted save does not stop the check, but any other call does, so that nothing comes back under another key", async (t) => {
  const save = (more: Record<string, unknown>): AgentCall => ["memory_save", { scope: "shared", key: "tone", content: "Plain English.", words: "plain English", ...more }];
  const misquoted = save({ words: "plain words" });
  for (const [calls, outcome] of [
    [[misquoted, misquoted], "saved"],
    [[misquoted, save({})], "skipped"],
    [[save({}), save({ key: "editor", words: "uses Vim" })], "skipped"],
    [[misquoted, save({ scope: "bot" })], "skipped"],
    [[misquoted, ["memory_forget", { id: "none" }]], "skipped"],
  ] as Array<[AgentCall[], string]>) {
    const { chat, agentWillCall, store } = setup(t, async () => proposal([
      { scope: "shared", key: "writing style", content: "Use plain English.", words: "plain English" }]));
    agentWillCall(...calls);
    const after = await chat("Always use plain English. I use Vim.");
    assert.deepEqual([after.runs[0].memoryChecks!.map((check) => check.outcome), inside(store).memory.list().some((memory) => memory.key === "writing style")],
      [[outcome], outcome === "saved"]);
  }
});

test("the check saves what is said again under other conditions, and a hand edit keeps a plan's", async (t) => {
  const { request, store } = setup(t, async () => "");
  const chat = store.createConversation("Chat", "session"), memories = inside(store).agent;
  const check = async (text: string, entry: Record<string, unknown>) => {
    const run = store.startRun(chat.id, text, "desktop", "chat");
    await memories.afterReply(run.id,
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
  await request(`/api/memories/${inside(store).memory.list()[0].id}`, "POST", { content: "Use the larger motor." });
  assert.equal(inside(store).memory.list()[0].appliesFrom, "the budget is approved", "An edit does not start the plan");
  await delay(2);
  assert.equal(await check("The budget is approved: use the larger motor.", { endsPlans: true }), 1);
  const [motor] = inside(store).memory.list();
  assert.deepEqual([motor.content, motor.appliesFrom, motor.planned], ["Use the larger motor.", undefined, []]);
});

test("a check that saves nothing leaves the reply completed and says how it ended", async (t) => {
  for (const [answer, warnings, outcome, refused] of [[async () => { throw new Error("provider down"); }, 1, "failed"], [async () => "not json", 0, "failed"],
    [async () => { throw new Error("aborted"); }, 1, "timed out"],
    [async () => proposal([]), 0, "nothing"],
    [async () => proposal([{ scope: "shared", key: "tone", content: "Plain.", words: "plain English" }, { scope: "team" }]), 0, "failed"],
    [async () => proposal([{ scope: "shared", key: "editor", content: "Uses Vim.", words: "I use Vim" }]), 0, "refused", /copied exactly/],
  ] as const) {
    const { chat, store } = setup(t, answer);
    if (outcome === "timed out") t.mock.method(store.clock, "after", async () => {});
    const warn = t.mock.method(console, "warn", () => {});
    const after = await chat("Always use plain English.");
    assert.equal(after.runs[0].status, "completed");
    assert.deepEqual([after.tools, after.memoryIds], [[], []]);
    assert.equal(warn.mock.callCount(), warnings);
    warn.mock.restore();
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
  const memories = inside(store).agent;
  const say = (index: number, content: string) => inside(store).memory.save({ botId: null, key: `memory ${index}` },
    { content, origin: "stated", words: content, statedAt: new Date(Date.UTC(2026, 10, 1, 12, index)).toISOString() });
  for (let index = 0; index < 78; index++) say(index, "x".repeat(90));
  const { memories: given, reading } = memories.given(runOf(chat.id));
  assert.deepEqual([given.length, reading.leftOut], [78, []], "The 78 memories that once overran the limit");
  assert.ok(reading.characters <= 24_000);
  assert.deepEqual(Object.keys(given[0]), ["id", "scope", "key", "content", "stated"]);
  assert.equal(given[0].key, "memory 77", "Newest first");
  for (let index = 78; index < 100; index++) say(index, "y".repeat(1000));
  const full = memories.given(runOf(chat.id)), { leftOut, characters } = full.reading;
  assert.equal(full.memories.length + leftOut.length, 100);
  assert.ok(leftOut.length > 0 && characters <= 24_000);
});

test("the agent searches a memory's history and takes back a wrong save", async (t) => {
  const store = new Store(":memory:");
  t.after(() => store.close());
  const chat = store.createConversation("Chat", "session");
  const memories = inside(store).agent;
  const say = (id: string, text: string, content: string, minute: number) => {
    const result = memories.save(runOf(chat.id),
      { id, text, createdAt: `2026-12-01T09:0${minute}:00.000Z` }, { scope: "shared", key: "housing limit", content, words: text });
    assert.ok("id" in result);
    return result;
  };
  say("first", "Use 18 mm for the housing", "18 mm", 1);
  const { id } = say("second", "Make it 20 mm, the motor grew", "20 mm", 2);
  const [found] = memories.search(runOf(chat.id), "why housing limit", { step: null });
  assert.deepEqual([found.content, found.words, found.earlier[0].content, found.earlier[0].sourceMessageId],
    ["20 mm", "Make it 20 mm, the motor grew", "18 mm", "first"]);
  const asked = "2026-12-01T09:03:00.000Z";
  inside(store).memory.save({ botId: null, key: "housing limit" }, { content: "19 mm", origin: "hand edit", statedAt: "2026-12-01T09:02:30.000Z" });
  assert.deepEqual(memories.forget(runOf(chat.id, asked), { id, wrongSave: true }), { takenBack: "20 mm", key: "housing limit", now: "19 mm" },
    "The user's own edit stays");
  assert.deepEqual(memories.forget(runOf(chat.id, asked), { id }), { forgotten: true, key: "housing limit" });
  assert.deepEqual(memories.search(runOf(chat.id), "", { step: null }), []);
  assert.throws(() => say("second", "Make it 20 mm, the motor grew", "20 mm", 2), /forgot/);
  say("third", "Forget the housing limit; it is 21 mm", "21 mm", 3);
  assert.equal(memories.search(runOf(chat.id), "", { step: null })[0].content, "21 mm", "The message that asked to forget may say the new value");
  const corrected = say("fourth", "I was only asking, the limit is 22 mm", "22 mm", 4), takeBack = { id: corrected.id, wrongSave: true };
  assert.deepEqual(memories.forget(runOf(chat.id, corrected.statedAt), takeBack), { takenBack: "21 mm", key: "housing limit", now: "22 mm" },
    "So may the message that takes one back");
  assert.throws(() => memories.forget(runOf(chat.id, corrected.statedAt), takeBack), /in or after this message/);
});

test("a request to forget reaches only what was said before it, and clears that from the records of past runs", async (t) => {
  const { request, snapshot, store } = setup(t, async () => "");
  const memories = inside(store).agent, key = "answer length";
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
    call(id, "memory_search", {}, () => memories.search(runOf(id), "", { step: null }));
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

  inside(store).memory.save({ botId: null, key }, { content: "Medium answers", origin: "hand edit", statedAt: at(7) });
  assert.deepEqual(forget({ id }, 6), { forgotten: true, key, now: "Medium answers" }, "The later edit stays");
  assert.deepEqual(inside(store).memory.list()[0].earlier, []);
  assert.doesNotMatch(await records(), /Short answers|One-line answers|"content":"Long answers/);

  await request(`/api/memories/${id}`, "DELETE");
  assert.deepEqual(inside(store).memory.list().map((memory) => memory.key), ["format"], "By hand, all of it goes");
  assert.equal(((await snapshot(chat.id)).tools[0].output as SavedMemory).content, key, "The chat's line then names the memory");
  const typo = say(chat.id, "Loud answers", 8, { key: "tone" });
  forget({ id: typo.id, wrongSave: true }, 9);
  assert.doesNotMatch(await records(), /(Short|One-line|Long|Medium|Loud) answers/);
  assert.match(await records(), /Only tables/);
});

test("what is not there answers 404, and a refused save says why", async (t) => {
  const { request, store } = setup(t, async () => "");
  const status = async (path: string) => (await request(path, "DELETE")).status;
  const { id, versionId } = inside(store).memory.save({ botId: null, key: "tone" },
    { content: "Plain.", origin: "stated", statedAt: new Date().toISOString(), sourceConversationId: "chat" });
  assert.deepEqual([await status("/api/memories/none"), await status("/api/memories/versions/none"), await status(`/api/memories/undone/${versionId}`)],
    [404, 404, 404], "One that stands is not undone");
  assert.equal(await status(`/api/memories/versions/${versionId}`), 200);
  assert.deepEqual([await status(`/api/memories/versions/${versionId}`), await status(`/api/memories/${id}`), await status(`/api/memories/${id}`)],
    [404, 200, 404], "With only an undone value left, it can still be forgotten");
});

const inferredRewrite = (key: string) => ({ scope: "shared", key, words: "new editor", content: `Use the new editor for ${key}.`, inferred: true });

test("inferred rewrites wait for approval, retain the request and decision, and undo to the previous version", async (t) => {
  const { request, store, agentWillCall, chat, snapshot } = setup(t, async () => "");
  const originals = await Promise.all(["notes", "titles"].map(async (key) =>
    (await request("/api/memories", "POST", { key, content: `Use the old editor for ${key}.` })).json() as Promise<SavedMemory>));
  agentWillCall(["memory_save", inferredRewrite("notes")], ["memory_save", inferredRewrite("titles")]);
  const before = store.memory.position();
  const after = await chat("I switched to the new editor.");
  const { id } = after.conversation, run = after.runs[0], [notes, titles] = after.memoryRewrites;
  assert.equal(store.memory.position(), before);
  assert.deepEqual(after.memoryRewrites.map((draft) => draft.before), originals.map((item) => item.content));
  assert.equal((after.tools[0].output as SavedMemory).versionId, undefined);
  assert.doesNotMatch(JSON.stringify(store.memory.context({ runId: run.id, step: null }).memories), /new editor/);
  assert.doesNotMatch(JSON.stringify(store.memory.call({ runId: run.id, step: null }, "memory_search", {})), /new editor/);
  const review = (action: string, changes: unknown[]) => request(`/api/memories/rewrites/${run.id}`, "POST", { action, changes });
  const changes = [{ proposalId: notes.proposalId, content: "Use the new editor for all notes." }, { proposalId: titles.proposalId }];
  assert.equal((await review("approve", [{ ...changes[0], content: " " }])).status, 400);
  const response = await request(`/api/conversations/${id}`), tag = response.headers.get("etag");
  assert.equal((await review("approve", changes)).status, 204);
  assert.equal(store.memory.position(), before + 1);
  assert.equal((await review("approve", changes)).status, 409);
  const approved = await snapshot(id);
  assert.notEqual((await request(`/api/conversations/${id}`)).headers.get("etag"), tag);
  assert.deepEqual(approved.memoryRewrites, []);
  const saved = approved.tools[0].output as SavedMemory;
  assert.equal(saved.origin, "approved");
  assert.deepEqual(saved.approval, { proposalId: notes.proposalId, baseVersionId: originals[0].versionId, sourceAt: run.startedAt, edited: true });
  assert.equal(saved.sourceMessageId, run.messageId);
  assert.equal(saved.words, "new editor");
  assert.deepEqual(approved.tools[0].input, inferredRewrite("notes"));
  assert.equal(approved.memoryVersions[saved.versionId], "stands");
  assert.equal(store.memory.changes(before, before + 1)[0].runId, null, "The approval came from the user");
  assert.equal(store.memory.values([saved.versionId])[0].approval?.proposalId, notes.proposalId);
  assert.equal(inside(store).memory.get(saved.id)?.content, changes[0].content);
  assert.equal(inside(store).memory.get(saved.id)?.earlier[0].versionId, originals[0].versionId);
  assert.equal((await request(`/api/memories/versions/${saved.versionId}`, "DELETE")).status, 200);
  assert.equal(inside(store).memory.get(saved.id)?.versionId, originals[0].versionId);
  await request(`/api/memories/undone/${saved.versionId}`, "DELETE");
  assert.doesNotMatch(JSON.stringify((await snapshot(id)).tools), /new editor for (all )?notes/);
});

test("a concurrent edit stops the whole batch and a dismissal is logged without changing memory", async (t) => {
  const { request, chat, store, snapshot } = setup(t, async () => proposal([inferredRewrite("notes"), inferredRewrite("titles")]));
  for (const key of ["notes", "titles"]) await request("/api/memories", "POST", { key, content: "Use the old editor." });
  const after = await chat("I switched to the new editor.");
  assert.equal(after.runs[0].memoryChecks![0].outcome, "proposed");
  const path = `/api/memories/rewrites/${after.runs[0].id}`, [notes, titles] = after.memoryRewrites;
  await request(`/api/memories/${titles.targetId}`, "POST", { content: "Use a pencil." });
  const position = store.memory.position(), read = () => snapshot(after.conversation.id);
  assert.equal((await request(path, "POST", { action: "approve", changes: [notes, titles] })).status, 409);
  assert.equal(inside(store).memory.get(notes.targetId)?.content, notes.before);
  assert.deepEqual((await read()).memoryRewrites, [notes]);
  assert.equal((await request(path, "POST", { action: "dismiss", changes: [notes] })).status, 204);
  assert.deepEqual((await read()).memoryRewrites, []);
  assert.partialDeepStrictEqual((await read()).tools[0].output, { decision: "dismissed", proposalId: notes.proposalId });
  assert.equal(store.memory.position(), position);
  await request(`/api/memories/${notes.targetId}`, "DELETE");
  assert.doesNotMatch(JSON.stringify((await read()).tools), /new editor for notes/);
});

test("pending rewrites survive restart, stay in their chat and expire on project correction, Forget or deletion", async (t) => {
  const db = open(t), project = await db.project("Desk");
  const owner = await db.byHand("notes", "Use paper.", { projectId: project });
  const chat = db.chat("desk"), other = db.chat("other");
  const propose = async () => {
    const run = db.store.startRun(chat.id, "Use the new editor.", "device", "tab");
    await db.tool("desk", "project_use", { project: "Desk" });
    const change = await db.tool("desk", "memory_save", { ...inferredRewrite("notes"), scope: "project", project: "Desk" });
    db.store.finishRun(run.id, "completed");
    assert.ok(change.proposalId);
    return { run, approve: () => db.send("POST", `/api/memories/rewrites/${run.id}`, { action: "approve", changes: [change] }) };
  };
  const first = await propose();
  db.reopen();
  assert.deepEqual(db.store.snapshot(other.id)!.memoryRewrites, []);
  assert.equal(db.store.snapshot(chat.id)!.memoryRewrites[0].targetId, owner.id);
  db.store.memory.correct(first.run.id, null);
  assert.equal((await first.approve()).status, 409);
  const second = await propose();
  await db.request("DELETE", `/api/memories/${owner.id}`);
  assert.equal((await second.approve()).status, 409);
  assert.doesNotMatch(JSON.stringify(db.store.snapshot(chat.id)!.tools), /new editor for notes/);
  await db.byHand("notes", "Use paper.", { projectId: project });
  const run = db.store.startRun(chat.id, "Use the new editor.", "device", "tab");
  const input = { ...inferredRewrite("notes"), scope: "project", project: "Desk" };
  await db.tool("desk", "project_use", { project: "Desk" });
  assert.match((await db.tool("desk", "memory_save", input)).error, /forgot/);
  db.store.finishRun(run.id, "completed");
  await db.byHand("titles", "Use paper.");
  const last = db.store.startRun(chat.id, "Use the new editor.", "device", "tab");
  await db.tool("desk", "memory_save", inferredRewrite("titles"));
  db.store.finishRun(last.id, "completed");
  assert.equal(db.store.memory.shownIn(chat.id).memoryRewrites.length, 1);
  db.store.deleteConversation(chat.id);
  assert.equal(db.store.memory.shownIn(chat.id).memoryRewrites.length, 0);
});

test("a project proposal settles the question and keeps its approval when the user moves it", async (t) => {
  const db = open(t), desk = await db.project("Desk"), lab = await db.project("Lab"), chat = db.chat("desk");
  await db.byHand("notes", "Use paper.", { projectId: desk });
  const first = db.store.startRun(chat.id, "Desk", "device", "tab");
  await db.tool("desk", "project_use", { project: "Desk" });
  db.store.finishRun(first.id, "completed");
  const run = db.store.startRun(chat.id, "Use the new editor.", "device", "tab");
  const draft = await db.tool("desk", "memory_save", { ...inferredRewrite("notes"), scope: "project", project: "Desk" });
  assert.equal(draft.sourceMessageId, run.messageId);
  assert.match((await db.tool("desk", "project_use", { project: "Lab" })).error, /already settled/);
  db.store.finishRun(run.id, "completed");
  await db.request("POST", `/api/memories/rewrites/${run.id}`, { action: "approve", changes: [draft] });
  db.store.memory.correct(run.id, lab);
  const moved = db.store.snapshot(chat.id)!.tools.find((tool) => tool.name === "memory_save")!.output;
  assert.partialDeepStrictEqual(moved, { proposalId: draft.proposalId, decision: "approved", projectId: lab });
  assert.equal(inside(db.store).memory.list(desk)[0].content, "Use paper.");
  assert.equal(inside(db.store).memory.list(lab)[0].approval?.proposalId, draft.proposalId);
});

test("review changes only the matching plan and cannot silently close a decision or cancel plans", async (t) => {
  const db = open(t), chat = db.chat("notes");
  const original = await db.byHand("notes", "Use paper.");
  const first = db.store.startRun(chat.id, "Next term use tablets.", "device", "tab");
  const plan = await db.tool("notes", "memory_save", { scope: "shared", key: "notes", appliesFrom: "next term", content: "Use tablets.", words: "use tablets" });
  db.store.finishRun(first.id, "completed");
  const run = db.store.startRun(chat.id, "Use the new editor.", "device", "tab");
  const draft = { ...inferredRewrite("notes"), appliesFrom: "next term" };
  const change = await db.tool("notes", "memory_save", draft);
  assert.equal(change.baseVersionId, plan.versionId);
  for (const flags of [{ open: true }, { endsPlans: true }]) assert.ok((await db.tool("notes", "memory_save", { ...draft, ...flags })).error);
  db.store.finishRun(run.id, "completed");
  await db.request("POST", `/api/memories/rewrites/${run.id}`, { action: "approve", changes: [change] });
  const memory = inside(db.store).memory.get(original.id)!;
  assert.equal(memory.versionId, original.versionId);
  assert.equal(memory.planned[0].content, draft.content);
});

test("an earlier check that finishes late cannot displace a newer suggestion", async (t) => {
  const db = open(t), chat = db.chat("desk");
  await db.byHand("notes", "Use paper.");
  const first = db.ask(chat, "I have a new editor.", "OK");
  let release!: (text: string) => void;
  const pending = db.store.memory.afterReply(first.run.id, () => new Promise((done) => { release = done; }), new AbortController().signal);
  await delay(2);
  const newer = db.store.startRun(chat.id, "Try the new editor.", "device", "tab");
  const draft = await db.tool("desk", "memory_save", inferredRewrite("notes"));
  db.store.finishRun(newer.id, "completed");
  release(proposal([{ ...inferredRewrite("notes"), content: "Use the other editor." }]));
  await pending;
  assert.deepEqual(db.store.snapshot(chat.id)!.memoryRewrites.map((item) => item.proposalId), [draft.proposalId]);
});

test("forgetting an undone rewrite keeps the next proposal's original wording", async (t) => {
  const db = open(t), chat = db.chat("desk");
  const original = await db.byHand("notes", "Use paper.");
  async function propose(content: string) {
    const run = db.store.startRun(chat.id, "I have a new editor.", "device", "tab");
    const { proposalId } = await db.tool("desk", "memory_save", { ...inferredRewrite("notes"), content });
    db.store.finishRun(run.id, "completed");
    return () => db.request("POST", `/api/memories/rewrites/${run.id}`, { action: "approve", changes: [{ proposalId, content: content + " For work." }] });
  }
  await (await propose("First proposal."))();
  const saved = inside(db.store).memory.get(original.id)!;
  await db.request("DELETE", `/api/memories/versions/${saved.versionId}`);
  const approve = await propose("Second proposal.");
  await db.request("DELETE", `/api/memories/undone/${saved.versionId}`);
  await approve();
  const tools = db.store.snapshot(chat.id)!.tools;
  assert.doesNotMatch(JSON.stringify(tools), /First proposal/);
  assert.partialDeepStrictEqual(tools[1].input, { content: "Second proposal." });
  assert.partialDeepStrictEqual(tools[1].output, { content: "Second proposal. For work." });
});
