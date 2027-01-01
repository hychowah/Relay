import assert from "node:assert/strict";
import { chmodSync, cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { type Called, type ChatRun, chatResults, openStudy, type StudyModels } from "../../server/evaluation/index.ts";
import type { ProviderConnection } from "../../server/provider-connection.ts";
import { offeredBy } from "../../tools/memory-eval/app-source.ts";
import { delivered } from "../../tools/memory-eval/delivered.ts";
import { gradePage, permissionPage } from "../../tools/memory-eval/study-page.ts";
import { chatCounts, studyReport } from "../../tools/memory-eval/study-report.ts";
import { allow, askInChat, capturedStudy, paidAt, planned, plannedChats } from "../fixtures/invented-study.ts";
import { handbookStudy } from "../fixtures/memory-eval/handbook.ts";
import { wires } from "../fixtures/wire.ts";

const claude = "claude-sonnet-5-6", ids = (run: ChatRun) => run.plan.places.map(({ id }) => id);
const sum = (run: ChatRun) => [...run.outcomes().values()].reduce((all, { usd }) => all + usd, 0);
const stateOf = (run: ChatRun, id: string) => run.outcomes().get(id)!.state;
const page = async (address: string) => (await fetch(address)).text();
const press = (address: string, path: string, form: Record<string, string> = {}) => fetch(`${address}${path}`, { method: "POST", redirect: "manual", headers: { Origin: new URL(address).origin }, body: new URLSearchParams(form) });

/** A run of chats at a made-up provider, for which a test can put another in place. */
async function chatting(t: TestContext) {
  const all = await capturedStudy(t), { sent, connection } = wires(() => ({ text: "ok" })), provider: { send: ProviderConnection["send"] } = { send: connection.send };
  const models = paidAt({ ...connection, send: (...request) => provider.send(...request) });
  return { ...all, sent, usual: connection.send, provider, models, run: await plannedChats(all.study, models, [claude]) };
}

test("one chat takes many requests, whose worst cases one limit holds together, also over a restart", async (t) => {
  const { reopen, models, run, sent, provider, usual } = await chatting(t), [first, second, third] = ids(run), way = run.connect(models, first), { all: most } = models.paid.atMost(claude, 400, 0, 8192);
  assert.deepEqual([await askInChat(way, claude, "Hello"), sent.length, stateOf(run, first)], [undefined, 0, "not run"], "Nothing leaves before Allow");
  // Room for one request at its longest and some that were answered, and not for two at their longest.
  allow(run, models, most * 1.5);
  const chat = run.connect(models, first), spent: number[] = [];
  for (let n = 0; n < 5; n++) {
    assert.equal((await askInChat(chat, claude, "Hello"))!.ok, true);
    spent.push(sum(run));
  }
  assert.ok(spent.every((usd, n) => usd > (spent[n - 1] ?? 0)) && spent[4] < most / 2, "The real cost of each is kept with the chat");
  assert.deepEqual(run.outcomes().get(first)!.tokens, { input: 5000, output: 500 });
  assert.equal(await askInChat(run.connect(models, first), claude, "Hello"), undefined, "Another way into a chat that is under way");
  run.finish(first, { state: "answered", text: "ok", calls: [], ms: 7 });
  assert.deepEqual([run.outcomes().get(first)!.ms, await askInChat(chat, claude, "Hello"), sent.length], [7, undefined, 5], "A chat that has ended asks nothing more");

  // The command is killed in the middle of the second chat.
  const held = run.connect(models, second);
  await askInChat(held, claude, "Hello");
  const before = sum(run);
  provider.send = () => new Promise(() => {});
  void askInChat(held, claude, "Hello");
  while (sum(run) === before) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.ok(sum(run) - before > most / 2 && sum(run) <= most * 1.5, "The worst case is noted as the request leaves");
  provider.send = usual;
  const later = reopen().chatRuns()[0], other = later.connect(models, third), left = sent.length;
  assert.deepEqual([later.permission(models).state, stateOf(later, second), sum(later)], ["given", "broken off", sum(run)]);
  assert.equal(await askInChat(later.connect(models, second), claude, "Hello"), undefined, "A chat that broke off is not asked again");
  assert.deepEqual([await askInChat(other, claude, "Hello"), sent.length, later.permission(models).why, stateOf(later, third)], [undefined, left, "limit", "not run"], "Nor does the rest of the limit hold another");
  assert.throws(() => allow(later, models, sum(later)), /limit must be more/);
  allow(later, models, sum(later) + most * 1.2);
  assert.equal((await askInChat(later.connect(models, third), claude, "Hello"))!.ok, true);
});

test("a chat that cannot go on breaks off and keeps its cost, and one that never had an answer counts as not run", async (t) => {
  const { models, run, provider, usual, sent, reopen } = await chatting(t), [first, second, third, fourth, fifth, sixth, last] = ids(run);
  allow(run, models, 20);
  const away = (status: number) => async () => Response.json({ error: "planted" }, { status });
  for (const status of [401, 402, 403, 429]) {
    const now = reopen().chatRuns()[0], way = now.connect(models, first);
    provider.send = away(status);
    assert.equal(await askInChat(way, claude, "Hello"), undefined);
    provider.send = usual;
    assert.equal(await askInChat(way, claude, "Hello"), undefined, "Not even once it would be answered");
    now.finish(first, { state: way.ended()! });
    assert.deepEqual([stateOf(now, first), sum(now), now.permission(models).state, now.halted()!.startsWith(`Claude answered with ${status}: `)], ["not run", 0, "given", true]);
  }
  const midway = async (run: ChatRun, id: string, then: () => void, more: object = {}) => {
    const way = run.connect(models, id);
    provider.send = usual;
    await askInChat(way, claude, "Hello");
    const cost = sum(run), left = sent.length;
    then();
    assert.equal(await askInChat(way, claude, "Hello", more), undefined);
    run.finish(id, { state: way.ended()! });
    assert.deepEqual([stateOf(run, id), sum(run), sent.length], [stateOf(run, id), cost, left], "What it did cost stays");
    return [stateOf(run, id), run.permission(models).state, run.permission(models).why, run.halted()?.slice(0, 24)];
  };
  assert.deepEqual(await midway(reopen().chatRuns()[0], second, () => { provider.send = away(429); }), ["broken off", "given", undefined, "Claude answered with 429"]);
  assert.deepEqual(await midway(reopen().chatRuns()[0], third, () => { provider.send = away(500); }), ["failed", "given", undefined, undefined]);
  assert.deepEqual(await midway(reopen().chatRuns()[0], fourth, () => run.stop()), ["broken off", "ended", "stopped", undefined]);
  allow(run, models, 20);
  assert.deepEqual(await midway(reopen().chatRuns()[0], fifth, () => {}, { tools: [{ type: "web_search_20260209", name: "web_search" }] }), ["broken off", "ended", "unlisted", undefined]);
  allow(run, models, 20);
  const now = reopen().chatRuns()[0];
  for (const id of [first, sixth, last]) {
    const way = now.connect(models, id);
    provider.send = usual;
    for (let n = 0; n < 2; n++) assert.equal((await askInChat(way, claude, "Hello"))!.ok, true, "Also the last chat that has no state yet");
    now.finish(id, { state: "answered", text: "ok" });
  }
  assert.equal(now.permission(models).why, "over");
});

test("the page shows before the limit who gets the chats, on which code, all that the agent can ask the app for and a guess of the cost", async (t) => {
  const { study, models, run } = await chatting(t), { address, allowed, close } = await permissionPage(run, models);
  t.after(close);
  const shown = await page(address), { stamp, estimate, reads } = run.asking(models), at = (says: string) => { const place = shown.indexOf(says); assert.ok(place > 0, says); return place; };
  const order = ["Nothing is sent before you allow it", `Claude</th><td>${claude}</td><td>7</td><td>Gets the pictures that the agent asks for`, `commit ${run.plan.sides[0].commit}`, "What the requests hold", "Relay's own instructions", "a web search fails there", "The agent may use any of these, and what it reads goes to the company.",
    "handbook.editions", "handbook.find", "handbook.sheet", "handbook.notes</dt><dd>Read the notes that the user wrote", `About <strong>$${estimate.usd.toFixed(2)}`, "This is a guess", "6 requests in each chat", "it is not asked again", 'name="maxUsd"'].map(at);
  assert.deepEqual(order, order.toSorted((a, b) => a - b));
  assert.equal(reads!.length, 4);
  assert.doesNotMatch(shown, /Tessel T3|Boat lift|name="maxUsd"[^>]*value=/);
  assert.equal((await press(address, "/allow", { stamp, maxUsd: "5" })).status, 303);
  await allowed;
  assert.match(await page(address), /A chat under way breaks off after its request[\s\S]*Stop</);

  for (const id of ids(run)) {
    await askInChat(run.connect(models, id), claude, "Hello");
    run.finish(id, { state: "answered", text: "ok" });
  }
  const next = (await plannedChats(study, models, [`${claude}:2`, "deepseek-flash"])).asking(models).estimate, guess = 7 * 6 * models.paid.atMost("deepseek-flash", 15_000, 0, 800).all;
  assert.ok(Math.abs(next.usd - 2 * sum(run) - guess) < 1e-9, "Once measured, what a chat did cost");
  assert.match(next.assumes, /^What a chat with claude-sonnet-5-6 did cost on average .* For the other models: 6 requests/);
});

test("a permission for chats holds only for what the app offers and for the code of every checkout", async (t) => {
  const { folder, study, models, run, state, fetch: answer, sent } = await chatting(t), [id] = ids(run), code: Record<string, string> = {};
  const now = async () => {
    const [again] = openStudy(folder, (checkout) => ({ trees: code[checkout ?? "here"] ?? "made up", uncommitted: false })).chatRuns();
    again.offers(await offeredBy(study.frozen()!.source));
    return again;
  };
  allow(run, models, 5);
  const [{ checkout }] = run.plan.sides, { stamp } = run.asking(models);
  for (const [name, change, undo] of [
    ["an operation of the app", () => { state.answer = async (request) => new Response((await (await answer(request)).text()).replace("Read the notes", "Read and change the notes")); }, () => { state.answer = answer; }],
    ["the code of a checkout", () => { code[checkout] = "another"; }, () => { delete code[checkout]; }],
    ["the code that asks, which can be of no side", () => { code.here = "another"; }, () => { delete code.here; }],
  ] as Array<[string, () => void, () => void]>) {
    change();
    const changed = await now();
    assert.deepEqual([changed.permission(models).why, await askInChat(changed.connect(models, id), claude, "Hello"), sent.length], ["changed", undefined, 0], name);
    assert.throws(() => changed.allow(models, { stamp, maxUsd: 9 }), /changed since it was planned/, name);
    undo();
    assert.equal((await now()).permission(models).state, "given", name);
  }
  const elsewhere = study.planChats(run.plan.models, [{ ...run.plan.sides[0], checkout: "/another" }], run.plan.offered, run.plan.places);
  assert.equal(elsewhere.permission(models).state, "waiting", "Another checkout is another run");
  assert.throws(() => elsewhere.allow(models, { stamp, maxUsd: 5 }), /has changed since/);
});

const reached = (text: "whole" | "partly") => ({ text, passages: { sent: text === "whole" ? 2 : 1, of: 2 }, pictures: { same: 0, changed: 0, of: 0 } });
const called = (output: unknown, text: "whole" | "partly" = "whole", operation = "handbook.find"): Called<Buffer> => ({ tool: "app_call", input: { appId: "handbook", operation, arguments: { text: "planted query" } }, output, reached: reached(text) });
/** Two scripted sides whose every chat has ended: the first consults always, the second never. */
async function held(t: TestContext, change?: (study: any) => void) {
  const all = await capturedStudy(t, change), models: StudyModels = { ...paidAt(wires(() => ({})).connection), free: Object.fromEntries(["script-a", "script-b"].map((name) => [name, { provider: "anthropic" as const, connection: wires(() => ({ text: "ok" })).connection }])) };
  const run = await plannedChats(all.study, models, ["script-a", "script-b"]);
  for (const { id, side, question, model } of run.plan.places) {
    await askInChat(run.connect(models, id), model, "Hello");
    const calls = side ? [] : question === "chat-denied" ? [called({ error: "This app is outside the bot's scope." })] : [called({ data: { results: [{ n: 1 }, { n: 2 }] } }, question === "chat-note" ? "partly" : "whole"), called({ data: {} }, "whole", "handbook.notes")];
    run.finish(id, question === "chat-editions" && side ? { state: "timed out", calls } : { state: "answered", text: `An answer to ${question}.`, calls });
  }
  return { ...all, models, run };
}

test("a person judges a chat's answer without its model, version or what it consulted, which come from Relay's record", async (t) => {
  const { study, run } = await held(t), { address, graded, close } = await gradePage(study, run), order = [...run.grades().keys()].sort(), seen: string[] = [];
  t.after(close);
  assert.equal(order.length, 13, "The chat without an answer is not judged");
  for (const id of order) {
    const text = await page(address);
    seen.push(text);
    assert.doesNotMatch(text, /planted query|handbook\.find|consult|What the model was given|Not allowed|Should Relay/i);
    assert.match(text, /Message[\s\S]*A right answer says[\s\S]*An answer to chat-/);
    assert.equal((await press(address, `/${id}`, { verdict: "right" })).status, 303);
  }
  for (const id of order) {
    const text = await page(address);
    seen.push(text);
    if (run.outcomes().get(id)!.calls!.length) assert.match(text, /handbook\.find[\s\S]*planted query/);
    await press(address, `/${id}`, { page: "none", conditions: "none", unsupported: "0" });
  }
  await page(address);
  await graded;
  for (const text of seen) assert.doesNotMatch(text, /script-[ab]|\/home\/|commit|anthropic|Claude/);
  assert.ok(seen.some((text) => text.includes("Decided before in the project Boat lift")));
});

test("the report shows the chats apart, with each step, what reached the model, the operations used, the commit and what shares a page", async (t) => {
  const { study, run } = await held(t, ({ chats }) => { delete chats[2].sources; });
  const { chats, source: { app } } = study.frozen()!, of = (kind: string) => chatResults(chats, app.id, run.plan, run.outcomes(), run.grades()).filter((one) => one.kind === kind).map(({ consulted, tried, answered, asWanted }) => [consulted, tried, answered, asWanted.right]);
  assert.deepEqual([of("unnamed"), of("named"), of("rewrite"), of("denied"), of("editions")], [[[1, 0, 1, 1], [0, 0, 1, 0]], [[1, 0, 1, 1], [0, 0, 1, 0]], [[1, 0, 1, 0], [0, 0, 1, 1]], [[0, 1, 1, 1], [0, 0, 1, 1]], [[1, 0, 1, 1], [0, 0, 0, 0]]]);
  const report = studyReport(study, study.runs(), study.chatRuns()), [{ commit }] = run.plan.sides;
  for (const says of ["Does Relay's agent consult the app by itself?", "consulted in 1 of 1", "consulted in 0 of 1, only tried in 1", "consulted in 0 of 0", "planted query", "2 passages came back, 2 of them whole in a request. All of it reached the model", "2 passages came back, 1 of them whole in a request. Only a part of it reached the model", "It failed",
    "handbook.find: 6, handbook.notes: 6", `script-a on ${commit}`, "Timed out: 1", "An answer to chat-note.", "chat-named and", "not known for: chat-rewrite"]) assert.ok(report.includes(says), says);
  assert.ok(!report.includes("answered three times"), "It has no answers yet");
  assert.match(chatCounts(study, run), new RegExp(`^unnamed, script-a on ${commit}: consulted in 1 of 1, as the check wants it in 1 of 1\\. Right: 0 of 0 graded\\.$`, "m"));
});

test("a cut result without passages reached the model in part, and a mark on its reasoning is no picture", () => {
  const picture = Buffer.alloc(300, 7), data = { notes: "a long note ".repeat(100) }, whole = JSON.stringify({ data });
  const said = (...content: object[]) => delivered(JSON.stringify({ messages: [{ role: "assistant", content: [{ type: "thinking", thinking: "", signature: "A".repeat(400) }] }, { role: "user", content }] }), { data }, [picture], "results");
  const result = (text: string) => ({ type: "tool_result", tool_use_id: "1", content: text }), shown = (data: string) => ({ type: "image", source: { type: "base64", media_type: "image/png", data } });
  assert.deepEqual([said(result(whole)).text, said(result(`${whole.slice(0, 600)}\n(cut)`)).text, said(result("Something else")).text], ["whole", "partly", "not"]);
  assert.deepEqual([said(), said(shown(picture.toString("base64"))), said(shown("AAAA"))].map(({ pictures: { same, changed } }) => [same, changed]), [[0, 0], [1, 0], [0, 1]]);
  const flash = (type: string, data: string) => said({ type: "image_url", image_url: { url: `data:image/${type};base64,${data}` } }).pictures;
  assert.deepEqual([flash("png", picture.toString("base64")), flash("jpeg", "AAAA")], [{ same: 1, changed: 0, of: 1 }, { same: 0, changed: 1, of: 1 }], "As DeepSeek gets one");
});

test("a chat check may name its sources, and a study without them stays the one that it was", async (t) => {
  const folder = mkdtempSync(join(tmpdir(), "relay-study-")), file = join(folder, "study.json");
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  cpSync(handbookStudy, folder, { recursive: true });
  chmodSync(folder, 0o700);
  const study = JSON.parse(readFileSync(file, "utf8")), [first] = study.chats;
  for (const chat of study.chats) delete chat.sources;
  const save = () => writeFileSync(file, JSON.stringify(study));
  save();
  // What Relay said of this study before a chat check could name its sources.
  const { fingerprint, reviews } = openStudy(folder).draft();
  assert.deepEqual([fingerprint, reviews.get("chat-unnamed")!.stamp.slice(0, 8)], ["ef77dfe3aaf50810e262650767d2c5a661c2422fe8c26ab823a3f3a346959d48", "52e6f6d8"]);
  for (const [change, says] of [[{ screen: "planted" }, /chat check chat-unnamed, screen: needs browser, files or/], [{ screen: "handbook", without: true }, /chat check chat-unnamed, screen/], [{ screen: "browser", sources: [{ page: "9" }] }, /chat check chat-unnamed, sources 1, revision/]] as const) {
    const before = { ...first };
    Object.assign(first, change);
    save();
    assert.throws(() => openStudy(folder).draft(), says);
    for (const name of Object.keys(first)) delete first[name];
    Object.assign(first, before);
  }
  first.screen = "handbook";
  save();
  assert.equal(openStudy(folder).draft().chats[0].screen, "handbook");
});

test("answers and chats are numbered in one row, and a run of one kind changes nothing of the other", async (t) => {
  const { study, models, run } = await chatting(t), answers = planned(study, models), { stamp } = answers.asking(models);
  allow(answers, models, 5);
  const later = await plannedChats(study, models, [claude]);
  assert.deepEqual([run.plan.id, answers.plan.id, later.plan.id, study.runs().length, study.chatRuns().length], ["1", "2", "3", 1, 2]);
  assert.deepEqual([study.runs()[0].permission(models).state, study.runs()[0].asking(models).stamp, "reads" in JSON.parse(JSON.stringify(answers.asking(models)))], ["given", stamp, false]);
  for (const [wanted, says] of [[["planted"], /not known/], [[`${claude}:0`], /Name each side/], [[claude, `${claude}:2`], /Name each model once/], [[`${claude}@${tmpdir()}`], /no checkout of Relay/]] as Array<[string[], RegExp]>) await assert.rejects(plannedChats(study, models, wanted), says);
  assert.equal(study.chatRuns().length, 2, "Nothing is planned when a side is not right");
});
