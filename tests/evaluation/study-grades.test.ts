import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { arms, type ChatRun, counted, type StudyModels, type StudyRun, studyResult, verdicts } from "../../server/evaluation/index.ts";
import { gradePage } from "../../tools/memory-eval/study-page.ts";
import { runCounts, studyReport } from "../../tools/memory-eval/study-report.ts";
import { allow, askFor, askInChat, capturedStudy, confirmAll, paidAt, planned, plannedChats } from "../fixtures/invented-study.ts";
import { forAi, giveBack, graded } from "../fixtures/memory-eval/handbook-grader.ts";
import { wires } from "../fixtures/wire.ts";

const press = (address: string, path: string, form: Record<string, string>) =>
  fetch(`${address}${path}`, { method: "POST", redirect: "manual", headers: { Origin: new URL(address).origin }, body: new URLSearchParams(form) });
/** Without its style, and its address, which is random. */
const page = async (address: string) => (await (await fetch(address)).text()).replace(/<style>[\s\S]*<\/style>/, "").replaceAll(new URL(address).pathname, "");
const passFile = (folder: string, n: number) => join(folder, "ai-grades", `${n}.json`);
const kept = (folder: string, n = 1) => JSON.parse(readFileSync(passFile(folder, n), "utf8"));

/** The example with a run of paired answers and one of chats: 20 answers and 7, each of which cites something. */
async function answeredStudy(t: TestContext) {
  const all = await capturedStudy(t), { connection } = wires(() => ({ text: "ok" })), models: StudyModels = { ...paidAt(connection), free: { "script-a": { provider: "anthropic", connection } } };
  const run = planned(all.study, models);
  allow(run, models, 50);
  for (const { id, question, content } of run.plan.places) if (content) {
    await askFor(run, models, id);
    run.finish(id, { state: question === "load" ? "cut short" : "answered", text: `It is so for ${question} [1].\n\nSources:\n[1] Handbook, sheet 9` });
  }
  const chats = await plannedChats(all.study, models, ["script-a"]);
  for (const { id, question, model } of chats.plan.places) {
    await askInChat(chats.connect(models, id), model, "Hello");
    chats.finish(id, { state: "answered", text: `It is so for ${question} [1].\n\nSources:\n[1] Handbook, sheet 9`, calls: [{ tool: "app_call", input: { appId: "handbook", operation: "handbook.find", arguments: { text: "planted query" } }, output: { data: {} }, reached: { text: "whole", passages: { sent: 1, of: 1 }, pictures: { same: 0, changed: 0, of: 0 } } }] });
  }
  return { ...all, models, run, chats };
}
/** Lets the scripted grader do the pass that waits. */
function aiPass({ study, folder }: Awaited<ReturnType<typeof answeredStudy>>, others?: number, verdict?: (id: string) => string) {
  study.ai.give();
  giveBack(folder, graded(folder, verdict));
  return study.ai.take(others);
}
const answersOf = (...runs: Array<StudyRun | ChatRun>) => runs.flatMap((run) => [...run.grades().keys()]).sort();

test("the file for the AI shows of every answer what the page shows a person, and nothing that tells where it is from", async (t) => {
  const all = await answeredStudy(t), { folder, study, run, chats } = all;
  assert.deepEqual(study.ai.waiting(), { pass: "verdict", answers: 27, given: false });
  study.ai.give();
  assert.equal(statSync(join(folder, "for-ai.json")).mode & 0o777, 0o600);
  const file = readFileSync(join(folder, "for-ai.json"), "utf8"), { answers, pass } = forAi(folder);
  assert.equal(pass, "verdict");
  assert.deepEqual(answers.map(({ id }) => id), answersOf(run, chats), "All runs in one row, in the order of random ids");
  assert.ok(answers.every(({ id }) => /^[0-9a-f]{16}$/.test(id)), "Of one length");
  assert.doesNotMatch(file, /deepseek|claude|anthropic|script-|commit|checkout|\barms?\b|consult|handbook\.find|planted|sheet 9|\[1\]|verified|Not allowed|"(kind|question|side|place|run|model|state|sources|heldOut|without|screen)":/i);
  for (const { id, ...shows } of answers) {
    const { question } = [...run.plan.places, ...chats.plan.places].find((place) => place.id === id)!, chat = question.startsWith("chat-");
    assert.deepEqual(Object.keys(shows), ["asked", "text", ...question === "chat-decision" ? ["decided"] : [], "expects", "answer", "cutShort"], "The same fields for every arm");
    assert.deepEqual([shows.asked, shows.answer, shows.cutShort], [chat ? "message" : "question", `It is so for ${question}.`, question === "load"]);
  }
  assert.match(JSON.stringify(answers.find(({ answer }) => answer.includes("chat-decision"))!.decided), /Boat lift/);

  // The AI is told to use the verdict that the report counts for a correct abstention, which is another one for a chat.
  assert.match(forAi(folder).how.join("\n"), /`asked` is "question", such an answer is always "abstained"[^.]*\. Where it is "message", it is "right" when `expects` accepts/);
  aiPass(all, 3, (id) => run.plan.places.some((place) => place.id === id && place.question === "noise") ? "abstained" : "right");
  const { arms: result } = studyResult(study.frozen()!.questions, run.plan, run.outcomes(), counted(run), study.captured()!);
  assert.deepEqual(arms.map((arm) => [result[arm].abstentions, result[arm].good]), [[{ right: 1, of: 1 }, 7], [{ right: 1, of: 1 }, 6], [{ right: 1, of: 1 }, 7]]);
  study.ai.give();
  const second = forAi(folder);
  assert.deepEqual([second.pass, second.answers.map(({ id }) => id)], ["support", answersOf(run, chats)], "Only once every answer has its verdict");
  assert.doesNotMatch(readFileSync(join(folder, "for-ai.json"), "utf8"), /deepseek|claude|anthropic|script-|commit|\barms?\b|"(kind|side|place|run|model|state|verdict|sure)":/i);
  for (const { id, question, arm } of run.plan.places.filter(({ content }) => content)) {
    const { answer, sources } = second.answers.find((one) => one.id === id)! as unknown as { answer: string; sources: { given: { pictures: string[] } | null; stands: unknown[] } };
    assert.match(answer, /\[1\][\s\S]*sheet 9/);
    assert.equal(sources.given === null, arm === "A");
    for (const name of sources.given?.pictures ?? []) assert.ok(existsSync(join(folder, "pictures-kept", name)));
    assert.deepEqual(sources.stands, study.frozen()!.questions.find((one) => one.id === question)!.sources);
  }
  assert.match(JSON.stringify(second.answers.find(({ asked }) => asked === "message")!.sources), /planted query/);
});

test("what the AI says is kept whole and once, or not at all, in words without what it wrote", async (t) => {
  const { folder, study } = await answeredStudy(t);
  assert.throws(() => study.ai.take(3), /no from-ai\.json/);
  study.ai.give();
  const good = { ...graded(folder), model: "script-grader[1m]" }, change = (index: number, to: object) => ({ ...good, answers: good.answers.map((one, at) => at === index ? { ...one, ...to } : one) });
  for (const [said, says] of [
    [change(4, { id: "planted" }), /entry 5 has an id that is not in/], [change(4, { id: good.answers[0].id }), /entry 5 has an id that stood there before/],
    [{ ...good, answers: good.answers.slice(2) }, /2 of 27 answers have no entry/], [change(4, { verdict: "planted" }), /entry 5 has a value/], [change(4, { sure: "planted" }), /entry 5 has a value/],
    [change(4, { planted: 1 }), /entry 5 needs id, verdict, sure, and nothing else/], [{ ...good, model: "planted by me" }, /model needs/], [{ ...good, model: undefined }, /needs batch, model/], [{ ...good, batch: "planted" }, /does not belong/], [["planted"], /needs batch/],
  ] as Array<[unknown, RegExp]>) {
    giveBack(folder, said);
    assert.throws(() => study.ai.take(3), (error: Error) => says.test(error.message) && !error.message.includes("planted"), String(says));
  }
  writeFileSync(join(folder, "from-ai.json"), "{planted");
  assert.throws(() => study.ai.take(3), /: it is not valid JSON\. Nothing of it was kept\.$/);
  giveBack(folder, good);
  assert.throws(() => study.ai.take(), /Say how many/);
  assert.deepEqual([study.ai.passes(), existsSync(passFile(folder, 1))], [[], false], "Nothing was kept of any of them");

  study.ai.take(3);
  const before = readFileSync(passFile(folder, 1), "utf8");
  assert.deepEqual([statSync(passFile(folder, 1)).mode & 0o777, statSync(join(folder, "ai-grades")).mode & 0o777, existsSync(join(folder, "from-ai.json"))], [0o600, 0o700, false]);
  giveBack(folder, good);
  assert.throws(() => study.ai.take(9), /does not belong/, "A second time");
  for (const run of ["1", "2"]) assert.deepEqual(readdirSync(join(folder, "runs", run, "grades")), [], "Nothing stands with a person's grades");
  study.ai.give();
  const support = graded(folder), [first] = support.answers;
  for (const wrong of [{ page: "planted" }, { conditions: "right" }, { unsupported: -1 }, { unsupported: "1" }]) {
    giveBack(folder, { ...support, answers: [{ ...first, ...wrong }, ...support.answers.slice(1)] });
    assert.throws(() => study.ai.take(), /entry 1 has a value/);
  }
  giveBack(folder, support);
  study.ai.take();
  assert.equal(readFileSync(passFile(folder, 1), "utf8"), before);
  assert.deepEqual([study.ai.waiting(), study.ai.passes().map(({ pass, model }) => [pass, model])], [undefined, [["verdict", "script-grader[1m]"], ["support", "script-grader"]]]);
  assert.throws(() => study.ai.give(), /No answer waits for an AI/);
});

test("the check list holds all that the AI was unsure of and as many others as asked, which its seed gives again", async (t) => {
  const all = await answeredStudy(t), { folder, reopen } = all;
  aiPass(all, 5);
  const { seed, others, grades } = kept(folder) as { seed: string; others: number; grades: Array<{ place: string; sure: boolean; check?: string }> }, on = (why?: string) => grades.filter(({ check }) => check === why).map(({ place }) => place).sort();
  assert.deepEqual([on("unsure"), others], [grades.filter(({ sure }) => !sure).map(({ place }) => place), 5]);
  const order = (id: string) => createHash("sha256").update(seed + id).digest("hex");
  assert.deepEqual(on("random"), grades.filter(({ sure }) => sure).map(({ place }) => place).sort((a, b) => order(a) < order(b) ? -1 : 1).slice(0, 5).sort());
  assert.deepEqual(reopen().ai.spotChecks().map(({ id }) => id).sort(), [...on("unsure"), ...on("random")].sort(), "It stays over a restart");
});

test("a person sees only the check list, of all runs in one row, for a verdict alone, and nothing of what the AI said", async (t) => {
  const all = await answeredStudy(t), { study, run, chats } = all;
  aiPass(all, 25, (id) => verdicts[Number.parseInt(id[0], 16) % 4]);
  const checks = study.ai.spotChecks(), { address, graded: over, close } = await gradePage(study), ids = checks.map(({ id }) => id).sort(), seen: string[] = [];
  t.after(close);
  assert.equal(checks.length, 27, "No more than there are");
  for (const id of ids) {
    const text = await page(address);
    assert.match(text, new RegExp(`/${id}"`), "In the order of random ids");
    seen.push(text);
    assert.equal((await press(address, `/${id}`, { page: "right", conditions: "none", unsupported: "0" })).status, 404, "Not the sources");
    assert.equal((await press(address, `/${id}`, { verdict: "right" })).status, 303);
  }
  assert.equal((await press(address, `/${ids[0]}`, { verdict: "wrong" })).status, 409, "A verdict stays");
  assert.match(await page(address), /All answers are graded/);
  await over;
  // Without what is the answer's own, every page is the same, whichever run it is of and why ever it is there.
  const bare = seen.map((text) => text.replace(/<article>[\s\S]*<\/article>/, "").replace(/[0-9a-f]{16}/, "").replace(/\d+ of 27 done/, ""));
  assert.equal(new Set(bare).size, 1);
  for (const text of seen) assert.match(text, /<article><section><h2>(Question|Message)<\/h2><blockquote>[^<]*<\/blockquote>(<p>Decided before [^<]*<\/p>)?<\/section><section><h2>A right answer says<\/h2><ul class="plain">.*<\/ul><\/section><section><h2>Answer<\/h2><p class="given">[^<]*<\/p>(<p><strong>It was cut off at the longest answer\.<\/strong><\/p>)?<\/section><\/article>/);
  for (const text of seen) assert.doesNotMatch(text, /unsure|random|\bAI\b|script-|deepseek|claude|\[1\]|sheet 9|planted|What the model was given/i);
  assert.ok([...run.grades().values(), ...chats.grades().values()].every(({ verdict, support }) => verdict === "right" && !support));
});

test("a post for an answer that is not on the check list is refused", async (t) => {
  const all = await answeredStudy(t), { study, run, chats } = all;
  aiPass(all, 1);
  const { address, close } = await gradePage(study), on = new Set(study.ai.spotChecks().map(({ id }) => id)), other = answersOf(run, chats).find((id) => !on.has(id))!;
  t.after(close);
  assert.equal(on.size, 3);
  assert.equal((await press(address, `/${other}`, { verdict: "right" })).status, 404);
  assert.ok(answersOf(run, chats).every((id) => !(run.grades().get(id) ?? chats.grades().get(id))!.verdict));
});

test("a person's verdict counts before the AI's, and the report and the counts say whose is whose and where they differ", async (t) => {
  const all = await answeredStudy(t), { study, run, chats } = all;
  aiPass(all, 4, () => "right");
  const report = () => studyReport(study, study.runs(), study.chatRuns());
  assert.match(report(), /Graded by AI\. The check by you is not over/);
  aiPass(all);
  const checks = study.ai.spotChecks(), [unsure, random] = (["unsure", "random"] as const).map((one) => checks.filter(({ why }) => why === one));
  // They differ on one that the AI was unsure of and on one of the others.
  for (const { run, id } of checks) run.grade(id, { verdict: [unsure[0].id, random[0].id].includes(id) ? "wrong" : "right" });
  for (const one of [unsure[0], random[0]]) {
    assert.deepEqual([one.run.grades().get(one.id), one.run.aiGrades().get(one.id)!.aiVerdict!.verdict, counted(one.run).get(one.id)!.verdict, counted(one.run).get(one.id)!.verdictBy], [{ verdict: "wrong" }, "right", "wrong", "person"], "Both are kept");
  }
  const whole = [...counted(run).values(), ...counted(chats).values()];
  assert.deepEqual([whole.filter(({ verdictBy }) => verdictBy === "person").length, whole.filter(({ verdictBy }) => verdictBy === "ai").length, whole.filter(({ supportBy }) => supportBy === "ai").length], [6, 21, 27]);
  const { arms: result } = studyResult(study.frozen()!.questions, run.plan, run.outcomes(), counted(run), study.captured()!);
  assert.equal(arms.reduce((sum, arm) => sum + verdicts.reduce((all, name) => all + result[arm].verdicts[name], 0), 0), 20);

  const text = report(), says = (one: string) => assert.ok(text.includes(one), one);
  assert.ok(text.indexOf("Graded by AI, spot-checked by you") < text.indexOf("What was asked, and of what"), "At its head");
  says("Of 27 answers the AI graded 27, and you looked at 6. Where both of you did, your verdict counts. No person checked the other 21.");
  for (const row of ["Picked at random by the code, of those that the AI was sure of</th><td>4</td><td>4</td><td><strong>3</strong> of 4</td><td>1 of 4", "The AI was unsure</th><td>2</td><td>2</td><td><strong>1</strong> of 2</td><td>1 of 2", "Together</th><td>6</td><td>6</td><td><strong>4</strong> of 6</td><td>2 of 6"]) says(row);
  assert.equal(text.match(/>Right<\/span><\/td><td>.*?>Wrong<\/span><\/td><td>(Picked at random|The AI was unsure)<\/td>/g)!.length, 2);
  says("The AI alone judged these, in 27 answers. No person checked that.");
  says("script-grader");
  says("The AI is of the same family as script-a, whose answers it graded");
  assert.equal(text.match(/ (Right|Wrong), says you/g)!.length, 6);
  assert.equal(text.match(/ (Right|Wrong), says the AI/g)!.length, 21);
  assert.doesNotMatch(text, /A person graded the answers/);
  const by = (one: StudyRun | ChatRun, who: string) => [...counted(one).values()].filter(({ verdictBy }) => verdictBy === who).length;
  for (const one of [run, chats]) assert.ok(runCounts(one).endsWith(`Verdicts that count: ${by(one, "ai")} by an AI, ${by(one, "person")} by a person. Checked against their sources: ${one === run ? 20 : 7} by an AI, 0 by a person.`));
});

test("a corrected fact asks the AI again for its answers alone, with a check list of their own beside the first", async (t) => {
  const all = await answeredStudy(t), { folder, study, run, edit } = all;
  aiPass(all, 27);
  aiPass(all);
  const answersTo = run.plan.places.filter(({ question }) => question === "load").map(({ id }) => id).sort(), [judged, ...open] = answersTo, before = [1, 2].map((n) => readFileSync(passFile(folder, n), "utf8"));
  run.grade(judged, { verdict: "wrong" });
  const report = () => studyReport(study, study.runs(), study.chatRuns());
  assert.doesNotMatch(report(), /corrected later/);
  edit(({ questions }) => { questions[0].expects[0].value = 220; });
  confirmAll(study);
  study.freeze(study.draft().fingerprint);
  assert.deepEqual(study.ai.waiting(), { pass: "verdict", answers: 3, given: false });
  assert.deepEqual([study.ai.spotChecks().filter(({ id }) => id === judged).length, study.ai.spotChecks().filter(({ id }) => open.includes(id)).length], [1, 0], "What was checked stays, and what was not is asked by the new facts");
  study.ai.give();
  assert.deepEqual([forAi(folder).answers.map(({ id }) => id), study.ai.waiting()!.given], [answersTo, true]);
  aiPass(all, 1, () => "partly");
  aiPass(all);
  assert.deepEqual([1, 2].map((n) => readFileSync(passFile(folder, n), "utf8")), before);
  assert.deepEqual([run.aiGrades(1).get(judged)!.aiVerdict!.verdict, run.aiGrades(2).get(judged)!.aiVerdict!.verdict, counted(run, 1).get(judged)!.verdict, counted(run, 2).get(judged)!.verdict], ["right", "partly", "wrong", "partly"]);
  assert.equal(study.ai.spotChecks().filter(({ id, person }) => answersTo.includes(id) && !person).length, 3, "Two that it was unsure of and one more");
  assert.match(report(), /1 check here was by facts that were corrected later, so an answer can count twice\.[\s\S]*>Wrong<\/span><\/td><td>[^<]*, by the facts before their correction<\/td>/);
});

test("an AI grades only what a person has not, and a study without one says nothing of an AI", async (t) => {
  const { study, run, chats, reopen } = await answeredStudy(t);
  const said = () => studyReport(study, study.runs(), study.chatRuns()) + [run, chats].map((one) => runCounts(one)).join();
  assert.doesNotMatch(said(), /\bAI\b/);
  study.ai.give();
  assert.equal(study.ai.waiting()!.given, true);
  for (const [id] of run.grades()) run.grade(id, { verdict: "right" });
  assert.deepEqual(study.ai.waiting(), { pass: "verdict", answers: 7, given: false }, "What was written for it holds no more");
  for (const [id] of run.grades()) run.grade(id, { support: { page: "right", conditions: "stated", unsupported: 0 } });
  assert.match(said(), /A person graded the answers without seeing which was which\./);
  assert.doesNotMatch(said(), /\bAI\b|says you/);
  for (const [id] of chats.grades()) chats.grade(id, { verdict: "right" });
  assert.equal(reopen().ai.waiting(), undefined, "Nor does it look at the sources where a person gave every verdict");
});
