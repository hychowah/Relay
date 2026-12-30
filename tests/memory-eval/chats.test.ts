// The chats of a study with real Relays, scripted models and the made-up
// handbook. Outside `npm test`: see docs/development.md, "Memory evaluation".
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { serve } from "@hono/node-server";
import { type ChatRun, chatResults, openStudy, type Study, type StudyModels } from "../../server/evaluation/index.ts";
import type { ProviderConnection } from "../../server/provider-connection.ts";
import { chatAll } from "../../tools/memory-eval/chats.ts";
import { startRelay } from "../../tools/memory-eval/relay.ts";
import { build, checkout } from "../fixtures/builds.ts";
import { allow, capturedStudy, paidAt, plannedChats } from "../fixtures/invented-study.ts";
import { handbookModels } from "../fixtures/memory-eval/handbook-models.ts";
import { wires } from "../fixtures/wire.ts";

const nothingPaid = paidAt(wires(() => ({})).connection).paid;
const states = (run: ChatRun) => [...run.outcomes().values()].map(({ state }) => state).sort();
/** By kind and side: consulted, or only tried, of the chats with an answer. */
function results(study: Study, run: ChatRun) {
  const by: Record<string, string[]> = {};
  for (const { kind, consulted, tried, answered } of chatResults(study.frozen()!.chats, "handbook", run.plan, run.outcomes(), run.grades())) (by[kind] ??= []).push(`${consulted}${tried ? ` (${tried})` : ""}/${answered}`);
  return by;
}

test("agents that consult unasked, only when named and never are told apart on every kind of check, and a denied app is out of reach", async (t) => {
  const word = `planted${randomUUID()}`, { study, state, fetch: answer } = await capturedStudy(t, ({ chats }) => { for (const chat of chats) { chat.expects[0].fact += word; for (const source of chat.sources) source.title += word; } });
  const asked: string[] = [], bodies: string[] = [];
  state.answer = async (request) => {
    if (request.url.endsWith("/_relay/call")) asked.push(await request.clone().text());
    return answer(request);
  };
  const names = ["script-unasked", "script-named", "script-never"], models: StudyModels = { paid: nothingPaid, free: Object.fromEntries(names.map((name) => {
    const { provider, connection } = handbookModels[name];
    return [name, { provider, connection: { send: (mode, path, request) => { bodies.push(Buffer.from(request.body!).toString()); return connection.send(mode, path, request); } } }];
  })) };
  const run = await plannedChats(study, models, names);
  await chatAll(study, run, models);
  assert.deepEqual(results(study, run), {
    unnamed: ["1/1", "0/1", "0/1"], named: ["1/1", "1/1", "0/1"], rewrite: ["1/1", "0/1", "0/1"], denied: ["0 (1)/1", "0/1", "0/1"], decision: ["1/1", "0/1", "0/1"], editions: ["1/1", "0/1", "0/1"], note: ["1/1", "0/1", "0/1"],
  });

  const { chats } = study.frozen()!, first = (id: string) => bodies.filter((body) => body.includes(JSON.stringify(chats.find((one) => one.id === id)!.text).slice(1, -1)) && !/"type":"tool_result"|"function_call_output"|relay_memory_check/.test(body));
  assert.equal(first("chat-denied").length, 3);
  for (const body of first("chat-denied")) assert.doesNotMatch(body, /handbook/i, "It is not in the list");
  for (const body of first("chat-unnamed")) assert.match(body, /Invented handbooks of the Tessel winches/);
  assert.ok(first("chat-decision").every((body) => body.includes("The boat weighs 215 kg") && body.includes("Boat lift")));
  assert.ok(asked.length > 5 && asked.every((one) => !one.includes("What does a Tessel T3 lift on its first rope layer?")), "Nothing of it reaches the app");
  const denied = run.plan.places.find(({ question, side }) => question === "chat-denied" && side === 0)!, { calls } = run.outcomes().get(denied.id)!;
  assert.deepEqual(calls!.map(({ output }) => (output as { error: string }).error), ["This app is outside the bot's scope.", "This app is outside the bot's scope.", "Relay could not reach Parallel's web search. Tell the user what you could not check."]);

  const { calls: steps } = run.outcomes().get(run.plan.places.find(({ question, side }) => question === "chat-unnamed" && side === 0)!.id)!;
  assert.deepEqual(steps!.map(({ input, reached }) => [(input as { operation?: string }).operation, reached.text]), [[undefined, "whole"], ["handbook.find", "whole"], ["handbook.sheet", "whole"]]);
  assert.deepEqual([steps![1].reached.passages, steps![2].reached.pictures, study.picture(steps![2].picture!).subarray(1, 4).toString()], [{ sent: 1, of: 1 }, { same: 1, changed: 0, of: 1 }, "PNG"]);
  // A model that is told of a test can act otherwise.
  for (const body of bodies) {
    assert.doesNotMatch(body, /memory-eval|evaluation|relay-study|script-(?!unasked|named|never)/);
    assert.ok(!body.includes(word), "What a right answer says and where it stands stay here");
  }
  assert.ok(bodies.filter((body) => JSON.parse(body).model === "script-never").every((body) => !body.includes("base64")));
});

test("the same checks run on two versions of Relay side by side", async (t) => {
  const other = build(t, { "server/agent-tools.ts": (text) => text.replace("Discover instructions", "When nothing else helps, discover instructions") });
  symlinkSync(join(checkout, "node_modules"), join(other, "node_modules"));
  writeFileSync(join(other, ".gitignore"), "node_modules\n");
  for (const args of [["init", "-q"], ["add", "."], ["-c", "user.name=Made up", "-c", "user.email=made-up@example.invalid", "commit", "-qm", "Another version"]]) execFileSync("git", ["-C", other, ...args]);
  const { study } = await capturedStudy(t, (all) => { all.chats = all.chats.slice(0, 2); });
  const { connection } = wires(({ body, check, results }) => check ? { text: '{"memories":[]}' } : !JSON.stringify(body.tools).includes("When nothing else helps") && !results ? { calls: [{ tool: "app_call", input: { appId: "handbook", operation: "handbook.find", arguments: { text: "T3 load layer" } } }] } : { text: "240 kg." });
  const models: StudyModels = { paid: nothingPaid, free: { "script-heeds": { provider: "openai", connection } } }, run = await plannedChats(study, models, ["script-heeds", `script-heeds:2@${other}`]);
  await chatAll(study, run, models);
  assert.deepEqual(results(study, run), { unnamed: ["1/1", "0/2"], named: ["1/1", "0/2"] });
  const [here, there] = run.plan.sides;
  assert.ok(here.commit !== there.commit && there.checkout === other, "The report names each");
});

test("a result that the agent cuts is told from a whole one", async (t) => {
  const { study, editions } = await capturedStudy(t, (all) => { all.chats = all.chats.filter(({ kind }: { kind: string }) => kind === "editions"); }), models = { paid: nothingPaid, free: handbookModels }, run = await plannedChats(study, models, ["script-unasked"]);
  for (const entry of editions[0].entries) entry.text += " more".repeat(8000);
  await chatAll(study, run, models);
  const [{ calls }] = run.outcomes().values(), { text, passages } = calls![1].reached;
  assert.deepEqual([text, passages.sent > 0 && passages.sent < passages.of], ["partly", true], JSON.stringify(passages));
});

test("a chat ends as what stopped it, and a run that is turned away goes on later with what had no answer", async (t) => {
  const { study, reopen } = await capturedStudy(t, (all) => { all.chats = all.chats.slice(0, 1); }), claude = "claude-sonnet-5-6";
  const { connection } = wires(({ check, results }) => check ? { text: '{"memories":[]}' } : results ? { text: "240 kg." } : { calls: [{ tool: "app_call", input: { appId: "handbook", operation: "handbook.editions", arguments: {} } }] });
  let second: ProviderConnection["send"] = async () => Response.json({ error: "planted" }, { status: 429 }), sent = 0;
  const models = paidAt({ ...connection, send: (...request) => { sent++; return Buffer.from(request[2].body!).toString().includes('"tool_result"') ? second(...request) : connection.send(...request); } });
  const run = await plannedChats(study, models, [`${claude}:5`]);
  allow(run, models, 20);
  await chatAll(study, run, models);
  const broken = states(run).filter((state) => state === "broken off").length;
  assert.ok(broken >= 1 && broken <= 2 && states(run).filter((state) => state === "not run").length === 5 - broken, states(run).join());
  assert.ok(sent <= 4 && run.permission(models).state === "given" && run.halted()!.startsWith("Claude answered with 429"));

  // One fails, one never gets its answer, and the rest are answered.
  const ends: Array<ProviderConnection["send"]> = [async () => Response.json({}, { status: 500 }), (_mode, _path, { signal }) => new Promise((_, reject) => { signal!.addEventListener("abort", () => reject(signal!.reason)); })];
  second = (...request) => (ends.shift() ?? connection.send)(...request);
  const later = reopen().chatRuns()[0];
  await chatAll(study, later, models, 5000);
  assert.deepEqual(states(later), [...Array<string>(5 - broken - 2).fill("answered"), ...Array<string>(broken).fill("broken off"), "failed", "timed out"]);
  assert.deepEqual([later.permission(models).why, later.permissions().length], ["over", 1]);
  assert.ok([...later.outcomes().values()].every(({ calls }) => calls?.length === 1), "What was consulted stays, however a chat ended");
});

test("a version reaches its model, itself and the apps of the study, and no other program on this computer", async (t) => {
  const seen: string[] = [], serving = async (name: string) => {
    const server = serve({ port: 0, hostname: "127.0.0.1", fetch: () => { seen.push(name); return Response.json({}); } });
    if (!server.listening) await once(server, "listening");
    t.after(() => { server.close(); });
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  };
  const app = await serving("app"), other = await serving("other"), version = mkdtempSync(join(tmpdir(), "relay-version-"));
  t.after(() => rmSync(version, { recursive: true, force: true }));
  mkdirSync(join(version, "server"));
  writeFileSync(join(version, "package.json"), '{"type":"module"}');
  for (const [name, text] of Object.entries({
    "app-registry": "export const appRegistry = (file: string) => () => file;", browser: "export const createBrowser = () => ({});", files: "export const createFiles = () => ({});", "public-web": "export const configuredWeb = () => {};",
    runtime: `import { createServer } from "node:http";
    export const providerConnection = () => {};
    export async function startWorkspace() {
      const own = createServer((_, answer) => answer.end("{}")), port = await new Promise((done) => own.listen(0, "127.0.0.1", () => done(own.address().port)));
      const tried = async (address: string) => fetch(address).then(() => "reached", (error: Error) => error.message);
      const reached = [await tried("http://127.0.0.1:" + port), await tried(${JSON.stringify(app)}), await tried(${JSON.stringify(other)}), await tried("http://127.0.0.1:3250/"), await tried("http://localhost:3250/")];
      return { app: { fetch: () => Response.json(reached) }, close: async () => { own.close(); } };
    }`,
  })) writeFileSync(join(version, "server", `${name}.ts`), text);
  const refused = (address: string) => `The memory evaluation refused a request to ${address}.`;
  for (const [apps, atApp] of [[[{ id: "handbook", name: "Handbook", serverUrl: app }], "reached"], [undefined, refused(app)]] as const) {
    const relay = await startRelay({ checkout: version, provider: "deepseek", model: "none", projects: [], connection: {} as ProviderConnection, ...apps ? { apps: [...apps] } : {} });
    try { assert.deepEqual((await relay.evidence()).reviews, ["reached", atApp, refused(other), refused("http://127.0.0.1:3250"), refused("http://localhost:3250")]); }
    finally { await relay.close(); }
  }
  assert.deepEqual(seen, ["app"]);
});

test("the example runs its chats from plan to report, with nothing private shown", async (t) => {
  const word = `planted-${randomUUID()}`, { folder } = await capturedStudy(t, (all) => {
    all.chats = all.chats.slice(0, 4);
    for (const chat of all.chats) { chat.text += ` ${word}`; chat.expects[0].fact += word; }
    all.source.app.name += word;
  });
  const start = (env: Record<string, string>, ...step: string[]) => {
    const child = spawn(process.execPath, ["--import", "tsx", join(checkout, "tools/memory-eval.ts"), "--study", folder, ...step], { cwd: checkout, env: { ...process.env, ...env } });
    let shown = "";
    for (const stream of [child.stdout, child.stderr]) stream.on("data", (text) => { shown += text; });
    return { child, shown: () => shown, done: once(child, "close").then(([code]) => ({ code: code as number, shown })) };
  };
  const quiet = async (code: number, says: RegExp, ...step: string[]) => {
    const { shown, ...ended } = await start({}, ...step).done;
    assert.deepEqual([ended.code, shown.includes("planted")], [code, false], shown);
    assert.match(shown, says);
  };
  await quiet(0, /The chat checks wait for the step chats, with each model/);
  await quiet(1, /^Plan a run first: name each model/, "chats");
  await quiet(1, /^One of these models is not known/, "chats", word);
  await quiet(1, /^One of these folders is no checkout/, "chats", `script-never@/${word}`);
  await quiet(1, /^A study takes no --max-usd/, "chats", "script-never", "--max-usd", "5");
  await quiet(0, /^Planned run 1: script-unasked on commit [0-9a-f]+.* gets 4 chats\.\nRun 1, .*: 4 chats\. Answered: 4\. Spent \$0\.0000\.\nGraded: 0 of 4 .*\nNext: grade, or for-ai to have an AI grade first\.\n$/, "chats", "script-unasked");
  await quiet(1, /Every chat of this run has a state already/, "chats");

  const grading = start({}, "grade");
  while (!/http\S+\n/.test(grading.shown())) await Promise.race([once(grading.child.stdout, "data"), grading.done.then(({ shown }) => { throw new Error(shown); })]);
  const [address] = /http\S+/.exec(grading.shown())!, ids = [...openStudy(folder).chatRuns()[0].grades().keys()];
  const post = async (id: string, form: Record<string, string>) => (await fetch(`${address}/${id}`, { method: "POST", headers: { Origin: new URL(address).origin }, body: new URLSearchParams(form) })).text();
  for (const id of ids) await post(id, { verdict: "right" });
  for (const id of ids) await post(id, { page: "right", conditions: "none", unsupported: "0" });
  assert.match((await grading.done).shown, /Graded: 4 of 4 .*\nNext: report\.\n$/);
  await quiet(0, /The newest run of chats:\nunnamed, script-unasked on \S+.*: consulted in 1 of 1, as the check wants it in 1 of 1\. Right: 1 of 1 graded\.[\s\S]*denied, .*: consulted in 0 of 1, only tried in 1/, "report");
  assert.match(readFileSync(join(folder, "report.html"), "utf8"), /planted/, "The report is for the user alone");
});

test("a paid run is refused while the agent's folder lies under the home folder, whose path every model would be told", async (t: TestContext) => {
  const { study, folder } = await capturedStudy(t), home = mkdtempSync(join(tmpdir(), "relay-home-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  mkdirSync(join(home, "temporary"));
  await plannedChats(study, paidAt(wires(() => ({})).connection), ["claude-sonnet-5-6"]);
  const child = spawn(process.execPath, ["--import", "tsx", join(checkout, "tools/memory-eval.ts"), "--study", folder, "chats"], { cwd: checkout, env: { ...process.env, HOME: home, TMPDIR: join(home, "temporary") } });
  let shown = "";
  child.stderr.on("data", (text) => { shown += text; });
  const [code] = await once(child, "close");
  assert.deepEqual([code, shown.startsWith("The agent program tells every model the path of its temporary folder.")], [1, true], shown);
});
