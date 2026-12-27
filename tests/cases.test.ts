import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test, { type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { createWorkspace } from "../server/app.ts";
import type { CaseView, Check } from "../server/evaluation/index.ts";
import { Usable } from "../server/evaluation/usable.ts";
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
    workspace.app.request(route, { method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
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
  const say = (fact: Check["expects"]) => fact && ("versionId" in fact ? view.values.find((value) => value.versionId === fact.versionId && "content" in value) as SavedMemory : fact as SavedMemory).content;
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
  await delay(2);
  const after = db.ask(chat, "No, 12 bar", "I see.");
  await db.flag(chat, answer);
  db.store.evaluation.prepare();
  const [first] = await db.cases(), route = `/api/cases/${first.id}`;
  assert.deepEqual([first.expected!.data, first.missing], [{ source: null, checks: [] }, { retrieval: [], manager: ["source"] }]);
  const pick = (messageId: string) => db.send("PUT", `${route}/source`, { messageId, version: first.version });
  assert.deepEqual([(await pick(after.run.messageId!)).status, (await pick(told.answer)).status, (await pick("nothing")).status], [400, 400, 400], "Not from after the answer, nor what Relay said");
  const view = await (await pick(told.run.messageId!)).json() as Required<CaseView>;
  assert.deepEqual([view.expected.data.source, view.expected.data.checks[0].expects, view.expected.by, view.missing.manager], [told.run.messageId, { versionId: saved.versionId }, "relay", []]);
});

test("a person edits and verifies checks, each time as a new version, and only then confirms", async (t) => {
  const { db, id, hand, decided, look } = await housing(t), route = `/api/cases/${id}`, before = await look();
  const review = async (decision: string) => (await db.send("POST", `${route}/review`, { version: (await look()).version, decision })).status;
  assert.deepEqual([await review("confirm"), await review("perhaps")], [409, 400], "A proposal is no verdict");
  const checks: Check[] = before.expected.data.checks.map((check) => ({ ...check, verified: true }));
  checks[1] = { ...checks[1], question: { text: "And the prototype?", projectId: hand }, expects: { projectId: hand, key: "housing diameter", content: "20.5 mm", appliesTo: "" }, from: "2026-12-28" };
  const put = async (body: object) => (await db.send("PUT", `${route}/checks`, body)).status;
  for (const wrong of [{ role: "other" }, { question: { text: "" } }, { question: { messageId: "none" } }, { source: "none" }, { from: "soon" }, { expects: { key: "x" } }, { expects: undefined }, { id: checks[0].id }])
    assert.equal(await put({ version: "1", checks: [checks[0], { ...checks[1], ...wrong }] }), 400, JSON.stringify(wrong));
  assert.equal(await put({ version: "1", checks }), 200);
  assert.equal(await put({ version: "1", checks: [] }), 409, "Not over a version that the person did not see");
  await db.request("PUT", `${route}/source`, { version: "2", messageId: decided.messageId });
  const after = await look();
  assert.deepEqual([after.expected.revision, after.expected.by, after.expected.data.checks], [3, "user", checks], "What a person wrote stays");
  assert.deepEqual([after.inputs, after.membership], [before.inputs, undefined], "Each part has versions of its own");

  assert.equal(await review("keep"), 200);
  assert.deepEqual([(await look()).status, (await look()).membership.data], ["confirmed", { set: "unseen" }]);
  assert.equal(await review("confirm"), 200);
  assert.deepEqual((await look()).membership.data, { set: "regression" });
  assert.equal((await db.send("POST", `${route}/review`, { version: "1", decision: "dismiss" })).status, 409, "Nor a decision on what they did not see");
  assert.equal(await put({ version: "3", checks: [{ ...checks[0], verified: false }] }), 200);
  assert.deepEqual([(await look()).status, await review("confirm")], ["candidate", 409], "Without a verified check it is confirmed no more");
  await review("dismiss");
  assert.equal((await look()).status, "dismissed");
  for (const [method, part, body] of [["PUT", "checks", null], ["PUT", "source", null], ["POST", "review", null], ["POST", "split", null], ["POST", "split", { reports: [] }],
    ...[{ expects: "18 mm" }, { forbids: [5] }, { question: null }].map((wrong) => ["PUT", "checks", { version: "4", checks: [{ ...checks[0], ...wrong }] }] as const)] as const)
    assert.equal((await db.send(method, `${route}/${part}`, body as object)).status, 400, JSON.stringify(body));
  assert.equal((await db.send("PUT", "/api/cases/none/checks", {})).status, 404);
});

test("a report of another problem can be split off, and a deleted case is not made again by itself", async (t) => {
  const { db, id, asked, answer } = await housing(t);
  db.store.startRun(asked.id, "And you forgot the cover", "device", "tab");
  await db.tool("print", "answer_wrong", { note: "The cover was missing", answer: "It needs 18 mm." });
  const [{ reports }] = await db.cases(), agent = reports[1].id;
  assert.equal((await db.send("POST", `/api/cases/${id}/split`, { reports: [999] })).status, 400);
  const all = await db.send("POST", `/api/cases/${id}/split`, { reports: reports.map((report) => report.id) });
  assert.deepEqual([all.status, /at least one report/.test(await all.text())], [400, true], "Nothing would withdraw a case without a report");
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
  const review = async (decision: string) => (await db.send("POST", `${route}/review`, { version: (await look()).version, decision })).status;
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
  await db.request("PUT", `${route}/checks`, { version: (await look()).version, checks: (await look()).expected.data.checks.map((check) => ({ ...check, verified: true })) });
  assert.equal(await review("confirm"), 409, "No check of it can be used");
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

/** Whether a text stands in any table, or in the bytes of the database's files. */
function holds(db: ReturnType<typeof open>, text: string): string[] {
  const { db: raw } = db.store as unknown as { db: DatabaseSync };
  const tables = raw.prepare("SELECT name FROM sqlite_schema WHERE type = 'table'").all().map(({ name }) => name as string);
  return [...tables.filter((name) => JSON.stringify(raw.prepare(`SELECT * FROM "${name}"`).all()).includes(text)),
    ...["", "-wal"].filter((file) => readFileSync(join(db.folder, `relay.sqlite${file}`)).includes(text)).map((file) => `the file${file}`)];
}

test("a forget takes its words out of notes, checks and waiting cases, and no case shows a message that says them", async (t) => {
  const db = open(t), hand = await db.project("Hand"), chat = db.chat("chat", hand), other = db.chat("other");
  const told = db.ask(chat, "The housing colour is Zinnober", "Noted: Zinnober."), key = "housing colour";
  const saved = db.store.memory.call({ runId: told.run.id, step: null }, "memory_save", { scope: "project", project: "Hand", key, content: "Zinnober", words: "The housing colour is Zinnober" }) as SavedMemory;
  const { answer, run } = db.ask(chat, "Which colour is the housing?", "Blue.");
  const { answer: elsewhere } = db.ask(other, "And the paint?", "Zinnober paint."), { answer: plain } = db.ask(other, "And the screws?", "M4.");
  await db.flag(chat, answer, "I told you that red one"); // In other words: only its case tells what it is about.
  await db.flag(other, elsewhere, "Not Zinnober");
  await db.flag(other, plain, "It is M3");
  db.store.startRun(chat.id, "Wrong colour", "device", "tab");
  await db.tool("chat", "answer_wrong", { note: "It is Zinnober", answer: "Blue." });
  db.store.evaluation.prepare();
  const [{ id }] = await db.cases(), route = `/api/cases/${id}`;
  const fact = { projectId: hand, key: "paint", content: "zinnober, matt", appliesTo: "" };
  const written: Check = { id: "written", role: "control", question: { text: "Is the housing Zinnober?", projectId: hand }, expects: { versionId: saved.versionId }, forbids: [fact], source: null, verified: true };
  await db.request("PUT", `${route}/checks`, { version: "1", checks: [written] });
  await db.request("PUT", `${route}/checks`, { version: "2", checks: [{ ...written, expects: { ...fact, content: "red" } }] });
  await db.flag(other, elsewhere, "Really not Zinnober");
  const waiting = db.ask(other, "What did I say of the paint?", "Nothing.");
  await db.flag(other, waiting.answer, "I said Zinnober");
  const reads = db.store.memory.record(run.id).reads.length, before = (await db.cases()).filter(({ version }) => version);

  await db.request("DELETE", `/api/memories/${saved.id}`);
  assert.equal(holds(db, "Zinnober").join(), "messages,the file", "Only the chat keeps the message, as before");
  db.store.evaluation.prepare();
  const all = await db.cases(), text = JSON.stringify(all);
  assert.doesNotMatch(text, /zinnober|red one/i);
  assert.deepEqual(all.map(({ status, reports }) => [status, reports.map(({ note }) => note)]),
    [["candidate", [null, null]], ["candidate", [null]], ["candidate", ["It is M3"]], ["candidate", [null]]]);
  const { expected, unusable, missing, values } = all[0], gone = { forgotten: true };
  assert.deepEqual([expected!.revision, expected!.data.checks, unusable], [3, [{ ...written, question: gone, expects: gone, forbids: [gone] }], ["written"]]);
  assert.deepEqual([missing, values!.find(({ versionId }) => versionId === saved.versionId)], [{ retrieval: ["values"], manager: ["source"] }, { versionId: saved.versionId, unavailable: "gone" }]);
  assert.deepEqual([all[1].answer, all[1].missing!.retrieval], [{ id: elsewhere, unavailable: "forgotten" }, []]);
  assert.equal((await db.send("PUT", `${route}/checks`, { version: "3", checks: [written] })).status, 409, "What a person had open does not come back");
  for (const { id: seen, version } of before) assert.equal((await db.send("PUT", `/api/cases/${seen}/checks`, { version, checks: [] })).status, 409, "Nor in a case whose checks said nothing of it");
  assert.equal((await db.send("PUT", `${route}/source`, { version: all[0].version, messageId: told.run.messageId })).status, 400);
  assert.deepEqual(db.store.evaluation.marksIn(other.id).map(({ note }) => note), ["", "It is M3", ""], "The marks stay");
  assert.equal(db.store.memory.record(run.id).reads.length, reads);

  // A mark made later on an answer from before the forget.
  await db.flag(chat, told.answer);
  db.store.evaluation.prepare();
  assert.doesNotMatch(JSON.stringify(await db.cases()), /zinnober/i);
});

test("automatic clean-up keeps the chats that a waiting or confirmed case needs, until it is dismissed", async (t) => {
  const { db, id, said, asked, look } = await housing(t), other = db.chat("other");
  const free = () => db.store.conversationItems().map((item) => item.id);
  assert.deepEqual(free(), [other.id]);
  await db.request("PUT", `/api/cases/${id}/checks`, { version: "1", checks: (await look()).expected.data.checks.map((check) => ({ ...check, verified: true })) });
  await db.request("POST", `/api/cases/${id}/review`, { version: "2", decision: "confirm" });
  assert.deepEqual(free(), [other.id]);
  await db.request("POST", `/api/cases/${id}/review`, { version: "2", decision: "dismiss" });
  assert.deepEqual(free().sort(), [said.id, asked.id, other.id].sort());
  const { answer } = db.ask(other, "One?", "Two.");
  await db.flag(other, answer);
  assert.ok(!free().includes(other.id), "Also before it is prepared");
});

test("an undone value whose chat is deleted stays while a case of another chat uses it, and no longer", async (t) => {
  for (const end of ["dismiss", "delete", "clear", "chat", "checks"]) {
    const { db, id, said, asked, late, production, look } = await housing(t), route = `/api/cases/${id}`;
    // One undone while its chat is there, and one without a chat, which an Undo erases when nothing needs it.
    const unused = await db.byHand("tone", "Quittengelb");
    for (const { versionId } of [late, production, unused]) await db.request("DELETE", `/api/memories/versions/${versionId}`);
    assert.deepEqual(holds(db, "Quittengelb"), []);
    db.store.deleteConversation(said.id);
    db.reopen();
    const { values, unusable, missing } = await look(), kept = values.filter((value) => "ended" in value && value.ended) as Array<SavedMemory & { source: unknown }>;
    assert.deepEqual(kept.map(({ content, source, words }) => [content, source, words !== undefined]).sort(), [["18 mm", null, false], ["20 mm", null, true]]);
    assert.deepEqual([unusable.length, missing.manager], [2, ["source"]], "The message itself is gone");
    if (end === "dismiss") await db.request("POST", `${route}/review`, { version: "1", decision: "dismiss" });
    if (end === "delete") await db.request("DELETE", route);
    if (end === "clear") db.store.evaluation.stored().forget(db.store.evaluation.stored().items().map((item) => item.id));
    if (end === "chat") db.store.deleteConversation(asked.id);
    // The value given to the model is still in the inputs.
    if (end === "checks") await db.request("PUT", `${route}/checks`, { version: "1", checks: [] });
    assert.deepEqual(db.store.memory.values([late.versionId, production.versionId]).map(({ content }) => content), end === "checks" ? ["18 mm"] : [], end);
    if (end !== "checks") assert.deepEqual(holds(db, "Use 20 mm"), []);
  }
});

/** What a release from before the cases does with the stopped Relay's database. */
function inOlderRelease(folder: string, { deletes = [], marks = [], by = "user", note = "Again" }: { deletes?: string[]; marks?: string[]; by?: string; note?: string }) {
  const raw = new DatabaseSync(join(folder, "relay.sqlite"));
  raw.exec("CREATE TABLE wrong_answers (message_id TEXT PRIMARY KEY, data TEXT NOT NULL)");
  for (const messageId of marks) raw.prepare("INSERT INTO wrong_answers VALUES (?, ?)").run(messageId, JSON.stringify({ messageId, by, note, at: new Date().toISOString() }));
  for (const id of deletes) raw.exec(`DELETE FROM tools WHERE run_id IN (SELECT id FROM runs WHERE conversation_id = '${id}'); DELETE FROM runs WHERE conversation_id = '${id}';
    UPDATE memory_versions SET data = json_remove(data, '$.sourceConversationId', '$.sourceMessageId') WHERE json_extract(data, '$.sourceConversationId') = '${id}';
    DELETE FROM messages WHERE conversation_id = '${id}'; DELETE FROM conversations WHERE id = '${id}'`);
  raw.close();
}

test("chats that an older release deleted go whole, whichever goes first, also with a case that uses an undone value and one that waits", async (t) => {
  for (const first of [0, 1]) {
    const db = open(t), kept = db.chat("kept"), paint = await db.byHand("paint", "Zinnober"), tone = await db.byHand("tone", "Karmesin");
    const chats = [db.chat("one"), db.chat("two")].sort((a, b) => a.id.localeCompare(b.id)), using = chats[first], waiting = chats[1 - first], unmarked = db.chat("unmarked");
    await db.flag(using, db.ask(using, "Which paint?", "Blue.").answer);
    db.store.evaluation.prepare();
    db.ask(unmarked, "Is it Karmesin?", "No.");
    await db.request("DELETE", `/api/memories/${tone.id}`);
    // Only the case holds the value now.
    await db.request("DELETE", `/api/memories/versions/${paint.versionId}`);
    assert.equal(db.store.memory.values([paint.versionId]).length, 1);
    await db.flag(waiting, db.ask(waiting, "And the lid?", "Blue.").answer);
    await db.flag(kept, db.ask(kept, "Which screws?", "M4.").answer);

    db.reopen(() => inOlderRelease(db.folder, { deletes: [using.id, waiting.id, unmarked.id] }));
    assert.deepEqual(holds(db, "Zinnober"), []);
    const { db: raw } = db.store as unknown as { db: DatabaseSync };
    assert.deepEqual(raw.prepare("SELECT id FROM case_forgotten").all().map(({ id }) => id), ["the last forget"]);
    db.store.evaluation.prepare();
    assert.deepEqual((await db.cases()).map(({ chatId, status }) => [chatId, status]), [[kept.id, "candidate"]]);
  }
});

test("an answer marked again in an older release gets a case again, also when its case was deleted or dismissed", async (t) => {
  const db = open(t), chat = db.chat("chat"), answers = ["One?", "Two?"].map((question) => db.ask(chat, question, "No.").answer);
  for (const answer of answers) await db.flag(chat, answer);
  db.store.evaluation.prepare();
  const [first, second] = await db.cases();
  await db.request("DELETE", `/api/cases/${first.id}`);
  await db.request("POST", `/api/cases/${second.id}/review`, { version: "1", decision: "dismiss" });
  db.reopen(() => inOlderRelease(db.folder, { marks: answers }));
  db.store.evaluation.prepare();
  assert.deepEqual((await db.cases()).map(({ messageId, status, reports }) => [messageId, status, reports.map(({ note }) => note)]).sort(),
    answers.map((answer) => [answer, "candidate", ["Again"]]).sort());
});

test("what an older release marked is taken up whole: a value stays for each case that opens again, and the agent's note goes where something was forgotten", async (t) => {
  const db = open(t), chats = [db.chat("one"), db.chat("two"), db.chat("three")], tone = await db.byHand("tone", "Karmesin");
  const answers = [db.ask(chats[0], "Is it Karmesin?", "No.").answer];
  await db.request("DELETE", `/api/memories/${tone.id}`);
  const paint = await db.byHand("paint", "Zinnober");
  for (const chat of chats.slice(1)) answers.push(db.ask(chat, "Which paint?", "Blue.").answer);
  for (const [index, answer] of answers.entries()) await db.flag(chats[index], answer);
  db.store.evaluation.prepare();
  await db.request("DELETE", `/api/memories/versions/${paint.versionId}`);
  for (const index of [0, 1]) await db.unflag(chats[index], answers[index]);
  db.reopen(() => inOlderRelease(db.folder, { deletes: [chats[2].id], marks: answers.slice(0, 2), by: "agent", note: "It was Karmesin" }));
  assert.deepEqual((await db.cases()).map(({ status, reports }) => [status, reports.at(-1)!.note]), [["candidate", null], ["candidate", "It was Karmesin"]]);
  assert.equal(db.store.memory.values([paint.versionId]).length, 1);
});

test("a chat deleted by hand takes its cases, notes and marks along, also when an older release deleted it", async (t) => {
  for (const older of [false, true]) {
    const { db, asked } = await housing(t);
    if (older) db.reopen(() => inOlderRelease(db.folder, { deletes: [asked.id] }));
    else db.store.deleteConversation(asked.id);
    assert.deepEqual([await db.cases(), db.store.evaluation.marksIn(asked.id)], [[], []]);
    assert.deepEqual(holds(db, "The prototype is different"), [], "Nor in the bytes of the file");
    assert.deepEqual(["flags", "cases", "case_revisions"].filter((name) => (db.store as unknown as { db: DatabaseSync }).db.prepare(`SELECT 1 FROM ${name}`).get()), []);
  }
});

test("after a forget no case holds a bot's text that says it, and a search or a message that says it holds up a replay", async (t) => {
  const db = open(t), bot = db.store.saveBot({ name: "Painter", objective: "Paint all of it Zinnober.", scope: "Paint", appIds: [] });
  const chat = { id: db.store.createConversation("Chat", "chat", bot.id).id, sessionId: "chat" }, told = db.ask(chat, "The primer is grey", "Noted.");
  const colour = await db.byHand("colour", "Zinnober");
  db.ask(chat, "And Zinnober over it", "Yes.");
  const run = db.store.startRun(chat.id, "Which primer?", "device", "tab");
  await db.tool("chat", "memory_search", { query: "primer under Zinnober" }, db.step("chat"));
  db.step("chat");
  db.store.message(chat.id, { id: "white", role: "assistant", text: "White.", createdAt: new Date().toISOString() });
  db.store.steps.completed(run.id, "white");
  db.store.finishRun(run.id, "completed");
  await db.flag(chat, "white");
  db.store.evaluation.prepare();
  const [{ id, inputs }] = await db.cases();
  assert.ok("objective" in inputs!.data.bot!, "A copy, since Relay keeps no old version of it");
  await db.request("PUT", `/api/cases/${id}/source`, { version: "1", messageId: told.run.messageId });
  const waiting = db.ask(chat, "And the lid?", "White too.");
  await db.flag(chat, waiting.answer);

  await db.request("DELETE", `/api/memories/${colour.id}`);
  db.store.evaluation.prepare();
  const [prepared, later] = await db.cases();
  assert.deepEqual([prepared.inputs!.data.bot, later.inputs!.data.bot], [{ id: bot.id, changed: true }, { id: bot.id, changed: true }]);
  assert.deepEqual(prepared.missing, { retrieval: ["search", "values"], manager: ["bot", "messages"] }, "The manager starts before it was saved");
  assert.deepEqual(holds(db, "Zinnober"), ["messages", "tools", "bots", "the file"], "Where the user can see and change it");
});

test("what says a forgotten value in a page, in the words of another value or in a reply still to come is not shown either", async (t) => {
  const db = open(t), hand = await db.project("Hand"), said = db.chat("said", hand), asked = db.chat("asked", hand), words = "The housing is 18 mm and the colour is Zinnober";
  await db.request("PUT", `/api/projects/${hand}/page`, { version: 0, text: "Colour: Zinnober" });
  const told = db.ask(said, words, "Noted.");
  const save = (key: string, content: string) => db.store.memory.call({ runId: told.run.id, step: null }, "memory_save", { scope: "project", project: "Hand", key, content, words }) as SavedMemory;
  const housing = save("housing", "18 mm"), colour = save("colour", "Zinnober"), { answer } = db.ask(asked, "How big is the housing?", "20 mm");
  await db.flag(asked, answer);
  db.store.evaluation.prepare();
  assert.equal((await db.cases())[0].page!.text, "Colour: Zinnober");

  // The agent forgets it, and its reply, stored afterwards, still says it.
  const run = db.store.startRun(asked.id, "Forget the colour", "device", "tab");
  await db.tool("asked", "memory_forget", { id: colour.id }, db.step("asked"));
  await db.tool("asked", "memory_search", { query: "instead of Zinnober" }, db.step("asked"));
  db.step("asked");
  db.store.message(asked.id, { id: "done", role: "assistant", text: "I no longer know that it is Zinnober.", createdAt: new Date().toISOString() });
  db.store.steps.completed(run.id, "done");
  await db.tool("asked", "answer_wrong", { note: "It was Zinnober", answer: "20 mm" });
  db.store.finishRun(run.id, "completed");
  await db.flag(asked, "done");
  db.store.deleteConversation(said.id);
  db.store.evaluation.prepare();
  const all = await db.cases(), kept = all[0].values!.find(({ versionId }) => versionId === housing.versionId) as SavedMemory;
  assert.doesNotMatch(JSON.stringify(all), /zinnober/i);
  assert.deepEqual([kept.content, kept.words, all[0].page!.text, all[0].missing!.retrieval.includes("page"), all[1].missing!.retrieval.includes("search"), all[1].answer], ["18 mm", undefined, null, true, true, { id: "done", unavailable: "forgotten" }]);
  // A past state, for a reader of the project and for one outside it, who is given the page's first line.
  const { position } = all[0].inputs!.data.cutoff!, usable = new Usable((db.store as unknown as { db: DatabaseSync }).db, db.store);
  for (const projectId of [hand, null]) {
    const readers = [{ botId: null, projectId }];
    assert.match(JSON.stringify(db.store.memory.stateAt(position, readers)), /zinnober/i);
    assert.doesNotMatch(JSON.stringify(usable.state(position, readers)), /zinnober/i);
  }
  await db.request("PUT", `/api/projects/${hand}/page`, { version: 1, text: "Colour: open" });
  const later = await db.cases();
  assert.doesNotMatch(JSON.stringify(later), /zinnober/i);
  assert.ok(later.every(({ missing }) => missing!.retrieval.includes("page")));

  // The next forget drops the marks of what has gone since: of the page's old version and of the value itself.
  const marked = () => (db.store as unknown as { db: DatabaseSync }).db.prepare("SELECT id FROM case_forgotten WHERE chat_id IS NULL ORDER BY id").all().map(({ id }) => id);
  assert.deepEqual(marked(), [housing.versionId, `${hand} page 1`, "the last forget"].sort());
  await db.request("DELETE", `/api/memories/${housing.id}`);
  assert.deepEqual(marked(), ["the last forget"]);
});

test("words withheld for the message they came from stay so when an older release deletes its chat", async (t) => {
  const db = open(t), said = db.chat("said"), asked = db.chat("asked"), words = "the coat goes on as before";
  const told = db.ask(said, `The lid is Zinnober and ${words}`, "Noted.");
  const save = (key: string, content: string, words: string) => db.store.memory.call({ runId: told.run.id, step: null }, "memory_save", { scope: "shared", key, content, words }) as SavedMemory;
  const lid = save("lid", "Zinnober", "The lid is Zinnober"), coat = save("coat", "as before", words);
  await db.flag(asked, db.ask(asked, "Which coat?", "None.").answer);
  db.store.evaluation.prepare();
  const shown = async () => (await db.cases())[0].values!.map((value) => "content" in value && value.versionId === coat.versionId ? value.words : "gone");
  assert.ok((await shown()).includes(words));
  await db.request("DELETE", `/api/memories/${lid.id}`);
  assert.deepEqual((await shown()).sort(), ["gone", undefined]);
  db.reopen(() => inOlderRelease(db.folder, { deletes: [said.id] }));
  assert.deepEqual((await shown()).sort(), ["gone", undefined]);
});

test("a case in Trash keeps its mark, and one that needs another chat's message keeps that chat and can be edited without it", async (t) => {
  const { db, id, asked, answer, look } = await housing(t), route = `/api/cases/${id}`, other = db.chat("other"), near = db.ask(other, "And the cover?", "3 mm");
  db.store.trashConversation(asked.id);
  await db.send("DELETE", `/api/conversations/${asked.id}/messages/${answer}/wrong`);
  db.store.restoreConversation(asked.id);
  assert.equal((await look()).status, "candidate");
  const control: Check = { id: "near", role: "control", question: { messageId: near.run.messageId! }, expects: null, forbids: [], source: null, verified: true };
  await db.request("PUT", `${route}/checks`, { version: "1", checks: [control] });
  assert.ok(!db.store.conversationItems().some((item) => item.id === other.id));
  db.store.deleteConversation(other.id);
  assert.deepEqual((await look()).unusable, ["near"]);
  await db.request("PUT", `${route}/checks`, { version: "2", checks: [{ ...control, verified: false }] });
});

test("a reply from before a forget that is recovered after it is not shown, and one that broke off long ago still is", async (t) => {
  const db = open(t), chat = db.chat("chat"), other = db.chat("other"), colour = await db.byHand("colour", "Zinnober"), createdAt = new Date().toISOString();
  const stopped = db.store.startRun(other.id, "Which bolt?", "device", "tab");
  db.store.message(other.id, { id: "bolt", role: "assistant", text: "The bolt is 40", createdAt });
  db.store.finishRun(stopped.id, "cancelled");
  await db.flag(other, "bolt");
  db.store.finishRun(db.store.startRun(chat.id, "Which colour?", "device", "tab").id, "failed");
  const run = db.store.startRun(chat.id, "Forget the colour", "device", "tab");
  await db.tool("chat", "memory_forget", { id: colour.id }, db.step("chat"));
  db.store.recoverReplies(chat.id, run.messageId, [{ id: "late", role: "assistant", text: "It is Zinnober.", createdAt }]);
  db.store.finishRun(run.id, "completed");
  await db.flag(chat, "late");
  const next = db.store.startRun(chat.id, "That was wrong", "device", "tab");
  await db.tool("chat", "answer_wrong", { note: "The colour was Zinnober" });
  db.store.finishRun(next.id, "completed");
  db.store.evaluation.prepare();
  const [bolt, late] = await db.cases();
  assert.deepEqual([bolt.answer?.id, "text" in bolt.answer!, late.answer], ["bolt", true, { id: "late", unavailable: "forgotten" }]);
  assert.deepEqual(holds(db, "Zinnober").filter((place) => !place.startsWith("the file")), ["messages"]);
});

test("the words of a value stay hidden when it moved after the forget and its chat is deleted", async (t) => {
  const db = open(t), hand = await db.project("Hand"), arm = await db.project("Arm"), said = db.chat("said"), asked = db.chat("asked", arm);
  const words = "The Hand housing is 18 mm and the colour is Zinnober", told = db.ask(said, words, "Noted.");
  await db.request("PUT", `/api/runs/${told.run.id}/project`, { projectId: hand });
  const [, colour] = [["housing", "18 mm"], ["colour", "Zinnober"]].map(([key, content]) =>
    db.store.memory.call({ runId: told.run.id, step: null }, "memory_save", { scope: "project", project: "Hand", key, content, words }) as SavedMemory);
  await db.request("DELETE", `/api/memories/${colour.id}`);
  await db.request("PUT", `/api/runs/${told.run.id}/project`, { projectId: arm });
  const { answer } = db.ask(asked, "How big is the housing?", "20 mm");
  await db.flag(asked, answer);
  db.store.evaluation.prepare();
  const shown = async () => { const all = await db.cases(); assert.match(JSON.stringify(all), /18 mm/); assert.doesNotMatch(JSON.stringify(all), /Zinnober/); };
  await shown();
  db.store.deleteConversation(said.id);
  await shown();
});
