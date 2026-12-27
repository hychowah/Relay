import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test, { type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { type AgentSettings, Releases } from "../server/releases.ts";
import { RunSteps } from "../server/run-steps.ts";
import { startWorkspace } from "../server/runtime.ts";
import { Store } from "../server/store.ts";
import type { Run, Snapshot } from "../shared/types.ts";

const memory = new Store(":memory:").memory.describe();
const agent: AgentSettings = { provider: "openai", model: "gpt-6.2-sol", effort: "high", prompt: "You are Relay." };

/** A folder of a small invented Relay, outside any repository. */
function folder(t: TestContext, files: Record<string, string>) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "relay-release-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(root, path, ".."), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

test("the kept build is the source that runs, is kept once, and holds no hidden file or anything outside it", (t) => {
  const files = { "package.json": "{}", "package-lock.json": "{\"lock\":1}", "server/a.ts": "one", "server/memory/b.ts": "two", "shared/c.ts": "three" };
  const root = folder(t, { ...files, "server/.env": "QZXKEY", ".env": "QZXKEY", "runtime/provider-keys/openai": "QZXKEY", "tests/d.ts": "four",
    "server/data/provider-keys/openai": "QZXKEY" });
  symlinkSync(join(root, "runtime"), join(root, "shared/runtime"));
  symlinkSync(join(root, "runtime/provider-keys/openai"), join(root, "server/key.ts"));
  const db = new DatabaseSync(join(root, "server/data/relay.sqlite")), releases = new Releases(db, root);
  const count = (table: string) => db.prepare(`SELECT * FROM ${table}`).all().length;
  releases.use(agent, memory);
  const first = releases.current()!, manifest = releases.manifest(first)!;
  assert.deepEqual(releases.files(manifest.build), files);
  assert.equal(manifest.commit, null);

  // A start with the same files, and a switch to another model and back.
  new Releases(db, root).use(agent, memory);
  releases.use({ ...agent, model: "gpt-6.1-terra" }, memory);
  assert.notEqual(releases.current(), first);
  releases.use(agent, memory);
  assert.equal(releases.current(), first);
  assert.deepEqual([count("builds"), count("releases")], [1, 2]);

  // A change that was never committed. The running process read its files before it.
  writeFileSync(join(root, "server/a.ts"), "uncommitted");
  releases.use(agent, memory);
  assert.equal(releases.current(), first);
  const next = new Releases(db, root);
  next.use(agent, memory);
  assert.equal(next.files(next.manifest(next.current())!.build)!["server/a.ts"], "uncommitted");
  assert.equal(count("builds"), 2);
});

test("a run names its release and the effort it got, or none when the release could not be recorded", (t) => {
  const root = folder(t, { "package.json": "{}", "package-lock.json": "{}", "server/a.ts": "", "shared/b.ts": "" });
  const releases = new Releases(new DatabaseSync(":memory:"), root), warn = t.mock.method(console, "warn", () => {});
  assert.deepEqual([releases.current(), releases.forRun("high")], [null, {}]);
  releases.use({ ...agent, provider: "openai", model: "gpt-6.1-terra", effort: "low" }, memory);
  assert.deepEqual(["max", null].map((chosen) => releases.forRun(chosen as "max" | null).effort), ["max", "low"]);
  releases.use({ ...agent, provider: "anthropic", model: "claude-sonnet-5-5" }, memory);
  assert.deepEqual(releases.forRun("max"), { releaseId: releases.current(), effort: "default" });
  rmSync(join(root, "server"), { recursive: true });
  const broken = new Releases(new DatabaseSync(":memory:"), root);
  broken.use(agent, memory);
  assert.deepEqual([broken.current(), broken.forRun(null), warn.mock.callCount()], [null, {}, 1]);
  assert.doesNotMatch(String(warn.mock.calls[0].arguments), new RegExp(root));
});

test("a real start and a switch of the model each name their release, a step keeps what the provider answered, and no key, pass, address or path of this computer is kept", { timeout: 60_000 }, async (t) => {
  const dataDir = mkdtempSync(join(tmpdir(), "relay-release-data-")), planted = ["QZXENVKEY", "QZXFILEKEY", "QZXPASS", "qzx.example.test"];
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));
  const before = { ...process.env };
  t.after(() => { for (const name of ["OPENAI_API_KEY", "RELAY_ORIGIN", "RELAY_QZX", "RELAY_PROVIDER_ACCESS"]) if (before[name] === undefined) delete process.env[name]; else process.env[name] = before[name]; });
  Object.assign(process.env, { OPENAI_API_KEY: planted[0], RELAY_ORIGIN: `https://${planted[3]}`, RELAY_QZX: planted[0], RELAY_PROVIDER_ACCESS: "direct" });
  for (const [path, text] of [["provider-keys/deepseek", planted[1]], ["key-gate/pass", planted[2]]]) {
    mkdirSync(join(dataDir, path, ".."), { recursive: true, mode: 0o700 });
    writeFileSync(join(dataDir, path), text, { mode: 0o600 });
  }
  const real = globalThis.fetch;
  t.mock.method(globalThis, "fetch", (async (url, init) => {
    if (!String(url).startsWith("https:")) return real(url, init);
    assert.match(String(url), /^https:\/\/api\.deepseek\.com\//);
    const chunk = (delta: object, finish_reason: string | null) => `data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 1, model: "real-model", choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
    return new Response(`${chunk({ role: "assistant", content: "Hello." }, null)}${chunk({}, "stop")}data: [DONE]\n\n`, { headers: { "content-type": "text/event-stream" } });
  }) as typeof fetch);
  const workspace = await startWorkspace(dataDir, () => []);
  const request = async (path: string, body?: object) => {
    const response = await workspace.app.request(path, { method: body ? "POST" : "GET", headers: { "Content-Type": "application/json" }, body: body && JSON.stringify(body) });
    assert.ok(response.ok, await response.clone().text());
    return response.json() as Promise<any>;
  };
  await request("/api/settings/provider", { mode: "deepseek", model: "deepseek-flash", reasoningEffort: "low" });
  const chat = await request("/api/conversations", { title: "Chat" });
  const { id: runId } = await request(`/api/conversations/${chat.id}/messages`, { text: "Hello", deviceId: "device", tabId: "tab" });
  let run: Run;
  do {
    await delay(50);
    run = (await request(`/api/conversations/${chat.id}`) as Snapshot).runs.find(({ id }) => id === runId)!;
  } while (run.status === "running");
  await workspace.close();

  const db = new DatabaseSync(join(dataDir, "relay.sqlite")), releases = new Releases(db);
  t.after(() => db.close());
  const [{ id }, { id: second }, ...more] = db.prepare("SELECT id FROM releases ORDER BY rowid").all();
  assert.equal(more.length, 0);
  assert.deepEqual([run.status, run.releaseId, run.effort], ["completed", second, "low"]);
  assert.equal(releases.manifest(second as string)!.model, "deepseek-flash");
  assert.deepEqual(new RunSteps(db).of(runId).map(({ delivered }) => delivered), [{ status: 200, model: "real-model" }]);
  const manifest = releases.manifest(id as string)!, files = releases.files(manifest.build)!;
  assert.deepEqual(Object.keys(manifest), ["build", "commit", "node", "lockfile", "schema", "provider", "model", "effort", "prompt", "memory"]);
  assert.deepEqual([manifest.provider, manifest.model, manifest.effort], ["fixture", "Scripted local fixture", "default"]);
  const root = fileURLToPath(new URL("..", import.meta.url));
  assert.equal(files["server/releases.ts"], readFileSync(join(root, "server/releases.ts"), "utf8"));
  for (const [name, stage] of Object.entries(manifest.memory.stages))
    if (stage) assert.equal(stage.id, createHash("sha256").update(files[`server/memory/stages/${name}.ts`]).digest("hex"), "The kept build has the stage that the release names");
  const kept = JSON.stringify([manifest, releases.manifest(second as string), files]);
  for (const text of [...planted, dataDir, root, homedir()]) assert.ok(!kept.includes(text), text);
});
