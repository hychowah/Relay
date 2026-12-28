import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import type { ComparisonView } from "../../server/evaluation/index.ts";
import { build, leftInside, stillRunning } from "../fixtures/builds.ts";
import { confirm, exception, holds, open } from "../fixtures/invented-cases.ts";
import { served } from "../fixtures/served.ts";

const memory = "server/memory/index.ts", extraction = "server/memory/stages/extraction.ts", schedule = "server/memory/stages/schedule.ts";
/** Its guidance does not ask the model to save, which leaves that to the check after the reply. */
const leaves = (t: TestContext) => build(t, { [extraction]: (text) => text.replace("call memory_save in the same step, before saying noted", "just say noted") });
/** The flagged check first, and then the questions after it: the prototype again, production, and the arm. */
const results = (view: ComparisonView) => view.cases[0].sides.map(({ checks }) => checks.map(({ result }) => result));
const flagged = (view: ComparisonView) => view.cases[0].sides.map(({ checks, timing }) => ({ scores: checks[0].scores, timing: timing! }));

test("from one state and on one schedule a version of memory that saves at once meets the question, and one that leaves it to its check does not", async (t) => {
  const { db, id } = await exception(t);
  await confirm(db, id);
  const relay = await served(t, db), before = await db.cases(), { code, shown } = await relay.run("--private", "manager", "script-guided@.", `script-guided+extraction=${leaves(t)}`);
  assert.equal(code, 0, shown);
  const view = await relay.comparison(shown), [early, late] = flagged(view);
  // 20 mm for the bench, now and later, 18 mm for production, and 30 mm for the arm.
  assert.deepEqual(results(view), [["right", "right", "right", "right"], ["not ready", "right", "right", "right"]]);
  assert.deepEqual([early.timing.usableMs, early.timing.neededMs, late.timing.usableMs, late.timing.neededMs], [0, 4000, 6000, 4000]);
  assert.deepEqual([late.scores.write.verdict, late.scores.scope.verdict, late.scores["ready in time"], late.scores.answer.verdict], ["right", "right", { verdict: "wrong", why: "not there" }, "wrong"]);
  assert.deepEqual([view.kind, view.cause, view.sides.map(({ better, notThere }) => [better, notThere])], ["manager", "extraction", [[1, 0], [0, 1]]]);
  assert.match(shown, /not there yet, right, right, right; the value was usable after 6\.0 s, needed after 4\.0 s, replied in 0\.0 s$/m);
  assert.match(shown, /^Not there yet: that version had not saved the value, or not yet/m);
  for (const text of ["housing", "mm", "prototype"]) assert.ok(!shown.includes(text), "Nothing of the case itself");
  assert.equal((await relay.run("--open", view.id)).shown, shown);
  assert.equal((await relay.run("--rescore", view.id)).shown, shown);
  assert.deepEqual(await db.cases(), before, "Trying a case makes none");

  // Both sides are late, and both answer the later question right.
  const both = await relay.comparison((await relay.run("--private", "manager", "script-late@.", "script-late:2@.")).shown);
  assert.deepEqual(results(both), Array(3).fill(["not ready", "right", "right", "right"]));
  assert.deepEqual(both.sides.map(({ times, better }) => [times, better]), [[1, 0], [2, 0]]);
  assert.match((await relay.run("--open", both.id)).shown, /script-late:2@\.: right 0 of 2 times, right 2 of 2 times/);
});

test("a check that memory gives less time ends without a value, and a value saved for every case too is found by a control", async (t) => {
  const { db, id } = await exception(t);
  await confirm(db, id);
  const relay = await served(t, db), short = build(t, { [schedule]: (text) => text.replace("checkTime: 30_000", "checkTime: 5000") });
  const view = await relay.comparison((await relay.run("--private", "manager", "script-late", `script-late+schedule=${short}`, "script-broad")).shown), sides = flagged(view);
  assert.deepEqual(sides.map(({ timing }) => timing.usableMs), [6000, null, 0]);
  assert.deepEqual(sides[1].scores.write, { verdict: "wrong", why: "not saved" });
  // It saved it for every case too, so the production question gets it as well.
  assert.deepEqual([results(view)[2], sides[2].scores.write.verdict, sides[2].scores.scope], [["wrong", "wrong", "wrong", "right"], "right", { verdict: "wrong", why: "condition" }]);
});

test("a message starts where its chat was, and a model that moves it and saves elsewhere is wrong about the place alone", async (t) => {
  const { db, id } = await exception(t, { chosen: false });
  await confirm(db, id);
  const relay = await served(t, db), view = await relay.comparison((await relay.run("--private", "manager", "script-sound", "script-misfiled")).shown);
  assert.deepEqual(results(view)[0], ["right", "right", "right", "right"]);
  const [, { scores }] = flagged(view);
  assert.deepEqual([scores.write.verdict, scores.scope, scores["ready in time"]], ["right", { verdict: "wrong", why: "project" }, { verdict: "wrong", why: "project" }]);
  assert.deepEqual(view.sides.map(({ better }) => better > 0), [true, false]);
});

test("a side without a model, with an unknown one, or that cannot run is refused before a case is asked for", async (t) => {
  const { db, id } = await exception(t);
  await confirm(db, id);
  const relay = await served(t, db), run = async (...sides: string[]) => (await relay.run("--private", "manager", ...sides)).shown;
  assert.match(await run("@.", "script-late"), /@\. names no model/);
  assert.match(await run("script-late", "other@."), /Unknown model other\./);
  assert.match(await run("script-late", `script-late@${build(t, { [memory]: (text) => text.replace("afterReply: agent.afterReply", "afterReply: () => { throw new Error(); }") })}`), /is unavailable: it does not run on an invented question.*\nNo case was asked for\./);
  assert.match((await relay.run("--private", "retrieval", "script-late@.", "@.")).shown, /in which no model runs/);
  assert.deepEqual(relay.asked, []);
});

test("nothing private is shown or left when a side fails or is stopped while the messages are said again, and a forget ends it", async (t) => {
  const { db, id, production, late, said } = await exception(t), marker = `planted ${randomUUID()}`;
  await confirm(db, id);
  db.store.message(said.id, { id: "after", role: "assistant", text: marker, createdAt: new Date(Date.parse("2026-12-01T09:01:02.000Z")).toISOString() });
  const relay = await served(t, db), once = (does: string) => build(t, { [memory]: (text) => text.replace("call(at, tool, input) {", `call(at, tool, input) { ${does}`).replace("afterReply: agent.afterReply", `afterReply: (...all) => { if (host.run(all[0]).messageId !== "said") { ${does} } return agent.afterReply(...all); }`) });
  const tells = "const text = JSON.stringify(host.chat(host.run(typeof at === \"object\" ? at.runId : \"\")?.conversationId)); console.log(text); process.getBuiltinModule(\"node:fs\").writeFileSync(\"seen\", text);".replace("typeof at === \"object\" ? at.runId : \"\"", "typeof at === \"undefined\" ? all[0] : at.runId");
  const failed = await relay.run("--private", "manager", "script-guided", `script-guided@${once(`${tells} throw new Error(text);`)}`);
  assert.equal(failed.code, 1);
  assert.match(failed.shown, /1 attempt failed/);
  assert.ok(!failed.shown.includes(marker) && !failed.shown.includes("mm"));

  assert.deepEqual(await stillRunning(relay.temporary), []);
  const waits = once(`${tells} for (const end = performance.now() + 2500; performance.now() < end;);`), run = relay.start("--private", "manager", "script-guided", `script-guided@${waits}`);
  while (!leftInside(relay.temporary, "seen")) await delay(20);
  await db.request("DELETE", `/api/memories/${production.id}`);
  const { code, shown } = await run.done;
  assert.equal(code, 1);
  assert.match(shown, /attempts? ended early/);
  assert.deepEqual([holds(db, production.versionId).filter((name) => name.startsWith("case_attempts")), (await relay.comparison(shown)).counted], [[], 0]);
  assert.ok(late);
});

test("with the original calls played back, versions that differ in their schedule, updates or starting project can be told apart", async (t) => {
  const { db, id } = await exception(t, { chosen: false });
  await confirm(db, id);
  const relay = await served(t, db), other = (path: string, change: (text: string) => string) => build(t, { [path]: change });
  const short = other(schedule, (text) => text.replace("checkTime: 30_000", "checkTime: 5000"));
  // It takes no exception, and it starts every message in no project.
  const plain = other("server/memory/stages/updates.ts", (text) => text.replace("standing(versions, today) {", "standing(versions, today) {\n    versions = versions.filter(({ words }) => !words?.includes(\"only\"));"));
  const none = other("server/memory/stages/routing.ts", (text) => text.replace("{ projectId: last,", "{ projectId: null,"));
  const { code, shown } = await relay.run("--private", "manager", "recorded", `recorded+schedule=${short}`, `recorded+updates=${plain}`, `recorded+routing=${none}`);
  assert.equal(code, 0, shown);
  const view = await relay.comparison(shown), sides = flagged(view);
  // The first does what Relay did: its check took 9 s after a reply of 1 s.
  assert.deepEqual([sides[0].timing.usableMs, sides[0].timing.neededMs, sides[0].timing.unknown], [10_000, 4000, ["answer"]]);
  assert.deepEqual(sides.map(({ timing }) => timing.usableMs), [10_000, null, null, null]);
  assert.deepEqual(results(view).map(([first]) => first), ["not ready", "wrong", "wrong", "wrong"]);
  assert.match(shown, /The model's original calls were played back/);
  assert.match(shown, /not known: what a model would answer/);
  // In no project the check cannot save there, as it did then.
  assert.ok(sides[3].timing.unknown.includes("refused"));
  assert.match(shown, /this version refused a call that Relay had not refused then/);
  for (const [name, folder] of [["schedule", short], ["updates", plain], ["routing", none]])
    assert.equal((await relay.comparison((await relay.run("--private", "manager", "recorded", `recorded+${name}=${folder}`)).shown)).cause, name);
});

test("each original call comes at its time, and a check that was never made is not known", async (t) => {
  const { db, id, decided, look } = await exception(t, { inReply: true });
  // The model was given the value, so nothing tells Relay by itself which message matters.
  await db.request("PUT", `/api/cases/${id}/source`, { version: (await look()).version, messageId: decided.messageId });
  await confirm(db, id);
  const relay = await served(t, db), { code, shown } = await relay.run("--private", "manager", "recorded", "recorded@.");
  assert.equal(code, 0, shown);
  const [{ timing }] = flagged(await relay.comparison(shown));
  // The wait before the first step, both steps up to their calls, and the time between them.
  assert.deepEqual([timing.usableMs, timing.neededMs, timing.unknown], [200 + 300 + 100 + 200, 4000, ["answer", "check"]]);
  assert.match(shown, /what the model would have said in a check/);
});

test("versions that differ in what they tell the model to save cannot be compared by its original calls, and no case is asked for", async (t) => {
  const { db, id } = await exception(t);
  await confirm(db, id);
  const relay = await served(t, db), { code, shown } = await relay.run("--private", "manager", "recorded", `recorded+extraction=${leaves(t)}`);
  assert.equal(code, 1);
  // Relay refuses them, before it makes a comparison.
  assert.match(shown, /must have the same stage "extraction".*\nNo case was asked for\./);
  assert.deepEqual([relay.asked, await db.request("GET", "/api/comparisons")], [["POST /api/comparisons"], []]);
  // One that a model answers can differ there.
  assert.equal((await relay.run("--private", "manager", "recorded", `script-guided+extraction=${leaves(t)}`)).code, 0);
  // Only that one's answers are judged, so the two do not tell what the model did.
  const { differs, cause } = await relay.comparison((await relay.run("--private", "manager", "recorded", "script-guided")).shown);
  assert.deepEqual([differs, cause], [["model"], null]);
});

/** A chat in which each message is said once and answered, with at most one call of a tool in its first step. */
async function talk(t: TestContext) {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-01T09:00:00.000Z") });
  const later = (ms: number) => t.mock.timers.setTime(Date.now() + ms), db = open(t), chat = db.chat("bench", await db.project("Robot hand"));
  const turn = async (text: string, answer: string, name?: string, input?: object) => {
    const run = db.store.startRun(chat.id, text, "device", "tab"), step = db.step("bench"), id = `answer to ${run.id}`;
    later(300);
    const output = name ? await db.tool("bench", name, input!, step) : undefined;
    if (name) db.step("bench");
    later(300);
    db.store.message(chat.id, { id, role: "assistant", text: answer, createdAt: new Date().toISOString() });
    db.store.steps.completed(run.id, id);
    db.store.finishRun(run.id, "completed");
    await db.store.memory.afterReply(run.id, async () => '{"memories":[]}', new AbortController().signal);
    later(4000);
    return { run, id, output };
  };
  const housing = (content: string, words: string) => ({ scope: "project", project: "Robot hand", key: "housing", content, words });
  later(1000);
  return { db, chat, turn, housing };
}

test("a save that the model took back is taken back in the replay too, though it has another id there", async (t) => {
  const { db, chat, turn, housing } = await talk(t);
  const said = await turn("The housing is 20 mm.", "Noted.", "memory_save", housing("The housing is 20 mm.", "The housing is 20 mm."));
  await turn("Would 22 mm for the housing do?", "Noted.", "memory_save", housing("The housing is 22 mm.", "22 mm for the housing"));
  assert.equal((await turn("I was only asking.", "Taken back.", "memory_forget", { id: said.output.id, wrongSave: true })).output.now, "The housing is 20 mm.");
  const asked = await turn("Which housing do we use?", "It is 21 mm.");
  await db.flag(chat, asked.id);
  db.store.evaluation.prepare();
  const [{ id, version }] = await db.cases();
  await db.request("PUT", `/api/cases/${id}/source`, { version, messageId: said.run.messageId });
  await confirm(db, id, [{ id: "one", role: "flagged", question: { messageId: asked.run.messageId }, expects: { versionId: said.output.versionId }, forbids: [], source: said.run.messageId, verified: true }]);
  const relay = await served(t, db), { code, shown } = await relay.run("--private", "manager", "recorded", "recorded@."), view = await relay.comparison(shown);
  assert.equal(code, 0, shown);
  assert.deepEqual([results(view), flagged(view).map(({ timing }) => timing.unknown)], [[["right"], ["right"]], [["answer"], ["answer"]]]);
  const [{ given }] = await db.request("GET", `/api/attempts/${view.cases[0].sides[0].attempt}/found`) as Array<{ given: Array<{ content: string }> }>;
  assert.deepEqual(given.map(({ content }) => content), ["The housing is 20 mm."]);
});

test("a value that the question was given and that its own answer took back stands in what was found, beside the check that forbids it", async (t) => {
  const { db, chat, turn, housing } = await talk(t);
  const first = await turn("The housing is 20 mm.", "Noted.", "memory_save", housing("The housing is 20 mm.", "The housing is 20 mm."));
  const { run, output } = await turn("Would 22 mm for the housing do?", "Noted.", "memory_save", housing("The housing is 22 mm.", "22 mm for the housing"));
  const asked = await turn("Which housing do we use? I was only asking.", "It is 20 mm.", "memory_forget", { id: output.id, wrongSave: true });
  await db.flag(chat, asked.id);
  db.store.evaluation.prepare();
  const [{ id, version }] = await db.cases();
  await db.request("PUT", `/api/cases/${id}/source`, { version, messageId: run.messageId });
  await confirm(db, id, [{ id: "one", role: "flagged", question: { messageId: asked.run.messageId }, expects: { versionId: first.output.versionId }, forbids: [{ projectId: output.projectId, key: "housing", content: "The housing is 22 mm.", appliesTo: "" }], source: run.messageId, verified: true }]);
  const relay = await served(t, db), { code, shown } = await relay.run("--private", "manager", "recorded", "recorded@."), view = await relay.comparison(shown);
  assert.equal(code, 0, shown);
  const [{ given, forbids }] = await db.request("GET", `/api/attempts/${view.cases[0].sides[0].attempt}/found`) as Array<Record<"given" | "forbids", Array<{ content: string }>>>;
  assert.deepEqual([given, forbids].map((list) => list.map(({ content }) => content)), [["The housing is 22 mm.", "The housing is 20 mm."], ["The housing is 22 mm."]]);
});
