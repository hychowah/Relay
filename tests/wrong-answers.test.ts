import test from "node:test";
import assert from "node:assert/strict";
import { createWorkspace } from "../server/app.ts";
import { addWrongAnswers } from "../server/wrong-answers.ts";
import { Store } from "../server/store.ts";
import { inside } from "./fixtures/memory-inside.ts";

test("an answer marked wrong keeps what the model was given, changes no memory, and goes with its conversation", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-10T09:00:00Z") });
  const store = new Store(":memory:");
  const workspace = createWorkspace(store, () => [], { mode: "fixture", model: "model-1" });
  addWrongAnswers(workspace.app, store);
  store.releases.use({ provider: "fixture", model: "model-1", effort: "default", prompt: "" }, store.memory.describe());
  try {
    const project = inside(store).projects.create("Arm").id, page = (version: number, text: string) => inside(store).projects.savePage(project, version, text);
    const chat = store.createConversation("Gearbox", "session", null, null, project);
    const limit = inside(store).memory.save({ botId: null, key: "housing limit" }, { content: "18 mm", origin: "stated", statedAt: "2026-12-01T09:00:00.000Z" });
    const ask = (text: string) => store.startRun(chat.id, text, "device", "tab");
    store.finishRun(ask("Hello").id, "completed"); // In the same millisecond as the next.
    const run = ask("What is the housing limit?");
    workspace.agentContext("session");
    page(0, "Housing: 18 mm");
    workspace.agentContext("session");
    page(1, "Housing: 25 mm");
    store.finishTool(store.startTool(run.id, "memory_search", { query: "housing" }).id, []);
    store.message(chat.id, { id: "answer", role: "assistant", text: "20 mm", createdAt: new Date().toISOString() });
    store.finishRun(run.id, "completed");

    const request = (path: string, method = "GET", body?: unknown) => workspace.app.request(path, { method,
      headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    const mark = `/api/conversations/${chat.id}/messages/answer/wrong`;
    assert.equal((await request(mark, "PUT", { note: " It is 18 mm " })).status, 200);
    assert.equal((await request(mark.replace("answer", run.messageId), "PUT", {})).status, 404, "Only answers");
    assert.deepEqual(store.snapshot(chat.id)!.wrongAnswers.map(({ messageId, by, note }) => [messageId, by, note]), [["answer", "user", "It is 18 mm"]]);
    const [review] = await (await request("/api/wrong-answers")).json();
    assert.deepEqual([review.question, review.answer, review.tools[0].name], ["What is the housing limit?", "20 mm", "memory_search"]);
    assert.deepEqual([review.given[0].model, review.given[0].steps, review.given[0].at, review.given[0].memories[0].content],
      ["model-1", 1, ["2026-12-10T09:00:00.000Z"], "18 mm"]);
    assert.equal(review.memoryChecks, "not recorded", "Not nothing: no check has ended");
    assert.deepEqual([review.project, review.given.map((step: { page: unknown }) => step.page)],
      [{ name: "Arm", by: "user" }, [{ project: "Arm", version: 0, text: "" }, { project: "Arm", version: 1, text: "Housing: 18 mm" }]], "The page as each step was given it, not as it is now");
    assert.equal(inside(store).memory.list()[0].versionId, limit.versionId);

    assert.equal(store.markWrong(chat.id, "answer", "agent", "Wrong limit.")!.note, "It is 18 mm", "The user's note stays");

    assert.equal((await request(mark, "DELETE")).status, 204);
    assert.deepEqual(await (await request("/api/wrong-answers")).json(), []);
    t.mock.timers.tick(1000);
    ask("That is wrong, is it not?");
    const byAgent = await workspace.toolHandler("session", "answer_wrong", { note: "The limit is 18 mm." }) as { messageId: string; by: string };
    assert.deepEqual([byAgent.messageId, byAgent.by], ["answer", "agent"]);
    const check = { startedAt: "2026-12-10T09:00:01.000Z", endedAt: "2026-12-10T09:00:02.000Z", outcome: "nothing" as const };
    store.addCheck(run.id, check);
    inside(store).memory.forget(limit.id);
    const [later] = await (await request("/api/wrong-answers")).json();
    assert.deepEqual([later.given[1].memories, later.given[1].page], [[{ versionId: limit.versionId, removed: true }], { project: "Arm", version: 1, removed: true }],
      "A forgotten value does not come back here");
    assert.deepEqual(later.memoryChecks, [check]);
    store.deleteConversation(chat.id);
    assert.deepEqual(await (await request("/api/wrong-answers")).json(), []);
  } finally { await workspace.close().catch(() => {}); store.close(); }
});

test("the agent marks an earlier answer by quoting it, and only one that its words tell apart", async () => {
  const store = new Store(":memory:");
  const workspace = createWorkspace(store, () => [], { mode: "fixture", model: "model" });
  try {
    const chat = store.createConversation("Housing", "session");
    const turn = (text: string, answer?: string) => {
      const run = store.startRun(chat.id, text, "device", "tab");
      if (!answer) return;
      store.message(chat.id, { id: answer, role: "assistant", text: answer, createdAt: new Date().toISOString() });
      store.finishRun(run.id, "completed");
    };
    turn("What is the limit for the hand?", "The hand's housing is **20 mm** in production.");
    turn("And for the arm?", "The arm's housing is 30 mm.");
    turn("Thanks.", "You are welcome.");
    turn("Are you sure about the hand?");
    const wrong = async (answer?: string) => await workspace.toolHandler("session", "answer_wrong", { note: "It is 18 mm.", answer }) as { messageId?: string; error?: string };
    assert.match((await wrong("housing is"))!.error!, /More than one/);
    assert.match((await wrong("Are you sure"))!.error!, /copied exactly from your answer/, "The user's words are no answer");
    assert.equal((await wrong("housing is 20 mm in production")).messageId, "The hand's housing is **20 mm** in production.");
    assert.equal((await wrong("")).messageId, "You are welcome.", "Blank is not given");
    assert.deepEqual(store.snapshot(chat.id)!.tools.at(-2)!.input, { note: "It is 18 mm." }, "Forgetting would not reach the quoted words here");
    assert.equal(store.snapshot(chat.id)!.wrongAnswers.length, 2);
  } finally { await workspace.close().catch(() => {}); store.close(); }
});
