import assert from "node:assert/strict";
import test from "node:test";
import type { ComparisonView, FoundForCheck, ManagerInputs, Recorded } from "../../server/evaluation/index.ts";
import { answers, made, type Made, manager, saidAgain, sides, start } from "../fixtures/comparisons.ts";
import { confirm, exception, holds, type open } from "../fixtures/invented-cases.ts";
import { inventedProvider } from "../fixtures/invented-provider.ts";

type Relay = ReturnType<typeof open>;
const compare = (db: Relay, body: object = manager) => db.request("POST", "/api/comparisons", body) as Promise<Made>;
const view = (db: Relay, { id }: Made) => db.request("GET", `/api/comparisons/${id}`) as Promise<ComparisonView>;
const send = (db: Relay, { id }: { id: string }, body: object) => db.send("PUT", `/api/attempts/${id}`, body);
/** The exception as the model says it, with what it holds for. */
const bench = (projectId: string, after: number) => ({ projectId, content: "The housing is 20 mm.", appliesTo: "bench prototype", after });

test("a side is given the messages at their times and the state before the first, and nothing that came of them or after the question", async (t) => {
  const { db, id, hand, arm, production, late, said, asked, decided, run, later } = await exception(t);
  // Said, saved and written after the question; and in a chat that is not the case's while the messages were said.
  const { run: next } = db.ask(asked, "And one more, Zwetschge?", "Mirabelle.");
  await db.byHand("lid", "Quitte", { projectId: hand });
  const { page } = (await db.request("GET", "/api/projects")).find((project: { id: string }) => project.id === hand);
  await db.page(hand, page.version, "Holunder");
  later(1000);
  await confirm(db, id);
  const made = await compare(db), inputs = await start(db, made.attempts[0]) as ManagerInputs, text = JSON.stringify(inputs);
  assert.deepEqual(inputs.events, [{ messageId: decided.messageId, chatId: said.id, after: 0, chosen: hand, begins: 0 }, { messageId: run.messageId, chatId: asked.id, after: 4000, chosen: hand, begins: 0 }]);
  assert.deepEqual(inputs.questions.map((question) => ["messageId" in question ? question.messageId : question.after, question.projectId]), [[run.messageId, hand], [304_000, hand], [304_000, hand], [304_000, arm]]);
  assert.deepEqual(inputs.chats.map(({ id, messages }) => [id, messages.map(({ role }) => role)]), [[asked.id, ["user"]], [said.id, ["user", "assistant"]]]);
  assert.ok(text.includes(production.versionId) && inputs.state.memories.length === 2);
  for (const absent of [late.versionId, late.content, "Zwetschge", "Mirabelle", "Quitte", "Holunder", next.id, "expects", "forbids"]) assert.ok(!text.includes(absent), absent);
  assert.equal(JSON.stringify(await start(db, made.attempts[1])), text, "Both sides get the same");
});

test("a value saved in time wins over a late one, whatever the answers say, and what a model might have done is not told as known", async (t) => {
  const { db, id, hand } = await exception(t);
  await confirm(db, id);
  const made = await compare(db);
  for (const [index, after] of [3000, 6000].entries()) assert.equal((await send(db, made.attempts[index], { ...saidAgain(await start(db, made.attempts[index]), [bench(hand, after)], "The robot hand's housing is 20 mm."), lateMs: index * 700 })).status, 204);
  const { sides, cases: [{ sides: tried }] } = await view(db, made), [early, late] = tried;
  assert.deepEqual([early.checks[0].result, late.checks[0].result, late.checks[0].scores.answer.verdict], ["right", "not ready", "right"], "A right answer does not hide a late save");
  assert.deepEqual(sides.map(({ better, notThere }) => [better, notThere]), [[1, 0], [0, 1]]);
  assert.deepEqual(late.timing, { check: late.checks[0].id, usableMs: 6000, neededMs: 4000, replyMs: 10, lateMs: 700, alsoSaved: 0, unknown: [] });

  const silent = await compare(db);
  const inputs = [await start(db, silent.attempts[0]), await start(db, silent.attempts[1])] as ManagerInputs[];
  await send(db, silent.attempts[0], saidAgain(inputs[0], [bench(hand, 3000)]));
  // It saved the right number under words that only a person can judge, another value, and something nobody named; it does not tell when it was read, and looked in the chats.
  const other = saidAgain(inputs[1], [{ ...bench(hand, 0), content: "The housing was 20 mm, not 21." }, { projectId: hand, content: "The colour is red.", after: 50 }], "");
  await send(db, silent.attempts[1], { ...other, lacked: ["tools"], answers: other.answers.map((answer) => ({ ...answer, readAt: null, searchedChats: true })) });
  const timings = (await view(db, silent)).cases[0].sides.map(({ timing }) => timing!);
  assert.deepEqual(timings.map(({ usableMs, unknown }) => [usableMs, unknown]), [[3000, ["answer"]], [null, ["usable", "needed", "reply", "chats", "tools"]]]);
  assert.equal(timings[1].alsoSaved, 1);
  const [found] = await db.request("GET", `/api/attempts/${silent.attempts[0].id}/found`) as FoundForCheck[];
  assert.deepEqual([found.saved!.map((value) => "content" in value && value.content), found.reply], [["The housing is 20 mm."], null]);
});

test("a check where this side is right counts as better when another was wrong, too late or put the value out of reach, and more tries count by how often", async (t) => {
  const { db, id, hand, arm, look } = await exception(t), { expected } = await look();
  await confirm(db, id, expected.data.checks.slice(0, 1).map((check) => ({ ...check, verified: true })));
  const saves = [[bench(hand, 0)], [], [bench(hand, 9000)], [bench(arm, 0)]];
  const made = await compare(db, { kind: "manager", sides: saves.map((_, index) => ({ ...manager.sides[0], name: `${index}` })) });
  for (const [index, saved] of saves.entries()) await send(db, made.attempts[index], saidAgain(await start(db, made.attempts[index]), saved));
  const { sides, cases } = await view(db, made);
  assert.deepEqual([cases[0].sides.map(({ checks }) => checks[0].result), sides.map(({ better }) => better)], [["right", "wrong", "not ready", "wrong"], [1, 0, 0, 0]]);

  const often = await compare(db, { kind: "manager", sides: manager.sides.map((side) => ({ ...side, times: 3 })) });
  assert.equal(often.attempts.length, 6);
  for (const [index, attempt] of often.attempts.entries()) await send(db, attempt, saidAgain(await start(db, attempt), [bench(hand, attempt.side === 0 && index === 0 || attempt.side === 1 && index !== 4 ? 0 : 9000)]));
  assert.deepEqual((await view(db, often)).sides.map(({ times, right, notThere, better }) => [times, right, notThere, better]), [[3, 1, 2, 0], [3, 2, 1, 1]]);
});

test("a check that is judged by its answer on one side only, since the other plays back the original calls, makes neither better", async (t) => {
  const { db, id, hand } = await exception(t);
  await confirm(db, id);
  const better = async (models: string[]) => {
    const made = await compare(db, { kind: "manager", sides: models.map((model, index) => ({ ...manager.sides[0], name: `${index}`, model })) });
    for (const [index, attempt] of made.attempts.entries()) await send(db, attempt, saidAgain(await start(db, attempt), [bench(hand, 0)], models[index] === "recorded" ? null : index ? "The housing is 18 mm." : "The housing is 20 mm."));
    const { sides, cases } = await view(db, made);
    return [cases[0].sides.map(({ checks }) => checks[0].result), sides.map(({ better }) => better)];
  };
  assert.deepEqual(await better(["recorded", "script"]), [["right", "wrong"], [0, 0]]);
  assert.deepEqual((await better(["script", "script"]))[0], ["right", "wrong"]);
  assert.ok((await better(["script", "script"]))[1][0], "Two answers are compared");
});

test("a change to what the question could read, by anything that is not said again, is told", async (t) => {
  type Meanwhile = NonNullable<NonNullable<Parameters<typeof exception>[1]>["meanwhile"]>;
  const page = async (db: Relay, id: string, text: string) => db.page(id, (await db.request("GET", "/api/projects")).find((project: { id: string }) => project.id === id).page.version, text);
  const saves = (project: string): Meanwhile => async ({ db, hand, arm }) => {
    db.ask(db.chat("another", project === "Robot hand" ? hand : arm), "The lid is 5 mm.", "Noted.", { project, key: "lid", content: "5 mm" });
  };
  const earlier = ({ db, said }: Parameters<Meanwhile>[0]) => db.store.snapshot(said.id)!.runs[0].id;
  for (const [what, told, meanwhile, chosen] of [
    ["nothing", false, undefined, true],
    ["another chat", true, saves("Robot hand"), true],
    ["another chat, in a project that the question does not read", false, saves("Robot arm"), true],
    ["a value by hand", true, ({ db, hand }) => db.byHand("lid", "5 mm", { projectId: hand }), true],
    ["the page by hand", true, ({ db, hand }) => page(db, hand, "Its goal."), true],
    ["the check after an earlier message", true, (made) => made.db.store.memory.call({ runId: earlier(made), step: null }, "memory_save", { scope: "shared", key: "hand", content: "Now the hand.", words: "Now the hand." }), false],
    ["an earlier message put elsewhere", true, (made) => made.db.request("PUT", `/api/runs/${earlier(made)}/project`, { projectId: made.arm }), false],
  ] as Array<[string, boolean, Meanwhile | undefined, boolean]>) await t.test(what, async (t) => {
    const { db, id, hand } = await exception(t, { chosen, meanwhile });
    // After the answer it changes nothing.
    await db.byHand("handle", "7 mm", { projectId: hand });
    await confirm(db, id);
    const made = await compare(db);
    for (const attempt of made.attempts) await send(db, attempt, saidAgain(await start(db, attempt), [bench(hand, 0)], "The housing is 20 mm."));
    assert.deepEqual((await view(db, made)).cases[0].sides.map(({ timing }) => timing!.unknown), Array(2).fill(told ? ["elsewhere"] : []));
  });
});

test("in a retrieval replay both sides lack the same, so counting that changes nothing there", async (t) => {
  const { db, id } = await exception(t);
  await confirm(db, id);
  const made = await compare(db, { sides });
  for (const attempt of made.attempts) await send(db, attempt, answers(await start(db, attempt), attempt.side === 0));
  const { cases: [{ sides: tried }], sides: totals } = await view(db, made), results = tried.map(({ checks }) => checks.map(({ result }) => result));
  assert.deepEqual(results, [["not ready", "not ready", "right", "right"], ["not ready", "not ready", "wrong", "wrong"]]);
  assert.deepEqual(totals.map(({ better }) => better), [2, 0], "As many as when only a wrong one counted");
});

test("a case that lacks something to say its messages again is left out, with what it lacks", async (t) => {
  const { db, id, decided } = await exception(t);
  await confirm(db, id);
  const lacks = async () => { const { cases, leftOut, lacks } = await view(db, await compare(db)); return [cases.length, leftOut.incomplete, lacks]; };
  assert.deepEqual(await lacks(), [1, 0, {}]);
  const { db: raw } = db.store as unknown as { db: import("node:sqlite").DatabaseSync }, message = raw.prepare("SELECT data FROM messages WHERE id = ?").get(decided.messageId!)!.data as string;
  for (const more of [{ hasCapture: true }, { context: { title: "A page", url: "https://example.com", text: "Words" } }, { appContext: { appId: "drawings", title: "A drawing", text: "Words" } }]) {
    raw.prepare("UPDATE messages SET data = ? WHERE id = ?").run(JSON.stringify({ ...JSON.parse(message), ...more }), decided.messageId!);
    assert.deepEqual(await lacks(), [0, 1, { tools: 1 }], Object.keys(more)[0]);
  }
  raw.prepare("UPDATE messages SET data = ? WHERE id = ?").run(message, decided.messageId!);
  db.store.finishTool(db.store.startTool(decided.id, "app_read", {}).id, {});
  assert.deepEqual(await lacks(), [0, 1, { tools: 1 }]);
  // An older release did not record the steps of the message that decided it.
  raw.prepare("DELETE FROM run_steps WHERE run_id = ?").run(decided.id);
  assert.deepEqual(await lacks(), [0, 1, { step: 1, tools: 1 }]);
});

test("a case whose question compared with another project lacks what was forgotten there since", async (t) => {
  const { db, id, asked, decided, production, later } = await exception(t), run = db.store.startRun(asked.id, "How does that differ from the Robot arm?", "device", "tab");
  await db.tool("print", "project_read", { project: "Robot arm" }, db.step("print"));
  db.step("print");
  db.store.message(asked.id, { id: "compared", role: "assistant", text: "By 12 mm.", createdAt: new Date().toISOString() });
  db.store.steps.completed(run.id, "compared");
  db.store.finishRun(run.id, "completed");
  later(1000);
  await db.flag(asked, "compared");
  db.store.evaluation.prepare();
  const second = (await db.cases()).find((item) => item.id !== id)!, { version } = await db.request("PUT", `/api/cases/${second.id}/source`, { version: second.version, messageId: decided.messageId });
  const checks = [{ id: "a", role: "flagged", question: { messageId: run.messageId }, expects: { versionId: production.versionId }, forbids: [], source: decided.messageId, verified: true }];
  await db.request("PUT", `/api/cases/${second.id}/checks`, { version, checks });
  await confirm(db, second.id, checks);
  const lacks = async () => (await view(db, await compare(db, { ...manager, case: second.id }))).lacks;
  assert.deepEqual(await lacks(), {});
  await db.request("DELETE", `/api/memories/${db.store.memory.values().find(({ content }) => content === "The housing is 30 mm.")!.id}`);
  assert.deepEqual(await lacks(), { values: 1 });
});

test("Relay refuses versions that a comparison cannot tell apart, and makes none of them", async (t) => {
  const { db, id } = await exception(t, { models: inventedProvider(() => "Noted.").models });
  await confirm(db, id);
  const refused = async (why: RegExp, ...sides: object[]) => {
    const answer = await db.send("POST", "/api/comparisons", { kind: "manager", sides });
    assert.equal(answer.status, 400);
    assert.match((await answer.json()).error, why);
    assert.deepEqual(await db.request("GET", "/api/comparisons"), []);
  };
  const reads = (extraction: object | null, model = "recorded") => {
    const { memory, ...side } = made("a");
    return { ...side, model, memory: { ...memory, stages: { ...memory.stages, extraction } } };
  };
  const one = { id: "1", contract: 1 }, other = { id: "2", contract: 1 }, later = { id: "3", contract: 2 };
  await refused(/must have the same stage "extraction"/, reads(one), reads(other));
  await refused(/must have the same stage "extraction"/, reads(null));
  await refused(/has another contract than this Relay's/, reads(later), reads(later));
  await refused(/must be of one provider/, reads(one, "deepseek-flash"), reads(one, "gpt-6.2-sol"));
  await compare(db, { kind: "manager", sides: [reads(one), reads(later, "script")] });
});

test("a result that is none is refused, and what it holds of a forgotten value is not kept", async (t) => {
  const { db, id, hand } = await exception(t);
  await confirm(db, id);
  assert.equal((await db.send("POST", "/api/comparisons", { kind: "manager", sides })).status, 400, "No model is named");
  assert.equal((await db.send("POST", "/api/comparisons", { sides: manager.sides })).status, 400, "None runs there");
  assert.equal((await db.send("POST", "/api/comparisons", { ...manager, kind: "other" })).status, 400);
  assert.equal((await db.send("POST", "/api/comparisons", { kind: "manager", sides: [{ ...made("a"), model: "script", times: 0 }] })).status, 400);
  const comparison = await compare(db), whole = saidAgain(await start(db, comparison.attempts[0]), [bench(hand, 5)], "Yes.");
  for (const wrong of [{ saves: undefined }, { saves: [{ ...whole.saves[0], from: "another" }] }, { saves: [{ ...whole.saves[0], after: "5" }] }, { lateMs: null }, { answers: [] }, { answers: whole.answers.map((answer) => ({ ...answer, inProject: "none" })) }, { answers: whole.answers.map((answer) => ({ ...answer, text: 5 })) }])
    assert.equal((await send(db, comparison.attempts[0], { ...whole, ...wrong })).status, 400, JSON.stringify(wrong));
  // It learned of something that the user has since said elsewhere and forgotten.
  const paint = await db.byHand("paint", "Zinnober", { projectId: hand });
  assert.equal((await send(db, comparison.attempts[0], { ...whole, answers: whole.answers.map((answer) => ({ ...answer, text: "In Zinnober." })) })).status, 204);
  await db.request("DELETE", `/api/memories/${paint.id}`);
  assert.deepEqual([holds(db, "Zinnober"), (await view(db, comparison)).removed], [[], 1]);
});

test("a forget of what a bot's text said takes a result that can say it in other words", async (t) => {
  const { db, look, hand } = await exception(t), { expected } = await look(), paint = await db.byHand("paint", "Zinnober", { projectId: hand });
  const bot = await db.request("POST", "/api/bots", { name: "Painter", objective: "Paint everything Zinnober.", scope: "", appIds: [] });
  const chat = { id: db.store.createConversation("painter", "painter", bot.id, null, hand).id, sessionId: "painter" }, { run, answer } = db.ask(chat, "Which housing?", "The housing is 18 mm.");
  await db.flag(chat, answer);
  db.store.evaluation.prepare();
  const second = (await db.cases())[1].id;
  const { version } = await db.request("PUT", `/api/cases/${second}/source`, { version: (await db.request("GET", `/api/cases/${second}`)).version, messageId: run.messageId });
  await db.request("PUT", `/api/cases/${second}/checks`, { version, checks: [{ ...expected.data.checks[2], question: { messageId: run.messageId }, verified: true }] });
  await db.request("POST", `/api/cases/${second}/review`, { version: (await db.request("GET", `/api/cases/${second}`)).version, decision: "confirm" });
  const made = await compare(db), inputs = await start(db, made.attempts[0]) as ManagerInputs;
  assert.deepEqual(inputs.bots, [{ id: bot.id, name: "Painter", objective: "Paint everything Zinnober.", scope: "" }]);
  await send(db, made.attempts[0], saidAgain(inputs, [], "A bright red, Mirabelle."));
  await db.request("DELETE", `/api/memories/${paint.id}`);
  assert.deepEqual([(await view(db, made)).removed, holds(db, "Mirabelle")], [1, []]);
});

test("a chat stands at the start where it was then, not where a later answer put an earlier message", async (t) => {
  const { db, id, hand, decided } = await exception(t, { chosen: false });
  await confirm(db, id);
  const first = db.store.snapshot(db.store.run(decided.id)!.conversationId)!.runs[0], runs = async () => {
    const { attempts } = await compare(db);
    return (await start(db, attempts[0]) as ManagerInputs).chats[0].runs;
  };
  assert.deepEqual(await runs(), [{ messageId: first.messageId, projectId: hand, projectBy: "agent" }]);
  const { db: raw } = db.store as unknown as { db: import("node:sqlite").DatabaseSync };
  // As when the agent had left it in none, and put it there with a later message.
  raw.prepare("UPDATE memory_reads SET project_id = NULL WHERE run_id = ?").run(first.id);
  assert.deepEqual(await runs(), [{ messageId: first.messageId, projectId: null, projectBy: "carried" }]);
});

test("the times go with the check that they are about, once it expects something else", async (t) => {
  const { db, id, hand, production, look } = await exception(t);
  await confirm(db, id);
  const made = await compare(db);
  await send(db, made.attempts[0], saidAgain(await start(db, made.attempts[0]), [bench(hand, 0)]));
  assert.equal((await view(db, made)).cases[0].sides[0].timing!.usableMs, 0);
  const { version, expected } = await look();
  await db.request("PUT", `/api/cases/${id}/checks`, { version, checks: expected.data.checks.map((check, index) => index ? check : { ...check, expects: { versionId: production.versionId }, forbids: [] }) });
  assert.equal((await view(db, made)).cases[0].sides[0].timing, undefined);
});

test("what the model did then goes only to a side that plays it back, whole or not at all", async (t) => {
  const { db, id, hand, late, decided, run, later } = await exception(t), playing = { kind: "manager", sides: [{ ...made("a"), model: "recorded" }, { ...made("b"), model: "script" }] };
  await confirm(db, id);
  const first = await compare(db, playing), [{ recording, ...inputs }, other] = [await start(db, first.attempts[0]), await start(db, first.attempts[1])] as Array<ManagerInputs & { recording: Recorded[] }>;
  assert.deepEqual(inputs, other);
  assert.ok(!JSON.stringify(inputs).includes(late.content));
  assert.deepEqual(recording.map(({ messageId, steps, end }) => [messageId, steps, end]), [[decided.messageId, [], { ms: 1000, text: "Noted." }], [run.messageId, [], { ms: 0, text: "The housing is 18 mm." }]]);
  assert.deepEqual([recording[0].check!.ms, recording[0].check!.whole, recording[0].check!.saved!.map(({ input, gave }) => [(input as { content: string }).content, gave]), recording[1].check], [9000, true, [[late.content, { id: late.id }]], { ms: 0, saved: [], whole: true }]);

  // A question whose answer took three steps, the first two with calls.
  const chat = db.chat("steps", hand), asking = db.store.startRun(chat.id, "Which housing, again?", "device", "tab");
  later(200);
  const step = db.step("steps");
  later(300);
  await db.tool("steps", "memory_search", { query: "housing" }, step);
  await db.tool("steps", "project_page_suggest", { version: 1, text: "Zinnober" }, step);
  await db.tool("steps", "checkpoint_save", { goal: "Zinnober" }, step);
  later(50);
  db.step("steps");
  later(400);
  db.store.message(chat.id, { id: "third", role: "assistant", text: "It is 20 mm.", createdAt: new Date().toISOString() });
  db.store.steps.completed(asking.id, "third");
  db.store.finishRun(asking.id, "completed");
  await db.flag(chat, "third");
  db.store.evaluation.prepare();
  const second = (await db.cases())[1].id, lookAt = () => db.request("GET", `/api/cases/${second}`);
  const { version } = await db.request("PUT", `/api/cases/${second}/source`, { version: (await lookAt()).version, messageId: asking.messageId });
  await db.request("PUT", `/api/cases/${second}/checks`, { version, checks: [{ ...(await lookAt()).expected.data.checks[0], id: "one", role: "flagged", question: { messageId: asking.messageId }, expects: { versionId: late.versionId }, forbids: [], source: null, verified: true }] });
  await db.request("POST", `/api/cases/${second}/review`, { version: (await lookAt()).version, decision: "confirm" });
  const whole = await compare(db, { ...playing, case: second }), again = await start(db, whole.attempts[0]);
  assert.equal(again.events[0].begins, 200);
  assert.deepEqual(again.recording, [{ messageId: asking.messageId, steps: [{ ms: 300, // The page has no first version yet, and that is no whole checkpoint, so Relay refused both. A forget does not look into what other tools were told.
    calls: [{ tool: "memory_search", input: { query: "housing" }, gave: { id: null } }, { tool: "project_page_suggest", input: { version: 1 }, gave: null }, { tool: "checkpoint_save", input: {}, gave: null }], rest: 50 }], end: { ms: 400, text: "It is 20 mm." }, check: null }]);
});

test("calls that were not all recorded, or say something forgotten, keep a case from being played back and from nothing else", async (t) => {
  const { db, id, hand, decided } = await exception(t), playing = { ...manager, sides: manager.sides.map((side) => ({ ...side, model: "recorded" })) };
  await confirm(db, id);
  // The model tried to save more than the user had said, which Relay refused.
  const { db: raw } = db.store as unknown as { db: import("node:sqlite").DatabaseSync }, tool = db.store.startTool(decided.id, "memory_save", { scope: "project", project: "Robot hand", key: "colour", content: "Zinnober", words: "Zinnober" }, 1);
  raw.prepare("UPDATE tools SET data = json_set(data, '$.createdAt', '2026-12-01T09:01:00.500Z') WHERE id = ?").run(tool.id);
  db.store.finishTool(tool.id, { error: "The user did not say that." });
  const lacks = async (body: object) => { const { cases, lacks } = await view(db, await compare(db, body)); return [cases.length, lacks]; };
  assert.deepEqual(await lacks(playing), [1, {}]);
  const paint = await db.byHand("paint", "Zinnober", { projectId: hand });
  await db.request("DELETE", `/api/memories/${paint.id}`);
  assert.deepEqual([await lacks(playing), await lacks(manager)], [[0, { calls: 1 }], [1, {}]]);
});

test("replay keeps a proposed rewrite as the model made it, without the user's later approval", async (t) => {
  const { db, id, run, decided, look } = await exception(t, { inReply: true });
  await db.request("PUT", `/api/cases/${id}/source`, { version: (await look()).version, messageId: decided.messageId });
  const input = { scope: "project", project: "Robot hand", key: "housing", words: "bench prototype", content: "Use the bench housing.", inferred: true };
  await db.store.memory.afterReply(run.id, async () => JSON.stringify({ memories: [input] }), new AbortController().signal);
  const { memoryRewrites } = db.store.snapshot(run.conversationId)!;
  assert.equal(memoryRewrites.length, 1);
  await db.request("POST", `/api/memories/rewrites/${run.id}`, { action: "approve", changes: [{ proposalId: memoryRewrites[0].proposalId, content: "Use the new housing." }] });
  await confirm(db, id);
  const comparison = await compare(db, { kind: "manager", sides: [{ ...made("a"), model: "recorded" }, { ...made("b"), model: "script" }] });
  const { recording } = await start(db, comparison.attempts[0]) as ManagerInputs & { recording: Recorded[] };
  assert.deepEqual(recording.find((record) => record.messageId === run.messageId)?.check?.saved,
    [{ tool: "memory_save", input, gave: { id: null } }]);
});
