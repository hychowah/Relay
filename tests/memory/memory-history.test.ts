import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import fs, { chmodSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { type MemoryScope, type MemoryToolName, memoryTools } from "../../server/memory/index.ts";
import { createWorkspace } from "../../server/app.ts";
import { ProviderSettingsStore } from "../../server/provider-settings.ts";
import { Store } from "../../server/store.ts";
import type { Project, SavedMemory } from "../../shared/types.ts";

/** A Relay database in a file, used as Relay uses memory: by its interface. */
function open(t: TestContext) {
  const folder = mkdtempSync(join(tmpdir(), "relay-history-")), path = join(folder, "relay.sqlite");
  let store = new Store(path);
  t.after(() => { store.close(); rmSync(folder, { recursive: true, force: true }); });
  const request = async (method: string, route: string, body?: object) => {
    const answer = await store.memory.routes().request(route, { method, body: body && JSON.stringify(body) });
    assert.ok(answer.ok, `${method} ${route} answered ${answer.status}`);
    return answer.json();
  };
  return {
    path,
    get store() { return store; },
    reopen(between = () => {}) { store.close(); between(); store = new Store(path); },
    request,
    project: async (name: string) => (await request("POST", "/api/projects", { name }) as Project).id,
    byHand: async (key: string, content: string, owner = {}) => await request("POST", "/api/memories", { key, content, ...owner }) as SavedMemory,
    /** One answered question, in which the agent calls these tools. Their records are kept as Relay keeps them. */
    ask(chatId: string, text: string, ...calls: Array<[MemoryToolName, object]>) {
      const run = store.startRun(chatId, text, "device", "tab");
      const results = calls.map(([name, input]) => {
        const { keeps } = memoryTools[name] as { keeps?: { input?(input: object): unknown; output?(output: object): unknown } };
        const tool = store.startTool(run.id, name, keeps?.input?.(input) ?? input);
        const output = store.memory.call({ runId: run.id, step: null }, name, input);
        store.finishTool(tool.id, keeps?.output?.(output as object) ?? output);
        return output as SavedMemory;
      });
      store.finishRun(run.id, "completed");
      return { run, results };
    },
    /** A shared memory that the agent saves from what the user says in this chat. */
    said(chatId: string, key: string, content: string, words = content) {
      return this.ask(chatId, words, ["memory_save", { scope: "shared", key, content, words }]).results[0];
    },
    changes: () => store["db"].prepare("SELECT * FROM memory_changes ORDER BY seq").all()
      .map(({ run_id, chat_id, data }) => ({ run_id, chat_id, data: JSON.parse(data as string) })),
    /** Every row of every table, as text. */
    rows: () => JSON.stringify(store["db"].prepare("SELECT name FROM sqlite_schema WHERE type = 'table'").all()
      .map(({ name }) => [name, store["db"].prepare(`SELECT * FROM "${name}"`).all()])),
  };
}

const shared: MemoryScope = { botId: null, projectId: null };
const save = (project: string, key: string, content: string, words: string): [MemoryToolName, object] =>
  ["memory_save", { scope: "project", project, key, content, words }];

test("every past state can be read back, after a save, Undo, page change, rename, correction and edit, and after a restart", async (t) => {
  const db = open(t), { memory } = db.store;
  const hand = await db.project("Hand"), arm = await db.project("Arm"), readers = [{ botId: null, projectId: hand }, { botId: null, projectId: arm }];
  /** Each state as it should read: whose value is what, the projects, and the names not to save again. */
  const states: Array<[n: number, what: string, expected: unknown]> = [];
  const look = (n: number) => {
    const { projects, memories, forgotten, gaps } = db.store.memory.stateAt(n, readers);
    assert.deepEqual(gaps, []);
    return {
      projects: projects.map(({ name, page }) => `${name} ${page.version}: ${page.text}`),
      values: memories.map(({ projectId, key, versions }) => [projectId === hand ? "hand" : projectId === arm ? "arm" : "shared", key, ...versions.map(({ content }) => content)].join(" ")),
      forgotten: forgotten.map(({ key }) => key),
    };
  };
  const now = { projects: ["Hand 0: ", "Arm 0: "], values: [] as string[], forgotten: [] as string[] };
  const after = (what: string, change: Partial<typeof now>) => {
    Object.assign(now, change);
    states.push([memory.position(), what, { ...now }]);
    assert.deepEqual(look(memory.position()), now, what);
  };
  const chat = db.store.createConversation("Chat", "session"), acme = db.said(chat.id, "supplier", "Acme");
  after("save", { values: ["shared supplier Acme"] });
  const bolt = db.said(chat.id, "supplier", "Bolt");
  after("newer value", { values: ["shared supplier Acme Bolt"] });
  await db.request("PUT", `/api/projects/${hand}/page`, { version: 0, text: "Goal: a hand" });
  after("page", { projects: ["Hand 1: Goal: a hand", "Arm 0: "] });
  await db.request("DELETE", `/api/memories/versions/${bolt.versionId}`);
  after("Undo", { values: ["shared supplier Acme"] });
  await db.request("DELETE", `/api/memories/versions/${acme.versionId}`);
  after("Undo of the only value", { values: [], forgotten: ["supplier"] });
  await db.request("PUT", `/api/projects/${hand}/page`, { version: 1, text: "Goal: a small hand" });
  await db.request("POST", `/api/projects/${hand}`, { name: "Robot hand" });
  after("second page and rename", { projects: ["Robot hand 2: Goal: a small hand", "Arm 0: "] });
  const { run, results: [, first] } = db.ask(chat.id, "The hand housing is 18 mm, or rather 20 mm", ["project_use", { project: "Robot hand" }],
    save("Robot hand", "housing", "18 mm", "18 mm"), save("Robot hand", "housing", "20 mm", "20 mm"));
  after("the agent's saves", { values: ["hand housing 18 mm 20 mm"] });
  const before = memory.position();
  assert.deepEqual(memory.correct(run.id, arm), []);
  after("correction", { values: ["arm housing 18 mm 20 mm"] });
  assert.equal(memory.position(), before + 1, "All of it is one change");
  const change = db.changes().at(-1)!, moved = memory.stateAt(before + 1, readers).memories[0].versions.map(({ versionId }) => versionId);
  assert.deepEqual([change.run_id, change.chat_id, change.data.questions], [null, chat.id, [{ runId: run.id, from: hand, to: arm }]]);
  assert.deepEqual(change.data.moved, [first.versionId, memory.stateAt(before, readers).memories[0].versions[1].versionId].map((from, index) => ({ from, to: moved[index] })));
  await db.request("DELETE", `/api/memories/versions/${moved[1]}`);
  after("Undo where it was moved to", { values: ["arm housing 18 mm"] });
  const [{ id: moving }] = await db.request("GET", `/api/memories?projectId=${arm}`) as SavedMemory[];
  await db.request("POST", `/api/memories/${moving}`, { content: "21 mm" });
  after("edit", { values: ["arm housing 18 mm 21 mm"] });

  for (const [n, what, expected] of states) assert.deepEqual(look(n), expected, `${what}, later`);
  db.reopen();
  for (const [n, what, expected] of states) assert.deepEqual(look(n), expected, `${what}, after a restart`);
  assert.deepEqual(db.store.memory.stateAt(before, [shared]).memories, [], "A reader outside the project does not see its values");
});

test("a correction that fails in the middle leaves nothing", async (t) => {
  const db = open(t), hand = await db.project("Hand"), arm = await db.project("Arm");
  const chat = db.store.createConversation("Chat", "session");
  const { run } = db.ask(chat.id, "The hand housing is 18 mm", ["project_use", { project: "Hand" }], save("Hand", "housing", "18 mm", "18 mm"));
  const before = db.rows();
  const broken = t.mock.method(db.store, "setQuestionProject", () => { throw new Error("disk"); });
  assert.throws(() => db.store.memory.correct(run.id, arm), /disk/);
  assert.equal(db.rows(), before);
  broken.mock.restore();
  db.store.memory.correct(run.id, arm);
  assert.deepEqual(db.store.memory.stateAt(db.store.memory.position(), [{ botId: null, projectId: hand }]).memories, []);
});

test("a new chat in a project, and one the user moves, are in the history", async (t) => {
  const db = open(t), hand = await db.project("Hand");
  const chat = db.store.createConversation("Chat", "session", null, null, hand);
  db.store.memory.placeChat(chat.id, null);
  db.store.createConversation("In none", "other");
  assert.deepEqual(db.changes().slice(-2).map(({ chat_id, data }) => [chat_id, data]),
    [[chat.id, { chats: [{ from: null, to: hand }] }], [chat.id, { chats: [{ from: hand, to: null }] }]]);
});

test("a state loads into an empty memory and reads the same there, with what is missing from it", async (t) => {
  const db = open(t), hand = await db.project("Hand"), arm = await db.project("Arm");
  const { id: botId } = db.store.saveBot({ name: "Reader", objective: "Read", scope: "", appIds: [] });
  const readers = [{ botId, projectId: hand }];
  await db.byHand("tone", "Plain", { botId });
  const known = await db.byHand("housing", "18 mm", { projectId: hand });
  for (const [id, version, text] of [[hand, 0, "Goal: a hand"], [arm, 0, "# Arm\nGoal: an arm\nWall: 3 mm"]] as const)
    await db.request("PUT", `/api/projects/${id}/page`, { version, text });
  await db.request("DELETE", `/api/memories/versions/${db.said(db.store.createConversation("Chat", "session").id, "supplier", "Acme").versionId}`);
  const full = db.store.memory.position();
  await db.request("DELETE", `/api/memories/${known.id}`);
  await db.request("PUT", `/api/projects/${hand}/page`, { version: 1, text: "Goal: a small hand" });
  for (const [n, gaps] of [[0, ["not recorded"]], [full, ["forgotten", "page"]], [db.store.memory.position(), []]] as const) {
    const state = JSON.parse(JSON.stringify(db.store.memory.stateAt(n, readers))), copy = open(t);
    assert.deepEqual(state.gaps.map((gap: { why: string }) => gap.why), gaps);
    copy.store.memory.load(state);
    assert.deepEqual(copy.store.memory.stateAt(copy.store.memory.position(), readers), state);
    assert.deepEqual(copy.store.memory.stateAt(1, readers).memories, [], "Before it was loaded");
    if (n) assert.throws(() => copy.store.memory.load(state), { kind: "conflict" });
  }
  assert.equal(db.store.memory.stateAt(full, readers).projects[1].page.text, "Goal: an arm", "Of another project, only what it is about");
});

test("an undone value is kept privately, and looks gone to the user and the agent", async (t) => {
  const db = open(t), chat = db.store.createConversation("Chat", "session"), scope = "shared";
  const { results: [saved] } = db.ask(chat.id, "Use short answers", ["memory_save", { scope, key: "answers", content: "Short", words: "short answers" }]);
  await db.request("DELETE", `/api/memories/versions/${saved.versionId}`);
  assert.deepEqual(await db.request("GET", "/api/memories"), []);
  const run = db.store.startRun(chat.id, "And now?", "device", "tab"), at = { runId: run.id, step: null };
  assert.partialDeepStrictEqual(db.store.memory.context(at).memories, { memories: [], forgottenKeys: ["answers"] });
  assert.deepEqual(db.store.memory.call(at, "memory_search", { query: "short" }), []);
  const { memoryIds, memoryVersions, undoneVersions } = db.store.snapshot(chat.id)!;
  assert.deepEqual([memoryIds, memoryVersions, undoneVersions], [[], {}, [saved.versionId]]);
  assert.equal(db.store.memory.stateAt(db.store.memory.position() - 1, [shared]).memories[0].versions[0].content, "Short");
});

test("a forgotten value is in no table and not in the file, wherever it was undone, moved or on a page", async (t) => {
  const db = open(t), hand = await db.project("Hand"), arm = await db.project("Arm"), marker = "QZXMARK";
  const chat = db.store.createConversation("Chat", "session");
  const nowhere = () => {
    assert.ok(!db.rows().includes(marker));
    for (const file of ["", "-wal", "-shm"]) assert.ok(!readFileSync(db.path + file).includes(marker), `relay.sqlite${file}`);
  };
  const page = (id: string, version: number, text: string) => db.request("PUT", `/api/projects/${id}/page`, { version, text });
  for (let index = 0; index < 60; index++) await db.byHand(`other ${index}`, "x".repeat(index * 20 + 1));
  await page(hand, 0, `Housing: ${marker}`);
  await page(hand, 1, "Housing: open");
  const said = "The hand housing is as we said";
  const { run, results: [, first] } = db.ask(chat.id, said, ["project_use", { project: "Hand" }], save("Hand", "housing", `${marker} 1`, "as we said"),
    ["memory_search", { query: "housing" }], save("Hand", "housing", `${marker} 2`, "as we said"));
  await db.request("DELETE", `/api/memories/versions/${first.versionId}`);
  // Another chat's suggestion for the page of the project it is moved from.
  db.ask(db.store.createConversation("Other", "other").id, "Put the hand housing on its page", ["project_use", { project: "Hand" }],
    ["project_page_suggest", { version: 2, text: `Housing: ${marker} 1` }]);
  db.store.memory.correct(run.id, arm);
  assert.ok((await db.request("GET", "/api/projects") as Project[])[0].suggestion);
  const [live] = await db.request("GET", `/api/memories?projectId=${arm}`) as SavedMemory[], known = db.store.memory.position();
  await db.request("DELETE", `/api/memories/${live.id}`);
  assert.ok(!(await db.request("GET", "/api/projects") as Project[])[0].suggestion, "Where it was moved from");
  const readers = [{ botId: null, projectId: hand }, { botId: null, projectId: arm }];
  assert.ok(db.rows().includes(`${marker} 1`), "What was undone in the hand is another memory");
  assert.deepEqual(db.store.memory.stateAt(known, readers).gaps, [{ why: "forgotten", botId: null, projectId: arm }]);
  assert.deepEqual(db.store.memory.stateAt(known - 1, readers).gaps, [{ why: "forgotten", botId: null, projectId: hand }], "Before it was moved");
  await db.request("DELETE", `/api/memories/${first.id}`);
  nowhere();

  // One undone value of a memory that still stands, and one saved again under a new id.
  const old = await db.byHand("tone", "Plain"), { results: [wrong] } = db.ask(chat.id, "Not like that", ["memory_save", { scope: "shared", key: "tone", content: marker, words: "Not like that" }],
    ["memory_search", { query: "tone" }]);
  await db.request("DELETE", `/api/memories/versions/${wrong.versionId}`);
  assert.deepEqual(db.store.snapshot(chat.id)!.undoneVersions, [wrong.versionId]);
  await page(hand, 2, `Tone: ${marker}`);
  await page(hand, 3, "Tone: open");
  await db.request("DELETE", `/api/memories/undone/${wrong.versionId}`);
  nowhere();
  assert.deepEqual([(await db.request("GET", "/api/memories") as SavedMemory[]).at(-1)!.content, db.store.snapshot(chat.id)!.undoneVersions], ["Plain", []]);
  assert.deepEqual(db.store.snapshot(chat.id)!.tools.at(-2)!.output, { id: old.id, versionId: wrong.versionId, sourceMessageId: wrong.sourceMessageId, key: "tone", content: "tone", forgotten: true });

  const undone = db.said(chat.id, "screws", marker, "Not like that");
  await db.request("DELETE", `/api/memories/versions/${undone.versionId}`);
  const between = db.store.memory.position();
  await db.request("DELETE", `/api/memories/${(await db.byHand("screws", "M4")).id}`);
  nowhere();
  assert.deepEqual([between - 1, between, between + 1].map((n) => db.store.memory.stateAt(n, [shared]).gaps.length), [1, 0, 1], "Between the two, nothing was there");
});

test("a deleted chat leaves its memories without a link to it, and takes the values from it that nobody can see any more", async (t) => {
  const db = open(t), hand = await db.project("Hand"), arm = await db.project("Arm"), readers = [{ botId: null, projectId: hand }, { botId: null, projectId: arm }];
  const chat = db.store.createConversation("Chat", "session"), other = db.store.createConversation("Other", "other");
  const inHand = (key: string, mark: string) => db.ask(chat.id, `In the hand, ${mark}`, ["project_use", { project: "Hand" }], save("Hand", key, mark, mark));
  const undo = (versionId: string) => db.request("DELETE", `/api/memories/versions/${versionId}`);
  const values = (n: number) => db.store.memory.stateAt(n, readers).memories.flatMap(({ versions }) => versions.map(({ content }) => content)).sort();
  const { run, results: [, stays] } = inHand("housing", "QZXlive");
  const { results: [, undone] } = inHand("housing", "QZXundone");
  // Another chat found it while it stood, and took it back.
  const { results: [, , takenBack] } = db.ask(other.id, "In the hand, the housing is not that", ["project_use", { project: "Hand" }], ["memory_search", { query: "housing" }],
    ["memory_forget", { id: undone.id, wrongSave: true }]);
  assert.equal((takenBack as { takenBack?: string }).takenBack, "QZXundone");
  const { run: movedRun } = inHand("cover", "QZXmoved"), { run: nowhereRun } = inHand("screws", "QZXnowhere"), { run: copiedRun } = inHand("motor", "QZXcopied");
  const all = db.store.memory.position();
  db.store.memory.correct(movedRun.id, arm);
  db.store.memory.correct(nowhereRun.id, null);
  db.store.memory.correct(copiedRun.id, arm);
  await undo((await db.request("GET", `/api/memories?projectId=${arm}`) as SavedMemory[]).find(({ key }) => key === "motor")!.versionId);
  assert.deepEqual(values(all), ["QZXcopied", "QZXlive", "QZXmoved", "QZXnowhere"]);
  db.store.trashConversation(chat.id);
  assert.deepEqual(values(all), ["QZXcopied", "QZXlive", "QZXmoved", "QZXnowhere"], "Trash can still give it back");
  const before = db.store.memory.position();
  db.store.deleteConversation(chat.id);

  assert.deepEqual(values(all), ["QZXlive", "QZXmoved"], "One with a new place stays, as in its old one");
  assert.equal(db.store.memory.position(), before + 1, "All of it is one change");
  assert.deepEqual(db.store.memory.stateAt(all, readers).gaps, [{ why: "forgotten", botId: null, projectId: hand }]);
  assert.deepEqual(db.store.memory.stateAt(before + 1, readers).gaps, []);
  for (const gone of ["QZXundone", "QZXnowhere", "QZXcopied", chat.id, run.id, run.messageId]) {
    assert.ok(!db.rows().includes(gone), gone);
    for (const file of ["", "-wal", "-shm"]) assert.ok(!readFileSync(db.path + file).includes(gone), `${gone} in relay.sqlite${file}`);
  }
  assert.equal((await db.request("GET", `/api/memories?projectId=${hand}`) as SavedMemory[])[0].versionId, stays.versionId);
  const [, [found], taken] = db.store.snapshot(other.id)!.tools.map(({ output }) => output as any);
  assert.deepEqual([found.forgotten, taken], [true, { key: "housing", forgotten: true }]);
});

test("a deleted chat leaves other chats' records of what still stands", async (t) => {
  const db = open(t), chat = db.store.createConversation("Chat", "session"), other = db.store.createConversation("Other", "other");
  const housing = (mark: string): [MemoryToolName, object] => ["memory_save", { scope: "shared", key: "housing", content: mark, words: mark }];
  db.ask(other.id, "18 mm", housing("18 mm"));
  const { results: [undone] } = db.ask(chat.id, "20 mm", housing("20 mm"));
  await db.request("DELETE", `/api/memories/versions/${undone.versionId}`);
  db.ask(other.id, "What is the housing?", ["memory_search", { query: "housing" }]);
  const tools = () => db.store.snapshot(other.id)!.tools, before = tools();
  db.store.deleteConversation(chat.id);
  assert.equal((before[1].output as SavedMemory[])[0].content, "18 mm");
  assert.deepEqual(tools(), before);
});

test("a deleted chat leaves the undone values that a test uses, with the copies of them, until none does", async (t) => {
  const db = open(t), hand = await db.project("Hand"), arm = await db.project("Arm"), readers = [{ botId: null, projectId: hand }];
  const chat = db.store.createConversation("Chat", "session"), scope = "shared";
  const { results } = db.ask(chat.id, "One and two", ["memory_save", { scope, key: "one", content: "1", words: "One" }], ["memory_save", { scope, key: "two", content: "2", words: "two" }]);
  const { run, results: [, moved] } = db.ask(chat.id, "In the hand, three", ["project_use", { project: "Hand" }], save("Hand", "three", "3", "three"));
  const n = db.store.memory.position();
  db.store.memory.correct(run.id, arm);
  const [copy] = await db.request("GET", `/api/memories?projectId=${arm}`) as SavedMemory[];
  for (const { versionId } of [...results, copy]) await db.request("DELETE", `/api/memories/versions/${versionId}`);
  let used = [results[0].versionId, moved.versionId];
  t.mock.method(db.store, "inUse", (ids: string[]) => ids.some((id) => used.includes(id)));
  db.store.memory.chatDeleted(chat.id);
  assert.deepEqual(db.store.memory.stateAt(n, readers).memories.map(({ versions: [{ content, sourceConversationId }] }) => [content, sourceConversationId]), [["1", undefined], ["3", undefined]]);
  used = [moved.versionId];
  db.store.memory.eraseUnneeded();
  assert.deepEqual(db.store.memory.stateAt(n, readers).memories.map(({ versions: [{ content }] }) => content), ["3"]);
});

test("a value that is undone when its chat is gone, or that the user wrote, goes for good", async (t) => {
  const db = open(t), hand = await db.project("Hand"), arm = await db.project("Arm");
  const chat = db.store.createConversation("Chat", "session"), other = db.store.createConversation("Other", "other");
  const inArm = ["project_use", { project: "Arm" }] as [MemoryToolName, object], find = ["memory_search", { query: "housing" }] as [MemoryToolName, object];
  db.ask(other.id, "In the arm, 18 mm", inArm, save("Arm", "housing", "18 mm", "18 mm"), find);
  // It leaves a copy in the hand.
  const { run } = db.ask(chat.id, "In the hand, QZXgone", ["project_use", { project: "Hand" }], save("Hand", "housing", "QZXgone", "QZXgone"));
  db.store.memory.correct(run.id, arm);
  const n = db.store.memory.position();
  db.ask(other.id, "What is the housing of the arm?", inArm, find);
  db.store.deleteConversation(chat.id);
  assert.ok(db.rows().includes("QZXgone"), "It stands");

  const [{ id }] = await db.request("GET", `/api/memories?projectId=${arm}`) as SavedMemory[];
  const { results } = db.ask(other.id, "In the arm, the housing is not that", inArm, find, ["memory_forget", { id, wrongSave: true }]);
  assert.deepEqual(results[2], { forgotten: true, key: "housing", now: "18 mm" });
  const byHand = await db.byHand("tone", "QZXhand");
  await db.request("DELETE", `/api/memories/versions/${byHand.versionId}`);
  for (const gone of ["QZXgone", "QZXhand"]) {
    assert.ok(!db.rows().includes(gone), gone);
    for (const file of ["", "-wal", "-shm"]) assert.ok(!readFileSync(db.path + file).includes(gone), `${gone} in relay.sqlite${file}`);
  }
  const found = db.store.snapshot(other.id)!.tools.filter(({ name }) => name === "memory_search").map(({ output }) => (output as Array<{ content?: string }>)[0].content);
  assert.deepEqual(found, ["18 mm", undefined, undefined], "Only the records that hold it lose it");
  assert.deepEqual(db.store.memory.stateAt(n - 1, [{ botId: null, projectId: hand }]).gaps, [{ why: "forgotten", botId: null, projectId: hand }]);
});

test("an undone value that goes with its chat leaves pages, their old versions and suggestions alone, and Forget for good does not", async (t) => {
  const db = open(t), hand = await db.project("Hand"), readers = [{ botId: null, projectId: hand }];
  const chats = ["Deleted", "Forgotten"].map((title) => db.store.createConversation(title, title));
  const undone = [];
  for (const { id } of chats) {
    const { results: [saved] } = db.ask(id, "Use mm", ["memory_save", { scope: "shared", key: "units", content: "mm", words: "Use mm" }]);
    await db.request("DELETE", `/api/memories/versions/${saved.versionId}`);
    undone.push(saved.versionId);
  }
  for (const [version, text] of ["Units: mm", "Units: open"].entries()) await db.request("PUT", `/api/projects/${hand}/page`, { version, text });
  const old = db.store.memory.position() - 1;
  db.ask(db.store.createConversation("Other", "other").id, "In the hand, use mm", ["project_use", { project: "Hand" }], ["project_page_suggest", { version: 2, text: "Units: mm" }]);
  const pages = async () => [db.store.memory.stateAt(old, readers).projects[0].page.text, (await db.request("GET", "/api/projects") as Project[])[0].suggestion?.text];
  db.store.deleteConversation(chats[0].id);
  assert.deepEqual(await pages(), ["Units: mm", "Units: mm"]);
  await db.request("DELETE", `/api/memories/undone/${undone[1]}`);
  assert.deepEqual(await pages(), [null, undefined]);
});

test("the file is cleared once after several deleted chats, or at the next start when Relay stopped before it", async (t) => {
  const db = open(t), workspace = createWorkspace(db.store, () => [], { mode: "fixture", model: "fixture" });
  workspace.setHarness({ deleteSession: async () => {} } as unknown as Parameters<typeof workspace.setHarness>[0]);
  const vacuums = t.mock.method(db.store["db"], "exec"), cleared = () => vacuums.mock.calls.filter(({ arguments: [sql] }) => sql === "VACUUM").length;
  const undoneIn = async (title: string) => {
    const chat = db.store.createConversation(title, title);
    const { results: [saved] } = db.ask(chat.id, "Use QZXMARK", ["memory_save", { scope: "shared", key: title, content: "QZXMARK", words: "QZXMARK" }]);
    await db.request("DELETE", `/api/memories/versions/${saved.versionId}`);
    db.store.discardConversation(chat.id);
    return chat;
  };
  for (const title of ["one", "two", "three"]) await undoneIn(title);
  await workspace.purgeTrash();
  assert.equal(cleared(), 1);
  assert.ok(!readFileSync(db.path).includes("QZXMARK"));
  db.store.discardConversation(db.store.createConversation("Nothing undone", "session").id);
  await workspace.purgeTrash();
  assert.equal(cleared(), 1, "Only when something was erased");

  const four = await undoneIn("four");
  t.mock.method(db.store["erasedText"], "committed", () => {});
  db.store.deleteConversation(four.id);
  const waits = () => db.store["db"].prepare("SELECT * FROM erased_text").all().length;
  assert.equal(waits(), 1);
  db.reopen();
  assert.equal(waits(), 0);
  for (const file of ["", "-wal", "-shm"]) assert.ok(!readFileSync(db.path + file).includes("QZXMARK"));
});

test("a start that cannot clear the file after an older release leaves that to the next one", (t) => {
  const db = open(t), warn = t.mock.method(console, "warn", () => {});
  db.store["db"].exec("DELETE FROM memory_changes");
  const exec = DatabaseSync.prototype.exec;
  const full = t.mock.method(DatabaseSync.prototype, "exec", function (this: DatabaseSync, sql: string) {
    if (sql === "VACUUM") throw new Error("disk full");
    return exec.call(this, sql);
  });
  const waits = () => db.store["db"].prepare("SELECT * FROM erased_text").all().length;
  db.reopen();
  assert.deepEqual([waits(), warn.mock.callCount()], [1, 1]);
  full.mock.restore();
  db.reopen();
  assert.deepEqual([waits(), warn.mock.callCount()], [0, 1]);
});

test("a database from before the history keeps its rows, is closed to others, and says that nothing earlier was recorded", async (t) => {
  const db = open(t), hand = await db.project("Hand");
  const { id: botId } = db.store.saveBot({ name: "Reader", objective: "Read", scope: "", appIds: [] });
  await db.byHand("tone", "Plain", { botId });
  const chat = db.store.createConversation("Chat", "session", null, null, hand);
  const { results: [first] } = db.ask(chat.id, "The housing is 18 mm", save("Hand", "housing", "18 mm", "18 mm"));
  await db.request("POST", `/api/memories/${first.id}`, { content: "20 mm" });
  await db.request("PUT", `/api/projects/${hand}/page`, { version: 0, text: "Goal: a hand" });
  const tables = ["projects", "project_pages", "bots", "memories", "memory_versions", "forgotten_memories"];
  const read = () => tables.map((table) => db.store["db"].prepare(`SELECT rowid, * FROM ${table} ORDER BY rowid`).all());
  let before: unknown;
  db.reopen(() => {
    // As the release of 2026-12-26 made it.
    const old = new DatabaseSync(db.path);
    old.exec(`PRAGMA foreign_keys = OFF; DROP TABLE memory_changes; DROP TABLE ended_memories;
      UPDATE memory_versions SET data = json_remove(data, '$.seq');
      CREATE TABLE old (id TEXT PRIMARY KEY, bot_id TEXT REFERENCES bots(id), key TEXT NOT NULL,
        applies_to TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL DEFAULT '', project_id TEXT REFERENCES projects(id));
      INSERT INTO old SELECT id, bot_id, key, applies_to, created_at, project_id FROM memories; DROP TABLE memories; ALTER TABLE old RENAME TO memories;
      CREATE UNIQUE INDEX memory_place ON memories (COALESCE(project_id, bot_id, ''), key, applies_to)`);
    // What it forgot stayed in the file.
    old.exec("PRAGMA secure_delete = OFF; INSERT INTO forgotten_memories VALUES ('', 'QZXMARK', NULL); DELETE FROM forgotten_memories WHERE key = 'QZXMARK'");
    before = tables.map((table) => old.prepare(`SELECT rowid, * FROM ${table} ORDER BY rowid`).all());
    old.close();
    assert.ok(readFileSync(db.path).includes("QZXMARK"));
    chmodSync(db.path, 0o644);
  });
  // Each memory got a number, in order.
  const now = read();
  assert.deepEqual(now[3].map(({ made }) => made), [1, 2]);
  now[3].forEach((row) => { delete row.made; });
  assert.deepEqual(now, before);
  assert.ok(!readFileSync(db.path).includes("QZXMARK"));
  assert.deepEqual(db.store["db"].prepare("PRAGMA foreign_key_check").all(), []);
  for (const file of ["", "-wal", "-shm"]) assert.equal(statSync(db.path + file).mode & 0o777, 0o600);
  const { memory } = db.store, readers = [{ botId, projectId: hand }];
  assert.equal(memory.position(), 1);
  assert.deepEqual(memory.stateAt(0, readers), { projects: [], memories: [], forgotten: [], gaps: [{ why: "not recorded" }] });
  const baseline = memory.stateAt(1, readers);
  assert.deepEqual([baseline.memories.map(({ versions }) => versions.map(({ content }) => content)), baseline.gaps], [[["Plain"], ["18 mm", "20 mm"]], []]);
  await db.request("DELETE", `/api/memories/versions/${first.versionId}`);
  assert.deepEqual(memory.stateAt(1, readers), baseline, "Also after a value of it was undone");
});

test("after the way back to an older release, nothing that was deleted is left in the file", async (t) => {
  const db = open(t), undone = db.said(db.store.createConversation("Chat", "session").id, "tone", "QZXMARK undone", "Like that");
  await db.request("DELETE", `/api/memories/versions/${undone.versionId}`);
  db.reopen(() => {
    // The steps of docs/running.md, and then what an older release forgets. No memory is left.
    const old = new DatabaseSync(db.path);
    old.exec(`PRAGMA secure_delete = OFF; DELETE FROM memory_changes; DELETE FROM ended_memories;
      INSERT INTO forgotten_memories VALUES ('', 'QZXMARK forgotten', NULL); DELETE FROM forgotten_memories WHERE key = 'QZXMARK forgotten'`);
    old.close();
    for (const text of ["undone", "forgotten"]) assert.ok(readFileSync(db.path).includes(`QZXMARK ${text}`), text);
  });
  assert.ok(!readFileSync(db.path).includes("QZXMARK"));
  assert.equal(db.store.memory.position(), 4, "A new baseline, with a number not used before");
});

test("a deletion that another program holds up, or whose VACUUM fails, says so and still clears what it can", async (t) => {
  const db = open(t), warn = t.mock.method(console, "warn", () => {});
  const forget = async (key: string) => db.request("DELETE", `/api/memories/${(await db.byHand(key, "QZXMARK")).id}`);
  const chat = db.store.createConversation("Chat", "session");
  db.store.trashConversation(chat.id);
  const reader = new DatabaseSync(db.path);
  reader.exec("BEGIN; SELECT * FROM memories");
  reader.prepare("SELECT count(*) FROM memories").get();
  await forget("tone");
  assert.equal(warn.mock.callCount(), 1);
  db.store.deleteConversation(chat.id);
  assert.equal(warn.mock.callCount(), 2);
  reader.exec("COMMIT");
  reader.close();
  const exec = db.store["db"].exec.bind(db.store["db"]);
  t.mock.method(db.store["db"], "exec", (sql: string) => {
    if (sql.includes("VACUUM")) throw new Error("database or disk is full");
    exec(sql);
  });
  await forget("size");
  assert.equal(warn.mock.callCount(), 3);
  assert.equal(statSync(`${db.path}-wal`).size, 0, "The log is emptied without it");
});

test("a drive that keeps no access rights does not stop Relay: it warns once, without a path", (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  const refused = t.mock.method(fs, "chmodSync", () => { throw new Error("EPERM"); });
  syncBuiltinESMExports();
  try {
    const { path, reopen } = open(t);
    reopen();
    const settings = () => new ProviderSettingsStore(dirname(path), {});
    settings().save({ mode: "fixture", model: "scripted" });
    assert.equal(settings().status().model, "scripted");
    assert.equal(refused.mock.callCount(), 4);
    assert.equal(warn.mock.callCount(), 1);
    assert.ok(!String(warn.mock.calls[0].arguments).includes(path));
  } finally {
    refused.mock.restore();
    syncBuiltinESMExports();
  }
});

test("a loaded past state gives a question the same as the live one did, in the same order, whatever the clock did", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-01T12:00:00Z") });
  let compared = 0;
  for (let seed = 1; seed <= 12; seed++) {
    let state = seed;
    const random = (n: number) => (state = (state * 48271) % 2147483647) % n;
    const db = open(t), hand = await db.project("Hand"), arm = await db.project("Arm"), readers = [{ botId: null, projectId: hand }];
    const chats = ["one", "two"].map((name) => db.store.createConversation(name, name, null, null, hand).id);
    /** What a new question in Hand is given, and what it finds. */
    const given = (store: Store) => {
      const chat = store.createConversation("asks", `asks ${store.memory.position()}`, null, null, hand), run = store.startRun(chat.id, "Which paint?", "device", "tab");
      const { projects, memories } = store.memory.context({ runId: run.id, step: 1 });
      const found = ["", "paint 1"].map((query) => (store.memory.call({ runId: run.id, step: 1 }, "memory_search", { query }) as SavedMemory[]).map(({ id, content }) => [id, content]));
      store.finishRun(run.id, "completed");
      return { projects, memories, found };
    };
    const seen: Array<[position: number, given: unknown]> = [];
    for (let step = 0; step < 40; step++) {
      // The clock often stands still, and at times goes back.
      t.mock.timers.setTime(Date.now() + [0, 0, 0, 1, 1, -2][random(6)]);
      const list = (await db.request("GET", `/api/memories?projectId=${hand}`)) as Array<SavedMemory & { earlier: SavedMemory[] }>, one = list[random(list.length || 1)];
      const key = `${["paint", "cover", "seal"][random(3)]} ${step}`, content = `${random(3)} coats of ${step}`, chat = chats[random(2)], does = random(12);
      if (does < 4) await db.byHand(key, content, { projectId: [hand, hand, arm, null][random(4)] });
      else if (does < 6 && db.store.conversation(chat)) db.ask(chat, content, save("Hand", key, content, content));
      else if (does < 9 && one?.projectId && db.store.conversation(chat)) {
        // A newer value of the same.
        t.mock.timers.setTime(Math.max(Date.now(), Date.parse(one.statedAt)) + 1);
        db.ask(chat, content, save("Hand", one.key, content, content));
      }
      // One that was saved by hand is erased at once, also where a newer value stays.
      else if (does < 11 && one) await db.request("DELETE", `/api/memories/versions/${[one, ...one.earlier].at(-1)!.versionId}`);
      else if (one && random(3) === 0) await db.request("DELETE", `/api/memories/${one.id}`);
      if (step === 30) db.store.deleteConversation(chat);
      seen.push([db.store.memory.position(), given(db.store)]);
    }
    for (const [position, live] of seen) {
      const past = db.store.memory.stateAt(position, readers);
      // Something of it is forgotten since.
      if (past.gaps.length) continue;
      const other = new Store(":memory:");
      other.memory.load(past);
      assert.deepEqual(given(other), live, `seed ${seed}, change ${position}`);
      other.close();
      compared++;
    }
  }
  assert.ok(compared > 100, `${compared}`);
});

test("memories without a number, from an older release, get the place that they had in every list, whatever the clock did", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-01T12:00:00Z") });
  const db = open(t), hand = await db.project("Hand"), chat = db.store.createConversation("Chat", "session", null, null, hand).id;
  const said = (key: string, later: number) => { t.mock.timers.setTime(Date.now() + later); return db.ask(chat, `${key} is red`, save("Hand", key, "red", `${key} is red`)).results[0]; };
  const lists = async () => [(await db.request("GET", `/api/memories?projectId=${hand}`)).map(({ key }: SavedMemory) => key), db.store.memory.shownIn(chat).memoryIds.length];
  /** All that is or was there, as past states list it. */
  const past = (position: number) => db.store.memory.stateAt(position, [{ botId: null, projectId: hand }]).memories.map(({ key }) => key);
  said("paint", 0);
  // The clock went back.
  said("cover", -200);
  const undone = said("seal", 100);
  said("screw", 200);
  const all = db.store.memory.position();
  await db.request("DELETE", `/api/memories/versions/${undone.versionId}`);
  const before = await lists();
  assert.deepEqual(before, [["paint", "cover", "screw"], 3]);
  const older = (sql: string) => db.reopen(() => { const old = new DatabaseSync(db.path); old.exec(sql); old.close(); });
  older("ALTER TABLE memories DROP COLUMN made; ALTER TABLE ended_memories DROP COLUMN made");
  assert.deepEqual([await lists(), past(all)], [before, ["paint", "cover", "seal", "screw"]]);

  // It runs again, takes out one that has a number, and makes another.
  older(`UPDATE ended_memories SET made = NULL; INSERT INTO memories (id, key, created_at, project_id) VALUES ('new', 'belt', '2026-11-01T00:00:00.000Z', '${hand}');
    INSERT INTO memory_versions VALUES ('new value', 'new', '{"versionId":"new value","content":"blue","origin":"stated","statedAt":"2026-12-02T00:00:00.000Z","savedAt":"2026-12-02T00:00:00.000Z","seq":${all}}')`);
  assert.deepEqual([(await lists())[0], db.store["db"].prepare("SELECT made FROM memories ORDER BY rowid").all().map(({ made }) => made)], [["paint", "cover", "screw", "belt"], [1, 2, 4, 5]]);
  assert.deepEqual(past(all), ["paint", "cover", "seal", "screw", "belt"]);
  said("nut", 1);
  assert.deepEqual((await lists())[0], ["paint", "cover", "screw", "belt", "nut"]);

  // Of values from before the history only the date tells it.
  older(`UPDATE memories SET made = NULL; UPDATE ended_memories SET made = NULL, created_at = '2026-12-01T11:00:00.000Z';
    UPDATE memories SET created_at = '2026-12-02T00:00:00.000Z' WHERE id = 'new';
    UPDATE memory_versions SET data = json_remove(data, '$.seq'); UPDATE ended_memories SET data = json_remove(data, '$.seq')`);
  assert.deepEqual(past(all), ["seal", "paint", "cover", "screw", "belt", "nut"]);
});
