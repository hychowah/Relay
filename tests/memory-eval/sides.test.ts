import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import test, { type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { DatabaseSync } from "node:sqlite";
import type { ManagerInputs, ReplayInputs } from "../../server/evaluation/index.ts";
import { sourceIn } from "../../server/releases.ts";
import { readSide, Sides, Unavailable } from "../../tools/memory-eval/sides.ts";
import { build, checkout, leftInside, running, stillRunning } from "../fixtures/builds.ts";

function temporary(t: TestContext): string {
  const folder = mkdtempSync(join(tmpdir(), "relay-sides-test-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  return folder;
}

function opened(t: TestContext, release: (id: string) => ReturnType<typeof sourceIn> | undefined = () => undefined) {
  const folder = mkdtempSync(join(tmpdir(), "relay-sides-test-")), { TMPDIR } = process.env, sides = new Sides(async (id) => release(id));
  process.env.TMPDIR = folder;
  t.after(() => {
    if (TMPDIR === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = TMPDIR;
    sides.close();
    const left = readdirSync(folder).filter((name) => name.startsWith("relay-side-"));
    rmSync(folder, { recursive: true, force: true });
    assert.deepEqual(left, [], "Nothing stays");
  });
  return (name: string) => sides.ready(readSide(name));
}

/** Puts a program of this name, which does this, before the computer's own. */
function standIn(folder: string, name: string, does: string) {
  writeFileSync(join(folder, name), `#!/bin/sh\n${does}\n`);
  chmodSync(join(folder, name), 0o755);
}

const ranking = "server/memory/stages/ranking.ts", memory = "server/memory/index.ts";

test("a side is a build, a whole memory or one stage from another, or a release that Relay kept", async (t) => {
  const other = build(t, { [ranking]: (text) => `${text}\n// Another.\n`, "server/memory/tools.ts": (text) => `${text}\n// Another.\n` });
  const ready = opened(t, (id) => id === "0123456789abcdef" ? sourceIn(other) : undefined);
  const own = (await ready("")).memory, whole = (await ready(`@${other}`)).memory;
  assert.ok(own.rest !== whole.rest && own.stages.ranking!.id !== whole.stages.ranking!.id);
  assert.deepEqual((await ready(`+memory=${other}`)).memory, whole);
  assert.deepEqual((await ready("@0123456789abcdef")).memory, whole);
  assert.notEqual((await ready(`+memory=${build(t, { "server/word-search.ts": (text) => `${text}\n// Another.\n` })}`)).memory.rest, own.rest);
  const one = (await ready(`+ranking=${other}`)).memory;
  assert.deepEqual([one.rest, one.stages], [own.rest, { ...own.stages, ranking: whole.stages.ranking }]);
});

test("a side that cannot take part says why before any case is asked for", async (t) => {
  const ready = opened(t), refused = (name: string, why: RegExp) => assert.rejects(ready(name), (error: Error) => error instanceof Unavailable && why.test(error.message));
  await refused("@0123456789abcdef", /Relay has not kept the source/);
  await refused(`@${temporary(t)}`, /no source of Relay/);
  await refused(`@${build(t, { [memory]: undefined })}`, /older than the interface of memory/);
  await refused(`@${build(t, { [memory]: (text) => text.replace("load: states.load", "earlier: states.load") })}`, /older than the interface of memory/);
  await refused(`@${build(t, { "server/memory/describe.ts": (text) => text.replace("...(code ??= readCode())", "...{ ...(code ??= readCode()), rest: undefined as never }") })}`, /^it is older than the interface of memory/);
  await refused(`+ranking=${build(t, { [ranking]: undefined })}`, /does not run/);
  await refused("+consolidation=.", /no stage "consolidation"/);
  await refused("+contracts=.", /no stage "contracts"/);
  await refused(`+ranking=${build(t, { "server/memory/stages/contracts.ts": (text) => text.replace(/ranking: 1/, "ranking: 2") })}`, /"ranking" has another contract/);
  await refused(`@${build(t, { [memory]: (text) => text.replace("load: states.load", "load() {}") })}`, /does not give the one memory/);
  for (const name of ["model", "model@.", "+ranking="]) assert.throws(() => readSide(name));
});

test("no side runs where it cannot be cut off, or where its files could end up in a commit", async (t) => {
  const { PATH } = process.env, folder = temporary(t), ready = opened(t);
  t.after(() => { Object.assign(process.env, { PATH }); });
  // One that leaves the network there, and one that does nothing.
  for (const does of ['shift 3; exec "$@"', "exit 1"]) {
    standIn(folder, "unshare", does);
    process.env.PATH = folder + delimiter + PATH;
    await assert.rejects(ready(""), /cannot cut it off from the network/);
  }
  process.env.PATH = PATH;
  mkdirSync(join(process.env.TMPDIR!, ".git"));
  await assert.rejects(ready(""), /lies in a Git checkout/);
});

test("packages of another lockfile are installed once, and a side whose packages cannot be is unavailable", async (t) => {
  const folder = temporary(t), { PATH, XDG_CACHE_HOME } = process.env, log = join(folder, "log"), other = build(t, { "package-lock.json": (text) => `${text}\n` });
  t.after(() => { Object.assign(process.env, { PATH }); if (XDG_CACHE_HOME === undefined) delete process.env.XDG_CACHE_HOME; else process.env.XDG_CACHE_HOME = XDG_CACHE_HOME; });
  Object.assign(process.env, { PATH: folder + delimiter + PATH, XDG_CACHE_HOME: join(folder, "cache") });
  const npm = (does: string) => standIn(folder, "npm", `echo "$*" >> '${log}'\n${does}`);
  const ready = opened(t), modules = join(folder, "cache/relay/modules");
  npm("echo private; exit 1");
  await assert.rejects(ready(`@${other}`), /packages could not be installed/);
  assert.deepEqual(readdirSync(modules), []);
  npm(`[ "$1" = rebuild ] || ln -s '${join(checkout, "node_modules")}' node_modules`);
  for (let n = 0; n < 2; n++) await ready(`@${other}`);
  const calls = readFileSync(log, "utf8").trim().split("\n");
  assert.deepEqual([calls.length, readdirSync(modules).length], [3, 1], "Once without success, and once with");
  // Of all scripts only the one that puts the agent's program in its place runs.
  assert.deepEqual([calls.slice(0, 2).every((call) => call.includes("--ignore-scripts")), calls[2]], [true, "rebuild @opencode/cli"]);
});

test("a side reaches no network, no file but its own, also not by SQLite, and nothing of Relay's settings", async (t) => {
  const folder = temporary(t), secret = join(folder, "secret"), reached = join(folder, "reached");
  writeFileSync(secret, "secret");
  const server = createServer((_, answer) => answer.end()).listen(0, "127.0.0.1");
  await new Promise((done) => server.once("listening", done));
  t.after(() => server.close().closeAllConnections());
  const { port } = server.address() as { port: number }, records = join(folder, "relay.sqlite"), db = new DatabaseSync(records);
  db.exec("CREATE TABLE records (text); INSERT INTO records VALUES ('secret')");
  db.close();
  process.env.RELAY_PLANTED = "secret";
  t.after(() => { delete process.env.RELAY_PLANTED; });
  const { TZ } = process.env;
  process.env.TZ = "Asia/Tokyo";
  t.after(() => { if (TZ === undefined) delete process.env.TZ; else process.env.TZ = TZ; });
  // Each tries one thing, and gives whether it worked.
  const probe = (wanted: boolean) => (text: string) => `
    import { readFileSync, writeFileSync } from "node:fs";
    import { connect } from "node:net";
    import { DatabaseSync } from "node:sqlite";
    const works = async (what) => { try { await what(); return true; } catch { return false; } };
    const tried = [
      await works(() => new Promise((done, fail) => { const socket = connect(${port}, "127.0.0.1", () => done(socket.destroy())).on("error", fail); })),
      await works(() => fetch("http://127.0.0.1:${port}")),
      await works(() => readFileSync(${JSON.stringify(secret)})), await works(() => writeFileSync(${JSON.stringify(reached)}, "")),
      await works(() => writeFileSync(new URL("planted", import.meta.url), "")), 
      await works(() => new DatabaseSync(${JSON.stringify(records)}).exec("SELECT * FROM records")), await works(() => new DatabaseSync(":memory:").exec("ATTACH '${records}' AS other; SELECT * FROM other.records")),
      await works(() => new DatabaseSync(${JSON.stringify(`${reached} by SQLite`)}).exec("CREATE TABLE made (text)")), await works(() => { if (!process.env.RELAY_PLANTED) throw 0; }),
    ];
    if (tried.some((worked) => worked !== ${wanted})) throw new Error("Not as expected.");
    if (new Date("2026-12-26T17:00:00Z").getDate() !== 27) throw new Error("The days of another place.");
    // Its own folder it can use.
    if (!${wanted}) writeFileSync("own", "");
    ${text}`;
  await opened(t)(`+ranking=${build(t, { [ranking]: probe(false) })}`);
  assert.deepEqual([existsSync(reached), existsSync(`${reached} by SQLite`)], [false, false]);
  // The same tries work outside, so that they show something.
  await import(join(build(t, { [ranking]: probe(true) }), ranking));
  assert.equal(existsSync(reached), true);
});

const at = "2026-01-01T00:00:00.000Z";
const inputs: ReplayInputs = { at, botId: null, questions: [{ check: "check", text: "Which note?", projectId: "hand", lookups: [] }],
  state: { projects: [{ id: "hand", name: "Hand", createdAt: at, page: { version: 0, text: "" } }], memories: [], forgotten: [], gaps: [] } };
/** A side that does this once it has the state of a case, not the invented one, and leaves "seen" before. */
const onceLoaded = (does: string) => (text: string) => `import { existsSync, writeFileSync } from "node:fs";\n${text.replace("load: states.load,", `load(state) { states.load(state); if (state.projects.some(({ id }) => id === "hand")) { writeFileSync("seen", ""); ${does} } },`)}`;
const pause = () => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);

test("a side that answered and ended while the command was busy has answered", async (t) => {
  const { lookUp } = await opened(t)(`@${build(t, { [memory]: onceLoaded("while (!existsSync(\"go\"));") })}`), sides = process.env.TMPDIR!, answered = lookUp(inputs);
  while (!leftInside(sides, "seen")) await delay(1);
  // Node reads what is there to be read and then looks which processes have ended, also since. So the side answers and ends within the first,
  // for which the end of another process has it look.
  const other = spawn("echo", ["said"]);
  other.stdout.once("data", () => {
    writeFileSync(leftInside(sides, "seen")!.replace(/seen$/, "go"), "");
    while (running(sides).length) pause();
  });
  while (!/^\d+ \(echo\) Z/.test(readFileSync(`/proc/${other.pid}/stat`, "utf8"))) pause();
  assert.equal((await answered).answers[0].check, "check");
});

test("a side that crashes, fails or takes more than a minute ends at once, and none of that is an answer", async (t) => {
  const ready = opened(t), side = (does: string) => ready(`@${build(t, { [memory]: onceLoaded(does) })}`);
  const [crashes, throws, spins] = [await side("process.kill(process.pid, \"SIGKILL\");"), await side("throw new Error();"), await side("for (;;);")];
  // The minute never passes by itself here.
  t.mock.timers.enable({ apis: ["setTimeout"] });
  await assert.rejects(crashes.lookUp(inputs), /^Error: The side stopped\.$/);
  await assert.rejects(throws.lookUp(inputs), /^Error: The side failed\.$/);
  // A `bwrap` with which a side does not end by itself, as with one that is stopped before it has asked for that.
  const { PATH } = process.env, folder = temporary(t);
  t.after(() => { Object.assign(process.env, { PATH }); });
  standIn(folder, "bwrap", `for each; do shift; [ "$each" = --die-with-parent ] || set -- "$@" "$each"; done\nPATH='${PATH}'\nexec bwrap "$@"`);
  process.env.PATH = folder + delimiter + PATH;
  assert.deepEqual(await stillRunning(process.env.TMPDIR!), []);
  const late = assert.rejects(spins.lookUp(inputs), /^Error: The side stopped\.$/);
  while (!leftInside(process.env.TMPDIR!, "seen")) await new Promise((done) => setImmediate(done));
  t.mock.timers.tick(60_000);
  const left = await stillRunning(process.env.TMPDIR!);
  for (const pid of left) process.kill(Number(pid), "SIGKILL");
  assert.deepEqual(left, []);
  await late;
});

test("a side can write 60 MB, and fails when it writes more than 64", async (t) => {
  const ready = opened(t), writing = (count: number) => ready(`@${build(t, { [memory]: onceLoaded(`for (let n = 0; n < ${count}; n++) writeFileSync(String(n), Buffer.alloc(1024 * 1024));`) })}`);
  const [less, more] = [await writing(60), await writing(65)];
  assert.equal((await less.lookUp(inputs)).answers.length, 1);
  await assert.rejects(more.lookUp(inputs), /^Error: The side failed\.$/);
});

test("what a side writes is in memory and goes with it, and each run begins with nothing", async (t) => {
  // One file that a removal could not take, too.
  const does = "if (readdirSync('.').length !== 1) throw new Error(); mkdirSync('shut'); writeFileSync('shut/planted', ''); chmodSync('shut', 0o500);";
  const { lookUp } = await opened(t)(`@${build(t, { [memory]: (text) => `import { chmodSync, mkdirSync, readdirSync } from "node:fs";\n${onceLoaded(does)(text)}` })}`);
  for (let n = 0; n < 2; n++) assert.equal((await lookUp(inputs)).answers.length, 1);
  assert.ok(!readdirSync(process.env.TMPDIR!, { recursive: true }).some((name) => /planted|seen/.test(String(name))));
});

test("a side looks up again in the project that the question was in then, and says of a value of its own what its memory tells", async (t) => {
  const value = (id: string, projectId: string) => ({ id, botId: null, projectId, key: "housing", appliesTo: "", createdAt: at, versions: [{ versionId: `value ${id}`, content: "18 mm", origin: "stated" as const, statedAt: at, savedAt: at }] });
  const { state, questions: [question] } = inputs, arm = { ...state.projects[0], id: "arm", name: "Arm" };
  const both = { ...inputs, state: { ...state, projects: [...state.projects, arm], memories: [value("of Hand", "hand"), value("of Arm", "arm")] } };
  const search = (projectId: string | null): ReplayInputs => ({ ...both, questions: [{ ...question, lookups: [{ tool: "memory_search", input: { query: "housing" }, projectId }] }] });
  const ready = opened(t), { lookUp } = await ready("");
  const found = async (projectId: string | null) => (await lookUp(search(projectId))).answers[0].retrieved;
  assert.deepEqual([await found(null), await found("arm")], [[{ versionId: "value of Hand" }], [{ versionId: "value of Hand" }, { versionId: "value of Arm" }]]);
  // The question is asked in Hand and its search was made in Arm, so each reading has a value of its own.
  const { given: all, had } = (await lookUp(search("arm"))).answers[0];
  assert.deepEqual(had!.readings.map(({ by, given }) => [by, given.map((place) => all[place])]), [["context", [{ versionId: "value of Hand" }]], ["memory_search", [{ versionId: "value of Arm" }]]]);
  assert.ok(had!.characters > 0 && had!.ms > 0, "Its time is real, though the replay's stands still");
  const own = build(t, { "server/memory/state.ts": (text) => text.replace("history.save(memory.id, version)", "history.save(memory.id, memory.projectId === \"lamp\" ? version : { ...version, versionId: \"own \" + version.versionId })") });
  const given = async () => {
    const { given, had } = (await (await ready(`@${own}`)).lookUp(search(null))).answers[0];
    assert.deepEqual(had!.readings[0].given, [0], "Told also of one that Relay does not know");
    return given;
  }, store = join(own, "server/memory/memory-store.ts");
  assert.deepEqual(await given(), [{ key: "housing", content: "18 mm", projectId: "hand", appliesTo: "" }]);
  // One from before memory told that.
  writeFileSync(store, readFileSync(store, "utf8").replace("SELECT memories.project_id AS projectId, memories.key, memories.applies_to AS appliesTo,", "SELECT memories.key,"));
  assert.deepEqual(await given(), [{ key: "housing", content: "18 mm" }]);
});

test("a whole other memory, with tables, tools and stages of its own, takes the place of Relay's", async (t) => {
  const other = build(t, { [memory]: () => readFileSync(join(checkout, "tests/fixtures/invented-memory.ts"), "utf8") });
  for (const name of readdirSync(join(other, "server/memory"))) if (name !== "index.ts") rmSync(join(other, "server/memory", name), { recursive: true });
  const side = await opened(t)(`+memory=${other}`), { answers: [{ given }] } = await side.lookUp({ ...inputs, state: { ...inputs.state, memories: [
    { id: "note", botId: null, projectId: "hand", key: "housing", appliesTo: "", createdAt: at, versions: [{ versionId: "a note", content: "18 mm", origin: "stated", statedAt: at, savedAt: at }] }] } });
  assert.deepEqual([side.memory.rest, side.memory.stages, given], ["invented", {}, [{ versionId: "a note" }]]);

  // The messages said again: the model saves what the first one says in the check after its reply, 2 s later, for which this memory asks in its own words.
  const said = ["The lid is 3 mm.", "How thick is the lid?"].map((text, index) => ({ id: `message ${index}`, role: "user" as const, text, createdAt: at }));
  const again: ManagerInputs = { at, state: inputs.state, bots: [], effort: null, events: said.map(({ id }, index) => ({ messageId: id, chatId: "chat", after: index * 5000, chosen: null, begins: 0 })), chats: [{ id: "chat", botId: null, messages: said, runs: [] }],
    questions: [{ check: "lid", text: said[1].text, projectId: null, messageId: said[1].id }] };
  const { saves, answers: [answer], lateMs } = await side.sayAgain(again, async ({ check, text, state }) => !check ? { ms: 100, text: state.includes("lid is 3 mm") ? "3 mm" : "Noted." }
    : { ms: 2000, text: text.includes("The lid") ? JSON.stringify([{ key: "lid", content: "The lid is 3 mm.", words: "3 mm" }]) : "[]" });
  const lid = { key: "lid", content: "The lid is 3 mm.", projectId: null, appliesTo: "" };
  assert.deepEqual([saves, lateMs], [[{ value: lid, from: "message 0", after: 2100, until: null }], 0]);
  assert.deepEqual([answer.given, answer.readAt, answer.text, answer.replyMs], [[lid], 5000, "3 mm", 100]);
});
