// The command of tools/app-trial.ts with real Relays, a made-up provider and the
// made-up handbook as its app. Outside `npm test`: see docs/development.md, "Trial of an app's questions".
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { serve } from "@hono/node-server";
import { checkout } from "../fixtures/builds.ts";
import { handbook } from "../fixtures/memory-eval/handbook.ts";

const question = "What does the planted winch lift?";

/** One trial: its folder, the made-up app, and the command as it runs on them. `refuses`: the app fails every call. `goes`: it is gone after the first. */
async function trial(t: TestContext, { refuses = false, goes = false } = {}) {
  const { app } = handbook(), server = serve({ fetch: (request) => {
    if (!request.url.endsWith("/_relay/call")) return app.fetch(request);
    if (refuses) return new Response('{"type":"error","message":"What this reads from is stopped."}\n', { headers: { "content-type": "application/x-ndjson" } });
    if (goes) server.close();
    return app.fetch(request);
  }, hostname: "127.0.0.1", port: 0 });
  if (!server.listening) await once(server, "listening");
  const around = mkdtempSync(join(tmpdir(), "app-trial-")), folder = join(around, "records"), temporary = join(around, "temporary"), sent = join(around, "sent");
  for (const one of [folder, temporary]) mkdirSync(one, { mode: 0o700 });
  t.after(() => { server.close(); rmSync(around, { recursive: true, force: true }); });
  const address = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const reached = () => existsSync(sent) ? readFileSync(sent, "utf8").trim().split("\n").map((line) => JSON.parse(line)) : [];
  function start(how: string, more: string[] = ["--max-usd", "1"], given: Record<string, string> = {}) {
    const names = Object.entries({ app: "handbook", name: "Handbook", address, folder, ...given }).flatMap(([name, value]) => [`--${name}`, value]);
    const child = spawn(process.execPath, ["--import", "tsx", join(checkout, "tests/fixtures/app-trial.ts"), how, sent, ...names, ...more, question], { cwd: checkout, env: { ...process.env, TMPDIR: temporary }, stdio: ["ignore", "pipe", "pipe"] });
    let shown = "";
    for (const stream of [child.stdout, child.stderr]) stream.on("data", (data) => { shown += data; });
    return { child, done: once(child, "close").then(([code]) => ({ code: code as number | null, shown })) };
  }
  const records = () => readdirSync(folder).filter((name) => name.endsWith(".json")).sort().map((name) => JSON.parse(readFileSync(join(folder, name), "utf8")));
  return { folder, temporary, reached, records, start, run: (...given: Parameters<typeof start>) => start(...given).done };
}
const spentIn = (shown: string) => Number(/has spent \$(\d+\.\d+)(?![\s\S]*has spent)/.exec(shown)![1]);

test("a question is recorded with what was called, what it cost and how long it took, and a second command counts on from the first", { timeout: 60_000 }, async (t) => {
  const { folder, temporary, reached, records, run } = await trial(t), dry = await run("answers", []);
  assert.deepEqual([dry.code, reached(), records()], [0, [], []]);
  assert.match(dry.shown, /Handbook alone, which offers 4 operations[\s\S]*Nothing was asked/);

  const first = await run("answers"), [record] = records();
  assert.equal(first.code, 0, first.shown);
  assert.deepEqual([record.ended, record.question, record.model, record.steps, record.tokens, record.why], ["answered", question, "deepseek-flash", 2, { input: 3000, output: 300 }, undefined]);
  assert.match(record.answer, /240 kg\.$/);
  assert.ok(record.seconds > 0 && Date.parse(record.askedAt) <= Date.now());
  const [{ tool, given, result, characters }] = record.calls;
  assert.deepEqual([record.calls.length, tool, given.operation, given.arguments], [1, "app_call", "handbook.find", { text: "T3 load layer" }]);
  assert.match(JSON.stringify(result), /layer 1, 240 kg/);
  assert.equal(characters, JSON.stringify(result).length);
  assert.deepEqual(record.requests.map((one: { for: string }) => one.for), ["the answer", "the answer", "the check after it"]);
  for (const text of [question, "240 kg", "handbook.find"]) assert.ok(!first.shown.includes(text), "Nothing private is shown");
  for (const name of readdirSync(folder)) assert.equal(statSync(join(folder, name)).mode & 0o077, 0, name);
  assert.deepEqual(readdirSync(temporary).filter((name) => name.startsWith("relay-")), [], "The Relay's data is gone");

  const second = await run("answers");
  assert.ok(Math.abs(spentIn(second.shown) - records().reduce((sum, { usd }) => sum + usd, 0)) < 1e-4 && spentIn(second.shown) > spentIn(first.shown), second.shown);
  const before = reached().length, third = await run("answers", ["--max-usd", "0.001"]);
  assert.deepEqual([third.code, reached().length], [1, before]);
  assert.match(third.shown, /limit is reached\. Nothing was asked/);
});

test("nothing that failed looks like an answer, and the chat has no app but the one given", { timeout: 60_000 }, async (t) => {
  const ends = { "is cut": "cut", fails: "failed", "says nothing": "no text", "only thinks": "cut", hangs: "timed out", "breaks off": "stopped at the limit", strays: "answered" };
  const waiting = Object.entries(ends);
  await Promise.all(Array.from({ length: 3 }, async () => {
    for (let next = waiting.shift(); next; next = waiting.shift()) {
      const [how, ended] = next, { records, reached, run } = await trial(t), { code, shown } = await run(how, ["--max-usd", how === "breaks off" ? "0.1" : "1"]), [record] = records();
      assert.deepEqual([how, record.ended, code, "answer" in record], [how, ended, ended === "answered" ? 0 : 1, ended === "answered"], shown);
      if (ended !== "answered" && how !== "hangs") assert.match(record.otherText, /I will look\./);
      if (how === "breaks off") assert.ok(record.steps === 1 && record.requests.length > 2, "A repeated request is no step");
      if (how !== "strays") continue;
      assert.deepEqual(record.calls.map(({ result }: { result: { error: string } }) => result.error), Array(2).fill("This app is outside the bot's scope."));
      const state = JSON.stringify(reached()[0].messages);
      assert.match(state, /Invented handbooks of the Tessel winches/);
      assert.doesNotMatch(state, /\\"(id|appId)\\":\\"(browser|files)\\"/);
    }
  }));
});

test("an app that says it is stopped, or is gone in the middle of a question, gave no answer", { timeout: 60_000 }, async (t) => {
  for (const [how, app, calls, why] of [["answers", { refuses: true }, 1, /is stopped/], ["asks twice", { goes: true }, 2, /Handbook is unavailable/]] as const) {
    const { records, run } = await trial(t, app), { code, shown } = await run(how), [record] = records();
    assert.deepEqual([code, record.ended, "answer" in record, record.calls.length], [1, "no answer from the app", false, calls], shown);
    assert.match(record.why, why);
    assert.match(record.otherText, /240 kg/);
    assert.match(shown, /^No answer from the app after/m);
  }
});

test("a killed command counts at the most that it can have spent, and two at once cannot spend the same rest", { timeout: 60_000 }, async (t) => {
  const { temporary, reached, records, start, run } = await trial(t), held = start("hangs");
  while (!reached().length) await delay(20);
  const other = await run("answers");
  assert.deepEqual([other.code, reached().length, records().length], [1, 1, 1]);
  assert.match(other.shown, /Another question of this trial is being asked/);

  held.child.kill("SIGKILL");
  await held.done;
  assert.deepEqual(records().map(({ ended }) => ended), ["not finished"]);
  const { code, shown } = await run("answers", []), body = reached()[0], most = (64_000 * 0.6 + Buffer.byteLength(JSON.stringify(body)) * 0.15) / 1e6;
  assert.equal(code, 0);
  assert.ok(spentIn(shown) >= Number(most.toFixed(4)), `${shown} ${most}`);
  const limited = await run("answers", ["--max-usd", "0.03"]);
  assert.match(limited.shown, /limit is reached\. Nothing was asked/);
  assert.equal(reached().length, 1);
  for (const end = Date.now() + 20_000; readdirSync(temporary).some((name) => name.startsWith("relay-")) && Date.now() < end;) await delay(50);
  assert.deepEqual(readdirSync(temporary).filter((name) => name.startsWith("relay-")), [], "The killed command's Relay ends and takes its data along");
});

test("what cannot be right stops before any request to a model", { timeout: 60_000 }, async (t) => {
  const { folder, reached, records, run } = await trial(t), open = join(folder, "open"), inside = join(folder, "checkout", "inside");
  mkdirSync(open);
  chmodSync(open, 0o755);
  mkdirSync(inside, { recursive: true, mode: 0o700 });
  mkdirSync(join(folder, "checkout", ".git"));
  const unused = serve({ fetch: () => new Response(), hostname: "127.0.0.1", port: 0 });
  if (!unused.listening) await once(unused, "listening");
  const nobody = `http://127.0.0.1:${(unused.address() as AddressInfo).port}`;
  unused.close();
  const wrong: Array<[RegExp, string[], Record<string, string>]> = [
    [/Handbook is unavailable\. Nothing was asked/, ["--max-usd", "1"], { address: nobody }],
    [/does not provide the expected Relay/, ["--max-usd", "1"], { app: "another" }],
    [/Other accounts on this computer can open the folder/, ["--max-usd", "1"], { folder: open }],
    [/lies in a Git checkout/, ["--max-usd", "1"], { folder: inside }],
    [/no such folder/, ["--max-usd", "1"], { folder: join(folder, "none") }],
    [/at most 1\./, ["--max-usd", "1.01"], {}],
    [/^Use: /, ["--max-usd", "1", "--model", "claude-sonnet-5-6"], {}],
  ];
  for (const half of [wrong.slice(0, 4), wrong.slice(4)]) await Promise.all(half.map(async ([says, more, given]) => {
    const { code, shown } = await run("answers", more, given);
    assert.equal(code, 1);
    assert.match(shown, says);
  }));
  assert.deepEqual([reached(), records()], [[], []]);
});
