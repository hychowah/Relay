import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { arms, type PlaceState, type StudyRun } from "../../server/evaluation/index.ts";
import type { LiveMode, ProviderConnection } from "../../server/provider-connection.ts";
import { answerAll } from "../../tools/memory-eval/answers.ts";
import { askBare } from "../../tools/memory-eval/bare-model.ts";
import { studyReport } from "../../tools/memory-eval/study-report.ts";
import { allow, capturedStudy, paidAt, planned } from "../fixtures/invented-study.ts";
import { wires } from "../fixtures/wire.ts";

const models = { deepseek: "deepseek-flash", anthropic: "claude-sonnet-5-6", openai: "gpt-6.2-sol" } as const;
const place = (t: TestContext) => {
  const folder = mkdtempSync(join(tmpdir(), "relay-bare-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  return folder;
};
/** The provider's answer as if it had reached its longest. */
async function cut(answer: Response) {
  const text = (await answer.text()).replace('"finish_reason":"stop"', '"finish_reason":"length"').replace('"stop_reason":"end_turn"', '"stop_reason":"max_tokens"')
    .replace('{"type":"response.completed"', '{"type":"response.incomplete"').replace(/"status":"completed"(?=,"output":[^\n]*"usage")/, '"status":"incomplete","incomplete_details":{"reason":"max_output_tokens"}');
  return new Response(text, { headers: { "content-type": "text/event-stream" } });
}

test("the three answers to a question are asked for in the same words but for the sources, with nothing else", async (t) => {
  const { study } = await capturedStudy(t), { sent, connection } = wires(() => ({ text: "240 kg.\n\nSources: none" })), at = paidAt(connection);
  const run = planned(study, at, ["deepseek-flash=3", "gpt-6.2-sol=2", "claude-sonnet-5-6=2"]);
  allow(run, at, 20);
  await answerAll(study, run, at);
  assert.equal(sent.length, 20);
  const outcomes = run.outcomes(), seen = new Set<string>();
  for (const { id, text } of study.frozen()!.questions) {
    const requests = sent.filter(({ body }) => JSON.stringify(body).includes(JSON.stringify(text).slice(1, -1)));
    const [{ mode, body: { model } }] = requests, bodies = requests.map(({ body }) => {
      // A session's own id, which the agent makes up anew.
      const { prompt_cache_key: _, ...rest } = body;
      return JSON.stringify(rest).replace(/<sources>.*<\/sources>/, "").replace(/,\{"type":"(image|input_image)".*?(\}\}|"\})(?=[\],])/g, "").replace(/,"cache_control":\{"type":"ephemeral"\}/g, "");
    });
    assert.equal(requests.length, id === "old-rope" ? 2 : 3, id);
    assert.equal(new Set(bodies).size, 1, `${id} at ${mode}`);
    assert.ok(requests.every(({ body }) => !body.tools?.length && (body.messages ?? body.input).filter(({ role }: { role: string }) => role === "user").length === 1));
    assert.equal(new Set(requests.map(({ body }) => /<sources>.*<\/sources>/.exec(JSON.stringify(body))![0])).size > 1, true);
    assert.doesNotMatch(JSON.stringify(requests), /relay_memory|relay_state|The handbook does not say how loud|captured|verified|"arm"/);
    for (const arm of arms) assert.equal(run.plan.places.find((one) => one.question === id && one.arm === arm)!.model, model);
    seen.add(mode);
  }
  assert.equal(seen.size, 3, "All three wire formats");
  assert.ok(sent.every(({ mode, body }) => mode !== "deepseek" || !/base64|iVBORw/.test(JSON.stringify(body))));
  for (const { id, question, arm } of run.plan.places) {
    const { state, delivered } = outcomes.get(id)!;
    assert.deepEqual([state, delivered?.text, delivered?.pictures], question === "old-rope" && arm === "B" ? ["unavailable", undefined, undefined]
      : ["answered", arm === "A" ? undefined : "whole", arm === "A" ? undefined : question === "drum" ? { same: 1, changed: 0, of: 1 } : { same: 0, changed: 0, of: 0 }], `${question} ${arm}`);
  }
  assert.equal(run.permission(at).why, "over");
});

test("an answer that was cut is told from a whole one at each provider", async (t) => {
  const base = place(t);
  await Promise.all((Object.keys(models) as LiveMode[]).flatMap((provider) => [false, true].map(async (short) => {
    const { connection } = wires(() => ({ text: "Half an ans" })), folder = join(base, `${provider}-${short}`);
    const answer = await askBare({ provider, model: models[provider], folder, connection: { send: async (...request) => short ? cut(await connection.send(...request)) : connection.send(...request) } }, "Which?", [], AbortSignal.timeout(60_000));
    assert.deepEqual(answer, { text: "Half an ans", cut: short }, provider);
  })));
  assert.deepEqual(readdirSync(base), [], "Each takes its folder with it");
});

test("whatever happens to a run, every planned answer has its state, and what left once never leaves again", async (t) => {
  const { folder, study, reopen } = await capturedStudy(t), { connection } = wires(() => ({ text: "An answer." })), usual = paidAt(connection);
  const plan = planned(study, usual, ["claude-sonnet-5-6=7"]), { all: most } = usual.paid.atMost("claude-sonnet-5-6", 6000, 1, 8192), limit = most * 4.5;
  const states = (run: StudyRun) => {
    const all = [...run.outcomes().values()].map(({ state }) => state);
    return Object.fromEntries([...new Set(all)].map((state) => [state, all.filter((one) => one === state).length])) as Partial<Record<PlaceState, number>>;
  };
  const spent = (run: StudyRun) => [...run.outcomes().values()].reduce((sum, { usd }) => sum + usd, 0);
  allow(plan, usual, limit);

  const temporary = place(t), child = spawn(process.execPath, ["--import", "tsx", fileURLToPath(new URL("../fixtures/study-killed.ts", import.meta.url)), folder], { stdio: "ignore", env: { ...process.env, TMPDIR: temporary } });
  const ended = once(child, "exit");
  while (states(plan)["broken off"] !== 4) { assert.equal(child.exitCode, null); await delay(50); }
  child.kill("SIGKILL");
  await ended;
  for (let waited = 0; readdirSync(temporary).some((name) => name.startsWith("relay-answers-")); waited++) { assert.ok(waited < 200, "The agents end with their command"); await delay(100); }

  const sent: string[] = [], keep = (send: ProviderConnection["send"]) => paidAt({ ...connection, send: (mode, path, request) => { sent.push(Buffer.from(request.body!).toString()); return send(mode, path, request); } });
  const run = reopen().runs()[0], killed = [...run.outcomes()].filter(([, { state }]) => state === "broken off").map(([id]) => id);
  // Without another Allow. What it asks for ends only once the limit is reached, so that four at once cannot fit.
  const first = keep(async (...request) => { while (run.permission(first).state === "given") await delay(20); return connection.send(...request); });
  assert.equal(run.permission(first).state, "given");
  await answerAll(study, run, first);
  const { "not run": left = 0, answered = 0, ...others } = states(run);
  assert.deepEqual([run.permission(first).why, others, answered], ["limit", { "broken off": 4, unavailable: 1 }, sent.length]);
  assert.ok(left > 8 && spent(run) <= limit);

  // One request each that never ends, fails, is cut and brings no text.
  const ends: Array<ProviderConnection["send"]> = [
    (_mode, _path, { signal }) => new Promise((_, reject) => { signal!.addEventListener("abort", () => reject(signal!.reason)); }),
    async () => Response.json({ error: { type: "api_error", message: "planted" } }, { status: 500 }),
    async (...request) => cut(await connection.send(...request)),
    async (...request) => new Response((await (await connection.send(...request)).text()).replace("An answer.", "").replace("end_turn", "refusal"), { headers: { "content-type": "text/event-stream" } }),
  ];
  const higher = keep((...request) => (ends.shift() ?? connection.send)(...request));
  allow(run, higher, 20);
  await answerAll(study, run, higher, 20_000);
  assert.deepEqual(states(run), { "broken off": 4, unavailable: 1, "timed out": 1, failed: 1, "cut short": 1, "no text": 1, answered: 12 });
  // The app's evidence can be word for word the verified material.
  const rest = run.plan.places.filter(({ id, content }) => content && !killed.includes(id));
  assert.deepEqual([sent.length, new Set(sent).size], [16, new Set(rest.map(({ content }) => content)).size], "Nothing is asked twice");
  for (const id of killed) assert.equal(run.outcomes().get(id)!.state, "broken off");
  assert.ok(spent(run) <= 20);
  const report = studyReport(study, study.runs());
  for (const says of ["Broken off with the command", "Timed out", "The provider or the agent failed", "Cut short at the longest answer", "No text", "Unavailable"]) assert.ok(report.includes(says), says);
  assert.doesNotMatch(report, /planted/);
});
