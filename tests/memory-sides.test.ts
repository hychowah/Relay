import assert from "node:assert/strict";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import test, { type TestContext } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { sourceIn } from "../server/releases.ts";
import { readSide, Sides, Unavailable } from "../tools/memory-eval/sides.ts";

const checkout = fileURLToPath(new URL("..", import.meta.url));

function temporary(t: TestContext): string {
  const folder = mkdtempSync(join(tmpdir(), "relay-sides-test-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  return folder;
}

/** This version of Relay in a folder of its own, with some files changed. Undefined takes one away. */
function build(t: TestContext, changes: Record<string, ((text: string) => string) | undefined> = {}): string {
  const folder = temporary(t);
  for (const name of ["server", "shared", "package.json", "package-lock.json"]) cpSync(join(checkout, name), join(folder, name), { recursive: true });
  for (const [path, change] of Object.entries(changes)) if (change) writeFileSync(join(folder, path), change(readFileSync(join(folder, path), "utf8")));
  else rmSync(join(folder, path));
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

const ranking = "server/memory/stages/ranking.ts", memory = "server/memory/index.ts";

test("a side is a build, a whole memory or one stage from another, or a release that Relay kept", async (t) => {
  const other = build(t, { [ranking]: (text) => `${text}\n// Another.\n`, "server/memory/tools.ts": (text) => `${text}\n// Another.\n` });
  const ready = opened(t, (id) => id === "0123456789abcdef" ? sourceIn(other) : undefined);
  const own = (await ready("")).memory, whole = (await ready(`@${other}`)).memory;
  assert.ok(own.rest !== whole.rest && own.stages.ranking!.id !== whole.stages.ranking!.id);
  assert.deepEqual((await ready(`+memory=${other}`)).memory, whole);
  assert.deepEqual((await ready("@0123456789abcdef")).memory, whole);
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
    writeFileSync(join(folder, "unshare"), `#!/bin/sh\n${does}\n`);
    chmodSync(join(folder, "unshare"), 0o755);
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
  const npm = (does: string) => { writeFileSync(join(folder, "npm"), `#!/bin/sh\necho "$*" >> '${log}'\n${does}\n`); chmodSync(join(folder, "npm"), 0o755); };
  const ready = opened(t), modules = join(folder, "cache/relay/modules");
  npm("echo private; exit 1");
  await assert.rejects(ready(`@${other}`), /packages could not be installed/);
  assert.deepEqual(readdirSync(modules), []);
  npm(`ln -s '${join(checkout, "node_modules")}' node_modules`);
  for (let n = 0; n < 2; n++) await ready(`@${other}`);
  const calls = readFileSync(log, "utf8").trim().split("\n");
  assert.deepEqual([calls.length, readdirSync(modules).length], [2, 1], "Once without success, and once with");
  assert.ok(calls.every((call) => call.includes("--ignore-scripts")));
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
    // Its own folder it can use.
    if (!${wanted}) writeFileSync("own", "");
    ${text}`;
  await opened(t)(`+ranking=${build(t, { [ranking]: probe(false) })}`);
  assert.deepEqual([existsSync(reached), existsSync(`${reached} by SQLite`)], [false, false]);
  // The same tries work outside, so that they show something.
  await import(join(build(t, { [ranking]: probe(true) }), ranking));
  assert.equal(existsSync(reached), true);
});
