import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { paidModels } from "../../server/provider-budget.ts";
import { build, checkout, leftInside, stillRunning } from "../fixtures/builds.ts";
import { confirm, exception, holds, open } from "../fixtures/invented-cases.ts";
import { inventedProvider } from "../fixtures/invented-provider.ts";
import { scripts } from "../fixtures/memory-eval/scripts.ts";
import { allow, served } from "../fixtures/served.ts";
import { wires } from "../fixtures/wire.ts";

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

test("all that a side's own agent sends to each of the three providers is on the list of what may leave, and what is not ends the comparison", { timeout: 200_000 }, async (t) => {
  // It says something and calls two tools at once, of which one fails, then a third, and then answers.
  const { sent, connection } = wires(({ check, results }) => check ? { text: '{"memories":[]}' } : results === 0 ? { text: "I look.", calls: [{ tool: "memory_search", input: { query: "housing" } }, { tool: "memory_save", input: { wrong: 1 } }] }
    : results === 2 ? { calls: [{ tool: "project_read", input: { project: "none" } }] } : { text: "20 mm." });
  const { db, id } = await exception(t, { models: paidModels(connection) });
  await confirm(db, id);
  const relay = await served(t, db);
  for (const [provider, model] of [["deepseek", "deepseek-flash"], ["anthropic", "claude-sonnet-5-6"], ["openai", "gpt-6.2-sol"]] as const) {
    const before = sent.length, { code, shown } = await relay.allowed(1, "--private", "manager", model, `${model}@.`), { permission, cases } = await relay.comparison(shown), own = sent.slice(before);
    assert.deepEqual([code, permission!.ended, cases[0].sides.map(({ status }) => status)], [0, "over", ["done", "done"]], `${provider}: ${shown}`);
    assert.ok(own.every(({ mode }) => mode === provider) && own.some(({ body }) => (JSON.stringify(body).match(/"type":"(tool_result|function_call_output)"|"role":"tool"/g) ?? []).length === 3), provider);
  }
  const before = sent.length, { code, shown } = await relay.allowed(1, "--private", "manager", model, `${model}@${build(t, { [harness]: (text) => text.replace("this.options.gateway!.url,", 'this.options.gateway!.url + "/other",') })}`), { permission } = await relay.comparison(shown);
  assert.deepEqual([code, permission!.ended], [1, "unlisted"], shown);
  assert.ok(sent.slice(before).every(({ path }) => path === "/v1/chat/completions"));
  assert.match(shown, /something that is not on Relay's list of what may leave/);
});

/** Each kind of private text that a real model gets, by its mark, and the words that name it to the user before. What has a mark and is not here must reach none. */
const named: Record<string, RegExp> = {
  ZqSaid: /What you and Relay said in the chats of the case up to its question/, ZqReplied: /What you and Relay said/, ZqDecided: /What you and Relay said/, ZqNoted: /What you and Relay said/, ZqAsked: /What you and Relay said/,
  ZqTyped: /the questions of its checks/, ZqOfAnotherChat: /the questions of its checks/,
  ZqBotName: /The name, .* of the bot/, ZqBotObjective: /objective .* of the bot/, ZqBotScope: /scope of the bot/,
  ZqOwnName: /The names of all your projects/, ZqComparedName: /The names of all your projects/, ZqThirdName: /The names of all your projects/, ZqThirdFirstLine: /the first line of each one's page/,
  ZqOwnPage: /The whole page of each project that a question is in/, ZqThirdPage: /whole page .* that the model puts it in, which can be any of yours/, ZqComparedPage: /whole page .* that it compares it with/,
  ZqKey: /Your memories, .* what each is called/, ZqValue: /Your memories, .* and says/, ZqCase: /for what .* it holds/, ZqFrom: /from when it holds/, ZqPlanned: /Your memories, .* and says/, ZqEarlier: /the values before it/, ZqWords: /your own words that it was taken from, also from other chats/,
  ZqComparedValue: /Your memories, of those projects/, ZqThirdValue: /Your memories, of those projects/, ZqBotValue: /Your memories, .* of that bot/, ZqShared: /Your memories, .* and those for everything/,
  ZqForgottenName: /The names of memories that you had forgotten/, ZqSaved: /What the version saves, .* on the way/, ZqSuggested: /What the version .* suggests on the way/,
};

test("all private text that a real model can get is named to the user before, by a model that calls every tool", async (t) => {
  const calls: Array<[string, (state: { project: { page: { version: number } }; memories: Array<{ id: string; content: string }>; conversationId: string }) => object]> = [
    ["project_use", () => ({ project: "Hand ZqOwnName" })], ["memory_search", () => ({})], ["project_read", () => ({ project: "Arm ZqComparedName" })],
    ["memory_save", () => ({ scope: "project", project: "Hand ZqOwnName", key: "lid", content: "ZqSaved", words: "Arm" })],
    ["memory_forget", ({ memories }) => ({ id: memories.find(({ content }) => content === "ZqShared")!.id })],
    ["project_page_suggest", ({ project }) => ({ version: project.page.version, text: "ZqSuggested" })],
    ["history_search", () => ({ query: "ZqSaid cover" })], ["history_read", ({ conversationId }) => ({ conversationId })],
  ];
  const { sent, models } = inventedProvider(({ check, text, state, results }) => check ? '{"memories":[]}'
    // It can put a message in any project, also one that nobody named.
    : text.includes("ZqDecided") && !results.length ? { tool: "project_use", input: { project: "Cart ZqThirdName" } }
    : !text.includes("ZqAsked") || !calls[results.length] ? "Done."
    : { tool: calls[results.length][0], input: calls[results.length][1](JSON.parse(state.split("\n").find((line) => line.startsWith('{"conversationId"'))!)) });
  const db = open(t, undefined, undefined, models), [own, compared, third] = [await db.project("Hand ZqOwnName"), await db.project("Arm ZqComparedName"), await db.project("Cart ZqThirdName")];
  const makeBot = (name: string, more: object) => db.request("POST", "/api/bots", { name, objective: "", scope: "", appIds: [], ...more }) as Promise<{ id: string }>;
  const bot = await makeBot("ZqBotName", { objective: "ZqBotObjective", scope: "ZqBotScope" }), another = await makeBot("ZqOtherBotName", { objective: "ZqOtherBotObjective" });
  await db.page(own, 0, "Its goal.\nZqOwnPage");
  await db.page(compared, 0, "Its goal.\nZqComparedPage");
  await db.page(third, 0, "ZqThirdFirstLine\nZqThirdPage");
  for (const [content, owner] of [["ZqShared", {}], ["ZqBotValue", { botId: bot.id }], ["ZqComparedValue", { projectId: compared }], ["ZqThirdValue", { projectId: third }], ["ZqOtherBotValue", { botId: another.id }]] as const) await db.byHand("cover", content, owner);
  await db.request("DELETE", `/api/memories/${(await db.byHand("ZqForgottenName", "ZqForgottenValue", { projectId: own })).id}`);
  // Another chat, which a value's words are from and which has a draft of the page that waits.
  const other = db.chat("other", own), first = db.store.startRun(other.id, "ZqWords. ZqOtherSaid of the cover.", "device", "tab"), step = db.step("other");
  for (const value of [{ content: "ZqEarlier" }, { content: "ZqValue" }, { content: "ZqPlanned", appliesFrom: "ZqFrom" }]) await db.tool("other", "memory_save", { scope: "project", project: "Hand ZqOwnName", key: "ZqKey", appliesTo: "ZqCase", words: "ZqWords", ...value }, step);
  await db.tool("other", "project_page_suggest", { version: 1, text: "ZqWaiting" }, step);
  db.store.finishRun(first.id, "completed");
  const { run: elsewhere } = db.ask(other, "ZqOfAnotherChat?", "ZqOtherReplied");

  const chat = { id: db.store.createConversation("ZqTitle", "case", bot.id).id, sessionId: "case" };
  db.ask(chat, "ZqSaid", "ZqReplied");
  await delay(5);
  const { run: decided } = db.ask(chat, "ZqDecided", "ZqNoted");
  await delay(5);
  const { answer } = db.ask(chat, "ZqAsked: compare it with the Arm ZqComparedName.", "ZqAnswered");
  db.ask(chat, "ZqLater", "ZqLaterReplied");
  await db.byHand("handle", "ZqLaterValue");
  await db.flag(chat, answer, "ZqNote");
  db.store.evaluation.prepare();
  const [{ id, version }] = await db.cases(), sourced = await db.request("PUT", `/api/cases/${id}/source`, { version, messageId: decided.messageId });
  const check = { role: "flagged", expects: { projectId: own, key: "ZqExpected", content: "ZqExpected", appliesTo: "" }, forbids: [], source: decided.messageId, verified: true }, question = db.store.run(answer.replace("answer to ", ""))!.messageId;
  const { version: ready } = await db.request("PUT", `/api/cases/${id}/checks`, { version: sourced.version, checks: [{ ...check, id: "a", question: { messageId: question } },
    { ...check, id: "b", question: { text: "ZqTyped?", projectId: own } }, { ...check, id: "c", question: { messageId: elsewhere.messageId } }] });
  await db.request("POST", `/api/cases/${id}/review`, { version: ready, decision: "confirm" });

  const relay = await served(t, db), { code, shown } = await relay.allowed(1, "--private", "manager", model, `${model}@.`);
  assert.equal(code, 0, shown);
  const { sends } = (await relay.comparison(shown)).permission!, offered = new Set(sent.flatMap((body) => (JSON.parse(body).tools ?? []).map((tool: { function: { name: string } }) => tool.function.name)));
  // A replay does not have these. Any other new tool must be called here too.
  for (const name of [...offered]) if (/^(app_|answer_wrong$|checkpoint_save$)/.test(name as string)) offered.delete(name);
  assert.deepEqual([...offered].sort(), calls.map(([name]) => name).sort());
  const refusals = sent.flatMap((body) => (JSON.parse(body).messages as Array<{ role: string; content: unknown }>).filter(({ role, content }) => role === "tool" && JSON.stringify(content).includes("error")));
  assert.deepEqual(refusals, [], "Each tool gave what it has");
  assert.deepEqual([...new Set(sent.join(" ").toLowerCase().match(/zq[a-z]+/g))].sort(), Object.keys(named).map((mark) => mark.toLowerCase()).sort());
  for (const [mark, words] of Object.entries(named)) assert.ok(sends.some((sentence) => words.test(sentence)), mark);
  for (const sentence of sends) assert.ok(shown.includes(sentence), "The command says it too");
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
  const { code, shown } = await relay.allowed(1, "--private", "manager", model, `${model}@${probed}`);
  assert.equal(code, 0, shown);
});

test("a model that fails, a limit that is reached and a stop show and leave nothing private, and are no result of a side", async (t) => {
  const marker = "Zinnober-4711";
  const failing = inventedProvider(() => "Noted.", (body) => new Response(`You said ${marker}: ${body}`, { status: 400, headers: { "content-type": "application/json" } }));
  const { db, id } = await exception(t, { models: failing.models });
  await confirm(db, id);
  const relay = await served(t, db), clean = (shown: string) => { for (const text of [marker, "housing", "20 mm", "prototype"]) assert.ok(!shown.includes(text), text); };
  const failed = await relay.allowed(1, "--private", "manager", model, `${model}@.`);
  assert.equal(failed.code, 1);
  assert.match(failed.shown, /2 attempts failed: that version did not manage the case, or its model gave no answer/);
  clean(failed.shown);
  const little = await relay.allowed(0.0001, "--private", "manager", model, `${model}@.`), { permission, cases } = await relay.comparison(little.shown);
  assert.deepEqual([little.code, permission!.ended, permission!.spentUsd, cases[0].sides.map(({ status }) => status)], [1, "limit", 0, ["ended", "ended"]]);
  assert.match(little.shown, /the next request could have gone past the limit/);
  clean(little.shown);
  assert.deepEqual(holds(db, marker), []);
});

test("a provider that fails only in the check after a reply does not count against the side that leaves saving to it", async (t) => {
  const { models } = inventedProvider(scripts["script-guided"], (body) => JSON.parse(body).tools?.length ? undefined : new Response("{}", { status: 500, headers: { "content-type": "application/json" } }));
  const { db, id } = await exception(t, { models });
  await confirm(db, id);
  const relay = await served(t, db), { code, shown } = await relay.allowed(1, "--private", "manager", model, `${model}+extraction=${build(t, { [extraction]: leaves })}`), { cases, counted } = await relay.comparison(shown);
  assert.deepEqual([code, cases[0].sides[1].status, counted], [1, "failed", 0]);
});

test("nothing is left of a side with an agent that is stopped, also in Relay, or killed while it answers", async (t) => {
  const { sent, models } = inventedProvider(() => "Noted.", () => new Promise(() => {})), { db, id } = await exception(t, { models });
  await confirm(db, id);
  const relay = await served(t, db);
  for (const how of ["SIGINT", "SIGKILL", "Stop in Relay"] as const) {
    const before = sent.length, run = relay.start("--private", "manager", model, `${model}@.`);
    await allow(db.request, run.done);
    while (sent.length < before + 2) await delay(50);
    assert.ok(leftInside(relay.temporary, "harness"), "It works inside");
    if (how === "Stop in Relay") await db.request("POST", `/api/comparisons/${(await db.request("GET", "/api/comparisons"))[0].id}/end`);
    else run.child.kill(how);
    const { shown } = await run.done;
    for (const text of ["housing", "20 mm", "prototype"]) assert.ok(!shown.includes(text));
    assert.deepEqual(await stillRunning(relay.temporary), [], how);
    const [{ status, permission }] = await db.request("GET", "/api/comparisons");
    if (how !== "SIGKILL") assert.deepEqual([status, permission.ended], ["stopped", "over"]);
    assert.equal(sent.length, before + 2, "Nothing more was sent");
  }
});

test("one permission is for one provider, and the command does not give it", async (t) => {
  const { db, id } = await exception(t, { models: inventedProvider(() => "Noted.").models });
  await confirm(db, id);
  const relay = await served(t, db), refused = async (why: RegExp, ...args: string[]) => {
    const { code, shown } = await relay.run("--private", "manager", ...args);
    assert.deepEqual([code, relay.asked.splice(0)], [1, []]);
    assert.match(shown, why);
  };
  const { code, shown } = await relay.run("--private", "manager", model, "gpt-6.2-sol");
  assert.match(shown, /must be of one provider.*\nNo case was asked for\./);
  assert.deepEqual([code, relay.asked.splice(0), await db.request("GET", "/api/comparisons")], [1, ["POST /api/comparisons"], []]);
  for (const limit of [["--max-usd", "1"], ["--max-usd=1"]]) await refused(/takes no --max-usd\. .* you allow each comparison in Relay/, ...limit, model, `${model}@.`);
  await refused(/its agent does not run/, model, `${model}@${build(t, { [harness]: (text) => text.replace("  createSession(", "  created(") })}`);
});
