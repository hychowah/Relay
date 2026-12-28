import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import type { ComparisonView } from "../../server/evaluation/index.ts";
import { build, leftInside } from "../fixtures/builds.ts";
import { confirm, exception, holds } from "../fixtures/invented-cases.ts";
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

  const waits = once(`${tells} for (const end = performance.now() + 2500; performance.now() < end;);`), run = relay.start("--private", "manager", "script-guided", `script-guided@${waits}`);
  while (!leftInside(relay.temporary, "seen")) await delay(20);
  await db.request("DELETE", `/api/memories/${production.id}`);
  const { code, shown } = await run.done;
  assert.equal(code, 1);
  assert.match(shown, /attempts? ended early/);
  assert.deepEqual([holds(db, production.versionId).filter((name) => name.startsWith("case_attempts")), (await relay.comparison(shown)).counted], [[], 0]);
  assert.ok(late);
});
