import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { build, checkout, leftInside, running } from "../fixtures/builds.ts";
import { confirm, exception, holds } from "../fixtures/invented-cases.ts";
import { inventedProvider } from "../fixtures/invented-provider.ts";
import { scripts } from "../fixtures/memory-eval/scripts.ts";
import { served } from "../fixtures/served.ts";

const model = "deepseek-flash", harness = "server/harness.ts", extraction = "server/memory/stages/extraction.ts";
/** Its guidance does not ask the model to save, which leaves that to the check after the reply. */
const leaves = (text: string) => text.replace("call memory_save in the same step, before saying noted", "just say noted");

test("a side's own agent asks a real model through Relay once the user allowed it, and saves, searches and answers", async (t) => {
  const { sent, models } = inventedProvider(scripts["script-guided"]), { db, id, late } = await exception(t, { models });
  await confirm(db, id);
  const relay = await served(t, db), before = await db.cases(), run = relay.start("--private", "manager", model, `${model}+extraction=${build(t, { [extraction]: leaves })}`);
  // It waits for the user, who looks at the comparison in Relay.
  let waiting;
  while (!(waiting = (await db.request("GET", "/api/comparisons"))[0]?.permission)) await delay(50);
  assert.equal(waiting.state, "waiting");
  await delay(1500);
  assert.deepEqual([sent.length, relay.asked.some((route) => route.includes("/api/attempts/"))], [0, false]);
  await db.request("POST", `/api/comparisons/${(await db.request("GET", "/api/comparisons"))[0].id}/allow`, { provider: "deepseek", cases: 1, maxUsd: 1 });
  const { code, shown } = await run.done;
  assert.equal(code, 0, shown);
  const view = await relay.comparison(shown), [early, checked] = view.cases[0].sides;
  assert.deepEqual([early, checked].map(({ status }) => status), ["done", "done"]);
  assert.deepEqual(early.checks.map(({ result }) => result), ["right", "right", "right", "right"]);
  // The model takes its own time, which is short here, and the pause before the question is the original one.
  assert.ok(early.timing!.usableMs! < 3000 && early.timing!.neededMs! >= 4000 && early.timing!.neededMs! < 7000, JSON.stringify(early.timing));
  assert.deepEqual(early.timing!.unknown, []);
  assert.deepEqual([early.timing!.lateMs, checked.timing!.lateMs], [0, 0], "A check that is not over holds up nothing");
  assert.ok(early.usd! > 0 && checked.usd! > 0 && Math.abs(early.usd! + checked.usd! - view.permission!.spentUsd) < 1e-9);
  assert.deepEqual([view.cause, view.chance, view.permission!.ended], [null, true, "over"]);
  for (const text of [/needs your permission\. Nothing has left this computer yet/, /sends to DeepSeek, for the model deepseek-flash, private text of 1 case/, /Waiting for your permission/, /spent \$0\.\d{4} of at most \$1, on 1 of 1 case allowed/, /can be chance/, /cost \$0\.\d{4}/]) assert.match(shown, text);
  // Neither what the old manager saved later nor what was said after the question is in any request.
  const planted = sent.filter((body) => body.includes(late.versionId) || body.includes("The prototype is different"));
  assert.deepEqual([planted.length, sent.length > 10], [0, true]);
  assert.equal((await db.cases()).length, before.length, "No case came of it");
});

test("an agent has an address that reaches only its own side, and sees no process or file of this computer", async (t) => {
  const { models } = inventedProvider(() => "Noted."), { db, id } = await exception(t, { models });
  await confirm(db, id);
  const relay = await served(t, db);
  // Each finds something only where the side is not cut off, and then the agent does not start.
  const probe = `
    const { readdirSync, readFileSync, statfsSync } = await import("node:fs"), works = async (what) => { try { await what(); return true; } catch { return false; } };
    const names = readdirSync("/proc").filter((name) => Number(name) > 0).map((pid) => { try { return readFileSync("/proc/" + pid + "/cmdline", "utf8"); } catch { return ""; } });
    if (!names.length || names.length > 20 || names.some((name) => name.includes("memory-eval.ts"))) throw new Error("It sees others.");
    if (await works(() => fetch("${relay.address}/api/cases")) || await works(() => readFileSync(${JSON.stringify(`${checkout}/package.json`)})) || await works(() => readFileSync(${JSON.stringify(`${db.folder}/relay.sqlite`)}))) throw new Error("It reaches others.");
    const { blocks, bsize } = statfsSync("/work");
    if (blocks * bsize > 256 * 1024 * 1024) throw new Error("Too much room.");`;
  const probed = build(t, { [harness]: (text) => text.replace("    const harness = new Harness(options);", () => `${probe}\n    const harness = new Harness(options);`) });
  const { code, shown } = await relay.run("--private", "manager", "--max-usd", "1", model, `${model}@${probed}`);
  assert.equal(code, 0, shown);
});

test("a model that fails, a limit that is reached and a stop show and leave nothing private, and are no result of a side", async (t) => {
  const marker = "Zinnober-4711";
  const failing = inventedProvider(() => "Noted.", (body) => new Response(`You said ${marker}: ${body}`, { status: 400, headers: { "content-type": "application/json" } }));
  const { db, id } = await exception(t, { models: failing.models });
  await confirm(db, id);
  const relay = await served(t, db), clean = (shown: string) => { for (const text of [marker, "housing", "20 mm", "prototype"]) assert.ok(!shown.includes(text), text); };
  const failed = await relay.run("--private", "manager", "--max-usd", "1", model, `${model}@.`);
  assert.equal(failed.code, 1);
  assert.match(failed.shown, /2 attempts failed: that version did not manage the case, or its model gave no answer/);
  clean(failed.shown);
  const little = await relay.run("--private", "manager", "--max-usd", "0.0001", model, `${model}@.`), { permission, cases } = await relay.comparison(little.shown);
  assert.deepEqual([little.code, permission!.ended, permission!.spentUsd, cases[0].sides.map(({ status }) => status)], [1, "limit", 0, ["ended", "ended"]]);
  assert.match(little.shown, /the next request could have gone past the limit/);
  clean(little.shown);
  assert.deepEqual(holds(db, marker), []);
});

test("a provider that fails only in the check after a reply does not count against the side that leaves saving to it", async (t) => {
  const { models } = inventedProvider(scripts["script-guided"], (body) => JSON.parse(body).tools?.length ? undefined : new Response("{}", { status: 500, headers: { "content-type": "application/json" } }));
  const { db, id } = await exception(t, { models });
  await confirm(db, id);
  const relay = await served(t, db), { code, shown } = await relay.run("--private", "manager", "--max-usd", "1", model, `${model}+extraction=${build(t, { [extraction]: leaves })}`), { cases, counted } = await relay.comparison(shown);
  assert.deepEqual([code, cases[0].sides[1].status, counted], [1, "failed", 0]);
});

test("nothing is left of a side with an agent that is stopped or killed while it answers", async (t) => {
  const { sent, models } = inventedProvider(() => "Noted.", () => new Promise(() => {})), { db, id } = await exception(t, { models });
  await confirm(db, id);
  const relay = await served(t, db);
  for (const signal of ["SIGINT", "SIGKILL"] as const) {
    const before = sent.length, run = relay.start("--private", "manager", "--max-usd", "1", model, `${model}@.`);
    while (sent.length < before + 2) await delay(50);
    assert.ok(leftInside(relay.temporary, "harness"), "It works inside");
    run.child.kill(signal);
    const { shown } = await run.done;
    for (const text of ["housing", "20 mm", "prototype"]) assert.ok(!shown.includes(text));
    for (let n = 0; running(relay.temporary).length && n < 100; n++) await delay(50);
    assert.deepEqual(running(relay.temporary), [], signal);
    const [{ status, permission }] = await db.request("GET", "/api/comparisons");
    if (signal === "SIGINT") assert.deepEqual([status, permission.ended], ["stopped", "over"]);
  }
});

test("one permission is for one provider, and a limit is for a model that costs money", async (t) => {
  const { db, id } = await exception(t, { models: inventedProvider(() => "Noted.").models });
  await confirm(db, id);
  const relay = await served(t, db), refused = async (why: RegExp, ...args: string[]) => {
    const { code, shown } = await relay.run("--private", "manager", ...args);
    assert.deepEqual([code, relay.asked], [1, []]);
    assert.match(shown, why);
  };
  await refused(/must be of one provider/, model, "gpt-6.2-sol");
  await refused(/nothing to limit/, "--max-usd", "1", "script-guided", "recorded");
  await refused(/^Use:/, "--max-usd", "0", model, model);
  await refused(/its agent does not run/, model, `${model}@${build(t, { [harness]: (text) => text.replace("  createSession(", "  created(") })}`);
});
