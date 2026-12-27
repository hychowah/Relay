import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import test, { type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { serve } from "@hono/node-server";
import type { ComparisonView } from "../../server/evaluation/index.ts";
import { build, checkout, running } from "../fixtures/builds.ts";
import { confirm, holds, housing, type open } from "../fixtures/invented-cases.ts";

type Relay = ReturnType<typeof open>;

/** Serves an invented Relay on a port of its own, and gives what runs the command on it. */
async function served(t: TestContext, db: Relay, env: Record<string, string> = {}) {
  const asked: string[] = [], server = serve({ port: 0, hostname: "127.0.0.1", fetch: async (request) => {
    const { pathname, search } = new URL(request.url);
    asked.push(`${request.method} ${pathname}`);
    return request.method === "GET" && pathname.startsWith("/api/releases/") ? db.store.releases.routes().fetch(request) : db.fetch(new Request(`http://relay${pathname}${search}`, request));
  } });
  if (!server.listening) await once(server, "listening");
  // A killed command leaves its copies of the sources, which hold nothing private.
  const temporary = mkdtempSync(join(tmpdir(), "relay-private-test-"));
  t.after(() => { server.close(); rmSync(temporary, { recursive: true, force: true }); });
  const start = (...args: string[]) => {
    const child = spawn(process.execPath, ["--import", "tsx", join(checkout, "tools/memory-eval.ts"), ...args], { cwd: checkout, env: { ...process.env, PORT: String((server.address() as AddressInfo).port), TMPDIR: temporary, ...env } });
    let shown = "";
    for (const stream of [child.stdout, child.stderr]) stream.on("data", (text) => { shown += text; });
    return { child, done: once(child, "close").then(([code]) => ({ code: code as number | null, shown })) };
  };
  return { asked, temporary, start, run: (...args: string[]) => start(...args).done, comparison: (shown: string) => db.request("GET", `/api/comparisons/${/omparison ([0-9a-f-]{36})/.exec(shown)![1]}`) as Promise<ComparisonView> };
}

const ranking = "server/memory/stages/ranking.ts", search = "server/memory/stages/search.ts";
/** Runs when a side is loaded with the user's state, not on the invented question. */
const onceLoaded = (does: string) => (text: string) => text.replace("load: states.load,", `load(state) { states.load(state); if (state.memories.some((memory) => memory.id !== "shade")) { ${does} } },`);
const memory = "server/memory/index.ts";

test("on the frozen state of the housing example the exception was not there yet, while chat search finds the message", async (t) => {
  const { db, id, hand, arm, late, look } = await housing(t), later = await db.byHand("housing diameter", "19 mm", { projectId: hand });
  await confirm(db, id);
  const relay = await served(t, db), { code, shown } = await relay.run("--private", "retrieval", "@.", `+ranking=${build(t, { [ranking]: (text) => `${text}// Another.\n` })}`);
  assert.equal(code, 0, shown);
  assert.match(shown, /: 2 right, 0 wrong, 2 not there yet, 0 out of reach, 0 to be judged/);
  assert.match(shown, /^Not there yet: 2 checks need .* No search of it could have found that\.$/m);
  assert.ok(!shown.includes("Out of reach"));
  assert.match(shown, /a search of the chats finds the message that decided it/);
  assert.match(shown, /Only the stage "ranking" differs/);
  for (const text of [late.content, later.content, "housing", "prototype"]) assert.ok(!shown.includes(text), "Nothing of the case itself");
  const view = await relay.comparison(shown);
  assert.equal((await relay.run("--open", view.id)).shown, shown);
  assert.equal((await relay.run("--rescore", view.id)).shown, shown);
  assert.match((await relay.run("--open", "none")).shown, /no such comparison/);

  // Only the question of the first check stays, which is asked in Hand.
  await confirm(db, id, (await look()).expected.data.checks.slice(0, 1).map((check) => ({ ...check, expects: { projectId: arm, key: "housing diameter", content: "30 mm", appliesTo: "" }, forbids: [] })));
  const other = await relay.run("--private", "retrieval", "@.", "@.");
  assert.match(other.shown, /: 0 right, 0 wrong, 0 not there yet, 1 out of reach, 0 to be judged/);
  assert.match(other.shown, /^Out of reach: 1 check needs a value that memory had then, but only in another project/m);
  assert.ok(!other.shown.includes("Not there yet") && !other.shown.includes("30 mm"));
});

test("another ranking, or a search by meaning in place of that stage alone, gives another result, and the comparison names it", async (t) => {
  const { db, id, hand, look } = await housing(t), { expected } = await look();
  await db.request("POST", `/api/cases/${id}/review`, { version: (await look()).version, decision: "dismiss" });
  // More than an answer is given, where a short one would still find room, and more than a search finds, so that the oldest is in neither.
  const wanted = await db.byHand("finish", `Matt lacquer over the paint. ${"It was chosen in daylight. ".repeat(45)}`, { projectId: hand });
  for (let n = 0; n < 25; n++) {
    await delay(1);
    await db.byHand(`paint ${n}`, `Paint sample ${n}. ${"It was looked at in daylight. ".repeat(45)}`, { projectId: hand });
  }
  const chat = db.chat("paint", hand), run = db.store.startRun(chat.id, "Which coat does it get?", "device", "tab"), step = db.step("paint");
  await db.tool("paint", "memory_search", { query: "varnish" }, step);
  await db.tool("paint", "memory_search", { query: "paint" }, step);
  db.step("paint");
  db.store.message(chat.id, { id: "red", role: "assistant", text: "Red.", createdAt: new Date().toISOString() });
  db.store.steps.completed(run.id, "red");
  db.store.finishRun(run.id, "completed");
  await db.flag(chat, "red");
  db.store.evaluation.prepare();
  const { id: second } = (await db.cases())[1], question = { messageId: db.store.snapshot(chat.id)!.messages[0].id };
  await confirm(db, second, [{ ...expected.data.checks[0], question, source: null, expects: { versionId: wanted.versionId }, forbids: [], verified: true }]);

  const oldest = build(t, { [ranking]: (text) => text.replace("b.memory.statedAt.localeCompare(a.memory.statedAt)", "a.memory.statedAt.localeCompare(b.memory.statedAt)").replace("b.relevance - a.relevance || ", "") });
  // It knows that varnish is a lacquer.
  const meaning = build(t, { [search]: (text) => text.replace("find: (query, memories) => query.trim()", "find: (query, memories) => query.includes(\"varnish\") ? memories.filter((memory) => memory.content.includes(\"lacquer\")).map((memory) => ({ memory, relevance: 1 })) : query.trim()") });
  const relay = await served(t, db);
  for (const [stage, from] of [["ranking", oldest], ["search", meaning]]) {
    const { code, shown } = await relay.run("--private", "retrieval", "@.", `+${stage}=${from}`), { sides, cause, differs } = await relay.comparison(shown);
    assert.equal(code, 0, shown);
    assert.deepEqual([sides.map(({ right, wrong, better }) => [right, wrong, better]), cause, differs], [[[0, 1, 0], [1, 0, 1]], stage, [stage]]);
  }
  const both = await relay.run("--private", "retrieval", "@.", `+ranking=${oldest}+search=${meaning}`);
  assert.match(both.shown, /What differs: search, ranking\. Nobody can tell/);
  const rest = await relay.run("--private", "retrieval", "@.", `@${build(t, { "server/memory/error.ts": (text) => `${text}// Another.\n` })}`);
  assert.match(rest.shown, /What differs: rest\. Nobody can tell/);
});

test("a Relay without comparisons is told from one without that case", async (t) => {
  const { db } = await housing(t), relay = await served(t, db);
  assert.match((await relay.run("--private", "retrieval", "--case", "none", "@.", "@.")).shown, /has no such test case/);
  db.fetch = async () => new Response(null, { status: 404 });
  assert.match((await relay.run("--private", "retrieval", "@.", "@.")).shown, /older than private comparisons/);
});

test("a side that cannot run is named with the reason, before Relay is asked for a case", async (t) => {
  const { db, id } = await housing(t);
  await confirm(db, id);
  const relay = await served(t, db), { code, shown } = await relay.run("--private", "retrieval", "@.", "@0123456789abcdef", `@${build(t, { [memory]: undefined })}`);
  assert.equal(code, 1);
  assert.match(shown, /@0123456789abcdef is unavailable: Relay has not kept the source of this release\.\n@.* is unavailable: it is older than the interface of memory\.\nNo case was asked for\./);
  assert.deepEqual(relay.asked, ["GET /api/releases/0123456789abcdef/files"]);
  // One that Relay keeps comes over the same address.
  const kept = db.use("model").slice(0, 12);
  assert.equal((await relay.run("--private", "retrieval", "@.", `@${kept}`)).code, 0);
});

/** Wherever a text stands in the checkout. The tree is as it was then, too. */
const inCheckout = (text: string) => readdirSync(checkout, { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile() && !/(^|\/)(node_modules|build|dist|\.dart_tool)(\/|$)/.test(join(entry.parentPath, entry.name))).map((entry) => join(entry.parentPath, entry.name)).filter((path) => readFileSync(path).includes(text));
const tree = () => execFileSync("git", ["status", "--porcelain"], { cwd: checkout, encoding: "utf8" });

test("nothing private is shown or left, whether a side fails, or the command is stopped or killed", async (t) => {
  const { db, id, hand, look } = await housing(t), before = tree(), marker = `planted ${randomUUID()}`;
  await confirm(db, id);
  // The case's own state must hold it, so the answer is asked again.
  await db.byHand("secret", marker, { projectId: hand });
  const chat = db.chat("again", hand), { answer } = db.ask(chat, `Which one? ${marker}`, "None.");
  await db.flag(chat, answer);
  db.store.evaluation.prepare();
  const [, { id: second }] = await db.cases(), { expected } = await look();
  await confirm(db, second, [{ ...expected.data.checks[0], question: { messageId: db.store.snapshot(chat.id)!.messages[0].id }, source: null, expects: { projectId: hand, key: "secret", content: marker, appliesTo: "" }, forbids: [], verified: true }]);
  const relay = await served(t, db), folders = join(db.folder, "comparisons");
  const tells = "const text = JSON.stringify(state); console.log(text); console.error(text); writeFileSync(\"left by a side\", text);";
  const faulty = (then: string) => build(t, { [memory]: (text) => `import { writeFileSync, writeSync } from "node:fs";\n${onceLoaded(`${tells} ${then}`)(text)}` });
  const clean = (shown: string) => assert.deepEqual([shown.includes(marker), inCheckout(marker), tree()], [false, [], before]);

  // It throws, or sends what the command does not expect, once in the form of a message and once not.
  for (const [does, says] of [["throw new Error(text);", /2 attempts failed/], ["for (let n = 0; n < 9; n++) process.send(text);", /2 attempts failed/],
    ["const line = 'not JSON: ' + text + String.fromCharCode(10); for (const end = Date.now() + 1000; Date.now() < end;) try { writeSync(3, line.repeat(50)); } catch {}", /^The command failed in comparison [0-9a-f-]{36}\.\n$/]] as const) {
    const failed = await relay.run("--private", "retrieval", "@.", `@${faulty(does)}`);
    assert.equal(failed.code, 1);
    assert.match(failed.shown, says);
    clean(failed.shown);
    assert.deepEqual(readdirSync(folders), []);
  }

  const spins = faulty("for (;;);");
  const started = async () => {
    const run = relay.start("--private", "retrieval", "@.", `@${spins}`);
    while (!readdirSync(folders, { recursive: true }).some((name) => String(name).endsWith("left by a side"))) await delay(20);
    return run;
  };
  const stopped = await started();
  stopped.child.kill("SIGINT");
  const { code, shown } = await stopped.done;
  assert.equal(code, 130, shown);
  assert.match(shown, /^Stopped\. What was done is in comparison [0-9a-f-]{36}\.\n$/);
  assert.equal((await relay.comparison(shown)).status, "stopped");
  clean(shown);
  assert.deepEqual([readdirSync(folders), running(relay.temporary)], [[], []]);

  const killed = await started();
  killed.child.kill("SIGKILL");
  clean((await killed.done).shown);
  for (let n = 0; n < 50 && running(relay.temporary).length; n++) await delay(20);
  assert.deepEqual([readdirSync(folders).length, running(relay.temporary)], [1, []], "No side runs on");
  db.reopen();
  assert.equal(existsSync(folders), false);
});

test("a stop while Relay makes the comparison ends it, and a side that lost its folder before it started tries again", async (t) => {
  const { db, id } = await housing(t), folder = mkdtempSync(join(tmpdir(), "relay-slow-")), folders = join(db.folder, "comparisons");
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  await confirm(db, id);
  // Sides that take a while to start.
  writeFileSync(join(folder, "unshare"), `#!/bin/sh\nsleep 0.4\nPATH='${process.env.PATH}' exec unshare "$@"\n`, { mode: 0o755 });
  const relay = await served(t, db, { PATH: folder + delimiter + process.env.PATH });
  const run = relay.start("--private", "retrieval", "@.", "@.");
  while (!existsSync(folders) || readdirSync(folders, { recursive: true }).length < 3) await delay(5);
  db.store.deleteConversation(db.chat("another").id);
  const { code, shown } = await run.done;
  assert.equal(code, 0, shown);

  const fetch = db.fetch;
  db.fetch = async (request) => { const answer = await fetch(request); if (request.method === "POST" && request.url.endsWith("/comparisons")) { stopped.child.kill("SIGINT"); await delay(300); } return answer; };
  const stopped = relay.start("--private", "retrieval", "@.", "@."), { shown: said } = await stopped.done;
  assert.equal((await relay.comparison(said)).status, "stopped");
  assert.deepEqual(readdirSync(folders), []);
});

test("a side finds nothing of the other, and a forget while it runs ends the attempt", async (t) => {
  const { db, id, production } = await housing(t);
  await confirm(db, id);
  const relay = await served(t, db), folders = join(db.folder, "comparisons");
  // Each leaves a file, waits for the others to do so, and looks for more than its own.
  const looks = (wait: number) => build(t, { [memory]: (text) => `import { readdirSync, writeFileSync } from "node:fs";\n${onceLoaded(`writeFileSync("seen", "seen"); for (const end = Date.now() + ${wait}; Date.now() < end;);
    if (readdirSync(".").length !== 1 || readdirSync("..").length !== 1) throw new Error("Another.");`)(text)}` });
  const alone = await relay.run("--private", "retrieval", `@${looks(500)}`, `@${looks(500)}`);
  assert.equal(alone.code, 0, alone.shown);

  const run = relay.start("--private", "retrieval", "@.", `@${looks(1500)}`);
  while (!readdirSync(folders, { recursive: true }).some((name) => String(name).endsWith("seen"))) await delay(20);
  await db.request("DELETE", `/api/memories/${production.id}`);
  const { code, shown } = await run.done;
  assert.equal(code, 1);
  assert.match(shown, /attempts? ended early/);
  assert.deepEqual([holds(db, production.versionId).filter((name) => name.startsWith("case_attempts")), (await relay.comparison(shown)).counted], [[], 0]);
});
