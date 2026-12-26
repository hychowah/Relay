import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { execFile, spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import type { ProviderConnection } from "../server/provider-connection.ts";
import { sideModels } from "../tools/memory-eval/models.ts";
import { type Evidence, type Reply, startRelay } from "../tools/memory-eval/relay.ts";
import { compare, type Result, total } from "../tools/memory-eval/report.ts";
import { type Case, type Check, type Fact, score } from "../tools/memory-eval/score.ts";

const checkout = fileURLToPath(new URL("..", import.meta.url));
const unpaid: ProviderConnection = {
  status: async () => { throw new Error("Not asked for."); },
  send: async () => { throw new Error("A script must not reach a paid model."); },
};

const command = fileURLToPath(new URL("../tools/memory-eval.ts", import.meta.url));

test("the command names the first failure of each scripted fault, and what differs although the totals match", { timeout: 90_000 }, async () => {
  const folder = await mkdtemp(join(tmpdir(), "relay-memory-eval-test-"));
  try {
    await promisify(execFile)(process.execPath, [command, "script-late", "script-broad", "script-misfiled"], { cwd: folder });
    const written = join(folder, "tmp/memory-eval", (await readdir(join(folder, "tmp/memory-eval")))[0]);
    const result = JSON.parse(await readFile(join(written, "result.json"), "utf8")) as Result;
    // The messages by number, as in the page.
    const wrong = compare(result).rows.flatMap((row) => row.sides.flatMap(([check], side) =>
      check.failure ? [`${result.sides[side].model} ${row.case + 1}.${row.step + 1} ${row.kind}: ${check.failure}`] : [])).sort();
    assert.deepEqual(wrong, [
      "script-broad 1.4 saved: wrong project or condition",
      "script-broad 1.7 next use: wrong project or condition",
      "script-late 1.5 next use: too late",
      "script-late 1.6 next use: too late",
      "script-misfiled 1.4 saved: wrong project or condition",
      "script-misfiled 1.5 next use: wrong project or condition",
      "script-misfiled 1.6 next use: wrong project or condition",
      "script-misfiled 1.9 next use: wrong project or condition",
    ]);

    const lateAndBroad = compare({ ...result, sides: result.sides.slice(0, 2) });
    assert.deepEqual(total(lateAndBroad.rows, 0), total(lateAndBroad.rows, 1));
    assert.deepEqual(lateAndBroad.changed.map(({ step }) => step + 1), [4, 5, 6, 7]);
    const html = await readFile(join(written, "report.html"), "utf8");
    assert.match(html, /Saved too late for this answer/);
    assert.doesNotMatch(html, /https?:/, "The page loads nothing");

    const late = result.sides[0].runs.find((run) => run.case === 0)!;
    assert.ok("replies" in late);
    const wait = (step: number) => Date.parse(late.replies[step].startedAt) - Date.parse(late.replies[step - 1].endedAt);
    assert.ok(wait(4) >= 3000 && wait(4) < 4500 && wait(5) < 1000, `sent ${wait(4)} and ${wait(5)} ms after the last reply`);
    const saved = late.checks.find((check) => check.step === 3)!.saved!;
    assert.ok(Date.parse(late.replies[6].startedAt) >= Date.parse(saved) + 500, "Without a time a message waits until Relay is quiet");
  } finally {
    await rm(folder, { recursive: true });
  }
});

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
  const failure = ({ given = [], saved = true, outcome = "saved", recorded = true, status = "completed", project = "Robot hand" }:
    { given?: object[]; saved?: boolean; outcome?: string; recorded?: boolean; status?: string; project?: string }) => {
    const review = { given: [{ at: recorded ? [at(10)] : "not recorded", leftOut: 0, memories: given }], project: { name: project },
      memoryChecks: recorded ? [{ startedAt: at(1), endedAt: at(2), outcome }] : "not recorded" };
    const evidence = { reviews: ["told", "asked"].map((messageId) => ({ ...review, messageId })), memories: [{ project: "Robot hand", memories: saved ? [{
      id: "housing", key: "housing", appliesTo: "", content: "It is **18mm**.", versionId: "v1", savedAt: at(2), sourceMessageId: "told?", planned: [], earlier: [],
    }] : [] }] } as unknown as Evidence;
    const check = score(conversation, [reply("told", 0), { ...reply("asked", 9), status: status as Reply["status"] }], evidence).at(-1)!;
    return [check.failure, check.detail];
  };
  assert.deepEqual(failure({ status: "failed" }), ["no answer", undefined]);
  assert.deepEqual(failure({ saved: false, outcome: "timed out" }), ["not saved", "The check after the reply took too long."]);
  assert.deepEqual(failure({ project: "Robot arm" }), ["wrong project or condition", "The question was put in Robot arm."]);
  assert.deepEqual(failure({}), ["not given", undefined]);
  assert.deepEqual(failure({ given: [{ versionId: "v1" }] }), ["used wrongly", undefined]);
  assert.equal(failure({ recorded: false })[0], "unknown");
  assert.equal(failure({ saved: false, given: [{ versionId: "v0", removed: true }] })[0], "unknown");
});

test("a run that did not finish counts nowhere", () => {
  const check = (passed: boolean): Check => ({ step: 0, kind: "saved", passed, values: [], said: "" });
  const finished = (passed: boolean) => ({ case: 0, replies: [{} as Reply], evidence: { reviews: [], memories: [] }, checks: [check(passed)] });
  const side = { name: "", model: "", commit: "", uncommitted: false, usd: 0 };
  const { rows, changed } = compare({ date: "", cases: [{ name: "", projects: [], steps: [{ chat: "A", text: "", saves: [] }] }], sides: [
    { ...side, runs: [finished(true), finished(true), finished(false), { case: 0, unfinished: "The spending limit was reached." }] },
    { ...side, runs: [{ case: 0, unfinished: "The spending limit was reached." }] },
  ] });
  assert.deepEqual([total(rows, 0), total(rows, 1)], [{ passed: 2, of: 3 }, { passed: 0, of: 0 }]);
  assert.deepEqual(changed, [], "A side without a finished run differs from none");
});

/** The processes that `pid` started, and those that they did. */
async function descendants(pid: number): Promise<number[]> {
  const parents = new Map<number, number>();
  for (const name of await readdir("/proc")) if (/^\d+$/.test(name)) {
    const stat = await readFile(`/proc/${name}/stat`, "utf8").catch(() => "");
    if (stat) parents.set(Number(name), Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1]));
  }
  const under = (parent: number): number[] => [...parents].filter(([, above]) => above === parent).flatMap(([child]) => [child, ...under(child)]);
  return under(pid);
}

test("a throwaway Relay ends with the program that started it, and all of it when it is killed", { timeout: 40_000 }, async () => {
  const program = `
    const { startRelay } = await import(${JSON.stringify(new URL("../tools/memory-eval/relay.ts", import.meta.url).href)});
    await startRelay({ checkout: ${JSON.stringify(checkout)}, provider: "deepseek", model: "none", connection: {}, projects: [] });
    console.log("started");`;
  await Promise.all(["program", "Relay"].map(async (killed) => {
    const parent = spawn(process.execPath, ["--input-type=module", "-e", program], { stdio: ["ignore", "pipe", "inherit"] });
    try {
      await once(parent.stdout, "data");
      const started = await descendants(parent.pid!);
      assert.ok(started.length >= 2, "Relay and its agent service");
      process.kill(killed === "program" ? parent.pid! : started[0], "SIGKILL");
      const running = () => started.filter((pid) => { try { process.kill(pid, 0); return true; } catch { return false; } });
      for (let n = 0; running().length && n < 100; n++) await delay(100);
      assert.deepEqual(running(), [], `after the ${killed} was killed`);
    } finally {
      parent.kill("SIGKILL");
    }
  }));
});

test("a version's request to an address off this computer is refused", async () => {
  // A version whose only act is such a request: it starts only when that is refused.
  const version = await mkdtemp(join(tmpdir(), "relay-version-"));
  try {
    await mkdir(join(version, "server"));
    await writeFile(join(version, "package.json"), '{"type":"module"}');
    await writeFile(join(version, "server/runtime.ts"), `export async function startWorkspace() {
      const refused = await fetch("https://192.0.2.1/").then(() => false, (error: Error) => error.message.includes("refused a request to https://192.0.2.1"));
      if (!refused) throw new Error("The request went out.");
      return { app: { fetch: () => new Response() }, close: async () => {} };
    }`);
    const relay = await startRelay({ checkout: version, provider: "deepseek", model: "none", connection: unpaid, projects: [] });
    await relay.close();
  } finally {
    await rm(version, { recursive: true });
  }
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
  assert.ok(models.ranOut() && models.spent() <= 0.04);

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
