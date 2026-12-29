import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { openStudy } from "../../server/evaluation/index.ts";
import { checkout } from "../fixtures/builds.ts";
import { confirmAll, inventedStudy } from "../fixtures/invented-study.ts";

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
