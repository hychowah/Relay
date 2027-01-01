import assert from "node:assert/strict";
import { cpSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { once } from "node:events";
import { request } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { serve } from "@hono/node-server";
import { attachBrowserProxy } from "../../server/browser-proxy.ts";
import { type Arm, arms, type Place, type StudyModels, type StudyRun, studyResult, type Verdict, withoutSources } from "../../server/evaluation/index.ts";
import { refuse, type ProviderConnection } from "../../server/provider-connection.ts";
import { confirmPage, gradePage, permissionPage } from "../../tools/memory-eval/study-page.ts";
import { studyReport } from "../../tools/memory-eval/study-report.ts";
import { allow, askFor, capturedStudy, confirmAll, paidAt, planned } from "../fixtures/invented-study.ts";
import { handbookModels } from "../fixtures/memory-eval/handbook-models.ts";
import { wires } from "../fixtures/wire.ts";

const sum = (run: StudyRun) => [...run.outcomes().values()].reduce((all, { usd }) => all + usd, 0);
const asked = (run: StudyRun, model = "") => run.plan.places.filter((place) => place.content && place.model.startsWith(model)).map(({ id }) => id);
const stateOf = (run: StudyRun, id: string) => run.outcomes().get(id)!.state;
/** Posts a form of a page as its own browser does. */
const press = (address: string, path: string, form: Record<string, string> = {}) =>
  fetch(`${address}${path}`, { method: "POST", redirect: "manual", headers: { Origin: new URL(address).origin }, body: new URLSearchParams(form) });
const page = async (address: string) => (await fetch(address)).text();
/** Asks for places and ends each as the command does. */
async function answered(run: StudyRun, models: StudyModels, ids: string[], text: (place: Place) => string = () => "An answer.") {
  for (const id of ids) {
    await askFor(run, models, id);
    run.finish(id, { state: "answered", text: text(run.plan.places.find((place) => place.id === id)!) });
  }
}

test("nothing leaves before Allow, whose stamp holds only while nothing that it names has changed", async (t) => {
  const { folder, code, study, reopen, edit } = await capturedStudy(t), { sent, connection } = wires(() => ({ text: "ok" })), models = paidAt(connection);
  code.uncommitted = true;
  assert.throws(() => planned(study, models), /not committed/);
  assert.equal(study.runs().length, 0);
  code.uncommitted = false;
  const run = planned(study, models), [first, second] = asked(run), { stamp } = run.asking(models);
  assert.deepEqual([await askFor(run, models, first), sent.length, run.permission(models).state], [undefined, 0, "waiting"]);
  for (const [given, says] of [[{ stamp: "old", maxUsd: 5 }, /has changed since this page/], [{ stamp, maxUsd: 0 }, /limit must be more/], [{ stamp, maxUsd: Number.NaN }, /limit must be more/]] as const) assert.throws(() => run.allow(models, given), says);
  run.allow(models, { stamp, maxUsd: 5 });
  assert.throws(() => run.allow(models, { stamp, maxUsd: 9 }), /allowed already/);
  assert.equal((await askFor(run, models, first))!.ok, true);
  assert.equal(await askFor(run, models, first), undefined, "Nothing is asked twice");
  assert.equal(sent.length, 1);

  const whole = join(folder, "..", `${folder.split("/").at(-1)}-whole`);
  cpSync(folder, whole, { recursive: true });
  t.after(() => rmSync(whole, { recursive: true, force: true }));
  const inFile = (name: string, change: (kept: any) => void) => () => {
    const file = join(folder, name), kept = JSON.parse(readFileSync(file, "utf8"));
    change(kept);
    writeFileSync(file, JSON.stringify(kept));
  };
  const plan = (change: (kept: any) => void) => inFile("runs/1/run.json", change);
  const changes: Record<string, () => void> = {
    "the run": plan((kept) => { kept.id = "2"; }), "a place's model": plan(({ places }) => { places[0].model = places[0].model === "deepseek-flash" ? "claude-sonnet-5-6" : "deepseek-flash"; }),
    "an arm": plan(({ places }) => { places[0].arm = places[0].arm === "A" ? "C" : "A"; }), "the order": plan(({ places }) => { places.reverse(); }), "a place less": plan(({ places }) => { places.pop(); }),
    "the captured evidence": inFile("captured.json", ({ questions }) => { questions[0].evidence.data.results.pop(); }), "the longest answer": plan((kept) => { kept.longestAnswer = 9000; }), "the effort": plan((kept) => { kept.effort = "max"; }),
    "Relay's code": () => { code.trees = "another"; }, "code without a commit": () => { code.uncommitted = true; },
    "the frozen facts": () => {
      edit(({ questions }) => { questions[0].expects[0].value = 230; });
      const again = reopen();
      confirmAll(again);
      again.freeze(again.draft().fingerprint);
    },
  };
  for (const [name, change] of Object.entries(changes)) {
    change();
    const now = reopen().runs()[0];
    assert.deepEqual([now.permission(models).state, now.permission(models).why, await askFor(now, models, second)], ["ended", "changed", undefined], name);
    assert.throws(() => now.allow(models, { stamp, maxUsd: 9 }), Error, `An Allow with the old stamp after a change of ${name}`);
    rmSync(folder, { recursive: true });
    cpSync(whole, folder, { recursive: true });
    Object.assign(code, { trees: "made up", uncommitted: false });
  }
  assert.equal(sent.length, 1, "None of them sent anything");
  assert.equal((await askFor(reopen().runs()[0], models, second))!.ok, true, "It holds for the run as it was");
});

test("a plan keeps the longest answer of each model, and an older one with a single number is still shown", async (t) => {
  const { folder, study, reopen } = await capturedStudy(t), models = paidAt(wires(() => ({ text: "ok" })).connection), run = planned(study, models, ["deepseek-flash=3", "claude-sonnet-5-6=2", "gpt-6.2-sol=2"]);
  assert.deepEqual(run.plan.longestAnswer, { "deepseek-flash": 64_000, "claude-sonnet-5-6": 8192, "gpt-6.2-sol": 8192 });
  assert.match(studyReport(study, study.runs()), /deepseek-flash: 64,000, claude-sonnet-5-6: 8,192, gpt-6\.2-sol: 8,192 tokens/);
  const file = join(folder, "runs/1/run.json");
  writeFileSync(file, JSON.stringify({ ...run.plan, longestAnswer: 8192 }));
  assert.match(studyReport(study, reopen().runs()), /<dd>8,192 tokens/);
});

test("a limit holds over restarts, a higher one goes on with the same run, and Stop ends it", async (t) => {
  const { study, reopen } = await capturedStudy(t), { sent, connection } = wires(() => ({ text: "ok" }));
  let hang = false;
  const slow: ProviderConnection = { ...connection, async send(...request) {
    const answer = connection.send(...request);
    return hang ? new Promise(() => {}) : answer;
  } };
  const models = paidAt(slow), ids = asked(planned(study, models), "claude"), run = study.runs()[0], { all: most } = models.paid.atMost("claude-sonnet-5-6", 6000, 1, 8192);
  // Room for one request at its longest, and not for two.
  allow(run, models, most * 1.3);
  hang = true;
  void askFor(run, models, ids[0]);
  while (stateOf(run, ids[0]) === "not run") await new Promise((resolve) => setTimeout(resolve, 5));
  const held = sum(run);
  assert.ok(run.underWay.has(ids[0]) && held > most / 2, "Its worst case is kept as it leaves");

  // The command is killed: another one opens the same folder.
  hang = false;
  const again = reopen().runs()[0], later = paidAt(slow);
  assert.deepEqual([stateOf(again, ids[0]), sum(again), again.permission(later).state], ["broken off", held, "given"]);
  assert.equal(await askFor(again, later, ids[0]), undefined, "What left is not sent again");
  assert.equal(await askFor(again, later, ids[1]), undefined, "The rest of the limit holds no other");
  assert.deepEqual([sent.length, stateOf(again, ids[1]), again.permission(later).why, sum(again)], [1, "not run", "limit", held]);

  assert.throws(() => allow(again, later, held), /limit must be more/);
  const higher = held + most * 1.2;
  allow(again, later, higher);
  assert.equal((await askFor(again, later, ids[1]))!.ok, true);
  assert.ok(sum(again) > held && sum(again) < held + most && sum(again) <= higher, "The real cost takes the place of the worst case");
  again.stop();
  assert.deepEqual([await askFor(again, later, ids[2]), sent.length, again.permission(later).why, again.permissions().map(({ maxUsd, ended }) => [maxUsd, ended?.why])],
    [undefined, 2, "stopped", [[most * 1.3, "limit"], [higher, "stopped"]]]);
});

test("a provider that cannot be reached leaves the permission and the place, and one that fails leaves a failed place", async (t) => {
  const { study } = await capturedStudy(t), { connection } = wires(() => ({ text: "ok" }));
  let answer = () => refuse("The key is not here. No API request was sent.");
  const models = paidAt({ ...connection, send: async () => answer() }), run = planned(study, models), [first, second] = asked(run);
  allow(run, models, 5);
  assert.deepEqual([await askFor(run, models, first), run.halted(), stateOf(run, first), run.permission(models).state, sum(run)], [undefined, "Relay could not reach a provider: its key, the key service or the network.", "not run", "given", 0]);
  for (const [at, status] of [400, 500].entries()) {
    answer = () => Response.json({ error: "planted" }, { status });
    const later = study.runs()[0], id = [first, second][at];
    assert.equal(await askFor(later, models, id), undefined);
    later.finish(id, { state: "failed" });
    assert.deepEqual([later.halted(), stateOf(later, id), later.permission(models).state], [undefined, "failed", "given"]);
  }
});

test("a request that is turned away for the whole account names the company and the status, costs nothing and is asked again by a later start", async (t) => {
  const { study, reopen } = await capturedStudy(t), { connection } = wires(() => ({ text: "ok" }));
  let status = 0, type = "";
  const models = paidAt({ ...connection, send: async (...request) => status ? new Response("planted", { status, headers: { "content-type": type } }) : connection.send(...request) }), run = planned(study, models);
  allow(run, models, 5);
  const [id] = asked(run, "deepseek"), [other] = asked(run, "claude");
  // In plain text too, as what stands before a provider can answer.
  for (const as of ["application/json", "text/plain"]) for (const [answered, says] of [[401, "the key or the access was refused"], [402, "the account has no balance"], [403, "the key or the access was refused"], [429, "too many requests, or a spending limit or the balance is used up"]] as const) {
    [status, type] = [answered, as];
    const now = reopen().runs()[0];
    assert.equal(await askFor(now, models, id), undefined);
    now.finish(id, { state: "failed" });
    assert.deepEqual([now.halted(), stateOf(now, id), sum(now), now.permission(models).state], [`DeepSeek answered with ${answered}: ${says}.`, "not run", 0, "given"]);
  }
  status = 0;
  const later = reopen().runs()[0];
  assert.deepEqual([(await askFor(later, models, id))!.ok, (await askFor(later, models, other))!.ok, later.halted()], [true, true, undefined]);
});

test("a request that is turned away while another finds the limit reached is still asked again", async (t) => {
  const { study, reopen } = await capturedStudy(t), { connection } = wires(() => ({ text: "ok" }));
  let turnAway = () => {};
  const models = paidAt({ ...connection, send: () => new Promise((resolve) => { turnAway = () => resolve(Response.json({}, { status: 429 })); }) }), run = planned(study, models), [first, second] = asked(run, "claude");
  // Room for one request at its longest, and not for two.
  allow(run, models, models.paid.atMost("claude-sonnet-5-6", 6000, 1, 8192).all * 1.3);
  const under = askFor(run, models, first);
  while (!run.underWay.has(first)) await new Promise((resolve) => setTimeout(resolve, 5));
  await askFor(run, models, second);
  turnAway();
  await under;
  assert.deepEqual([run.permission(models).why, stateOf(reopen().runs()[0], first), sum(run)], ["limit", "not run", 0]);
});

test("pictures go only to a model that takes them, and a form that is not on the list ends the permission", async (t) => {
  const { study } = await capturedStudy(t), { sent, connection } = wires(() => ({ text: "ok" })), models = paidAt(connection);
  assert.throws(() => planned(study, { ...models, free: handbookModels }, ["script-text=7"]), /Questions with pictures: 1\. .* get only 0\. Give them more questions/);
  for (const wanted of [["deepseek-flash=3"], ["deepseek-flash=8"], ["deepseek-flash"], ["deepseek-flash=6", "deepseek-flash=1"], ["planted=7"]]) assert.throws(() => planned(study, models, wanted));
  assert.equal(study.runs().length, 0);
  for (let times = 0; times < 5; times++) {
    const run = planned(study, { ...models, free: handbookModels }, ["script-text=5", "gpt-6.2-sol=1", "deepseek-flash=1"]);
    assert.ok(run.plan.places.every(({ question, model }) => question !== "drum" || model !== "script-text"));
    assert.deepEqual([...new Set(run.plan.places.map(({ question, model }) => `${question} ${model}`))].length, 7, "A question keeps its model");
  }
  for (const [model, wanted] of [["deepseek-flash", ["deepseek-flash=7"]], ["gpt-6.2-sol", ["gpt-6.2-sol=7"]], ["claude-sonnet-5-6", ["claude-sonnet-5-6=7"]]] as const) {
    const run = planned(study, models, [...wanted]), drum = run.plan.places.find(({ question, arm }) => question === "drum" && arm === "C")!;
    allow(run, models, 9);
    assert.equal((await askFor(run, models, drum.id))!.ok, true, model);
    assert.match(JSON.stringify(sent.at(-1)!.body), /iVBORw0KGgo/);
    const before = sent.length, other = asked(run).find((id) => id !== drum.id)!;
    assert.deepEqual([await askFor(run, models, other, { tools: [{ type: "web_search" }] }), sent.length, run.permission(models).why, stateOf(run, other)], [undefined, before, "unlisted", "not run"]);
  }
  const run = planned(study, models), id = asked(run, "deepseek")[0], before = sent.length;
  allow(run, models, 9);
  await askFor(run, models, id, { messages: [{ role: "user", content: [{ type: "image_url", image_url: { url: "https://elsewhere.example/x.png" } }] }] });
  assert.deepEqual([sent.length, run.permission(models).why], [before, "unlisted"]);
});

test("a local Relay tab can open the permission page and submit only from its own origin", async (t) => {
  const { study } = await capturedStudy(t), models = paidAt(wires(() => ({ text: "ok" })).connection), run = planned(study, models);
  const page = await permissionPage(run, models);
  t.after(page.close);
  const server = serve({ fetch: () => new Response(null, { status: 404 }), hostname: "127.0.0.1", port: 0 });
  const proxy = attachBrowserProxy(server, async () => { throw new Error("VPN off"); });
  t.after(() => { proxy.close(); server.close(); });
  await once(server, "listening");
  const url = new URL(page.address);
  url.hostname = "relay.localhost";
  const send = (method: "GET" | "POST", origin?: string, host = url.host) => new Promise<number | undefined>((resolve, reject) => {
    const body = method === "POST" ? new URLSearchParams({ stamp: run.asking(models).stamp, maxUsd: "2" }).toString() : "";
    request({
      host: "127.0.0.1", port: (server.address() as AddressInfo).port, path: url.href + (body ? "/allow" : ""), method,
      headers: { Host: host, "Proxy-Authorization": `Basic ${Buffer.from("local:").toString("base64")}`,
        "Content-Type": "application/x-www-form-urlencoded", "Content-Length": body.length, ...origin && { Origin: origin } },
    }, (response) => { response.resume(); resolve(response.statusCode); }).on("error", reject).end(body);
  });
  assert.equal(await send("GET"), 200);
  assert.equal(await send("GET", undefined, "relay.localhost:1"), 403);
  for (const origin of [undefined, new URL(page.address).origin, "http://relay.localhost:1", "https://elsewhere.example"])
    assert.equal(await send("POST", origin), 403);
  assert.equal(run.permission(models).state, "waiting");
  assert.equal(await send("POST", url.origin), 303);
  await page.allowed;
  assert.equal(run.permission(models).state, "given");
});

test("the page asks for a limit below what would leave, and then shows how far the run is", async (t) => {
  const { study } = await capturedStudy(t), { connection } = wires(() => ({ text: "ok" })), models = paidAt(connection), run = planned(study, models);
  const { address, allowed, close } = await permissionPage(run, models);
  t.after(close);
  const shown = await page(address), { stamp, estimate } = run.asking(models);
  const order = ["Nothing is sent before you allow it", `DeepSeek</th><td>deepseek-flash</td><td>${asked(run, "deepseek").length}</td><td>Gets the pictures`, `claude-sonnet-5-6</td><td>${asked(run, "claude").length}</td><td>Gets the pictures`, "Answer A: your question", "Answer B: your question, with the passages and pictures that Handbook returned", "Answer C: your question", "Not sent: what a right answer says",
    `$${estimate.inputUsd.toFixed(2)}`, `$${estimate.atMostUsd.toFixed(2)}`, 'name="maxUsd"', "Allow this run"].map((one) => [one, shown.indexOf(one)] as const);
  for (const [one, at] of order) assert.ok(at > 0, one);
  assert.deepEqual(order.map(([, at]) => at), order.map(([, at]) => at).toSorted((a, b) => a - b));
  assert.doesNotMatch(shown, /name="maxUsd"[^>]*value=/, "The limit is empty");
  assert.doesNotMatch(shown, /Tessel/, "No text of a question");
  assert.equal((await fetch(`${address}/allow`, { method: "POST", headers: { Origin: "https://elsewhere.example" }, body: new URLSearchParams({ stamp, maxUsd: "5" }) })).status, 403);
  for (const form of [{ stamp, maxUsd: "" }, { stamp: "old", maxUsd: "5" }, { maxUsd: "5" }] as Array<Record<string, string>>) assert.equal((await press(address, "/allow", form)).status, 409);
  assert.equal(run.permission(models).state, "waiting");
  assert.equal((await press(address, "/allow", { stamp, maxUsd: "5" })).status, 303);
  await allowed;
  assert.match(await page(address), /of at most \$5\.[\s\S]*Allowed at \S+ with a limit of \$5\.[\s\S]*Stop</);
  await press(address, "/stop");
  assert.match(await page(address), /has ended[\s\S]*you stopped it/);
});

/** A run of the example in which every answer names its question and arm. */
async function wholeRun(t: TestContext) {
  const all = await capturedStudy(t, ({ questions }) => { questions[0].heldOut = true; }), models = paidAt(wires(() => ({ text: "ok" })).connection), run = planned(all.study, models);
  allow(run, models, 50);
  await answered(run, models, asked(run), ({ question }) => `It is so for ${question} [1].\n\nSources:\n[1] Handbook, sheet 9`);
  return { ...all, models, run };
}

test("the grading tells neither arm nor model, and a verdict cannot change once the sources are shown", async (t) => {
  const { study, run } = await wholeRun(t), { address, graded, close } = await gradePage(study, run), ids = [...run.grades().keys()].sort();
  t.after(close);
  assert.equal(ids.length, 20, "All but the one that the app no longer has");
  const seen: string[] = [], look = async () => { const text = await page(address); seen.push(text); return text; };
  const early = await press(address, `/${ids[0]}`, { page: "right", conditions: "stated", unsupported: "0" });
  assert.equal(early.status, 409, "The sources are judged after every verdict");
  for (const id of ids) {
    const text = await look();
    assert.match(text, new RegExp(`/${id}"`), "In the order of random ids");
    assert.doesNotMatch(text, /\[1\]|sheet 9|What the model was given|Where it stands/);
    assert.equal((await press(address, `/${id}`, { verdict: "right" })).status, 303);
  }
  const text = await look();
  assert.match(text, /\[1\][\s\S]*sheet 9[\s\S]*What the model was given/);
  assert.equal((await press(address, `/${ids[0]}`, { verdict: "wrong" })).status, 409);
  assert.equal(run.grades().get(ids[0])!.verdict, "right");
  for (const form of [{ page: "right", conditions: "stated", unsupported: "" }, { page: "right", conditions: "stated", unsupported: "-1" }, { page: "planted", conditions: "stated", unsupported: "0" }, { verdict: "planted" }] as Array<Record<string, string>>) assert.equal((await press(address, `/${ids[0]}`, form)).status, 400);
  for (const id of ids) {
    await look();
    assert.equal((await press(address, `/${id}`, { page: "right", conditions: "none", unsupported: "1" })).status, 303);
  }
  assert.match(await look(), /All answers are graded/);
  await graded;
  for (const text of seen) assert.doesNotMatch(text, /deepseek|DeepSeek|[Cc]laude|anthropic|\bAnswer [ABC]\b|\barm\b|Without a source|With what the app|With verified/);
});

test("the Sources part and the marks are taken out of what is judged first", () => {
  for (const [answer, left] of [["240 kg [1], [2, 3].\n\nSources:\n[1] A\n[2] B\n[3] C", "240 kg,."], ["It is 5.\n**Sources:** none", "It is 5."], ["It is 5.\n## Sources:\n- [1] x", "It is 5."], ["Two sources: a and b say 5.", "Two sources: a and b say 5."], ["No mark.", "No mark."],
    ["From [20, 60] mm [1].\n\nSources:\n[1] A", "From [20, 60] mm."], ["It is 5 [1].\n\n## Sources\n[1] A, p. 9", "It is 5."], ["It is 5 [1, 2].\n**Sources**\n1. A\n2. B", "It is 5."], ["Without a list [2].", "Without a list."], ["Sources:\n[1] A", ""]]) assert.equal(withoutSources(answer), left);
});

test("a corrected fact makes a new version, and the report shows the result by both", async (t) => {
  const { folder, study, models, run, edit } = await wholeRun(t), gradeAll = (verdict: (place: Place) => Verdict) => {
    for (const [id, one] of run.grades()) if (!one.verdict) run.grade(id, { verdict: verdict(run.plan.places.find((place) => place.id === id)!) });
  };
  // By question: A, B, C. The app has nothing on `noise`, which has no answer in the sources.
  const said: Record<string, Partial<Record<Arm, Verdict>>> = { load: { A: "wrong", B: "right", C: "right" }, layers: { A: "right", B: "wrong", C: "right" }, noise: { A: "wrong", B: "abstained", C: "abstained" } };
  gradeAll(({ question, arm }) => said[question]?.[arm] ?? "partly");
  for (const [id] of run.grades()) run.grade(id, { support: { page: "right", conditions: "missing", unsupported: 2 } });
  const result = (version: number) => studyResult(study.versions()[version - 1].questions, run.plan, run.outcomes(), run.grades(version), study.captured()!), first = result(1);
  assert.deepEqual(first.changes.map(({ from, to, compared, gains, regressions }) => [from + to, compared, gains, regressions]), [["AB", 6, ["load", "noise"], ["layers"]], ["AC", 7, ["load", "noise"], []], ["BC", 6, ["layers"], []]]);
  assert.deepEqual(arms.map((arm) => [first.arms[arm].good, first.arms[arm].abstentions, first.arms[arm].support.unsupported, first.arms[arm].states.unavailable, first.arms[arm].tokens.input]),
    [[1, { right: 0, of: 1 }, 14, 0, 7000], [2, { right: 1, of: 1 }, 12, 1, 6000], [3, { right: 1, of: 1 }, 14, 0, 7000]]);
  assert.ok(arms.every((arm) => first.arms[arm].usd > 0 && first.arms[arm].medianMs !== null));
  assert.deepEqual(first.losses.filter(({ question }) => question === "layers"), [{ question: "layers", why: "not all delivered" }]);

  const refused = (change: (all: any) => void, says: RegExp) => {
    const before = readFileSync(join(folder, "study.json"));
    edit(change);
    confirmable(says);
    writeFileSync(join(folder, "study.json"), before);
  };
  const confirmable = (says: RegExp) => { assert.throws(() => confirmAll(study), says); assert.throws(() => study.freeze(study.draft().fingerprint), says); };
  confirmable(/is frozen/);
  refused(({ questions }) => { questions[0].expects[0].value = 1; questions[0].text += "?"; }, /also differs in: load\./);
  refused(({ questions }) => { questions[1].verified.data.note = "x"; }, /also differs in: layers\./);
  refused(({ source }) => { source.budget.characters++; }, /also differs in: source\./);
  refused(({ questions }) => { questions.pop(); }, /which questions/);
  const change = ({ questions }: any) => { questions[0].expects[0].value = 220; };
  edit(change);
  assert.throws(() => study.freeze(study.draft().fingerprint), /Not everything is confirmed/);
  assert.equal(study.versions().length, 1);
  confirmAll(study);
  study.freeze(study.draft().fingerprint);
  assert.ok(existsSync(join(folder, "frozen", "2.json")) && existsSync(join(folder, "frozen", "1.json")));

  assert.deepEqual([...run.grades().values()].filter(({ verdict }) => !verdict).length, 3, "Only the answers to that question need another verdict");
  gradeAll(({ arm }) => arm === "A" ? "right" : "wrong");
  assert.deepEqual([result(1), result(2).changes[0].gains, result(2).changes[0].regressions], [first, ["noise"], ["load", "layers"]], "The old grades stay");

  const report = studyReport(study, study.runs());
  for (const says of ["Result by the facts as they were at first", "Result by the correction of", "Of these, the questions held out from tuning", "Correct abstentions", "Claims without support", "Time of an answer, median", "Tokens in and out", "Evidence in the request", "Regressions", "Unavailable: 1",
    ...study.versions().map(({ fingerprint }) => fingerprint), "not reported by the app", "with a limit of $50", "So few questions"]) assert.ok(report.includes(says), says);
  const other = planned(study, models);
  assert.match(studyReport(study, study.runs()), new RegExp(`Run ${other.plan.id}[\\s\\S]*None given, so nothing was sent[\\s\\S]*Run 1<`), "No run is hidden");
});

test("the page of a frozen study shows only what was corrected, with the old fact, and freezes a second version", async (t) => {
  const { study, edit } = await capturedStudy(t);
  edit(({ questions }) => { questions[0].expects[0].value = 220; });
  const { address, frozen, close } = await confirmPage(study), list = await page(address), one = await page(`${address}/items/load`), { reviews, fingerprint } = study.draft();
  t.after(close);
  assert.deepEqual([list.match(/\/items\/[\w-]+/g)!.every((link) => link === "/items/load"), list.includes("/freeze")], [true, false], "Nothing to freeze before it is confirmed");
  assert.match(one, /Until now a right answer said[\s\S]*exactly 240 kg[\s\S]*A right answer says[\s\S]*exactly 220 kg/);
  await press(address, "/items/load", { stamp: reviews.get("load")!.stamp, decision: "confirmed" });
  assert.match(await page(address), /Freeze the correction/);
  assert.ok((await press(address, "/freeze", { fingerprint })).status < 400);
  await frozen;
  assert.deepEqual(study.versions().map(({ questions }) => questions[0].expects[0].value), [240, 220]);
});

test("one command at a time works on a study, and one that has ended holds nothing", async (t) => {
  const { folder, study } = await capturedStudy(t), lock = join(folder, "lock"), release = study.hold();
  assert.equal(study.held(), false, "Not by another");
  release();
  assert.ok(!existsSync(lock));
  writeFileSync(lock, String(process.ppid));
  assert.throws(() => study.hold(), /Another command .* is at work on this study/);
  assert.equal(study.held(), true);
  writeFileSync(lock, "2147483646");
  study.hold()();
  assert.ok(!existsSync(lock));
});
