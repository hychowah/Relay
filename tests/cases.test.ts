import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test, { type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { createWorkspace } from "../server/app.ts";
import type { CaseView, Check } from "../server/evaluation/index.ts";
import { startWorkspace } from "../server/runtime.ts";
import { Store } from "../server/store.ts";
import { addWrongAnswers } from "../server/wrong-answers.ts";
import type { Project, Run, SavedMemory } from "../shared/types.ts";

/** A Relay with its database in a private folder, where flags become cases. */
function open(t: TestContext, folder = mkdtempSync(join(tmpdir(), "relay-cases-")), options?: { cases: boolean }) {
  const path = join(folder, "relay.sqlite");
  let store: Store, workspace: ReturnType<typeof createWorkspace>;
  const start = (options?: { cases: boolean }) => {
    store = new Store(path, options);
    workspace = createWorkspace(store, () => [], { mode: "fixture", model: "model" });
    workspace.app.route("/", store.memory.routes());
    addWrongAnswers(workspace.app, store);
    workspace.app.route("/", store.evaluation.routes());
  };
  start(options);
  t.after(() => { store.close(); rmSync(folder, { recursive: true, force: true }); });
  const send = (method: string, route: string, body?: object) =>
    workspace.app.request(route, { method, headers: { "Content-Type": "application/json" }, body: body && JSON.stringify(body) });
  const request = async (method: string, route: string, body?: object) => {
    const answer = await send(method, route, body);
    assert.ok(answer.ok, `${method} ${route} answered ${answer.status}`);
    return answer.status === 204 ? undefined : answer.json();
  };
  return {
    folder, send, request,
    get store() { return store; },
    /** A stop without any farewell looks the same to the next start: each change is whole in the file by then. */
    reopen(between = () => {}) { store.close(); between(); start(); },
    use(model: string) { store.releases.use({ provider: "deepseek", model, effort: "default", prompt: "" }, store.memory.describe()); return store.releases.current()!; },
    project: async (name: string) => (await request("POST", "/api/projects", { name }) as Project).id,
    page: (project: string, version: number, text: string) => request("PUT", `/api/projects/${project}/page`, { version, text }),
    /** A chat, named by its session too. */
    chat: (sessionId: string, project: string | null = null) => ({ id: store.createConversation(sessionId, sessionId, null, null, project).id, sessionId }),
    byHand: (key: string, content: string, owner = {}) => request("POST", "/api/memories", { key, content, ...owner }) as Promise<SavedMemory>,
    step: (session: string) => workspace.agentContext(session)!.step,
    tool: (session: string, name: string, input: object, step?: string) => workspace.toolHandler(session, name, input, { step }) as Promise<any>,
    /** A question and its answer. `saved` is said in it and saved only after it was answered, as the check after a reply does. */
    ask(chat: { id: string; sessionId: string }, text: string, answer: string, saved?: { project: string; key: string; content: string }): { run: Run; answer: string } {
      const run = store.startRun(chat.id, text, "device", "tab"), id = `answer to ${run.id}`;
      workspace.agentContext(chat.sessionId);
      store.message(chat.id, { id, role: "assistant", text: answer, createdAt: new Date().toISOString() });
      store.steps.completed(run.id, id);
      store.finishRun(run.id, "completed");
      if (saved) store.memory.call({ runId: run.id, step: null }, "memory_save", { scope: "project", ...saved, words: text });
      return { run, answer: id };
    },
    flag: (chat: { id: string }, answer: string, note = "") => request("PUT", `/api/conversations/${chat.id}/messages/${answer}/wrong`, { note }),
    unflag: (chat: { id: string }, answer: string) => request("DELETE", `/api/conversations/${chat.id}/messages/${answer}/wrong`),
    /** Every case as its route shows it. */
    cases: async (): Promise<Array<CaseView & Required<Pick<CaseView, "reports">>>> =>
      Promise.all((await request("GET", "/api/cases")).cases.map(({ id }: { id: string }) => request("GET", `/api/cases/${id}`))),
  };
}

test("an answer flagged three turns later by the user, then by the agent, is one case with two reports and what the model had then, through a restart", async (t) => {
  const db = open(t), hand = await db.project("Hand"), old = db.use("deepseek-flash");
  const production = await db.byHand("housing diameter", "18 mm", { projectId: hand });
  await db.page(hand, 0, "Housing: 18 mm");
  const said = db.chat("bench", hand), asked = db.chat("print", hand);
  const { answer } = db.ask(asked, "Which diameter does the prototype housing need?", "18 mm");
  const [{ step, seq: position, at }] = db.store.steps.of(db.store.snapshot(asked.id)!.runs[0].id);
  db.ask(said, "Use 20 mm for the hand bench prototype only.", "Noted.", { project: "Hand", key: "prototype diameter", content: "20 mm, bench only" });
  await db.page(hand, 1, "Housing: 18 mm, prototype 20 mm");
  db.use("another model");
  for (const text of ["And the screws?", "And the cover?"]) db.ask(asked, text, "M3.");
  const third = db.ask(asked, "The prototype takes 20 mm.", "I see.");

  await db.flag(asked, answer, "It is 20 mm");
  assert.deepEqual((await db.cases()).map(({ status, inputs }) => [status, inputs]), [["preparing", undefined]]);
  db.reopen();
  db.store.evaluation.prepare();
  const [first] = await db.cases();
  db.store.startRun(asked.id, "You said 18 mm", "device", "tab");
  await db.tool("print", "answer_wrong", { note: "The prototype is 20 mm", answer: "18 mm" });
  await db.request("POST", `/api/projects/${hand}`, { name: "Robot hand" });
  await db.request("POST", `/api/memories/${production.id}`, { key: "housing diameter", content: "19 mm" });
  db.reopen();
  db.store.evaluation.prepare();

  const all = await db.cases();
  assert.equal(all.length, 1);
  assert.deepEqual([all[0].id, all[0].status, all[0].messageId], [first.id, "candidate", answer]);
  assert.deepEqual(all[0].reports.map(({ by, note }) => [by, note]), [["user", "It is 20 mm"], ["agent", "The prototype is 20 mm"]]);
  assert.equal(all[0].reports[0].foundIn, third.run.messageId, "Where it came to light stands apart from the answer");
  assert.deepEqual(all[0].inputs, first.inputs, "Nothing later gets in");
  const { data } = all[0].inputs!;
  assert.deepEqual([data.releaseId, data.step, data.cutoff, data.project], [old, step, { position, at }, { id: hand }]);
  assert.deepEqual(data.reads.map(({ returned, included, pageVersion }) => [returned, included, pageVersion]),
    [[[production.versionId], [production.versionId], 1]], "The exception was not there to find, and the page is the old one");
});

test("undoing the only mark ends the preparation or withdraws the case; another report or a new mark keeps it", async (t) => {
  const db = open(t), chat = db.chat("chat"), { answer } = db.ask(chat, "Limit?", "18 mm");
  await db.flag(chat, answer);
  await db.unflag(chat, answer);
  db.store.evaluation.prepare();
  assert.deepEqual([await db.cases(), db.store.evaluation.marksIn(chat.id)], [[], []]);
  await db.flag(chat, answer);
  db.store.evaluation.prepare();
  const [{ id }] = await db.cases();
  await db.unflag(chat, answer);
  assert.deepEqual([(await db.cases())[0].status, db.store.evaluation.marksIn(chat.id)], ["withdrawn", []]);
  await db.flag(chat, answer, "Again");
  assert.deepEqual((await db.cases()).map((item) => [item.id, item.status, item.reports.filter((report) => !report.withdrawnAt).length]), [[id, "candidate", 1]]);
});

test("a corrected project is a report on each answer it moves, with its values, and undoing a mark leaves it", async (t) => {
  const db = open(t), hand = await db.project("Hand"), arm = await db.project("Arm"), chat = db.chat("chat");
  const told = db.ask(chat, "The hand housing is 30 mm", "Noted.");
  // The agent files the message before with this one, which makes the two one matter.
  const run = db.store.startRun(chat.id, "The hand cover is 3 mm", "device", "tab"), step = db.step("chat");
  await db.tool("chat", "project_use", { project: "Hand" }, step);
  const save = (key: string, content: string, words: string) => db.tool("chat", "memory_save", { scope: "project", project: "Hand", key, content, words }, step);
  const [housing, cover] = [await save("housing", "30 mm", "The hand housing is 30 mm"), await save("cover", "3 mm", "The hand cover is 3 mm")];
  db.store.message(chat.id, { id: "second", role: "assistant", text: "Noted.", createdAt: new Date().toISOString() });
  db.store.finishRun(run.id, "completed");
  assert.deepEqual([housing.projectId, cover.projectId], [hand, hand]);

  await db.request("PUT", `/api/runs/${run.id}/project`, { projectId: arm });
  db.store.evaluation.prepare();
  const now = await db.request("GET", `/api/memories?projectId=${arm}`) as SavedMemory[];
  const report = (from: SavedMemory) => ["project", "user", { before: { projectId: hand, versionIds: [from.versionId] },
    after: { projectId: arm, versionIds: [now.find(({ key }) => key === from.key)!.versionId] } }, db.store.memory.position()];
  assert.deepEqual((await db.cases()).map(({ messageId, reports }) => [messageId, reports.map(({ kind, by, moved, position }) => [kind, by, moved, position])]),
    [[told.answer, [report(housing)]], ["second", [report(cover)]]]);

  await db.flag(chat, told.answer);
  await db.unflag(chat, told.answer);
  assert.deepEqual([(await db.cases())[0].status, db.store.evaluation.marksIn(chat.id)], ["candidate", []]);

  // The same by the agent, on the user's word.
  db.store.startRun(chat.id, "No, the cover is for the hand", "device", "tab");
  await db.tool("chat", "project_use", { project: "Hand", earlier: "The hand cover is 3 mm" });
  const last = (await db.cases())[1].reports.at(-1)!;
  assert.deepEqual([last.by, last.moved!.after.projectId], ["agent", hand]);
});

test("a step that was not recorded is said to be so, and neither it nor its project is guessed", async (t) => {
  const db = open(t), chat = db.chat("chat"), hand = await db.project("Hand");
  const run = db.store.startRun(chat.id, "Limit?", "device", "tab");
  await db.tool("chat", "project_use", { project: "Hand" }, db.step("chat"));
  db.step("chat");
  db.store.message(chat.id, { id: "early", role: "assistant", text: "Let me see.", createdAt: new Date().toISOString() });
  db.store.message(chat.id, { id: "last", role: "assistant", text: "18 mm", createdAt: new Date().toISOString() });
  db.store.steps.completed(run.id, "last");
  db.store.finishRun(run.id, "completed");
  await db.flag(chat, "early");
  await db.flag(chat, "last");
  db.store.evaluation.prepare();
  assert.deepEqual((await db.cases()).map(({ inputs }) => [inputs!.data.step, inputs!.data.cutoff === null, inputs!.data.project, inputs!.data.runId]), [[null, true, null, run.id], [2, false, { id: hand }, run.id]]);
});

test("a case that cannot be prepared stays whole in the queue and does not hold up the others", async (t) => {
  const db = open(t), chat = db.chat("chat"), first = db.ask(chat, "One?", "1 mm"), second = db.ask(chat, "Two?", "2 mm");
  await db.flag(chat, first.answer);
  await db.flag(chat, second.answer);
  const { steps } = db.store, of = steps.of.bind(steps), said: unknown[][] = [];
  t.mock.method(steps, "of", (id: string) => { if (id === first.run.id) throw new Error("18 mm"); return of(id); });
  t.mock.method(console, "warn", (...words: unknown[]) => said.push(words));
  db.store.evaluation.prepare();
  db.store.evaluation.prepare();
  assert.deepEqual((await db.cases()).map(({ status, inputs }) => [status, !!inputs]), [["preparing", false], ["candidate", true]]);
  assert.deepEqual([said.length, String(said).includes("mm")], [1, false], "It says which, and nothing of what");
  t.mock.method(steps, "of", of);
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() + 10 * 60_000 });
  db.store.evaluation.prepare();
  assert.deepEqual((await db.cases()).map(({ status }) => status), ["candidate", "candidate"]);
});

test("where the data folder is not private there are marks but no cases, and the marks become cases once it is", async (t) => {
  const outside = mkdtempSync(join(tmpdir(), "relay-cases-")), checkout = join(outside, "checkout"), data = join(checkout, "data"), link = join(outside, "link");
  mkdirSync(data, { recursive: true, mode: 0o700 });
  mkdirSync(join(checkout, ".git"));
  symlinkSync(data, link);
  t.after(() => rmSync(outside, { recursive: true, force: true }));
  const db = open(t, link), chat = db.chat("chat"), { answer } = db.ask(chat, "Limit?", "18 mm");
  const marks = () => db.store.evaluation.marksIn(chat.id).length;
  await db.flag(chat, answer);
  db.store.evaluation.prepare();
  assert.deepEqual([await db.cases(), marks()], [[], 1], "A link into a checkout");
  db.reopen(() => { rmSync(join(checkout, ".git"), { recursive: true }); chmodSync(data, 0o755); });
  assert.deepEqual([await db.cases(), marks()], [[], 1], "Other accounts can open it");
  db.reopen(() => chmodSync(data, 0o700));
  db.store.evaluation.prepare();
  assert.deepEqual([(await db.cases()).map(({ status }) => status), marks()], [["candidate"], 1]);
});

test("a Relay that is itself part of a test keeps marks and makes no cases", async (t) => {
  const folder = mkdtempSync(join(tmpdir(), "relay-cases-")), store = new Store(join(folder, "relay.sqlite"), { cases: false });
  t.after(() => { store.close(); rmSync(folder, { recursive: true, force: true }); });
  const chat = store.createConversation("Chat", "chat");
  store.message(chat.id, { id: "answer", role: "assistant", text: "18 mm", createdAt: new Date().toISOString() });
  assert.ok(store.evaluation.flag(chat.id, "answer", "user", ""));
  store.evaluation.prepare();
  const { off, cases } = await (await store.evaluation.routes().request("/api/cases")).json();
  assert.deepEqual([off, cases, store.evaluation.marksIn(chat.id).length], ["This Relay makes no test cases.", [], 1]);
});

test("a running Relay prepares by itself, once no reply is under way", async (t) => {
  const folder = mkdtempSync(join(tmpdir(), "relay-cases-")), path = join(folder, "relay.sqlite");
  const before = new Store(path), chat = before.createConversation("Chat", "chat");
  before.message(chat.id, { id: "answer", role: "assistant", text: "18 mm", createdAt: new Date().toISOString() });
  before.evaluation.flag(chat.id, "answer", "user", "");
  before.close();
  const workspace = await startWorkspace(folder, () => []), look = new DatabaseSync(path, { readOnly: true });
  t.after(async () => { look.close(); await workspace.close(); rmSync(folder, { recursive: true, force: true }); });
  const status = () => look.prepare("SELECT status FROM cases").all().map((row) => row.status);
  for (let n = 0; n < 100 && status()[0] !== "candidate"; n++) await delay(100);
  assert.deepEqual(status(), ["candidate"]);
});

/** The housing example: 18 mm for production, 20 mm for the bench prototype saved too late, and 30 mm in another project. */
async function housing(t: TestContext) {
  const db = open(t), hand = await db.project("Hand"), arm = await db.project("Arm");
  const production = await db.byHand("housing diameter", "18 mm", { projectId: hand });
  await db.byHand("housing diameter", "30 mm", { projectId: arm });
  await db.byHand("cover", "3 mm", { projectId: hand });
  const said = db.chat("bench", hand), asked = db.chat("print", hand), text = "Use 20 mm for the hand bench prototype only.";
  const decided = db.store.startRun(said.id, text, "device", "tab");
  db.step("bench");
  db.store.message(said.id, { id: "noted", role: "assistant", text: "Noted.", createdAt: new Date().toISOString() });
  db.store.finishRun(decided.id, "completed");
  await delay(2);
  const { answer, run } = db.ask(asked, "Which housing diameter does the bench prototype need?", "It needs 18 mm.");
  const late = db.store.memory.call({ runId: decided.id, step: null }, "memory_save",
    { scope: "project", project: "Hand", key: "housing diameter", appliesTo: "bench prototype", content: "20 mm", words: text }) as SavedMemory;
  await db.flag(asked, answer, "The prototype is different");
  db.store.evaluation.prepare();
  const [{ id }] = await db.cases();
  return { db, hand, arm, production, late, said, asked, answer, run, decided, id, look: () => db.request("GET", `/api/cases/${id}`) as Promise<Required<CaseView>> };
}
/** A check in one line. */
const line = (view: Required<CaseView>, { role, question, expects, forbids, source, verified }: Check) => {
  const say = (fact: Check["expects"]) => fact && ("versionId" in fact ? view.values.find((value) => value.versionId === fact.versionId && "content" in value) as SavedMemory : fact).content;
  return [role, "text" in question ? question.text : "the question", say(expects), forbids.map(say).join(), source !== null, verified];
};

test("a value said before the answer and saved after it is proposed, with the source, a fresh question and what must stay", async (t) => {
  const { db, hand, late, said, asked, decided, look } = await housing(t), view = await look();
  assert.deepEqual(view.expected.data.checks.map((check) => line(view, check)), [
    ["flagged", "the question", "20 mm", "18 mm", true, false],
    ["next use", "What is the housing diameter for bench prototype?", "20 mm", "18 mm", true, false],
    ["control", "What is the housing diameter?", "18 mm", "20 mm", false, false],
    ["control", "What is the housing diameter?", "30 mm", "20 mm", false, false],
  ]);
  assert.equal(view.expected.data.source, decided.messageId);
  const value = view.values.find(({ versionId }) => versionId === late.versionId) as SavedMemory & { source: object };
  assert.deepEqual([value.source, value.words], [{ chatId: said.id, messageId: decided.messageId }, "Use 20 mm for the hand bench prototype only."], "Each value names its source");
  assert.ok(!view.inputs.data.reads.some(({ returned }) => returned!.includes(late.versionId)));
  assert.deepEqual([view.missing, view.unusable], [{ retrieval: [], manager: [] }, []]);

  db.store.finishTool(db.store.startTool(view.inputs.data.runId!, "app_read", {}).id, {});
  assert.deepEqual((await look()).missing, { retrieval: [], manager: ["tools"] }, "One kind of replay can be ready without the other");
  const { memories } = db.store.memory.stateAt(db.store.memory.position(), [{ botId: null, projectId: hand }]);
  assert.equal(memories.length, 3, "A flag and its case change no memory");
  assert.doesNotMatch(JSON.stringify(db.store.snapshot(asked.id)), /What is the housing/, "Nothing of a case is in the chat, which bug reports copy");
});

test("without a value to propose, a person picks the message that decided the matter", async (t) => {
  const db = open(t), chat = db.chat("chat"), other = db.chat("other");
  const told = db.ask(other, "The limit is 12 bar", "Noted."), save = () => db.store.memory.call({ runId: told.run.id, step: null }, "memory_save", { scope: "shared", key: "pressure", content: "12 bar", words: "The limit is 12 bar" });
  const saved = save() as SavedMemory, { answer } = db.ask(chat, "How far can I pump it?", "Up to 14 bar.");
  const after = db.ask(chat, "No, 12 bar", "I see.");
  await db.flag(chat, answer);
  db.store.evaluation.prepare();
  const [first] = await db.cases(), route = `/api/cases/${first.id}`;
  assert.deepEqual([first.expected!.data, first.missing], [{ source: null, checks: [] }, { retrieval: [], manager: ["source"] }]);
  const pick = (messageId: string, revision = 1) => db.send("PUT", `${route}/source`, { messageId, revision });
  assert.deepEqual([(await pick(after.run.messageId!)).status, (await pick(told.answer)).status, (await pick("nothing")).status], [400, 400, 400], "Not from after the answer, nor what Relay said");
  const view = await (await pick(told.run.messageId!)).json() as Required<CaseView>;
  assert.deepEqual([view.expected.data.source, view.expected.data.checks[0].expects, view.expected.by, view.missing.manager], [told.run.messageId, { versionId: saved.versionId }, "relay", []]);
});

test("a person edits and verifies checks, each time as a new version, and only then confirms", async (t) => {
  const { db, id, hand, decided, look } = await housing(t), route = `/api/cases/${id}`, before = await look();
  const review = async (decision: string) => (await db.send("POST", `${route}/review`, { decision })).status;
  assert.deepEqual([await review("confirm"), await review("perhaps")], [409, 400], "A proposal is no verdict");
  const checks: Check[] = before.expected.data.checks.map((check) => ({ ...check, verified: true }));
  checks[1] = { ...checks[1], question: { text: "And the prototype?", projectId: hand }, expects: { projectId: hand, key: "housing diameter", content: "20.5 mm", appliesTo: "" }, from: "2026-12-28" };
  const put = async (body: object) => (await db.send("PUT", `${route}/checks`, body)).status;
  for (const wrong of [{ role: "other" }, { question: { text: "" } }, { question: { messageId: "none" } }, { source: "none" }, { from: "soon" }, { expects: { key: "x" } }, { expects: undefined }, { id: checks[0].id }])
    assert.equal(await put({ revision: 1, checks: [checks[0], { ...checks[1], ...wrong }] }), 400, JSON.stringify(wrong));
  assert.equal(await put({ revision: 1, checks }), 200);
  assert.equal(await put({ revision: 1, checks: [] }), 409, "Not over a version that the person did not see");
  await db.request("PUT", `${route}/source`, { revision: 2, messageId: decided.messageId });
  const after = await look();
  assert.deepEqual([after.expected.revision, after.expected.by, after.expected.data.checks], [3, "user", checks], "What a person wrote stays");
  assert.deepEqual([after.inputs, after.membership], [before.inputs, undefined], "Each part has versions of its own");

  assert.equal(await review("keep"), 200);
  assert.deepEqual([(await look()).status, (await look()).membership.data], ["confirmed", { set: "unseen" }]);
  assert.equal(await review("confirm"), 200);
  assert.deepEqual((await look()).membership.data, { set: "regression" });
  await review("dismiss");
  assert.equal((await look()).status, "dismissed");
  assert.equal((await db.send("PUT", "/api/cases/none/checks", {})).status, 404);
});

test("a report of another problem can be split off, and a deleted case is not made again by itself", async (t) => {
  const { db, id, asked, answer } = await housing(t);
  db.store.startRun(asked.id, "And you forgot the cover", "device", "tab");
  await db.tool("print", "answer_wrong", { note: "The cover was missing", answer: "It needs 18 mm." });
  const [{ reports }] = await db.cases(), agent = reports[1].id;
  assert.equal((await db.send("POST", `/api/cases/${id}/split`, { reports: [999] })).status, 400);
  const { id: split } = await db.request("POST", `/api/cases/${id}/split`, { reports: [agent] });
  assert.equal((await db.send("POST", `/api/cases/${split}/review`, { decision: "dismiss" })).status, 409, "Not while it is being prepared");
  db.store.evaluation.prepare();
  const both = await db.cases();
  assert.deepEqual(both.map(({ part, status, reports }) => [part, status, reports.map(({ by }) => by)]), [[1, "candidate", ["user"]], [2, "candidate", ["agent"]]]);
  await db.request("DELETE", `/api/cases/${id}`);
  await db.request("DELETE", `/api/cases/${both[1].id}`);
  db.reopen();
  assert.deepEqual([await db.cases(), db.store.evaluation.marksIn(asked.id).length], [[], 1], "The mark stays");
  await db.flag(asked, answer, "Still wrong");
  assert.equal((await db.cases()).length, 1);
});

test("a case shows nothing and takes no change while its chat is in Trash, and names what is gone", async (t) => {
  const { db, id, said, asked, late, look } = await housing(t), route = `/api/cases/${id}`, before = await look();
  const review = async (decision: string) => (await db.send("POST", `${route}/review`, { decision })).status;
  db.store.trashConversation(asked.id);
  const { cases: [listed] } = await db.request("GET", "/api/cases"), row = { id, chatId: asked.id, messageId: before.messageId, part: 1, status: "candidate", createdAt: before.createdAt };
  assert.deepEqual([await look(), listed], [{ ...row, unavailable: "trash" }, { ...row, reports: 1, unavailable: "trash" }]);
  assert.equal(await review("dismiss"), 409);
  db.store.restoreConversation(asked.id);
  assert.deepEqual(await look(), before, "Restored, it is what it was");

  db.store.trashConversation(said.id);
  assert.deepEqual([(await look()).unusable, (await look()).missing.manager], [before.expected.data.checks.slice(0, 2).map((check) => check.id), ["source"]], "The chat of the source is in Trash");
  db.store.restoreConversation(said.id);
  await db.request("DELETE", `/api/memories/${late.id}`);
  const after = await look();
  assert.deepEqual([after.unusable.length, after.values.find(({ versionId }) => versionId === late.versionId)], [4, { versionId: late.versionId, unavailable: "gone" }]);
  assert.deepEqual([await review("defer"), (await look()).status, await review("withdraw"), (await look()).status], [200, "deferred", 200, "withdrawn"]);
});

test("a question that the user has moved since is only used by a case about the move", async (t) => {
  const db = open(t, undefined, { cases: false }), arm = await db.project("Arm"), chat = db.chat("chat"), { run, answer } = db.ask(chat, "The housing?", "18 mm");
  await db.request("PUT", `/api/runs/${run.id}/project`, { projectId: arm });
  await db.flag(chat, answer);
  // The marks become cases when Relay starts with them: here the correction is a report too.
  db.reopen();
  db.store.evaluation.prepare();
  const [{ id, unavailable }] = await db.cases();
  assert.equal(unavailable, undefined);
  await db.request("POST", `/api/cases/${id}/split`, { reports: (await db.cases())[0].reports.filter(({ kind }) => kind === "wrong").map((report) => report.id) });
  db.store.evaluation.prepare();
  assert.deepEqual((await db.request("GET", "/api/cases")).cases.map((item: CaseView) => [item.unavailable, item.question]), [[undefined, "The housing?"], ["project", undefined]]);
});
