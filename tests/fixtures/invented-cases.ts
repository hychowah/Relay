import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { createWorkspace } from "../../server/app.ts";
import type { CaseView, PaidModels } from "../../server/evaluation/index.ts";
import { Store } from "../../server/store.ts";
import { addWrongAnswers } from "../../server/wrong-answers.ts";
import type { Project, Run, SavedMemory } from "../../shared/types.ts";

/** A Relay with its database in a private folder, where flags become cases. `models`: what it has for the real ones. */
export function open(t: TestContext, folder = mkdtempSync(join(tmpdir(), "relay-cases-")), options?: { cases: boolean }, models?: PaidModels) {
  const path = join(folder, "relay.sqlite");
  let store: Store, workspace: ReturnType<typeof createWorkspace>;
  const start = (options?: { cases: boolean }) => {
    store = new Store(path, options);
    workspace = createWorkspace(store, () => [], { mode: "fixture", model: "model" });
    workspace.app.route("/", store.memory.routes());
    addWrongAnswers(workspace.app, store);
    workspace.app.route("/", store.evaluation.routes(models));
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
    folder, send, request, fetch: async (request: Request): Promise<Response> => workspace.app.fetch(request),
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

/** The housing example: 18 mm for production, 20 mm for the bench prototype saved too late, and 30 mm in another project. */
export async function housing(t: TestContext) {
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

/**
 * The same with the names and words of the made-up conversations, which their
 * scripted models know, and with real pauses: 4 s after the exception was said
 * comes the question, and only 6 s after that the check after the first reply saved it. The user
 * chose the project of both chats or, with `chosen` false, it is one chat that
 * Relay put there. With `inReply` the model saved it itself, 0.8 s after the
 * message, and no check came after the question. `meanwhile` happens in the pause before that.
 */
export async function exception(t: TestContext, { chosen = true, inReply = false, models, meanwhile }: { chosen?: boolean; inReply?: boolean; models?: PaidModels; meanwhile?: (made: { db: ReturnType<typeof open>; hand: string; arm: string; said: { id: string } }) => unknown } = {}) {
  // Only what the clock shows is made up.
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-01T09:00:00.000Z") });
  const later = (ms: number) => t.mock.timers.setTime(Date.now() + ms);
  const db = open(t, undefined, undefined, models), hand = await db.project("Robot hand"), arm = await db.project("Robot arm");
  const production = await db.byHand("housing", "The housing is 18 mm.", { projectId: hand });
  await db.byHand("housing", "The housing is 30 mm.", { projectId: arm });
  later(60_000);
  const said = db.chat("bench", chosen ? hand : null), asked = chosen ? db.chat("print", hand) : said, text = "Use 20 mm for the hand's bench prototype only.";
  if (!chosen) {
    db.store.startRun(said.id, "Now the hand.", "device", "tab");
    await db.tool("bench", "project_use", { project: "Robot hand" }, db.step("bench"));
    db.step("bench");
    db.store.finishRun(db.store.snapshot(said.id)!.runs[0].id, "completed");
    later(5000);
  }
  const decided = db.store.startRun(said.id, text, "device", "tab");
  const exceptional = { scope: "project", project: "Robot hand", key: "housing", appliesTo: "bench prototype", content: "The housing is 20 mm.", words: text };
  if (inReply) {
    later(200);
    const looks = db.step("bench");
    later(300);
    await db.tool("bench", "memory_search", { query: "housing" }, looks);
    later(100);
    const saves = db.step("bench");
    later(200);
    await db.tool("bench", "memory_save", exceptional, saves);
    later(50);
    db.step("bench");
    later(150);
  } else {
    db.step("bench");
    later(1000);
  }
  db.store.message(said.id, { id: "noted", role: "assistant", text: "Noted.", createdAt: new Date().toISOString() });
  db.store.finishRun(decided.id, "completed");
  let checked = (_found: string) => {};
  const check = inReply ? undefined : db.store.memory.afterReply(decided.id, () => new Promise((done) => { checked = done; }), new AbortController().signal);
  later(1500);
  await meanwhile?.({ db, hand, arm, said });
  later(1500);
  const { answer, run } = db.ask(asked, "Which housing does the bench prototype need?", "The housing is 18 mm.");
  if (!inReply) await db.store.memory.afterReply(run.id, async () => '{"memories":[]}', new AbortController().signal);
  later(6000);
  checked(JSON.stringify({ memories: [exceptional] }));
  await check;
  const late = db.store.memory.values().find(({ content }) => content === "The housing is 20 mm.")!;
  later(1000);
  await db.flag(asked, answer, "The prototype is different");
  db.store.evaluation.prepare();
  const { id } = (await db.cases()).find(({ messageId }) => messageId === answer)!;
  return { db, hand, arm, production, late, said, asked, answer, run, decided, id, later, look: () => db.request("GET", `/api/cases/${id}`) as Promise<Required<CaseView>> };
}

/** Whether a text stands in any table, or in the bytes of the database's files. */
export function holds(db: ReturnType<typeof open>, text: string): string[] {
  const { db: raw } = db.store as unknown as { db: DatabaseSync };
  const tables = raw.prepare("SELECT name FROM sqlite_schema WHERE type = 'table'").all().map(({ name }) => name as string);
  return [...tables.filter((name) => JSON.stringify(raw.prepare(`SELECT * FROM "${name}"`).all()).includes(text)),
    ...["", "-wal"].filter((file) => readFileSync(join(db.folder, `relay.sqlite${file}`)).includes(text)).map((file) => `the file${file}`)];
}

/** Verifies every check of a case, or these in their place, and confirms it. */
export async function confirm({ request }: Pick<ReturnType<typeof open>, "request">, id: string, checks?: object[]) {
  const { version, expected } = await request("GET", `/api/cases/${id}`) as Required<CaseView>;
  const view = await request("PUT", `/api/cases/${id}/checks`, { version, checks: checks ?? expected.data.checks.map((check) => ({ ...check, verified: true })) });
  await request("POST", `/api/cases/${id}/review`, { version: view.version, decision: "confirm" });
}
