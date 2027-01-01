import assert from "node:assert/strict";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test, { type TestContext } from "node:test";
import { type ComparisonView, type FoundForCheck, type ManagerInputs, type ReplayInputs, rubric } from "../../server/evaluation/index.ts";
import { answers, type Made, made, manager, saidAgain, sides } from "../fixtures/comparisons.ts";
import { confirm, holds, housing, type open } from "../fixtures/invented-cases.ts";

type Relay = ReturnType<typeof open>;
/** One comparison from its start to its end. `finds`: for each side. */
async function compare(db: Relay, finds = [true, true]): Promise<ComparisonView> {
  const { id, attempts } = await db.request("POST", "/api/comparisons", { sides }) as Made;
  for (const attempt of attempts) await db.request("PUT", `/api/attempts/${attempt.id}`, answers(await db.request("POST", `/api/attempts/${attempt.id}/start`), finds[attempt.side]));
  return db.request("POST", `/api/comparisons/${id}/end`);
}
const judged = (view: ComparisonView) => view.cases[0].sides.map(({ checks }) => checks.map(({ role, result }) => [role, result]));
const kept = (db: Relay, table: string) => (db.store as unknown as { db: DatabaseSync }).db.prepare(`SELECT * FROM ${table}`).all();

async function confirmed(t: TestContext) {
  const relay = await housing(t);
  await confirm(relay.db, relay.id);
  return relay;
}

test("a side is given only what there was, and a value that came later is told from one that was not found", async (t) => {
  const { db, id, hand, arm, late, production } = await confirmed(t), later = await db.byHand("housing diameter", "19 mm", { projectId: hand });
  const { attempts } = await db.request("POST", "/api/comparisons", { sides }) as Made;
  assert.deepEqual(attempts.map(({ side, case: of }) => [side, of]), [[0, id], [1, id]]);
  const inputs = await db.request("POST", `/api/attempts/${attempts[0].id}/start`) as ReplayInputs, text = JSON.stringify(inputs);
  for (const value of [late, later]) assert.ok(!text.includes(value.versionId) && !text.includes(value.content), "Nothing from after the answer");
  assert.ok(text.includes(production.versionId) && !/expects|forbids/.test(text));
  assert.deepEqual(inputs.questions.map(({ text, projectId, lookups }) => [text, projectId, lookups]), [["Which housing diameter does the bench prototype need?", hand, []],
    ["What is the housing diameter for bench prototype?", hand, []], ["What is the housing diameter?", hand, []], ["What is the housing diameter?", arm, []]]);
  assert.equal((await db.send("POST", `/api/attempts/${attempts[0].id}/start`)).status, 409, "Handed out once");
  assert.equal((await db.send("PUT", `/api/attempts/${attempts[0].id}`, { answers: [] })).status, 400);

  const view = await compare(db, [true, false]);
  assert.deepEqual(judged(view), [true, false].map((finds) => [["flagged", "not ready"], ["next use", "not ready"], ["control", finds ? "right" : "wrong"], ["control", finds ? "right" : "wrong"]]));
  assert.deepEqual(view.cases[0].sides[0].checks[0].scores["ready in time"], { verdict: "wrong", why: "not there" });
  assert.equal(view.cases[0].chatSearch, true, "The message itself was there to find in the chats");
  assert.deepEqual(view.sides.map(({ right, wrong, notThere, better }) => [right, wrong, notThere, better]), [[2, 0, 2, 2], [0, 2, 2, 0]]);
  assert.deepEqual([view.status, view.counted, view.unjudged, view.removed], ["done", 4, 0, 0]);
  assert.deepEqual(await db.request("GET", `/api/comparisons/${view.id}`), view);
});

test("what a side says that the model had stands beside the same verdicts, and a place that is not in the answer is refused", async (t) => {
  const { db } = await confirmed(t), plain = await compare(db), { id, attempts } = await db.request("POST", "/api/comparisons", { sides }) as Made;
  for (const attempt of attempts) {
    const inputs = await db.request("POST", `/api/attempts/${attempt.id}/start`) as ReplayInputs, sent = answers(inputs), route = `/api/attempts/${attempt.id}`;
    const having = (given: (count: number) => number[]) => ({ ...sent, answers: sent.answers.map((answer) => ({ ...answer, had: { characters: 126, ms: 0.5, readings: [{ by: "context", given: given(answer.given.length) }] } })) });
    assert.equal((await db.send("PUT", route, having((count) => [count]))).status, 400);
    await db.request("PUT", route, having((count) => [...Array(count).keys()].reverse()));
  }
  const view = await db.request("POST", `/api/comparisons/${id}/end`) as ComparisonView;
  assert.deepEqual(judged(view), judged(plain));
  assert.ok(plain.cases[0].sides.every(({ checks }) => checks.every(({ measured }) => !measured)), "One that does not say it has none");
  const { checks } = view.cases[0].sides[0], general = checks[2].measured!;
  assert.deepEqual([general.memories, general.characters, general.ms, general.places], [2, 126, 0.5, [{ by: "context", at: 2, of: 2 }]]);
});

test("a value that memory had where the question could not see it is told from one that came later, and the side learns nothing of either", async (t) => {
  const { db, hand, arm, late, look } = await housing(t), { expected } = await look();
  const bot = await db.request("POST", "/api/bots", { name: "Helper", objective: "Help.", scope: "", appIds: [] });
  const own = await db.byHand("tone", "Zwetschge", { botId: bot.id });
  const chat = db.chat("again", hand), { answer } = db.ask(chat, "Which housing diameter?", "Red.");
  await db.flag(chat, answer);
  db.store.evaluation.prepare();
  const later = await db.byHand("housing diameter", "35 mm", { projectId: arm }), fact = { projectId: arm, key: "housing diameter", content: "30 mm", appliesTo: "" };
  const wanted = [fact, { ...fact, projectId: hand }, { versionId: own.versionId }, { versionId: later.versionId }, { ...fact, content: "36 mm" }, { versionId: late.versionId }];
  const question = { messageId: db.store.snapshot(chat.id)!.messages[0].id };
  await confirm(db, (await db.cases())[1].id, wanted.map((expects, index) => ({ ...expected.data.checks[0], id: `${index}`, question, source: null, expects, forbids: [], verified: true })));

  const { attempts } = await db.request("POST", "/api/comparisons", { sides }) as Made, handed = JSON.stringify(await db.request("POST", `/api/attempts/${attempts[0].id}/start`));
  assert.ok(!["30 mm", "35 mm", "36 mm", "Zwetschge", own.versionId, later.versionId].some((text) => handed.includes(text)));
  const view = await compare(db, [true, false]), came = ["out of reach", "out of reach", "out of reach", "not ready", "not ready"];
  assert.deepEqual(judged(view).map((checks) => checks.map(([, result]) => result)), [[...came, "right"], [...came, "wrong"]]);
  assert.deepEqual(view.sides.map(({ right, wrong, notThere, outOfReach }) => [right, wrong, notThere, outOfReach]), [[1, 0, 2, 3], [0, 1, 2, 3]]);
});

test("a value that a side has under an id of its own waits for a person where its project or condition is not known", async (t) => {
  const { db, id, production, look } = await housing(t), { expected } = await look();
  await confirm(db, id, [{ ...expected.data.checks[0], expects: { versionId: production.versionId }, forbids: [], source: null, verified: true }]);
  const { key, content } = production, whole = { key, content, projectId: production.projectId, appliesTo: "" };
  const { id: comparison, attempts } = await db.request("POST", "/api/comparisons", { sides: [...sides, ...sides] }) as Made;
  for (const [index, found] of [whole, { key, content }, { ...whole, projectId: undefined }, { ...whole, appliesTo: undefined }].entries()) {
    const { questions: [{ check }] } = await db.request("POST", `/api/attempts/${attempts[index].id}/start`) as ReplayInputs;
    await db.request("PUT", `/api/attempts/${attempts[index].id}`, { ms: 1, answers: [{ check, retrieved: [found], given: [found] }] });
  }
  assert.deepEqual(judged(await db.request("POST", `/api/comparisons/${comparison}/end`)).map(([[, result]]) => result), ["right", "to review", "to review", "to review"]);
});

test("a comparison names the one stage that differs, and with more than one says that it cannot tell", async (t) => {
  const { db } = await confirmed(t);
  const differ = async (...sides: object[]) => {
    const { id } = await db.request("POST", "/api/comparisons", { sides }), { differs, cause } = await db.request("GET", `/api/comparisons/${id}`);
    return [differs, cause];
  };
  assert.deepEqual(await differ(made("a"), made("b", { search: "2" })), [["search"], "search"]);
  assert.deepEqual(await differ(made("a"), made("b", { search: "2", ranking: "2" })), [["search", "ranking"], null]);
  assert.deepEqual(await differ(made("a"), made("b", {}, "other")), [["rest"], null]);
  assert.deepEqual(await differ(made("a"), made("b", { ranking: "2" }, "other")), [["ranking", "rest"], null]);
  assert.deepEqual(await differ(made("a"), made("b")), [[], null]);
  const more = made("b"), { memory: { stages } } = more;
  Object.assign(stages, { meaning: { id: "1", contract: 1 } });
  assert.deepEqual([await differ(made("a"), more), await differ(more, made("a"))], [[["meaning"], "meaning"], [["meaning"], "meaning"]]);
  for (const wrong of [[], [{ name: "a" }], [{ ...made("a"), name: 5 }], Array(5).fill(made("a"))]) assert.equal((await db.send("POST", "/api/comparisons", { sides: wrong })).status, 400);
});

test("a corrected check or another rubric scores the same results again, and every judgement stays", async (t) => {
  const { db, id, production, look } = await confirmed(t), first = await compare(db), again = () => db.request("POST", `/api/comparisons/${first.id}/score`) as Promise<ComparisonView>;
  const count = () => kept(db, "case_judgements").length;
  await again();
  assert.equal(count(), 2, "Nothing has changed");
  // 18 mm was right after all.
  const { version, expected } = await look(), checks = expected.data.checks.map((check, index) => index ? check : { ...check, expects: { versionId: production.versionId }, forbids: [] });
  await db.request("PUT", `/api/cases/${id}/checks`, { version, checks });
  const stale = await db.request("GET", `/api/comparisons/${first.id}`) as ComparisonView;
  assert.deepEqual([stale.outdated, stale.counted], [1, 3], "A result does not count for a check that it was not scored against");
  assert.deepEqual(stale.cases[0].counted, checks.slice(1).map(({ id }) => id), "The checks that count are named, as many as the number says");
  const corrected = await again();
  assert.deepEqual([corrected.outdated, judged(corrected).map(([flagged]) => flagged), count()], [0, [["flagged", "right"], ["flagged", "right"]], 4]);

  const { retrieval } = rubric.decides;
  rubric.decides.retrieval = ["write"];
  t.after(() => { rubric.decides.retrieval = retrieval; });
  const left = await db.request("GET", `/api/comparisons/${first.id}`) as ComparisonView;
  assert.deepEqual([left.outdated, left.counted, count()], [4, 0, 4], "Judged by another rubric, nothing holds and nothing is lost");
  assert.deepEqual([(await again()).counted, count(), kept(db, "case_attempts").length], [0, 6, 2], "The same attempts");
  assert.equal(new Set(kept(db, "case_judgements").map(({ rubric }) => rubric)).size, 2);

  rubric.decides.retrieval = retrieval;
  assert.deepEqual([(await again()).outdated, count()], [0, 8]);
  (db.store as unknown as { db: DatabaseSync }).db.exec("UPDATE case_judgements SET scorer = 'another'");
  assert.equal((await db.request("GET", `/api/comparisons/${first.id}`)).outdated, 4, "Nor does it by another scorer");
  assert.deepEqual([(await again()).outdated, count()], [0, 10]);
});

test("what only a person can tell is counted until they have said it, and their word stays through another scoring", async (t) => {
  const { db, hand, look } = await housing(t), { expected } = await look();
  await db.byHand("paint", "Black, matt", { projectId: hand });
  // The answer is asked again after that, so that the value was there.
  const chat = db.chat("again", hand), { answer } = db.ask(chat, "Which paint?", "Red.");
  await db.flag(chat, answer);
  db.store.evaluation.prepare();
  const { id: second } = (await db.cases())[1], question = { messageId: db.store.snapshot(chat.id)!.messages[0].id };
  const check = { ...expected.data.checks[0], source: null, question, expects: { projectId: hand, key: "paint", content: "a black paint", appliesTo: "" }, forbids: [], verified: true };
  await confirm(db, second, [check]);
  const view = await compare(db), sure = view.cases[0].sides.map(({ attempt }) => attempt);
  assert.deepEqual([view.cases.map((item) => item.id), judged(view)[0], view.unjudged, view.leftOut.disputed, view.cases[0].chatSearch], [[second], [["flagged", "to review"]], 2, 1, null]);
  assert.equal((await db.send("POST", `/api/attempts/${sure[0]}/verdicts`, { check: "none", result: "right" })).status, 400);
  const said = await db.request("POST", `/api/attempts/${sure[0]}/verdicts`, { check: check.id, result: "right" }) as ComparisonView;
  assert.deepEqual([said.unjudged, said.cases[0].sides[0].checks[0].by, said.sides[0].right], [1, "user", 1]);
  const { doubts } = rubric;
  rubric.doubts = [];
  t.after(() => { rubric.doubts = doubts; });
  const before = await db.request("GET", `/api/comparisons/${view.id}`) as ComparisonView;
  assert.deepEqual([judged(before), before.outdated], [[[["flagged", "right"]], []], 1], "By other rules only a person's word still holds");
  assert.equal((await db.request("POST", `/api/comparisons/${view.id}/score`)).sides[0].right, 1);
  await confirm(db, second, [{ ...check, expects: { ...check.expects, content: "a blue paint" } }]);
  assert.equal((await db.request("POST", `/api/comparisons/${view.id}/score`)).cases[0].sides[0].checks[0].by, "relay", "It was said of another check");
});

test("what an attempt found is shown beside what was asked and expected, with nothing that is forgotten, in Trash or no longer asked", async (t) => {
  const { db, id, hand, arm, late, production, asked, look } = await confirmed(t), { attempts } = await db.request("POST", "/api/comparisons", { sides }) as Made;
  const found = (index = 0) => db.request("GET", `/api/attempts/${attempts[index].id}/found`) as Promise<FoundForCheck[]>, refused = async () => (await db.send("GET", `/api/attempts/${attempts[0].id}/found`)).status;
  assert.equal(await refused(), 409, "Nothing is found yet");
  const own = { projectId: hand, key: "Farbe", content: "Mirabelle", appliesTo: "" };
  for (const [index, attempt] of attempts.entries()) {
    const body = answers(await db.request("POST", `/api/attempts/${attempt.id}/start`));
    if (index) body.answers[0].given.push(own as never);
    await db.request("PUT", `/api/attempts/${attempt.id}`, body);
  }
  const [flagged, , , control] = await found(), told = (list: FoundForCheck["given"]) => list.map((value) => "content" in value ? value.content : value);
  assert.deepEqual(flagged.question, { text: "Which housing diameter does the bench prototype need?", projectId: hand });
  assert.deepEqual([told([flagged.expects!]), told(flagged.forbids), told(flagged.retrieved), told(flagged.given)], [["20 mm"], ["18 mm"], ["18 mm", "3 mm"], ["18 mm", "3 mm"]]);
  assert.ok("source" in flagged.expects! && flagged.expects.source?.messageId === late.sourceMessageId, "With the message that it came from");
  assert.deepEqual([control.question.projectId, told(control.given)], [arm, ["30 mm"]]);
  assert.deepEqual((await found(1))[0].given.at(-1), own, "A value that Relay does not know is shown as the side has it");

  db.store.trashConversation(asked.id);
  assert.equal(await refused(), 409);
  db.store.restoreConversation(asked.id);
  const { version, expected } = await look();
  await db.request("PUT", `/api/cases/${id}/checks`, { version, checks: expected.data.checks.map((check, index) => index ? check : { ...check, expects: { versionId: production.versionId }, forbids: [] }) });
  assert.deepEqual((await found()).map(({ id }) => id), expected.data.checks.slice(1).map(({ id }) => id), "No result holds for the check that was edited");
  await db.request("DELETE", `/api/memories/${production.id}`);
  assert.equal(await refused(), 404);
});

test("the list has every comparison with the totals that it shows itself, the newest first", async (t) => {
  const { db } = await confirmed(t);
  assert.deepEqual(await db.request("GET", "/api/comparisons"), []);
  const both = [await compare(db, [true, false]), await compare(db)];
  assert.deepEqual(await db.request("GET", "/api/comparisons"), both.reverse().map((view) => ({ ...view, cases: 1 })));
});

test("cases that cannot be tried are counted apart by why, and one kept for a first use only runs when it is named", async (t) => {
  const { db, id, asked, look } = await confirmed(t), leftOut = async () => (await db.request("GET", `/api/comparisons/${(await db.request("POST", "/api/comparisons", { sides })).id}`)).leftOut;
  const none = { incomplete: 0, disputed: 0, excluded: 0, unavailable: 0, unseen: 0 }, review = async (decision: string) => db.request("POST", `/api/cases/${id}/review`, { version: (await look()).version, decision });
  assert.deepEqual(await leftOut(), none);
  for (const [decision, why] of [["defer", "disputed"], ["dismiss", "excluded"], ["keep", "unseen"]]) {
    await review(decision);
    assert.deepEqual(await leftOut(), { ...none, [why]: 1 }, decision);
  }
  const { attempts } = await db.request("POST", "/api/comparisons", { sides, case: id }) as Made;
  await db.request("PUT", `/api/attempts/${attempts[0].id}`, answers(await db.request("POST", `/api/attempts/${attempts[0].id}/start`)));
  assert.deepEqual((await look()).membership.data, { set: "regression" }, "Used once, it is unseen no more");
  db.store.trashConversation(asked.id);
  assert.deepEqual(await leftOut(), { ...none, unavailable: 1 });
  db.store.restoreConversation(asked.id);
  // A check for a requirement that came after the answer.
  await confirm(db, id, (await look()).expected.data.checks.map((check) => ({ ...check, from: "2999-01-01" })));
  assert.deepEqual(await leftOut(), { ...none, incomplete: 1 });
  assert.equal((await db.send("POST", "/api/comparisons", { sides, case: "none" })).status, 404);
});

/** What the user can do that takes away something a side was given. Where the attempt goes with its case, nobody knows it any more: 404. */
const takes: Record<string, (relay: Awaited<ReturnType<typeof confirmed>>) => Promise<unknown>> = {
  "a forget": ({ db, production }) => db.request("DELETE", `/api/memories/${production.id}`),
  "a deleted chat": async ({ db, asked }) => db.store.deleteConversation(asked.id),
  "the deleted chat of the message that decided": async ({ db, said }) => db.store.deleteConversation(said.id),
  "Trash": async ({ db, asked }) => db.store.trashConversation(asked.id),
  "a moved question": ({ db, asked, run }) => {
    db.store.memory.placeChat(asked.id, null);
    return db.request("PUT", `/api/runs/${run.id}/project`, { projectId: null });
  },
  "a deleted case": ({ db, id }) => db.request("DELETE", `/api/cases/${id}`),
};

for (const kind of ["retrieval", "manager"]) for (const [what, take] of Object.entries(takes)) test(`${what} ends an attempt of a ${kind} replay under way and what it sends is refused, and takes or hides the results from before`, async (t) => {
  const relay = await confirmed(t), { db } = relay;
  // A value that Relay does not know, which a memory of its own kind made of what it was given.
  const text = "Der Durchmesser: 18 mm, Zwetschge", value = { projectId: relay.hand, key: "housing", content: text, appliesTo: "" };
  const { id, attempts } = await db.request("POST", "/api/comparisons", kind === "manager" ? manager : { sides }) as Made;
  const send = async (index: number, inputs: ReplayInputs & ManagerInputs) => {
    const body = kind === "manager" ? saidAgain(inputs, [{ ...value, after: 5 }], text) : answers(inputs);
    if (kind === "retrieval") body.answers[0].given.push(value as never);
    return (await db.send("PUT", `/api/attempts/${attempts[index].id}`, body)).status;
  };
  const inputs: Array<ReplayInputs & ManagerInputs> = [];
  for (const attempt of attempts) inputs.push(await db.request("POST", `/api/attempts/${attempt.id}/start`));
  assert.equal(await send(0, inputs[0]), 204);
  assert.ok(holds(db, "Zwetschge").includes("case_attempts"));

  await take(relay);
  assert.equal(await send(1, inputs[1]), what === "a deleted chat" || what === "a deleted case" ? 404 : 409);
  // The case is about the move too, until that report is taken elsewhere.
  if (what === "a moved question") await db.request("POST", `/api/cases/${relay.id}/split`, { reports: (await relay.look()).reports.filter(({ kind }) => kind === "project").map((report) => report.id) });
  const view = await db.request("GET", `/api/comparisons/${id}`) as ComparisonView, hidden = what === "Trash" || what === "a moved question";
  assert.deepEqual([view.counted, view.cases.flatMap(({ sides }) => sides.flatMap(({ checks }) => checks))], [0, []]);
  assert.deepEqual(view.cases.map(({ unavailable }) => unavailable), hidden ? [what === "Trash" ? "trash" : "project"] : what === "a forget" || what.startsWith("the") && kind === "manager" ? ["incomplete"] : what.startsWith("the") ? [undefined] : []);
  if (!hidden) assert.deepEqual(holds(db, "Zwetschge"), [], "Not in the bytes of the file either");
  if (what !== "Trash") return;
  db.store.restoreConversation(relay.asked.id);
  assert.equal((await db.request("GET", `/api/comparisons/${id}`)).cases[0].unavailable, undefined);
});

test("a forget takes the text of a result that says the value in other hands, and leaves other results", async (t) => {
  const { db, hand } = await confirmed(t), { id, attempts } = await db.request("POST", "/api/comparisons", { sides }) as Made;
  const colour = await db.byHand("paint", "Zinnober", { projectId: hand });
  for (const [index, content] of ["Alles in Zinnober", "Nichts"].entries()) {
    const body = answers(await db.request("POST", `/api/attempts/${attempts[index].id}/start`));
    body.answers[0].given.push({ projectId: hand, key: "Farbe", content, appliesTo: "" } as never);
    await db.request("PUT", `/api/attempts/${attempts[index].id}`, body);
  }
  await db.request("DELETE", `/api/memories/${colour.id}`);
  const view = await db.request("GET", `/api/comparisons/${id}`) as ComparisonView;
  assert.deepEqual([view.removed, view.cases[0].sides.map(({ side, attempt }) => [side, attempt]), holds(db, "Zinnober")], [1, [[1, attempts[1].id]], []]);
});

test("a forget reaches what only the page said, and ends what still runs", async (t) => {
  const { db, hand, look, production } = await housing(t), { expected } = await look();
  const { page } = (await db.request("GET", "/api/projects")).find(({ id }: { id: string }) => id === hand);
  await db.page(hand, page.version, "Paint is Zinnober.");
  const chat = db.chat("again", hand), { answer } = db.ask(chat, "Which housing diameter?", "Red.");
  await db.flag(chat, answer);
  db.store.evaluation.prepare();
  await confirm(db, (await db.cases())[1].id, [{ ...expected.data.checks[1], source: null, expects: { versionId: production.versionId }, forbids: [], verified: true }]);
  const paint = await db.byHand("paint", "Zinnober", { projectId: hand }), { id, attempts } = await db.request("POST", "/api/comparisons", { sides }) as Made;
  const saying = async (index: number, content: string, inputs: ReplayInputs) => {
    const body = answers(inputs);
    body.answers[0].given.push({ projectId: hand, key: "Farbe", content, appliesTo: "" } as never);
    return (await db.send("PUT", `/api/attempts/${attempts[index].id}`, body)).status;
  };
  const inputs = [];
  for (const attempt of attempts) inputs.push(await db.request("POST", `/api/attempts/${attempt.id}/start`));
  assert.equal(await saying(0, "leuchtend rot, Zwetschge", inputs[0]), 204);
  await db.request("DELETE", `/api/memories/${paint.id}`);
  assert.deepEqual([(await db.request("GET", `/api/comparisons/${id}`)).removed, holds(db, "Zwetschge")], [1, []]);
  assert.equal(await saying(1, "Alles in Zinnober", inputs[1]), 409);
  assert.ok(!holds(db, "Zinnober").includes("case_attempts"));
});

test("a late result is refused when a value it was not given was forgotten, or when the chat that only the case names was deleted", async (t) => {
  for (const take of ["a forget", "a deleted chat"]) {
    const { db, id, hand, said, look } = await housing(t), { expected } = await look();
    await confirm(db, id, expected.data.checks.slice(2).map((check) => ({ ...check, source: null, verified: true })));
    const later = await db.byHand("paint", "Zinnober", { projectId: hand }), { attempts } = await db.request("POST", "/api/comparisons", { sides }) as Made;
    const inputs = await db.request("POST", `/api/attempts/${attempts[0].id}/start`);
    if (take === "a forget") await db.request("DELETE", `/api/memories/${later.id}`);
    else db.store.deleteConversation(said.id);
    assert.equal((await db.send("PUT", `/api/attempts/${attempts[0].id}`, answers(inputs))).status, 409, take);
  }
});

test("a deleted chat takes text of a side that can say what a value from there quoted", async (t) => {
  const { db, hand, arm, look } = await housing(t), { expected } = await look(), from = db.chat("arm paint", arm), told = db.ask(from, "The arm paint is Mirabelle.", "Noted.");
  const saved = db.store.memory.call({ runId: told.run.id, step: null }, "memory_save", { scope: "project", project: "Arm", key: "paint", content: "Mirabelle", words: "The arm paint is Mirabelle." }) as { versionId: string };
  const chat = db.chat("again", hand), { answer } = db.ask(chat, "Which housing diameter?", "Red.");
  await db.flag(chat, answer);
  db.store.evaluation.prepare();
  await confirm(db, (await db.cases())[1].id, [{ ...expected.data.checks[3], source: null, forbids: [], verified: true }]);
  const { id, attempts } = await db.request("POST", "/api/comparisons", { sides }) as Made;
  for (const [index, attempt] of attempts.entries()) {
    const body = answers(await db.request("POST", `/api/attempts/${attempt.id}/start`));
    if (index) body.answers[0].given.push({ projectId: arm, key: "Farbe", content: "Mirabelle", appliesTo: "" } as never);
    await db.request("PUT", `/api/attempts/${attempt.id}`, body);
  }
  await db.request("DELETE", `/api/memories/versions/${saved.versionId}`);
  db.store.deleteConversation(from.id);
  // The other side has only ids, which say nothing.
  assert.deepEqual([(await db.request("GET", `/api/comparisons/${id}`)).removed, holds(db, "Mirabelle")], [1, []]);
});

test("a result scored while a chat was in Trash, or on a question that has moved, does not hold until it is scored or compared again", async (t) => {
  const { db, id, said, hand, arm, production, look } = await confirmed(t), first = await compare(db);
  const score = () => db.request("POST", `/api/comparisons/${first.id}/score`) as Promise<ComparisonView>, show = ({ counted, outdated, cases }: ComparisonView) => [counted, outdated, cases[0].chatSearch];
  db.store.trashConversation(said.id);
  await score();
  db.store.restoreConversation(said.id);
  const [counted, outdated] = show(await db.request("GET", `/api/comparisons/${first.id}`));
  assert.ok(counted as number < 4 && (counted as number) + (outdated as number) === 4);
  assert.deepEqual(show(await score()), [4, 0, true]);

  const other = db.chat("other", hand), { run } = db.ask(other, "What is the housing diameter?", "18 mm"), { expected } = await look();
  await confirm(db, id, [{ ...expected.data.checks[2], question: { messageId: db.store.snapshot(other.id)!.messages[0].id }, expects: { versionId: production.versionId }, forbids: [], source: null }]);
  const { id: second, attempts } = await db.request("POST", "/api/comparisons", { sides }) as Made, run1 = async (index: number) => db.request("PUT", `/api/attempts/${attempts[index].id}`, answers(await db.request("POST", `/api/attempts/${attempts[index].id}/start`)));
  await run1(0);
  db.store.memory.placeChat(other.id, null);
  await db.request("PUT", `/api/runs/${run.id}/project`, { projectId: arm });
  await run1(1);
  assert.deepEqual(show(await db.request("GET", `/api/comparisons/${second}`)).slice(0, 2), [0, 1], "One side was asked in each project");
});

test("a check that was edited between the sides is outdated, whichever side came first", async (t) => {
  for (const order of [[0, 1], [1, 0]]) {
    const { db, id, production, look } = await confirmed(t), { id: comparison, attempts } = await db.request("POST", "/api/comparisons", { sides }) as Made, inputs = [];
    for (const attempt of attempts) inputs.push(await db.request("POST", `/api/attempts/${attempt.id}/start`));
    await db.request("PUT", `/api/attempts/${attempts[order[0]].id}`, answers(inputs[order[0]]));
    const { version, expected } = await look();
    await db.request("PUT", `/api/cases/${id}/checks`, { version, checks: expected.data.checks.map((check, index) => index ? check : { ...check, expects: { versionId: production.versionId }, forbids: [] }) });
    await db.request("PUT", `/api/attempts/${attempts[order[1]].id}`, answers(inputs[order[1]]));
    const { counted, outdated } = await db.request("GET", `/api/comparisons/${comparison}`);
    assert.deepEqual([counted, outdated], [3, 1]);
  }
});

test("a side looks up again what the model did, and chat search finds the message that decided as it did then", async (t) => {
  const { db, hand, look, production, asked } = await housing(t), { expected } = await look(), chat = db.chat("again", hand);
  const run = db.store.startRun(chat.id, "Which housing diameter, and which for Arm?", "device", "tab"), step = db.step("again");
  await db.tool("again", "memory_search", { query: "housing diameter" }, step);
  await db.tool("again", "project_read", { project: "Arm" }, step);
  db.step("again");
  db.store.message(chat.id, { id: "red", role: "assistant", text: "Red.", createdAt: new Date().toISOString() });
  db.store.steps.completed(run.id, "red");
  db.store.finishRun(run.id, "completed");
  await db.flag(chat, "red");
  db.store.evaluation.prepare();
  // More than one search gives, and all newer.
  for (let n = 0; n < 31; n++) db.ask(db.chat(`late ${n}`, hand), "Which housing diameter now?", "18 mm.");
  const source = db.store.snapshot(asked.id)!.messages[0].id, { id } = (await db.cases())[1];
  const { version } = await db.request("GET", `/api/cases/${id}`);
  await db.request("PUT", `/api/cases/${id}/source`, { version, messageId: source });
  const question = { messageId: db.store.snapshot(chat.id)!.messages[0].id };
  await confirm(db, id, [{ ...expected.data.checks[0], question, source: null, expects: { versionId: production.versionId }, forbids: [], verified: true }]);
  const { attempts } = await db.request("POST", "/api/comparisons", { sides }) as Made, inputs = await db.request("POST", `/api/attempts/${attempts[0].id}/start`) as ReplayInputs;
  assert.deepEqual(inputs.questions.map(({ lookups }) => lookups), [[{ tool: "memory_search", input: { query: "housing diameter" }, projectId: hand }, { tool: "project_read", input: { project: "Arm" }, projectId: hand }]]);
  assert.equal((await compare(db)).cases[0].chatSearch, true);
});

test("a start ends what a stop left under way", async (t) => {
  const { db } = await confirmed(t), { id, attempts } = await db.request("POST", "/api/comparisons", { sides }) as Made;
  const inputs = await db.request("POST", `/api/attempts/${attempts[0].id}/start`);
  db.reopen();
  assert.equal((await db.request("GET", `/api/comparisons/${id}`)).status, "stopped");
  assert.equal((await db.send("PUT", `/api/attempts/${attempts[0].id}`, answers(inputs))).status, 409);

  const { id: whole, attempts: all } = await db.request("POST", "/api/comparisons", { sides }) as Made;
  for (const attempt of all) await db.request("PUT", `/api/attempts/${attempt.id}`, answers(await db.request("POST", `/api/attempts/${attempt.id}/start`)));
  db.reopen();
  assert.equal((await db.request("GET", `/api/comparisons/${whole}`)).status, "done", "Every case was tried");
});

test("a start keeps the results of a case whose deciding message was gone before the comparison", async (t) => {
  const { db, id, said, look } = await housing(t), { expected } = await look();
  await confirm(db, id, expected.data.checks.slice(2).map((check) => ({ ...check, source: null, verified: true })));
  db.store.deleteConversation(said.id);
  assert.ok((await look()).expected.data.source, "The case still names it");
  const view = await compare(db);
  assert.equal(view.counted, 2);
  db.reopen();
  assert.deepEqual(await db.request("GET", `/api/comparisons/${view.id}`), view);
});

test("a start takes out the results that used what an older release forgot or deleted, which knows nothing of them", async (t) => {
  for (const older of [
    ({ production }: { production: { id: string } }) => `DELETE FROM memory_versions WHERE memory_id = '${production.id}'; DELETE FROM memories WHERE id = '${production.id}';
      INSERT INTO case_forgotten VALUES ('the last forget', NULL, '2026-12-27T00:00:00.000Z')`,
    ({ said }: { said: { id: string } }) => `DELETE FROM runs WHERE conversation_id = '${said.id}'; DELETE FROM messages WHERE conversation_id = '${said.id}'; DELETE FROM conversations WHERE id = '${said.id}'`,
  ]) {
    const relay = await confirmed(t), { db } = relay, { id, attempts } = await db.request("POST", "/api/comparisons", { sides }) as Made;
    const body = answers(await db.request("POST", `/api/attempts/${attempts[0].id}/start`));
    body.answers[0].given.push({ projectId: relay.hand, key: "housing", content: "Zwetschge", appliesTo: "" } as never);
    await db.request("PUT", `/api/attempts/${attempts[0].id}`, body);
    db.reopen();
    assert.ok(holds(db, "Zwetschge").length, "A start alone takes nothing");
    db.reopen(() => {
      const raw = new DatabaseSync(join(db.folder, "relay.sqlite"));
      raw.exec(`PRAGMA foreign_keys = ON; ${older(relay)}`);
      raw.close();
    });
    assert.deepEqual(holds(db, "Zwetschge"), []);
    assert.equal((await db.request("GET", `/api/comparisons/${id}`)).removed, 1);
  }
});

test("a forget takes no result for what an earlier one had reached, but does when it reaches that too", async (t) => {
  const { db, id, late, asked, production, look } = await housing(t), { expected } = await look();
  // It reaches the message that decided, which the case still names. The checks do not rest on it.
  await db.request("DELETE", `/api/memories/${late.id}`);
  await confirm(db, id, [{ ...expected.data.checks[0], question: { messageId: db.store.snapshot(asked.id)!.messages[0].id }, expects: { versionId: production.versionId }, forbids: [], source: null, verified: true }]);
  const { source } = (await look()).expected.data, stays = async ({ id }: ComparisonView) => { const answer = await db.send("GET", `/api/comparisons/${id}`); return answer.ok && (await answer.json()).removed === 0; };
  const forget = async (content: string) => db.request("DELETE", `/api/memories/${(await db.byHand("else", content)).id}`);
  /** As the release of 2026-12-27 writes it, which knows no comparisons. */
  const older = (at: string, ...ids: string[]) => db.reopen(() => {
    const raw = new DatabaseSync(join(db.folder, "relay.sqlite"));
    for (const id of ["the last forget", ...ids]) raw.prepare("INSERT INTO case_forgotten VALUES (?, NULL, ?) ON CONFLICT (id) DO UPDATE SET at = excluded.at").run(id, at);
    raw.close();
  });
  const first = await compare(db);
  await forget("Tabasco");
  const { version } = await look();
  db.reopen();
  assert.deepEqual([await stays(first), (await look()).version], [true, version]);
  // Its clock can have shown the time of the mark that is there, or an earlier one.
  const [then] = db.store["db"].prepare("SELECT at FROM case_forgotten WHERE id = ?").all(source!).map(({ at }) => (at as string).slice(0, 24));
  for (const at of [then, "2026-01-01T00:00:00.000Z"]) {
    const next = await compare(db);
    older(at);
    assert.equal(await stays(next), true);
    older(at, source!);
    assert.equal(await stays(next), false);
  }
  const last = await compare(db);
  await forget("hand bench prototype");
  assert.equal(await stays(last), false);
});

test("a search is repeated in the project that the question was in then, and one before a save is not repeated", async (t) => {
  const { db, hand, arm, production, look } = await housing(t), { expected } = await look();
  const reply = async (name: string, act: (use: (tool: string, input: object) => Promise<unknown>) => Promise<unknown>, begins?: string, expects = production.versionId) => {
    const text = "Which housing diameter for the Hand, and which for Arm?", chat = db.chat(name);
    if (begins) {
      const earlier = db.store.startRun(chat.id, text, "device", "tab");
      await db.tool(name, "project_use", { project: begins });
      db.store.finishRun(earlier.id, "completed");
    }
    const run = db.store.startRun(chat.id, text, "device", "tab"), step = db.step(name);
    await act((tool, input) => db.tool(name, tool, input, step));
    db.step(name);
    db.store.message(chat.id, { id: name, role: "assistant", text: "Red.", createdAt: new Date().toISOString() });
    db.store.steps.completed(run.id, name);
    db.store.finishRun(run.id, "completed");
    await db.flag(chat, name);
    db.store.evaluation.prepare();
    const { id, missing } = (await db.cases()).find(({ messageId }) => messageId === name)!;
    await confirm(db, id, [{ ...expected.data.checks[0], question: { messageId: run.messageId }, source: null, expects: { versionId: expects }, forbids: [], verified: true }]);
    const { attempts, id: comparison } = await db.request("POST", "/api/comparisons", { sides, case: id }) as Made;
    if (!attempts.length) return [missing!.retrieval, (await db.request("GET", `/api/comparisons/${comparison}`)).leftOut.incomplete];
    const inputs = await db.request("POST", `/api/attempts/${attempts[0].id}/start`) as ReplayInputs, { questions: [{ projectId, lookups }] } = inputs;
    await db.request("PUT", `/api/attempts/${attempts[0].id}`, answers(inputs, false));
    results.push(judged(await db.request("POST", `/api/comparisons/${comparison}/end`))[0][0][1]);
    return [missing!.retrieval, projectId, lookups.map(({ tool, projectId }) => [tool, projectId])];
  };
  const search = { query: "housing" }, results: string[] = [];
  assert.deepEqual(await reply("moved", async (use) => {
    await use("memory_search", search);
    await use("project_read", { project: "Arm" });
    await use("project_use", { project: "Hand" });
    await use("project_read", { project: "Arm" });
  }), [[], hand, [["memory_search", null], ["project_read", null], ["project_read", hand]]]);
  const save = { scope: "shared", key: "question", content: "Hand and Arm", words: "Which housing diameter for the Hand" };
  assert.deepEqual(await reply("saved", async (use) => { await use("memory_search", search); await use("memory_save", save); }), [["changed"], 1]);
  // Nothing tells from which project it read.
  assert.deepEqual(await reply("between", async (use) => {
    await use("project_use", { project: "Hand" });
    await use("project_read", { project: "Arm" });
    await use("memory_save", { ...save, scope: "project", project: "Hand" });
  }), [["changed"], 1]);
  // What another project says is no matter of a search.
  assert.deepEqual(await reply("elsewhere", async (use) => { await use("memory_search", search); await db.byHand("cover", "4 mm", { projectId: arm }); }), [[], null, [["memory_search", null]]]);
  // A search made in Arm could have found what is there, though the question went on to Hand.
  const ofArm = (await db.request("GET", `/api/memories?projectId=${arm}`) as Array<{ key: string; versionId: string }>).find(({ key }) => key === "housing diameter")!;
  assert.deepEqual(await reply("reach", async (use) => {
    await use("memory_search", search);
    await use("project_use", { project: "Hand" });
  }, "Arm", ofArm.versionId), [[], hand, [["memory_search", arm]]]);
  assert.equal(results.at(-1), "wrong", "Not out of reach");
});

test("the source of a release is given by the start of its id, and one that is not kept is not", async (t) => {
  const { db } = await housing(t), id = db.use("model");
  const ask = (name: string) => db.store.releases.routes().request(`/api/releases/${name}/files`);
  assert.ok("server/memory/index.ts" in await (await ask(id.slice(0, 12))).json());
  assert.deepEqual([(await ask("0".repeat(12))).status, (await ask("%25")).status], [404, 404]);
});
