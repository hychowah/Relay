import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { copyFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { arms, openStudy, type PlaceState, type StudyRun } from "../../server/evaluation/index.ts";
import type { LiveMode, ProviderConnection } from "../../server/provider-connection.ts";
import { answerAll } from "../../tools/memory-eval/answers.ts";
import { askBare } from "../../tools/memory-eval/bare-model.ts";
import { studyReport } from "../../tools/memory-eval/study-report.ts";
import { checkout } from "../fixtures/builds.ts";
import { allow, capturedStudy, confirmAll, inventedStudy, paidAt, planned } from "../fixtures/invented-study.ts";
import { wires } from "../fixtures/wire.ts";

/** Starts the command on a study, and gives what it has shown so far. */
function start(folder: string, ...step: string[]) {
  const child = spawn(process.execPath, ["--import", "tsx", join(checkout, "tools/memory-eval.ts"), "--study", folder, ...step], { cwd: checkout });
  let shown = "";
  for (const stream of [child.stdout, child.stderr]) stream.on("data", (text) => { shown += text; });
  return { child, shown: () => shown, done: once(child, "close").then(([code]) => ({ code: code as number | null, shown })) };
}
const run = (folder: string, ...step: string[]) => start(folder, ...step).done;
/** The address of the page, once the command shows it. */
async function addressOf({ child, shown }: ReturnType<typeof start>) {
  while (!/http\S+\n/.test(shown())) await Promise.race([once(child.stdout, "data"), once(child, "close").then(() => { throw new Error(shown()); })]);
  return /http\S+/.exec(shown())![0];
}
/** Confirms everything and freezes it on the page, as the user does. */
async function reviewed(folder: string) {
  const review = start(folder, "confirm"), address = await addressOf(review), study = openStudy(folder);
  confirmAll(study);
  const { fingerprint } = study.draft();
  await fetch(`${address}/freeze`, { method: "POST", headers: { Origin: new URL(address).origin }, body: new URLSearchParams({ fingerprint }) });
  return { ...await review.done, address, fingerprint };
}

test("the example runs from review to capture, and says at each step what stands", async (t) => {
  const { folder } = await inventedStudy(t);
  assert.deepEqual(await run(folder), { code: 0, shown: "7 questions and 7 chat checks: 0 confirmed, 0 to be changed, 14 to be reviewed.\nNext: confirm.\n" });
  assert.deepEqual(await run(folder, "capture"), { code: 1, shown: "Confirm and freeze the study first.\n" });

  const stopped = start(folder, "confirm"), gone = await addressOf(stopped);
  stopped.child.kill("SIGINT");
  await stopped.done;
  await assert.rejects(fetch(gone), "The page ends with the command");

  const { code, shown, address, fingerprint } = await reviewed(folder);
  assert.notEqual(new URL(address).pathname, new URL(gone).pathname, "Another key each time");
  assert.deepEqual([code, shown.includes(`Fingerprint: ${fingerprint}\nNext: capture.\n`)], [0, true], shown);

  const captured = /^Evidence captured at \S+: 5 found, 1 missed \(noise\), 1 unavailable \(old-rope\)\.$/m;
  assert.match((await run(folder, "capture")).shown, captured);
  assert.match((await run(folder)).shown, captured);
  assert.match((await run(folder, "capture")).shown, /and stays\. Asked today, the app gives another answer to 0 of 7 questions\.\n$/);
  assert.match((await run(folder, "confirm")).shown, /^The study is frozen\./);
});

test("nothing that the study or the app says is shown, whichever step fails, and nothing is kept of a capture that failed", async (t) => {
  const { folder, edit, editions, state, fetch: answer, close } = await inventedStudy(t), word = `planted-${randomUUID()}`, file = join(folder, "study.json");
  const quiet = async (step: string[], code: number, says: RegExp) => {
    const { shown, ...ended } = await run(folder, ...step);
    assert.deepEqual([ended.code, shown.includes("planted")], [code, false], shown);
    assert.match(shown, says);
  };
  edit(({ questions, chats, source }) => {
    for (const one of questions) { one.text += ` ${word}`; one.expects[0].fact += word; one.verified.data.note = word; if (one.sources[0]) one.sources[0].title += word; }
    for (const one of chats) one.text += word;
    source.app.name += word;
    source.budget.characters = 2000;
  });
  editions[0].entries[0].text += word;
  await quiet([], 0, /14 to be reviewed/);

  const good = readFileSync(file, "utf8");
  for (const bad of [good.replace(`"${word}"`, word), good.replace("{", `{"${word}":1,`), good.replace('"lookup"', `"${word}"`), word]) {
    writeFileSync(file, bad);
    for (const step of [[], ["confirm"]]) await quiet(step, 1, /^study\.json/);
  }
  writeFileSync(file, good);
  await quiet([word], 1, /^Use: /);
  await quiet([`--${word}`], 1, /^Use: /);

  const { code, shown } = await reviewed(folder);
  assert.deepEqual([code, shown.includes("planted")], [0, false], shown);
  const instead = (body: string, status = 200) => (request: Request) => request.url.endsWith("/_relay/call") ? new Response(body, { status, headers: { "Content-Type": "application/x-ndjson" } }) : answer(request);
  for (const [stand, says] of [
    [instead(`{"type":"error","message":"${word}"}\n`), /^The app refused when it was asked for its operations/],
    [instead(word, 500), /^The app refused/],
    [instead(word), /does not follow Relay's app protocol/],
    [instead(`{"type":"result","result":{"data":{"editions":[{"edition":"tessel-2","ready":true},{"edition":"tessel-0","ready":true}],"${word}":1}}}\n`), /^The app's answer to question load has no list/],
    [(request: Request) => { editions[0].entries[0].text += word; return answer(request); }, /changed while it was asked/],
  ] as Array<[typeof state.answer, RegExp]>) {
    state.answer = stand;
    await quiet(["capture"], 1, says);
  }
  assert.deepEqual([existsSync(join(folder, "captured.json"))], [false]);
  state.answer = answer;
  await quiet(["capture"], 0, /1 unavailable/);
  // An error that Relay does not expect, whose own text quotes the file.
  copyFileSync(join(folder, "captured.json"), join(folder, "whole.json"));
  writeFileSync(join(folder, "captured.json"), word);
  await quiet([], 1, /^The command failed\.\n$/);
  copyFileSync(join(folder, "whole.json"), join(folder, "captured.json"));
  close();
  await quiet(["capture"], 1, /^The app did not answer/);
});

test("scripted models answer the example without a permission, and the answers are graded and reported, with nothing private shown", async (t) => {
  const word = `planted-${randomUUID()}`, { folder, study } = await capturedStudy(t, ({ questions, source }) => {
    for (const one of questions) { one.text += ` ${word}`; one.expects[0].fact += word; one.verified.data.note = word; }
    source.app.name += word;
    source.budget.characters = 2000;
  });
  const quiet = async (code: number, says: RegExp, ...step: string[]) => {
    const { shown, ...ended } = await run(folder, ...step);
    assert.deepEqual([ended.code, shown.includes("planted")], [code, false], shown);
    assert.match(shown, says);
  };
  for (const step of [["answer", "script-text=4", "script-picture=3", "--max-usd", "5"], ["--max-usd=5"], ["answer", "--max-usd", "5"]]) await quiet(1, /^A study takes no --max-usd\. The user allows/, ...step);
  await quiet(1, /^Name each model once/, "answer", word);
  await quiet(1, /^One of these models is not known/, "answer", `${word}=7`);
  await quiet(1, /^Questions with pictures: 1\./, "answer", "script-text=7");
  await quiet(1, /^Plan a run first/, "answer");
  await quiet(1, /^There is no answer that waits/, "grade");
  await quiet(1, /^There is no run to report/, "report");
  assert.equal(study.runs().length, 0);
  await quiet(0, /^Next: answer, with each model/m);

  await quiet(0, /^Planned run 1: script-text gets 4 questions; script-picture gets 3 questions, 1 with pictures\.[\s\S]*21 answers\. Answered: 20\. Unavailable: 1\. Spent \$0\.0000\.\nGraded: 0 of 20 .*\nNext: grade, or for-ai to have an AI grade first\.\n$/, "answer", "script-text=4", "script-picture=3");
  await quiet(1, /has a state already/, "answer");
  await quiet(0, /^Next: grade, or for-ai to have an AI grade first\.$/m);

  const grading = start(folder, "grade"), address = await addressOf(grading), [graded] = openStudy(folder).runs();
  await quiet(1, /^Another command \(process \d+\) is at work on this study/, "report");
  const post = (id: string, form: Record<string, string>) => fetch(`${address}/${id}`, { method: "POST", headers: { Origin: new URL(address).origin }, body: new URLSearchParams(form) });
  for (const id of graded.grades().keys()) await post(id, { verdict: graded.plan.places.find((place) => place.id === id)!.arm === "A" ? "wrong" : "right" });
  for (const id of graded.grades().keys()) await (await post(id, { page: "right", conditions: "stated", unsupported: "0" })).text();
  const { code, shown } = await grading.done;
  assert.deepEqual([code, shown.includes("planted")], [0, false], shown);
  assert.match(shown, /Graded: 20 of 20 answers have a verdict, and 20 were checked against their sources\.\nNext: report\.\n$/);
  await quiet(0, /A, without a source: 0 good of 7 graded\.\nB, with what the app found: 6 good of 6 graded\.[\s\S]*From A to C: 7 gains, 0 regressions\./, "report");
  assert.match(readFileSync(join(folder, "report.html"), "utf8"), /planted/, "The report is for the user alone");
  await quiet(0, /^Next: report\.$/m);
});

test("an AI grades the example first and a person checks a part, with nothing private shown", async (t) => {
  const word = `planted-${randomUUID()}`, { folder } = await capturedStudy(t, ({ questions, source }) => {
    for (const one of questions) { one.text += ` ${word}`; one.expects[0].fact += word; one.verified.data.note = word; }
    source.app.name += word;
    source.budget.characters = 2000;
  });
  const quiet = async (code: number, says: RegExp, ...step: string[]) => {
    const { shown, ...ended } = await run(folder, ...step);
    assert.deepEqual([ended.code, shown.includes("planted")], [code, false], shown);
    assert.match(shown, says);
  };
  const grader = () => promisify(execFile)(process.execPath, ["--import", "tsx", fileURLToPath(new URL("../fixtures/memory-eval/handbook-grader.ts", import.meta.url)), folder], { cwd: checkout });
  await quiet(1, /^No answer waits for an AI\.\n$/, "for-ai");
  await quiet(0, /or for-ai to have an AI grade first\.\n$/, "answer", "script-text=4", "script-picture=3");
  await quiet(0, /holds 20 answers for a verdict\.[\s\S]*\nNext: from-ai, with how many .* such as from-ai 10\.\n$/, "for-ai");
  assert.match(readFileSync(join(folder, "for-ai.json"), "utf8"), /planted/);
  await quiet(0, /\nNext: from-ai, once the AI has written from-ai\.json\.\n$/);
  await quiet(1, /^There is no from-ai\.json/, "from-ai", "10");
  for (const bad of [word, JSON.stringify({ [word]: 1 }), JSON.stringify({ batch: word, model: word, answers: [word] })]) {
    writeFileSync(join(folder, "from-ai.json"), bad);
    await quiet(1, /^from-ai\.json: .* Nothing of it was kept\.\n$/, "from-ai", "10");
  }
  await quiet(1, /^Use: /, "from-ai", word);
  await grader();
  await quiet(1, /^Say how many/, "from-ai");
  await quiet(0, /^Kept 20 verdicts of the AI\. A person checks 2 that it was unsure of and 10 others at random\.\nNext: for-ai, since 20 answers wait for an AI to look at the sources; and grade, where 12 answers wait for a person\.\n$/, "from-ai", "10");
  await quiet(0, /holds 20 answers for a look at the sources\.[\s\S]*\nNext: from-ai\.\n$/, "for-ai");
  await grader();
  await quiet(0, /^Kept for 20 answers .*\nNext: grade, where 12 answers wait for a person\.\n$/, "from-ai");

  const grading = start(folder, "grade"), address = await addressOf(grading);
  for (const { id } of openStudy(folder).ai.spotChecks()) await fetch(`${address}/${id}`, { method: "POST", headers: { Origin: new URL(address).origin }, body: new URLSearchParams({ verdict: "right" }) }).then((answer) => answer.text());
  const { code, shown } = await grading.done;
  assert.deepEqual([code, shown.includes("planted")], [0, false], shown);
  assert.match(shown, /Verdicts that count: 8 by an AI, 12 by a person\. Checked against their sources: 20 by an AI, 0 by a person\.\nNext: report\.\n$/);
  await quiet(1, /^There is no answer that waits for a person\. Next: report\.\n$/, "grade");
  await quiet(0, /Verdicts that count: 8 by an AI, 12 by a person\./, "report");
  assert.match(readFileSync(join(folder, "report.html"), "utf8"), /Graded by AI, spot-checked by you/);
});

// These start many agents. They stand here, one after the other, so as not to take the computer from the tests beside this file that measure time.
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
      return JSON.stringify(rest).replace(/<sources>.*<\/sources>/, "").replace(/,\{"type":"(image|input_image|image_url)".*?(\}\}|"\})(?=[\],])/g, "").replace(/"content":\[\{"type":"text","text":("(?:[^"\\]|\\.)*")\}\]/g, '"content":$1').replace(/,"cache_control":\{"type":"ephemeral"\}/g, "");
    });
    assert.equal(requests.length, id === "old-rope" ? 2 : 3, id);
    assert.equal(new Set(bodies).size, 1, `${id} at ${mode}`);
    assert.ok(requests.every(({ body }) => !body.tools?.length && (body.messages ?? body.input).filter(({ role }: { role: string }) => role === "user").length === 1));
    assert.equal(new Set(requests.map(({ body }) => /<sources>.*<\/sources>/.exec(JSON.stringify(body))![0])).size > 1, true);
    assert.doesNotMatch(JSON.stringify(requests), /relay_memory|relay_state|The handbook does not say how loud|captured|verified|"arm"/);
    for (const arm of arms) assert.equal(run.plan.places.find((one) => one.question === id && one.arm === arm)!.model, model);
    assert.ok(requests.every(({ body }) => (body.max_tokens ?? body.max_output_tokens) === { deepseek: 64_000, anthropic: 8192, openai: 8192 }[mode as LiveMode]), `The length of an answer at ${mode}`);
    seen.add(mode);
  }
  assert.equal(seen.size, 3, "All three wire formats");
  assert.equal(run.plan.places.find(({ question }) => question === "drum")!.model, "deepseek-flash", "The question with a picture");
  for (const { id, question, arm } of run.plan.places) {
    const { state, delivered } = outcomes.get(id)!;
    assert.deepEqual([state, delivered?.text, delivered?.pictures], question === "old-rope" && arm === "B" ? ["unavailable", undefined, undefined]
      : ["answered", arm === "A" ? undefined : "whole", arm === "A" ? undefined : question === "drum" ? { same: 1, changed: 0, of: 1 } : { same: 0, changed: 0, of: 0 }], `${question} ${arm}`);
  }
  assert.equal(run.permission(at).why, "over");
});

test("an answer that was cut is told from a whole one at each provider", async (t) => {
  const base = place(t);
  for (const provider of Object.keys(models) as LiveMode[]) await Promise.all([false, true].map(async (short) => {
    const { connection } = wires(() => ({ text: "Half an ans" })), folder = join(base, `${provider}-${short}`);
    const answer = await askBare({ provider, model: models[provider], folder, connection: { send: async (...request) => short ? cut(await connection.send(...request)) : connection.send(...request) } }, "Which?", [], AbortSignal.timeout(60_000));
    assert.deepEqual(answer, { text: "Half an ans", cut: short }, provider);
  }));
  assert.deepEqual(readdirSync(base), [], "Each takes its folder with it");
});

test("a run stops at the first request that is turned away for the whole account, and a later start asks for all that is left", async (t) => {
  const { study, reopen } = await capturedStudy(t), { connection } = wires(() => ({ text: "An answer." }));
  let sent = 0, away = true;
  const models = paidAt({ ...connection, send: async (...request) => { sent++; return away ? Response.json({ error: { type: "rate_limit_error", message: "planted" } }, { status: 429, headers: { "retry-after": "0" } }) : connection.send(...request); } });
  const run = planned(study, models, ["claude-sonnet-5-6=7"]), open = run.plan.places.filter(({ content }) => content).length;
  allow(run, models, 20);
  await answerAll(study, run, models);
  // One for each of the four that are asked at once. The agent program tries none a second time.
  assert.ok(sent >= 1 && sent <= 4, String(sent));
  assert.ok([...run.outcomes().values()].every(({ state, usd }) => ["not run", "unavailable"].includes(state) && !usd));
  assert.match(run.halted()!, /^Claude answered with 429: /);
  away = false;
  const later = reopen().runs()[0];
  await answerAll(study, later, models);
  assert.equal([...later.outcomes().values()].filter(({ state }) => state === "answered").length, open);
  assert.equal(later.permissions().length, 1, "Without another Allow");
});

test("the command says who turned it away and with what status, and not in the words of the provider", async (t) => {
  const { folder } = await capturedStudy(t), away = fileURLToPath(new URL("../fixtures/study-turned-away.ts", import.meta.url));
  const { stdout, stderr } = await promisify(execFile)(process.execPath, ["--import", "tsx", away, "--study", folder, "answer", "script-away=7"], { cwd: checkout });
  assert.match(stdout, /\nClaude answered with 402: the account has no balance\.\nThe run stopped\. When that is put right, the step answer goes on with it, without another permission\.\n$/);
  assert.doesNotMatch(stdout + stderr, /planted/);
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
  // The rest of a request has the name of a folder, which each command makes anew.
  const prompts = sent.map((body) => JSON.stringify(JSON.parse(body).messages.find(({ role }: { role: string }) => role === "user")));
  assert.deepEqual([sent.length, new Set(prompts).size], [16, new Set(rest.map(({ content }) => content)).size], "Nothing is asked twice");
  for (const id of killed) assert.equal(run.outcomes().get(id)!.state, "broken off");
  assert.ok(spent(run) <= 20);
  const report = studyReport(study, study.runs());
  for (const says of ["Broken off with the command", "Timed out", "The provider or the agent failed", "Cut short at the longest answer", "No text", "Unavailable"]) assert.ok(report.includes(says), says);
  assert.doesNotMatch(report, /planted/);
});
