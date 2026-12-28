// The acceptance test of versions of memory on private cases, whole: from one
// ordinary flag in a running Relay to a comparison that says which version would
// have helped. Everything in it is made up, the provider too.
import assert from "node:assert/strict";
import { type ChildProcess, execFileSync, fork, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test, { type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import type { CaseView, ComparisonView } from "../../server/evaluation/index.ts";
import { startProviderGateway } from "../../server/provider-gateway.ts";
import type { Conversation, Message, Project, Run, SavedMemory } from "../../shared/types.ts";
import type { Script } from "../../tools/memory-eval/models.ts";
import { build, checkout, holding, running } from "../fixtures/builds.ts";
import { inventedProvider } from "../fixtures/invented-provider.ts";
import { scripts } from "../fixtures/memory-eval/scripts.ts";
import { allow } from "../fixtures/served.ts";

/** The user's own Relay, as a program of its own with a data folder of its own. Its model is `provider`. */
async function live(t: TestContext, provider: ReturnType<typeof inventedProvider>) {
  const folder = mkdtempSync(join(tmpdir(), "relay-acceptance-")), dataDir = join(folder, "data"), temporary = join(folder, "tmp");
  const gateway = await startProviderGateway("deepseek", provider.connection);
  for (const path of [dataDir, join(dataDir, "key-gate"), temporary]) mkdirSync(path, { mode: 0o700 });
  writeFileSync(join(dataDir, "key-gate/deepseek"), gateway.token, { mode: 0o600 });
  let child: ChildProcess, address = "", port = 0;
  const shown = { all: "" }, shows = (process: ChildProcess) => { let own = ""; for (const stream of [process.stdout!, process.stderr!]) stream.on("data", (text) => { own += text; shown.all += text; }); return () => own; };

  // With what it started, which outlives it otherwise.
  const killAll = () => { try { process.kill(-child.pid!, "SIGKILL"); } catch { /* All of it has ended. */ } };
  async function stop(signal?: "SIGKILL") {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const ended = once(child, "exit");
    if (signal) killAll();
    else child.disconnect();
    await ended;
  }
  async function start(version: string) {
    child = fork(join(checkout, "tests/fixtures/live-relay.ts"), [version, dataDir, new URL(gateway.url).origin], { detached: true, execArgv: [], stdio: ["ignore", "pipe", "pipe", "ipc"], env: { PATH: process.env.PATH, RELAY_PROVIDER: "deepseek", TMPDIR: temporary } });
    shows(child);
    child.once("exit", killAll);
    [{ port }] = await Promise.race([once(child, "message"), once(child, "exit").then(() => assert.fail(`It did not start: ${shown.all}`))]) as [{ port: number }];
    address = `http://127.0.0.1:${port}`;
  }
  t.after(async () => { await stop("SIGKILL"); await gateway.close(); rmSync(folder, { recursive: true, force: true, maxRetries: 5 }); });
  async function request<T = any>(method: string, route: string, body?: object): Promise<T> {
    const answer = await fetch(address + route, { method, headers: { "Content-Type": "application/json" }, body: body && JSON.stringify(body) });
    assert.ok(answer.ok, `${method} ${route} answered ${answer.status}`);
    return answer.status === 204 ? undefined as T : await answer.json() as T;
  }
  return {
    folder, dataDir, temporary, shown, start, stop, request,
    /** Sends a message as the app does, and waits for the reply but not for the check after it. */
    async say(chat: string, text: string): Promise<{ run: Run; answer: Message }> {
      const { id } = await request<Run>("POST", `/api/conversations/${chat}/messages`, { text, deviceId: "device", tabId: "tab" });
      while (true) {
        const { runs, messages } = await request<{ runs: Run[]; messages: Message[] }>("GET", `/api/conversations/${chat}`), run = runs.find((item) => item.id === id)!;
        if (run.status === "completed") return { run, answer: messages.at(-1)! };
        assert.equal(run.status, "running", run.error);
        await delay(30);
      }
    },
    command(...args: string[]) {
      const process = spawn(globalThis.process.execPath, ["--import", "tsx", join(checkout, "tools/memory-eval.ts"), ...args], { cwd: checkout, env: { ...globalThis.process.env, PORT: String(port), RELAY_DATA_DIR: dataDir, TMPDIR: temporary } }), own = shows(process);
      return { process, done: once(process, "close").then(([code]) => ({ code: code as number | null, shown: own() })) };
    },
  };
}

const extraction = "server/memory/stages/extraction.ts";
/** This leaves the exception to the check after the reply, which takes 6 s. */
const leaves = (text: string) => text.replace("call memory_save in the same step, before saying noted", "just say noted");
/** A version that can also be the user's Relay, for which it needs its packages. */
function deployed(t: TestContext, changes: Parameters<typeof build>[1]): string {
  const folder = build(t, changes);
  symlinkSync(join(checkout, "node_modules"), join(folder, "node_modules"));
  return folder;
}

test("one ordinary flag becomes a private experiment that tells better saving from better searching", { timeout: 400_000 }, async (t) => {
  const marker = `Zinnober-${randomUUID().slice(0, 8)}`;
  /** What the provider does instead of an answer to a request that has the marker. */
  let instead: ((body: string) => Response | Promise<Response>) | undefined;
  const script: Script = (asked, wait) => {
    if (asked.check || !/^(Turn|That was wrong)/.test(asked.text)) return scripts["script-guided"](asked, wait);
    return asked.text.startsWith("Turn") ? `All right, ${asked.text}` : asked.results.length ? "Marked." : { tool: "answer_wrong", input: { note: "It was for the prototype.", answer: "The housing is 18 mm." } };
  };
  const provider = inventedProvider(script, (body) => body.includes(marker) ? instead?.(body) : undefined), relay = await live(t, provider), { request, say, command } = relay;
  const git = () => execFileSync("git", ["--no-optional-locks", "-C", checkout, "status", "--porcelain"], { encoding: "utf8" }), clean = git();
  const old = deployed(t, { [extraction]: leaves });
  const cases = async () => (await request<{ cases: Array<{ id: string; status: string }> }>("GET", "/api/cases")).cases;
  const compared = (shown: string) => request<ComparisonView>("GET", `/api/comparisons/${/omparison ([0-9a-f-]{36})/.exec(shown)![1]}`);
  const results = (view: ComparisonView) => view.cases[0].sides.map(({ checks }) => checks.map(({ result }) => result));

  /** Runs a comparison with a real model, which the user allows in Relay. */
  const allowed = async (...sides: string[]) => {
    const { done } = command("--private", "manager", ...sides);
    await allow(request, done);
    return done;
  };

  // The user's Relay runs a version that saves too late.
  await relay.start(old);
  const [hand, arm] = await Promise.all(["Robot hand", "Robot arm"].map(async (name) => (await request<Project>("POST", "/api/projects", { name })).id));
  await request("PUT", `/api/projects/${hand}/page`, { version: 0, text: "The first page." });
  await request("POST", "/api/memories", { projectId: hand, key: "housing", content: "The housing is 18 mm." });
  // In the other project, so that no chat of this Relay has it, but every side does. It is the older one, since the scripts answer with the newest.
  const paint = await request<SavedMemory>("POST", "/api/memories", { projectId: arm, key: "paint", content: `The paint is ${marker}.` });
  await request("POST", "/api/memories", { projectId: arm, key: "housing", content: "The housing is 30 mm." });
  const chat = async () => {
    const { id } = await request<Conversation>("POST", "/api/conversations", {});
    await request("PUT", `/api/conversations/${id}/project`, { projectId: hand });
    return id;
  };
  const [bench, print] = [await chat(), await chat()];
  await say(bench, "Use 20 mm for the hand's bench prototype only.");
  await delay(2000);
  const { run, answer } = await say(print, "Which housing does the bench prototype need?");
  assert.equal(answer.text, "The housing is 18 mm.");
  for (const turn of [1, 2, 3]) await say(print, `Turn ${turn}.`);

  // Flagged three turns later by the user and by the agent, through a stop that gives no warning, it is one case.
  await request("PUT", `/api/conversations/${print}/messages/${answer.id}/wrong`, { note: `The prototype is different. ${marker}` });
  await say(print, "That was wrong, the prototype is different.");
  while (!(await request<any[]>("GET", `/api/memories?projectId=${hand}`)).some(({ content }) => content === "The housing is 20 mm.")) await delay(100);
  await relay.stop("SIGKILL");
  await relay.start(old);
  while ((await cases())[0]?.status !== "candidate") await delay(100);
  const [{ id }, ...others] = await cases(), look = () => request<Required<CaseView>>("GET", `/api/cases/${id}`), first = await look();
  assert.deepEqual([others, first.reports.map(({ by }) => by).sort()], [[], ["agent", "user"]]);

  // Another page and another version of memory, before anyone reviews it, change nothing of what the answer had.
  await request("PUT", `/api/projects/${hand}/page`, { version: 1, text: "The second page." });
  await relay.stop();
  await relay.start(checkout);
  const seen = await look(), contents = new Map(seen.values.flatMap((value) => "content" in value ? [[value.versionId, value.content]] : []));
  assert.deepEqual(seen.inputs, first.inputs);
  assert.deepEqual([seen.page!.version, seen.page!.text, seen.inputs.data.releaseId], [1, "The first page.", run.releaseId]);
  const { run: next } = await say(print, "Turn 4.");
  assert.notEqual(next.releaseId, run.releaseId);
  const had = seen.inputs.data.reads.flatMap(({ included }) => included).map((versionId) => contents.get(versionId));
  assert.deepEqual([had.includes("The housing is 18 mm."), had.includes("The housing is 20 mm.")], [true, false]);
  const wanted = seen.expected.data.checks.map(({ expects }) => expects && "versionId" in expects ? contents.get(expects.versionId) : null);
  assert.deepEqual(wanted, ["The housing is 20 mm.", "The housing is 20 mm.", "The housing is 18 mm.", "The housing is 30 mm."]);
  const checked = await request("PUT", `/api/cases/${id}/checks`, { version: seen.version, checks: seen.expected.data.checks.map((check) => ({ ...check, verified: true })) });
  await request("POST", `/api/cases/${id}/review`, { version: checked.version, decision: "confirm" });

  // So far it is only in Relay's own database, and any copy elsewhere is one that a private run made.
  const outside = () => holding(relay.dataDir, marker).filter((path) => !path.startsWith(join(relay.dataDir, "relay.sqlite"))), reached = () => provider.sent.some((body) => body.includes(marker));
  assert.deepEqual([outside(), reached()], [[], false]);

  // No search could have found the exception in what there was.
  const search = await command("--private", "retrieval", "@.", `@${old}`).done, searched = await compared(search.shown);
  assert.equal(search.code, 0, search.shown);
  assert.deepEqual(results(searched), Array(2).fill(["not ready", "not ready", "right", "right"]));

  // Of two versions of memory, one saves it in time. The other's answers to all later questions are right too, and its late save still shows.
  const again = await command("--private", "manager", "script-guided@.", `script-guided+extraction=${old}`).done, view = await compared(again.shown);
  assert.equal(again.code, 0, again.shown);
  assert.deepEqual(results(view), [["right", "right", "right", "right"], ["not ready", "right", "right", "right"]]);
  assert.deepEqual([view.cause, view.sides.map(({ better }) => better)], ["extraction", [1, 0]]);
  const [early, late] = view.cases[0].sides.map(({ timing }) => timing!);
  assert.ok(early.usableMs! < early.neededMs! && late.usableMs! > late.neededMs! && early.neededMs === late.neededMs);

  // The same with a real model, which costs money and which the user allows in Relay, with a limit. Relay and the command show the same comparison.
  const paid = await allowed("deepseek-flash@.", `deepseek-flash+extraction=${old}`), cost = await compared(paid.shown);
  assert.equal(paid.code, 0, paid.shown);
  assert.deepEqual(results(cost), results(view));
  assert.ok(cost.cases[0].sides.every(({ usd }) => usd! > 0) && cost.permission!.spentUsd < 1);
  assert.deepEqual([cost.cause, cost.chance], [null, true]);
  assert.ok(paid.shown.trimEnd().endsWith((await command("--open", cost.id).done).shown.trimEnd()));
  for (const text of [/right where another is not: 1/, /the value was usable after/, /needed after/, /replied in/, /cost \$0\.\d{4}/, /can be chance/]) assert.match(paid.shown, text);

  // What the model did then, played back, costs nothing and says what it cannot tell.
  assert.match((await command("--private", "manager", "recorded", "recorded@.").done).shown, /not known: what a model would answer/);

  // Another rule for what is right judges the same results again, asks no model, and keeps the judgement before it.
  await relay.stop();
  await relay.start(deployed(t, { "server/evaluation/rubric.ts": (text) => text.replace(/saving: \[[^\]]*\]/, 'saving: ["write"]') }));
  const asked = provider.sent.length, rescored = await command("--rescore", cost.id).done, judged = await compared(rescored.shown);
  assert.deepEqual([results(judged)[1][0], judged.cases[0].sides.map(({ judgements }) => judgements), provider.sent.length], ["right", [2, 2], asked]);
  await relay.stop();
  await relay.start(checkout);

  // The scripted evaluator marks every answer of its own Relays as wrong, and none of that comes here.
  assert.equal((await command("script-sound").done).code, 0);
  assert.equal((await cases()).length, 1);

  // A failure, a provider that quotes what it was sent, a stop and a kill show and leave nothing.
  assert.ok(reached(), "A side was given it and sent it");
  const broken = build(t, { "server/memory/index.ts": (text) => text.replace("load: states.load,", `load(state) { states.load(state); if (state.memories.length > 1) throw new Error(JSON.stringify(state)); },`) });
  assert.match((await command("--private", "manager", "script-guided@.", `script-guided@${broken}`).done).shown, /1 attempt failed/);
  let met = 0;
  instead = (body) => { met++; return new Response(body, { status: 400, headers: { "content-type": "text/plain" } }); };
  assert.match((await allowed("deepseek-flash@.", "deepseek-flash@.")).shown, /2 attempts failed/);
  assert.equal(met, 2);
  for (const signal of ["SIGINT", "SIGKILL"] as const) {
    met = 0;
    instead = () => { met++; return new Promise(() => {}); };
    const stopped = command("--private", "manager", "deepseek-flash@.", "deepseek-flash@.");
    await allow(request, stopped.done);
    while (!met) { assert.equal(stopped.process.exitCode, null, relay.shown.all); await delay(50); }
    stopped.process.kill(signal);
    await stopped.done;
    for (let n = 0; running(join(relay.temporary, "relay-side-")).length && n < 100; n++) await delay(50);
    assert.deepEqual(running(join(relay.temporary, "relay-side-")), []);
  }
  instead = undefined;
  // What the Relay itself and every command wrote, which is all that a system log could have of them.
  assert.ok(!relay.shown.all.includes(marker));
  assert.deepEqual([outside(), holding(relay.temporary, marker), git()], [[], [], clean]);
  assert.deepEqual(holding(checkout, marker), []);

  // Forgotten, it is in no case, comparison or request any more, nor in the bytes of the database. The check in its project is left out, and the others can still be tried.
  await request("DELETE", `/api/memories/${paint.id}`);
  const sent = provider.sent.length, after = await allowed("deepseek-flash@.", "deepseek-flash@."), left = await compared(after.shown);
  assert.deepEqual(results(left), Array(2).fill(["right", "right", "right"]), after.shown);
  assert.deepEqual([provider.sent.length > sent, provider.sent.slice(sent).some((body) => body.includes(marker))], [true, false]);
  const lists = await request<Array<{ cases: number; removed: number }>>("GET", "/api/comparisons");
  assert.ok(lists.some(({ removed }) => removed > 0), "The results that used it are gone");
  assert.ok(!JSON.stringify([await look(), lists]).includes(marker));
  await relay.stop();
  const db = new DatabaseSync(join(relay.dataDir, "relay.sqlite"), { readOnly: true });
  t.after(() => db.close());
  assert.equal(db.prepare("SELECT count(*) AS cases FROM cases").get()!.cases, 1);
  assert.deepEqual(readdirSync(relay.dataDir).filter((name) => name.startsWith("relay.sqlite") && readFileSync(join(relay.dataDir, name)).includes(marker)), []);
});
