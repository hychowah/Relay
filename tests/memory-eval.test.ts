import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import type { ProviderConnection } from "../server/provider-connection.ts";
import { type Asked, sideModels } from "../tools/memory-eval/models.ts";
import { startRelay } from "../tools/memory-eval/relay.ts";

const checkout = fileURLToPath(new URL("..", import.meta.url));
const unpaid: ProviderConnection = {
  status: async () => { throw new Error("Not asked for."); },
  send: async () => { throw new Error("A script must not reach a paid model."); },
};

test("a scripted message to a throwaway Relay is answered and saved, at the time asked for", { timeout: 40_000 }, async () => {
  const words = "The housing is 18 mm";
  const check = { startedAt: 0, endedAt: 0 };
  const script = async ({ check: checking, text, state, results }: Asked) => {
    if (checking && text.includes(words)) {
      check.startedAt = Date.now();
      await delay(1000);
      check.endedAt = Date.now();
      return JSON.stringify({ memories: [{ scope: "shared", key: "housing", content: "The housing is 18 mm.", words }] });
    }
    if (checking) return '{"memories":[]}';
    if (text.includes("arm")) return [
      { tool: "project_use", input: { project: "Robot arm" } },
      { tool: "memory_save", input: { scope: "project", project: "Robot arm", key: "limit", content: "The limit is 30 mm.", words: "limit is 30 mm" } },
      "Saved.",
    ][results.length];
    return state.includes("The housing is 18 mm.") ? "18 mm" : "I do not know.";
  };
  const relay = await startRelay({ checkout, projects: ["Robot hand", "Robot arm"], ...sideModels({ script }, unpaid).model("script") });
  try {
    const told = await relay.say("A", `${words}.`);
    const early = await relay.say("B", "Which housing?", 0.5);
    const wait = Date.parse(early.startedAt) - Date.parse(told.endedAt);
    assert.ok(wait >= 500 && wait < 1200, `sent ${wait} ms after the last reply`);
    assert.equal(early.text, "I do not know.", "The check was still under way");
    const late = await relay.say("B", "And now?");
    assert.ok(Date.parse(late.startedAt) >= check.endedAt + 1000, "Without a time it waits until Relay is quiet");
    assert.equal(late.text, "18 mm");
    const arm = await relay.say("C", "The arm's limit is 30 mm.", 0);
    const evidence = await relay.evidence();
    assert.deepEqual(evidence.memories.map(({ project, memories }) => [project, ...memories.map((memory) => [memory.content, memory.sourceMessageId])]), [
      [null, ["The housing is 18 mm.", told.questionId]],
      ["Robot hand"],
      ["Robot arm", ["The limit is 30 mm.", arm.questionId]],
    ]);
    assert.deepEqual((evidence.reviews as Array<{ messageId: string }>).map((review) => review.messageId).sort(),
      [told, early, late, arm].map((reply) => reply.answerId).sort());
  } finally {
    await relay.close();
  }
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

test("paid models send nothing past the limit, and an answer of unknown cost costs its worst case", async () => {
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
});
