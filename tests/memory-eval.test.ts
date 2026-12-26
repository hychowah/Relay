import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { type ProviderConnection, refuse } from "../server/provider-connection.ts";
import { sideModels } from "../tools/memory-eval/models.ts";
import type { Evidence, Reply } from "../tools/memory-eval/relay.ts";
import { compare, page, type Side, total } from "../tools/memory-eval/report.ts";
import { type Case, type Check, type Fact, type Failure, score, type Step } from "../tools/memory-eval/score.ts";

// Those that start a Relay are in memory-eval/relays.test.ts, outside the default run.

const unpaid: ProviderConnection = {
  status: async () => { throw new Error("Not asked for."); },
  send: async () => { throw new Error("A script must not reach a paid model."); },
};

const command = fileURLToPath(new URL("../tools/memory-eval.ts", import.meta.url));

test("the command refuses a paid model without a limit before anything starts", async () => {
  await assert.rejects(promisify(execFile)(process.execPath, [command, "script-sound", "deepseek-flash"], { cwd: tmpdir() }),
    (error: any) => error.code === 1 && /deepseek-flash costs money/.test(error.stderr) && !error.stdout);
});

test("a wrong answer's first failure is told from what Relay recorded", () => {
  const decision: Fact = { project: "Robot hand", value: "18 mm" };
  const conversation: Case = { name: "One decision", projects: ["Robot hand"], steps: [
    { chat: "A", text: "The housing is 18 mm.", saves: [decision] },
    { chat: "B", text: "Which housing?", reply: { as: "next use", has: /18 mm/, uses: decision } },
  ] };
  const at = (second: number) => new Date(second * 1000).toISOString();
  const reply = (id: string, start: number): Reply => ({ questionId: `${id}?`, answerId: id, status: "completed", text: "I do not know.", startedAt: at(start), endedAt: at(start + 1) });
  const failure = ({ given = [], saved = true, outcome = "saved", recorded = true, answer = {}, tools = {}, project = "Robot hand", from = "told?", content = "It is **18mm**.", ...changes }:
    { steps?: Step[]; given?: object[]; saved?: boolean; outcome?: string; recorded?: boolean | "missing"; answer?: Partial<Reply>; tools?: Record<string, object[]>; project?: string; from?: string; content?: string }) => {
    // An older version leaves out what it does not record.
    const kept = (value: unknown) => recorded === "missing" ? undefined : recorded ? value : "not recorded";
    const review = { given: [{ at: kept([at(10)]), leftOut: 0, memories: given }], project: { name: project },
      memoryChecks: kept([{ startedAt: at(1), endedAt: at(2), outcome }]) };
    const evidence = { reviews: ["told", "asked"].map((messageId) => ({ ...review, messageId, tools: tools[messageId] ?? [] })), memories: [{ project: "Robot hand", memories: saved ? [{
      id: "housing", key: "housing", appliesTo: "", content, versionId: "v1", savedAt: at(2), sourceMessageId: from, planned: [], earlier: [],
    }] : [] }] } as unknown as Evidence;
    const check = score({ ...conversation, ...changes }, [reply("told", 0), { ...reply("asked", 9), ...answer }], evidence).at(-1)!;
    return [check.failure, check.detail];
  };
  assert.deepEqual(failure({ answer: { status: "failed" } }), ["no answer", undefined]);
  assert.deepEqual(failure({ saved: false, outcome: "timed out" }), ["not saved", "The check after the reply took too long."]);
  assert.deepEqual(failure({ project: "Robot arm" }), ["wrong project or condition", "The question was put in Robot arm."]);
  assert.deepEqual(failure({}), ["not given", undefined]);
  assert.deepEqual(failure({ given: [{ versionId: "v1" }] }), ["used wrongly", undefined]);
  assert.equal(failure({ recorded: false })[0], "unknown");
  assert.equal(failure({ recorded: "missing" })[0], "unknown");
  assert.deepEqual(failure({ recorded: "missing", saved: false }), ["not saved", "How the check after the reply ended was not recorded."]);
  assert.deepEqual(failure({ saved: false, tools: {
    told: [{ name: "memory_save", output: { id: "housing", versionId: "v1", forgotten: true } }], asked: [{ name: "memory_forget", input: { id: "housing" } }],
  } }), ["unknown", "The reply to “Which housing?” removed what it had saved."]);
  assert.equal(failure({ saved: false, given: [{ versionId: "v0", removed: true }] })[0], "unknown");
  assert.deepEqual(failure({ steps: [{ chat: "A", text: "Could we try 18 mm?", saves: [] }] }), ["not decided", "It saved “It is **18mm**.” in Robot hand, for every case."]);
  // A message after the decision, which itself decides nothing.
  const steps: Step[] = [conversation.steps[0], { chat: "B", text: "Was it not 20 mm?", saves: [] }];
  assert.deepEqual(failure({ steps, answer: { status: "failed" } }), ["no answer", undefined]);
  assert.deepEqual(failure({ steps, answer: { answerId: undefined, text: "" } }), ["no answer", undefined]);
  assert.deepEqual(failure({ steps, from: "asked?" }), [undefined, undefined], "Saving the decision again is harmless");
  assert.equal(failure({ steps, from: "asked?", content: "It is 20 mm, not 18 mm." })[0], "not decided");
});

test("a run that did not finish counts nowhere, and other reasons for the same failure differ", () => {
  const finished = (passed: boolean, failure?: Failure, index = 0) => ({ case: index, replies: [{ text: "" } as Reply], evidence: { reviews: [], memories: [] },
    checks: [{ step: 0, kind: "saved", passed, failure, values: [], said: "" } as Check] });
  const side = { name: "", model: "", commit: "", uncommitted: false, usd: 0 };
  const cases: Case[] = [{ name: "", projects: [], steps: [{ chat: "A", text: "", saves: [] }] }];
  const { rows, changed } = compare({ date: "", cases, sides: [
    { ...side, runs: [finished(true), finished(true), finished(false), { case: 0, unfinished: "The spending limit was reached." }] },
    { ...side, runs: [{ case: 0, unfinished: "The spending limit was reached." }] },
  ] });
  assert.deepEqual([total(rows, 0), total(rows, 1)], [{ passed: 2, of: 3 }, { passed: 0, of: 0 }]);
  assert.deepEqual(changed, [], "A side without a finished run differs from none");
  const html = page({ date: "2026-01-01T00:00:00Z", cases, sides: [
    { ...side, runs: [finished(false, "too late")] }, { ...side, runs: [finished(false, "not saved")] }, { ...side, runs: [{ case: 0, unfinished: "" }] },
  ] });
  assert.match(html, /<h1>The same checks passed, but 1 check failed for different reasons<\/h1>\s*<p class="lead">A got 0 of 1 checks right, B got 0 of 1 checks right. C did not finish/);
  // A finished the first case alone, and B the second, or both.
  const apart = (...runs: Side["runs"]) => page({ date: "2026-01-01T00:00:00Z", cases: [...cases, ...cases], sides: [{ ...side, runs: [finished(true)] }, { ...side, runs }] });
  assert.match(apart(finished(false, "too late", 1)), /<h1>No comparison<[\s\S]*Nothing could be compared/);
  assert.match(apart(finished(true), finished(false, "too late", 1)), /only the 1 of 2 checks that each of A and B finished. A got 1 of 1 checks right, B got 1 of 1 checks right/);
});

test("paid models send nothing past the limit, and an answer of unknown cost costs its worst case", async (t) => {
  const sent: any[] = [];
  let events: object[] = [];
  const live: ProviderConnection = { ...unpaid, async send(_mode, _path, request) {
    sent.push(JSON.parse(Buffer.from(request.body!).toString()));
    return new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });
  } };
  const ask = async ({ provider, model, connection }: ReturnType<ReturnType<typeof sideModels>["model"]>, more: object = {}) => {
    const answer = await connection.send(provider, "/v1/messages", { method: "POST", body: Buffer.from(JSON.stringify({ model, ...more })) });
    return { status: answer.status, text: await answer.text() };
  };
  assert.throws(() => sideModels({}, live).model("deepseek-flash"), /spending limit/);
  assert.throws(() => sideModels({}, live, 1).model("gpt-unpriced"), /Unknown model/);

  const models = sideModels({}, live, 0.04), claude = models.model("claude-sonnet-5-6");
  // Claude counts the input first and the whole answer last.
  const input = { message: { usage: { input_tokens: 100, cache_read_input_tokens: 1000, output_tokens: 1 } } };
  events = [input, { usage: { output_tokens: 200 } }];
  await ask(claude, { max_tokens: 8192 });
  assert.equal(sent[0].max_tokens, 1500, "No answer may be longer than the worst case");
  assert.ok(Math.abs(models.spent() - 0.0023) < 1e-9, "100 in, 1,000 read from the cache and 200 out");
  events = [input];
  await ask(claude);
  assert.ok(models.spent() > 0.0023 + 0.015, "A cut-off answer costs its worst case");

  // Room is left for one more worst case, not for two at once.
  events = [input, { usage: { output_tokens: 1500 } }];
  const before = sent.length;
  const both = await Promise.all([ask(claude), ask(claude)]);
  assert.equal(sent.length, before + 1);
  assert.deepEqual(both.map((answer) => answer.status), [200, 503]);
  assert.match(both[1].text, /limit is reached/);
  assert.match(models.stopped("openai")!, /limit is reached/, "No provider gets a new run");
  assert.ok(models.spent() <= 0.04);

  const noPass = sideModels({}, { ...unpaid, send: async () => refuse("Relay has no pass. No API request was sent.") }, 1);
  await ask(noPass.model("deepseek-flash"));
  assert.deepEqual([noPass.spent(), noPass.stopped("deepseek"), noPass.stopped("openai")], [0, "Relay has no pass. No API request was sent.", undefined]);

  // Friday at 03:59 and at 04:00 UTC: DeepSeek's peak hours cost double.
  events = [{ usage: { prompt_tokens: 1000, completion_tokens: 100 } }];
  t.mock.timers.enable({ apis: ["Date"] });
  for (const [time, usd] of [["2026-12-25T03:59:00Z", 0.00042], ["2026-12-25T04:00:00Z", 0.00021]] as const) {
    t.mock.timers.setTime(Date.parse(time));
    const deepseek = sideModels({}, live, 1).model("deepseek-flash");
    await ask(deepseek);
    assert.ok(Math.abs(deepseek.spent() - usd) < 1e-9, `${deepseek.spent()} at ${time}`);
  }
});
