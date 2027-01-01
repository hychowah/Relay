import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import type { ComparisonView } from "../../server/evaluation/index.ts";
import { made, type Made, saidAgain, start } from "../fixtures/comparisons.ts";
import { confirm, exception } from "../fixtures/invented-cases.ts";
import { inventedProvider, request } from "../fixtures/invented-provider.ts";

const sides = [{ ...made("old"), model: "deepseek-flash" }, { ...made("new", { ranking: "ranking 2" }), model: "deepseek-flash" }];
/** Allows a comparison as it reads now. */
async function allowing(db: Awaited<ReturnType<typeof exception>>["db"], id: string, more = {}) {
  const { permission, offer } = await db.request("GET", `/api/comparisons/${id}`) as ComparisonView;
  return db.send("POST", `/api/comparisons/${id}/allow`, { stamp: permission!.stamp ?? "", until: offer?.until ?? 0, maxUsd: 1, ...more });
}

/** The housing example with a comparison of it by a real model, which is made up here. */
async function waiting(t: TestContext, meets?: Parameters<typeof inventedProvider>[1]) {
  const { sent, models } = inventedProvider(() => "Noted.", meets), made = await exception(t, { models }), { db, id } = made;
  await confirm(db, id);
  const comparison = await db.request("POST", "/api/comparisons", { kind: "manager", sides }) as Made, [first, second] = comparison.attempts;
  const route = `/api/comparisons/${comparison.id}`, ask = (attempt = first, text = "Which housing?", model?: string) => db.send("POST", `/api/attempts/${attempt.id}/model`, request(text, model));
  return { ...made, sent, comparison, first, second, ask, allow: (more = {}) => allowing(db, comparison.id, more), view: () => db.request("GET", route) as Promise<ComparisonView>, route };
}

test("a comparison with a real model says what would leave, to whom and for how many cases, and nothing goes before it is allowed", async (t) => {
  const { db, view, first, ask, allow, sent } = await waiting(t), { permission } = await view();
  assert.deepEqual({ ...permission, sends: permission!.sends.length > 2, stamp: typeof permission!.stamp }, { provider: "DeepSeek", models: ["deepseek-flash"], cases: 1, stamp: "string", sends: true, state: "waiting", ended: null, allowed: null, spentUsd: 0 });
  assert.equal((await db.send("POST", `/api/attempts/${first.id}/start`)).status, 409);
  assert.equal((await ask()).status, 409);
  for (const limit of ["1e999", "-1", "true", "[1]"]) assert.equal((await db.fetch(new Request(`http://relay/api/comparisons/${(await view()).id}/allow`, { method: "POST", headers: { "Content-Type": "application/json" }, body: `{"stamp":"${permission!.stamp}","until":1e15,"maxUsd":${limit}}` }))).status, 400, limit);
  for (const wrong of [{ stamp: undefined }, { until: undefined }, { maxUsd: 0 }, { maxUsd: "1" }, { maxUsd: undefined }]) assert.equal((await allow(wrong)).status, 400);
  assert.equal((await allow({ until: (await view()).offer!.until + 60_000 })).status, 400, "Longer than Relay offered");
  const same = await db.request("POST", "/api/comparisons", { kind: "manager", sides }) as Made;
  assert.equal((await allow({ stamp: (await db.request("GET", `/api/comparisons/${same.id}`)).permission.stamp })).status, 409, "The same cases in another comparison");
  assert.deepEqual((await Promise.all([allow(), allow({ maxUsd: 5 })])).map(({ status }) => status), [200, 409], "Once only, also at the same time");
  // Not started, it has nothing to ask about.
  assert.equal((await ask()).status, 409);
  assert.deepEqual(sent, []);
  await start(db, first);
  const answer = await (await ask()).json();
  assert.deepEqual([answer.status, /Noted/.test(answer.body), sent.length], [200, true, 1]);
  assert.deepEqual([(await view()).permission!.state, (await view()).permission!.allowed!.used], ["given", 1]);
  // Another side of another comparison, that nobody allowed.
  const other = await db.request("POST", "/api/comparisons", { kind: "manager", sides }) as Made;
  assert.equal((await db.send("POST", `/api/attempts/${other.attempts[0].id}/start`)).status, 409);
});

test("what an attempt cost stands with it, and a single run of a real model names no cause", async (t) => {
  const { db, view, first, second, ask, allow, hand } = await waiting(t);
  await allow();
  for (const attempt of [first, second]) {
    const inputs = await start(db, attempt);
    await ask(attempt);
    await db.request("PUT", `/api/attempts/${attempt.id}`, saidAgain(inputs, [{ content: "The housing is 20 mm.", after: 0, projectId: hand, appliesTo: "bench prototype" }], "20 mm"));
  }
  const { cases, permission, differs, cause, chance } = await view(), costs = cases[0].sides.map(({ usd }) => usd!);
  assert.ok(costs.every((usd) => [0.00021, 0.00042].some((one) => Math.abs(usd - one) < 1e-9)), String(costs));
  assert.ok(Math.abs(costs[0] + costs[1] - permission!.spentUsd) < 1e-9);
  assert.deepEqual([differs, cause, chance], [["ranking"], null, true]);
  await db.request("POST", `/api/comparisons/${(await view()).id}/end`);
  assert.deepEqual([(await view()).permission!.state, (await view()).permission!.ended], ["ended", "over"]);
  // Tried more often, the one thing that differs is named.
  const often = await db.request("POST", "/api/comparisons", { kind: "manager", sides: sides.map((side) => ({ ...side, times: 3 })) }) as Made;
  const more = await db.request("GET", `/api/comparisons/${often.id}`) as ComparisonView;
  assert.deepEqual([more.cause, more.chance], ["ranking", false]);
});

test("a request that could go past the limit is not sent, and ends the permission and its attempt", async (t) => {
  const { db, view, first, second, ask, allow, sent } = await waiting(t);
  await allow({ maxUsd: 0.002 });
  const inputs = await start(db, first);
  await start(db, second);
  assert.equal((await ask(first, "Short.")).status, 200);
  assert.equal((await ask(first, "Long. ".repeat(20_000))).status, 409);
  assert.equal((await ask(second, "Short.")).status, 409, "Not even one that would fit");
  assert.equal(sent.length, 1);
  assert.equal((await db.send("PUT", `/api/attempts/${first.id}`, saidAgain(inputs))).status, 409);
  const { permission, cases } = await view();
  assert.deepEqual([permission!.state, permission!.ended, permission!.spentUsd < 0.002, cases[0].sides.map(({ status }) => status)], ["ended", "limit", true, ["ended", "ended"]]);
  db.reopen();
  assert.equal((await view()).permission!.ended, "limit", "A start does not change why");
});

test("the most that a request can cost is held back while it is under way, and stays counted after a stop", async (t) => {
  let release!: () => void;
  const { db, view, first, ask, allow, sent } = await waiting(t, () => new Promise((done) => { release = () => done(undefined); }));
  await allow();
  await start(db, first);
  const asking = Promise.resolve(ask());
  while (!sent.length) await new Promise((done) => setImmediate(done));
  const held = (await view()).permission!.spentUsd;
  // The longest answer alone, at the lowest price.
  assert.ok(held > 1500 * 0.6 / 1e6, String(held));
  db.reopen();
  const { permission, status } = await view();
  assert.deepEqual([status, permission!.state, permission!.ended, permission!.spentUsd], ["stopped", "ended", "restart", held]);
  assert.equal((await ask()).status, 409);
  assert.equal((await allow()).status, 409);
  assert.equal(sent.length, 1);
  release();
  await asking.catch(() => {});
});

test("what is not on the list of what may leave is not sent, and ends the permission", async (t) => {
  const { db, view, first, second, ask, allow, sent } = await waiting(t);
  await allow();
  for (const attempt of [first, second]) await start(db, attempt);
  const asked = request("Which housing?"), body = JSON.stringify({ ...JSON.parse(asked.body), tools: [{ type: "web_search" }] });
  assert.equal((await db.send("POST", `/api/attempts/${first.id}/model`, { ...asked, body })).status, 409);
  assert.equal((await ask(second)).status, 409);
  const { permission, cases } = await view();
  assert.deepEqual([sent, permission!.state, permission!.ended, permission!.spentUsd, cases[0].sides.map(({ status }) => status)], [[], "ended", "unlisted", 0, ["ended", "ended"]]);
});

/** Lets time pass for a Relay whose waits then end. */
function passing({ db, later, view }: Pick<Awaited<ReturnType<typeof waiting>>, "db" | "later" | "view">) {
  const waits = new Set<{ at: number; done(): void }>();
  db.store.clock.after = (ms, signal) => new Promise((done, stop) => { const wait = { at: Date.now() + ms, done }; waits.add(wait); signal.addEventListener("abort", () => { waits.delete(wait); stop(new Error("Stopped.")); }); });
  const pass = async (minutes: number) => {
    later(minutes * 60_000);
    for (const wait of waits) if (wait.at <= Date.now()) { waits.delete(wait); wait.done(); }
    await new Promise((done) => setImmediate(done));
  };
  return { waits, pass, state: async () => { const { status, permission } = await view(); return [status, permission!.state, permission!.ended]; } };
}

test("a permission whose command is gone ends by itself, but not while a side can still be at work", async (t) => {
  const all = await waiting(t), { db, view, first, second, ask, allow, sent } = all, { waits, pass, state } = passing(all);
  await allow();
  await pass(19);
  const inputs = await start(db, first);
  // The longest that a side takes, then one that asks in the middle of it.
  await pass(15);
  assert.equal((await db.send("PUT", `/api/attempts/${first.id}`, saidAgain(inputs, [], "20 mm"))).status, 204);
  await pass(5);
  await start(db, second);
  await pass(10);
  assert.equal((await ask(second)).status, 200);
  await pass(19);
  assert.deepEqual(await state(), ["running", "given", null]);
  await pass(1);
  assert.deepEqual(await state(), ["stopped", "ended", "idle"]);
  assert.deepEqual((await view()).cases[0].sides.map(({ status }) => status), ["done", "ended"]);
  assert.equal((await ask(second)).status, 409);
  assert.deepEqual([sent.length, waits.size], [1, 0]);
});

test("a comparison whose command is gone ends by itself also when its permission has ended before that, whose reason stays", async (t) => {
  const all = await waiting(t), { db, view, first, ask, allow } = all, { waits, pass, state } = passing(all);
  await allow({ maxUsd: 0.002 });
  await start(db, first);
  await pass(10);
  assert.equal((await ask(first, "Long. ".repeat(20_000))).status, 409);
  await pass(19);
  assert.deepEqual([await state(), (await view()).cases[0].sides.map(({ status }) => status)], [["running", "ended", "limit"], ["ended", "waiting"]]);
  await pass(1);
  assert.deepEqual([await state(), (await view()).cases[0].sides.map(({ status }) => status), waits.size], [["stopped", "ended", "limit"], ["ended", "ended"], 0]);
});

/** Asks the first check of a case in other words. */
async function reword({ db, look, id }: Pick<Awaited<ReturnType<typeof waiting>>, "db" | "look" | "id">, text: string) {
  const { expected } = await look(), [first] = expected.data.checks;
  await confirm(db, id, [{ ...first, question: { text, projectId: (first.expects as { projectId: string }).projectId }, verified: true }]);
}

test("an Allow counts only for what was read, and only for so long", async (t) => {
  const all = await waiting(t), { db, view, first, allow, later, sent } = all, { permission, offer } = await view(), read = { stamp: permission!.stamp, until: offer!.until };
  assert.deepEqual((await view()).permission, permission, "It stays the same while nothing changes");
  await reword(all, "Which housing now?");
  const changed = await allow(read);
  assert.deepEqual([changed.status, /has changed since/.test(await changed.text())], [409, true]);
  const { offer: again } = await view();
  later(20_000);
  const late = await allow({ until: again!.until });
  assert.deepEqual([late.status, /too late/.test(await late.text())], [409, true]);
  assert.equal((await db.send("POST", `/api/attempts/${first.id}/start`)).status, 409);
  assert.equal((await allow()).status, 200);
  await start(db, first);
  assert.deepEqual(sent, []);
});

test("a case that changes after it was allowed is not sent, and the others are", async (t) => {
  const all = await waiting(t), { db, id, sent, said, later } = all;
  // A second case, of the same kind.
  later(1000);
  const { run, answer } = db.ask(said, "And the housing for the bench now?", "The housing is 18 mm.");
  await db.flag(said, answer, "Still the prototype");
  db.store.evaluation.prepare();
  const other = (await db.cases()).find((one) => one.id !== id)!, first = (await db.request("GET", `/api/cases/${id}`)).expected.data;
  await db.request("PUT", `/api/cases/${other.id}/source`, { version: other.version, messageId: first.source });
  await confirm(db, other.id, [{ ...first.checks[0], id: "one", question: { messageId: run.messageId }, verified: true }]);
  const both = await db.request("POST", "/api/comparisons", { kind: "manager", sides }) as Made, view = () => db.request("GET", `/api/comparisons/${both.id}`) as Promise<ComparisonView>;
  assert.equal((await allowing(db, both.id)).status, 200);
  await reword(all, "Written after the permission?");
  const of = (wanted: string) => both.attempts.filter((attempt) => attempt.case === wanted);
  for (const attempt of of(id)) assert.equal((await db.send("POST", `/api/attempts/${attempt.id}/start`)).status, 409);
  for (const attempt of of(other.id)) {
    const inputs = await start(db, attempt);
    assert.equal((await db.send("POST", `/api/attempts/${attempt.id}/model`, request("Which housing?"))).status, 200);
    await db.request("PUT", `/api/attempts/${attempt.id}`, saidAgain(inputs, [], "20 mm"));
  }
  const { permission, cases } = await view();
  assert.deepEqual([sent.length, permission!.state, permission!.allowed!.cases, permission!.allowed!.used], [2, "given", 2, 1]);
  assert.deepEqual([id, other.id].map((wanted) => cases.find((one) => one.id === wanted)!.sides.map(({ status }) => status)), [["ended", "ended"], ["done", "done"]]);
});

test("a forget, a deleted chat, Trash and a moved question end what runs, and no request goes out after that", async (t) => {
  const ends: Record<string, (made: Awaited<ReturnType<typeof waiting>>) => Promise<unknown>> = {
    forget: async ({ db, late }) => db.request("DELETE", `/api/memories/${late.id}`),
    deleted: async ({ db, asked }) => { await db.request("DELETE", `/api/conversations/${asked.id}`); db.store.deleteConversation(asked.id); },
    trash: async ({ db, asked }) => db.request("DELETE", `/api/conversations/${asked.id}`),
    moved: async ({ db, run, asked }) => {
      db.store.memory.placeChat(asked.id, null);
      return db.request("PUT", `/api/runs/${run.id}/project`, { projectId: null });
    },
  };
  for (const [name, end] of Object.entries(ends)) await t.test(name, async (t) => {
    const all = await waiting(t), { db, first, ask, allow, sent } = all;
    await allow();
    const inputs = await start(db, first);
    assert.equal((await ask()).status, 200);
    await end(all);
    assert.ok([404, 409].includes((await ask()).status));
    assert.ok([404, 409].includes((await db.send("PUT", `/api/attempts/${first.id}`, saidAgain(inputs, [], "20 mm"))).status));
    assert.equal(sent.length, 1);
    if (name === "forget") assert.equal((await all.view()).permission!.ended, "forgotten");
  });
});

test("an answer that comes after a forget is not passed on, and a provider's error comes without its words", async (t) => {
  let during = async () => {};
  const all = await waiting(t, async (body) => {
    await during();
    return body.includes("fail") ? new Response(`{"error":"You said: ${body.slice(0, 200).replaceAll('"', "'")} Zinnober"}`, { status: 500, headers: { "content-type": "application/json" } }) : undefined;
  }), { db, first, ask, allow, late } = all;
  await allow();
  await start(db, first);
  const failed = await (await ask(first, "fail")).json();
  assert.deepEqual([failed.status, JSON.stringify(failed).includes("Zinnober")], [500, false]);
  during = () => db.request("DELETE", `/api/memories/${late.id}`);
  assert.equal((await ask()).status, 409);
});
