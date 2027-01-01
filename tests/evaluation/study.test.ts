import assert from "node:assert/strict";
import { chmodSync, copyFileSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { join } from "node:path";
import test from "node:test";
import { openStudy } from "../../server/evaluation/index.ts";
import { takeEvidence } from "../../tools/memory-eval/app-source.ts";
import { confirmPage } from "../../tools/memory-eval/study-page.ts";
import { confirmAll, inventedStudy } from "../fixtures/invented-study.ts";

const icon = new URL("../../examples/room-layout/icon.png", import.meta.url);

test("an edit undoes the confirmation of what it changed and no other, and after the freeze changes nothing", async (t) => {
  const { folder, edit } = await inventedStudy(t), study = openStudy(folder);
  const open = () => [...study.draft().reviews].filter(([, { decision }]) => decision !== "confirmed").map(([id]) => id);
  confirmAll(study);
  const { stamp } = study.draft().reviews.get("load")!, { fingerprint: old } = study.draft();
  edit(({ questions, chats }) => { questions[0].expects[0].tolerance = 5; chats[0].text += " Today?"; });
  assert.deepEqual(open(), ["load", "chat-unnamed"]);
  copyFileSync(icon, join(folder, "drum.png"));
  assert.deepEqual(open(), ["load", "drum", "chat-unnamed"], "A picture belongs to its question");
  assert.throws(() => study.review("load", stamp, "confirmed"), /has changed since this page/);
  assert.throws(() => study.freeze(study.draft().fingerprint), /Not everything is confirmed/);
  confirmAll(study);
  assert.throws(() => study.freeze(old), /has changed since this page/);

  const frozen = study.freeze(study.draft().fingerprint), [name] = frozen.questions[2].verified.pictures, picture = study.picture(name);
  edit((all) => { all.questions.length = 1; all.source.budget.characters = 1; });
  rmSync(join(folder, "drum.png"));
  assert.deepEqual([openStudy(folder).frozen(), openStudy(folder).picture(name)], [JSON.parse(JSON.stringify(frozen)), picture]);
  assert.throws(() => study.review("load", stamp, "confirmed"), /is frozen/);

  const file = join(folder, "frozen", "1.json");
  writeFileSync(file, readFileSync(file, "utf8").replace("240 kg", "250 kg"));
  assert.throws(() => openStudy(folder).frozen(), /has been changed since the freeze/);
});

test("a study in a checkout, or one that other accounts can open, is refused", async (t) => {
  const { folder } = await inventedStudy(t), inside = join(folder, "study"), link = join(folder, "link");
  mkdirSync(inside, { mode: 0o700 });
  copyFileSync(join(folder, "study.json"), join(inside, "study.json"));
  const { folder: other } = await inventedStudy(t);
  rmSync(join(other, "study.json"));
  symlinkSync(join(inside, "study.json"), join(other, "study.json"));
  chmodSync(folder, 0o750);
  assert.throws(() => openStudy(folder), /Other accounts on this computer can open the study's folder\.$/);
  mkdirSync(join(folder, ".git"));
  symlinkSync(inside, link);
  for (const one of [folder, inside, link, other]) assert.throws(() => openStudy(one), /The study's folder lies in a Git checkout/);
});

test("a fault in study.json is named by its place, without what stands there", async (t) => {
  const { folder, edit } = await inventedStudy(t), study = openStudy(folder);
  const said = (change: (all: any) => void) => {
    const before = readFileSync(join(folder, "study.json"));
    edit(change);
    try { study.draft(); return "nothing"; } catch (error) { return (error as Error).message; } finally { writeFileSync(join(folder, "study.json"), before); }
  };
  assert.equal(said(({ questions }) => { questions[1].expects[0].value = "planted"; }), "study.json, question layers, expects 1, value: needs a number.");
  assert.equal(said(({ questions }) => { questions[1].id = "planted word"; }), "study.json, questions 2, id: needs an id of up to 40 letters without accents, digits, - or _.");
  assert.match(said(({ chats }) => { chats[0].planted = 1; }), /^study\.json, chat check chat-unnamed: has an unknown field\. Known: id, kind/);
  assert.match(said(({ source }) => { source.search.arguments.planted = "$planted"; }), /^study\.json, source, search, arguments: needs "\$question" as a value/);
  assert.match(said(({ questions, chats }) => { chats[0].id = questions[0].id; }), /has the id load twice/);
  assert.match(said(({ questions }) => { questions[2].verified.pictures = ["../planted.png"]; }), /question drum, verified, pictures 1: needs the name of a PNG file in the study's folder/);
});

/** A study that is confirmed and frozen, after a change to its draft. */
async function frozenStudy(t: Parameters<typeof inventedStudy>[0], change: (all: any) => void = () => {}) {
  const invented = await inventedStudy(t), study = openStudy(invented.folder);
  invented.edit(change);
  confirmAll(study);
  return { ...invented, study, frozen: study.freeze(study.draft().fingerprint) };
}

test("the evidence keeps misses, whole passages within the budget, pictures, and what the app no longer has", async (t) => {
  const { study, frozen, editions } = await frozenStudy(t), { app, taken } = await takeEvidence(frozen);
  study.keep(app, taken);
  const { questions, app: { revisions, index } } = study.captured()!, of = (id: string) => questions.find((one) => one.id === id)!;
  assert.deepEqual([revisions, index], [["tessel-1", "tessel-2"], "not reported by the app"], "Not one that cannot be searched");
  assert.deepEqual(questions.filter(({ state }) => state !== "found").map(({ id, state }) => [id, state]), [["noise", "missed"], ["old-rope", "unavailable"]]);
  const noise = of("noise"), load = of("load"), drum = of("drum");
  assert.ok(noise.state === "missed" && load.state === "found" && drum.state === "found");
  assert.deepEqual(noise.evidence, { data: { results: [] }, pictures: [] });
  assert.deepEqual(load.search, { operation: "handbook.find", arguments: { text: frozen.questions[0].text } });
  // The first passages of the whole answer, as they came, and one more would not fit.
  const whole = (load.answer.data as { results: object[] }).results, chosen = (load.evidence.data as { results: object[] }).results;
  assert.deepEqual(chosen, whole.slice(0, chosen.length));
  assert.equal(load.leftOut.passages, whole.length - chosen.length);
  assert.ok(chosen.length && JSON.stringify({ results: chosen }).length <= 600 && JSON.stringify({ results: whole.slice(0, chosen.length + 1) }).length > 600);
  assert.deepEqual(drum.pictures, [{ operation: "handbook.sheet", arguments: { edition: "tessel-2", entry: "drum" } }], "The edition stands around the entry");
  assert.deepEqual(study.picture(drum.evidence.pictures[0]), readFileSync(new URL("../fixtures/memory-eval/handbook-study/drum.png", import.meta.url)));

  assert.deepEqual(study.differing((await takeEvidence(frozen)).taken), []);
  editions[0].entries[2].text += " Seen from the side.";
  assert.deepEqual(study.differing((await takeEvidence(frozen)).taken), questions.filter((one) => JSON.stringify(one).includes("Figure 4")).map(({ id }) => id));
  assert.throws(() => study.keep(app, taken), "It is kept once");
});

test("nothing is kept when the app's answers or revisions change while it is asked, or verified material is over the budget", async (t) => {
  const { frozen, editions, state, fetch } = await frozenStudy(t);
  const changing = (after: number, change: () => void) => {
    let calls = 0;
    state.answer = (request) => {
      if (request.url.endsWith("/_relay/call") && ++calls === after) change();
      return fetch(request);
    };
  };
  // The first answer to the first question, and one after the last time each was asked.
  changing(3, () => { editions[0].entries[0].text += " Changed."; });
  await assert.rejects(takeEvidence(frozen), /changed while it was asked\. Nothing was kept/);
  let last = 0;
  state.answer = (request) => { if (request.url.endsWith("/_relay/call")) last++; return fetch(request); };
  await takeEvidence(frozen);
  changing(last, () => { editions.pop(); editions.pop(); });
  await assert.rejects(takeEvidence(frozen), /changed while it was asked/);

  await assert.rejects(frozenStudy(t, ({ source }) => { source.budget.pictures = 0; }), /over the budget in: drum\./);
});

test("the page takes decisions on what it showed, only from itself, and the freeze ends it", async (t) => {
  const { folder, edit } = await inventedStudy(t), study = openStudy(folder), page = await confirmPage(study), { origin } = new URL(page.address);
  t.after(page.close);
  const get = async (path = "", headers = {}) => { const answer = await fetch(page.address + path, { headers }); return { status: answer.status, cache: answer.headers.get("cache-control"), text: await answer.text() }; };
  const post = (path: string, body: Record<string, string>, headers: Record<string, string> = { Origin: origin }) => fetch(page.address + path, { method: "POST", body: new URLSearchParams(body), headers, redirect: "manual" });
  const shown = (text: string, name: string) => new RegExp(`name="${name}" value="([0-9a-f]+)"`).exec(text)![1];

  const torque = await get("/items/torque");
  assert.match(torque.text, /77\.7 Nm to 79\.3 Nm/);
  assert.deepEqual([torque.cache, /<title>(.*)<\/title>/.exec(torque.text)![1]], ["no-store", "Relay study"]);
  const drum = await get("/items/drum"), [, picture] = /src="[^"]*(\/pictures\/[^"]+)"/.exec(drum.text)!;
  assert.equal((await get(picture)).status, 200);
  const stamp = shown(torque.text, "stamp"), decision = "confirmed";
  assert.equal((await fetch(`${origin}/`)).status, 404, "Without the key");
  const renamed = await new Promise((resolve) => { request(page.address, { headers: { Host: "elsewhere.test" } }, (answer) => { answer.resume(); resolve(answer.statusCode); }).end(); });
  assert.equal(renamed, 403, "By a name of another site");
  for (const headers of [{}, { Origin: "http://elsewhere.test" }, { Origin: "null" }] as Array<Record<string, string>>) assert.equal((await post("/items/torque", { stamp, decision }, headers)).status, 403);
  assert.equal(study.draft().reviews.get("torque")!.decision, null);

  edit(({ questions }) => { questions[3].text += " Round it."; questions[0].expects.push({ fact: "Wear", value: 6.674e-11, tolerance: 1e-14 }); });
  assert.match((await get("/items/load")).text, /0\.00000000006673 to 0\.00000000006675/);
  const late = await post("/items/torque", { stamp, decision });
  assert.deepEqual([late.status, /has changed since this page/.test(await late.text())], [409, true]);
  for (const [id] of study.draft().reviews) {
    const answer = await post(`/items/${id}`, { stamp: shown((await get(`/items/${id}`)).text, "stamp"), decision: id === "noise" ? "needs a change" : decision });
    assert.equal(answer.status, 303);
  }
  assert.match((await get()).text, /You can freeze the study once everything is confirmed/);
  await post("/items/noise", { stamp: shown((await get("/items/noise")).text, "stamp"), decision });
  const fingerprint = shown((await get()).text, "fingerprint"), done = await (await post("/freeze", { fingerprint })).text();
  assert.ok(done.includes(fingerprint));
  assert.equal((await page.frozen).fingerprint, fingerprint);
  assert.deepEqual(readdirSync(folder).filter((name) => name.endsWith(".new")), []);
});
