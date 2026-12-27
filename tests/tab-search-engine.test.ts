import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startEmbedder, tabSearchEngine, type TabSearchEngine } from "../server/tab-search-engine.ts";
import { TabSearchUnavailable } from "../server/tab-search.ts";

const fake = new URL("./fixtures/fake-embedder.mjs", import.meta.url).pathname;

function engine(mode?: string, retryMs = 50, timeoutMs = 2_000) {
  const starts = join(mkdtempSync(join(tmpdir(), "relay-embedder-")), "starts");
  const embedder = startEmbedder([process.execPath, fake, starts, ...(mode ? [mode] : [])],
    { name: "fake", revision: "abc", related: 0.5 }, { retryMs, timeoutMs });
  return { embedder, starts: () => readFileSync(starts, "utf8").split("\n").filter(Boolean).length };
}

// Kept from before any test mocks the timers, as [until] waits for a real process.
const realTimeout = setTimeout;

async function until(embedder: TabSearchEngine, state: string) {
  for (let tries = 0; embedder.status().state !== state; tries++) {
    assert.ok(tries < 200, `still ${embedder.status().state}, not ${state}`);
    await new Promise((resolve) => realTimeout(resolve, 10));
  }
}

const unavailable = (pattern: RegExp) => (error: unknown) =>
  error instanceof TabSearchUnavailable && pattern.test(error.message);

test("the engine embeds queries and pages once ready, and reports what it runs", async () => {
  const { embedder } = engine();
  try {
    await assert.rejects(embedder.query("curry"), unavailable(/loading/));
    await until(embedder, "ready");
    assert.deepEqual(await embedder.query("Chicken curry"), Float32Array.from([1, 0, 0]));
    assert.deepEqual(await embedder.page("Guitar lesson", "Guitar chords|Bank holiday|Curry"), {
      vectors: [[0, 1, 0], [0, 1, 0], [0, 0, 1], [1, 0, 0]].map((values) => Float32Array.from(values)),
      truncated: true,
    });
    assert.deepEqual(await embedder.page("", " "), { vectors: [], truncated: false });
    const { queryMs, ...status } = embedder.status();
    assert.equal(typeof queryMs, "number");
    assert.deepEqual(status, {
      state: "ready", model: "fake", revision: "abc", device: "fake device", runtime: "fake runtime",
      dimensions: 3, memoryMB: 1, loadMs: 2, error: undefined,
    });
    assert.equal(embedder.related, 0.5);
  } finally {
    await embedder.close();
  }
});

test("a vector of the wrong length, not of unit length or not finite stops the engine, which starts again", async () => {
  const { embedder, starts } = engine();
  try {
    for (const [round, query] of ["short vector", "long vector", "nan vector"].entries()) {
      await until(embedder, "ready");
      await assert.rejects(embedder.query(query), unavailable(/not running \(The engine sent a vector Relay could not use\)/));
      assert.equal(embedder.status().state, "failed");
      await until(embedder, "ready");
      assert.equal(starts(), round + 2);
    }
  } finally {
    await embedder.close();
  }
});

test("an engine that stops or does not answer fails its calls; calls never restart it, a timer does", async () => {
  const { embedder, starts } = engine(undefined, 300, 200);
  try {
    await until(embedder, "ready");
    const waiting = embedder.query("never");
    await assert.rejects(embedder.query("stop"), unavailable(/The engine stopped/));
    await assert.rejects(waiting, TabSearchUnavailable);
    for (let call = 0; call < 5; call++) await assert.rejects(embedder.query("curry"), unavailable(/Relay tries again/));
    assert.equal(starts(), 1);
    await until(embedder, "ready");
    assert.equal(starts(), 2);
    await assert.rejects(embedder.query("never"), unavailable(/took too long to answer/));
  } finally {
    await embedder.close();
  }
});

test("a failed request fails alone and the engine goes on", async () => {
  const { embedder } = engine();
  try {
    await until(embedder, "ready");
    await assert.rejects(embedder.query("oom"), unavailable(/GPU ran out of memory/));
    assert.equal(embedder.status().state, "ready");
    assert.deepEqual(await embedder.query("bank"), Float32Array.from([0, 0, 1]));
  } finally {
    await embedder.close();
  }
});

test("turning off stops the engine and fails its calls with no restart; turning on starts it again", async () => {
  const { embedder, starts } = engine();
  try {
    await until(embedder, "ready");
    const waiting = embedder.query("never");
    embedder.turn(false);
    await assert.rejects(waiting, unavailable(/turned off/));
    await assert.rejects(embedder.query("curry"), unavailable(/turned off/));
    assert.deepEqual(embedder.status(), { state: "off", model: "fake", revision: "abc" });
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.equal(starts(), 1);
    embedder.turn(true);
    await until(embedder, "ready");
    assert.equal(starts(), 2);
    assert.deepEqual(await embedder.query("Chicken curry"), Float32Array.from([1, 0, 0]));
  } finally {
    await embedder.close();
  }
});

test("an engine that cannot load reports why and is tried again later and later", async (t) => {
  // The test passes the retry waits itself, so they do not depend on how fast a process starts.
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { embedder, starts } = engine("fail", 40);
  try {
    await until(embedder, "failed");
    assert.equal(embedder.status().error, "No CUDA GPU is available to the engine.");
    await assert.rejects(embedder.query("curry"), unavailable(/not running \(No CUDA GPU is available to the engine\)/));
    for (const [retry, delay] of [40, 80, 160].entries()) {
      t.mock.timers.tick(delay - 1);
      assert.equal(embedder.status().state, "failed", `started before ${delay} ms`);
      t.mock.timers.tick(1);
      assert.equal(embedder.status().state, "starting", `not started after ${delay} ms`);
      await until(embedder, "failed");
      assert.equal(starts(), retry + 2);
    }
  } finally {
    await embedder.close();
  }
});

test("nothing keeps Relay from stopping after the engine dies loading or Relay closes it while it loads", () => {
  const module = JSON.stringify(new URL("../server/tab-search-engine.ts", import.meta.url).href);
  for (const [engine, then] of [
    ["process.exit(2)", ""],
    ["setInterval(() => {}, 1000)", "void engine.close()"],
  ]) {
    const script = `import { startEmbedder } from ${module};
      const engine = startEmbedder([process.execPath, "-e", ${JSON.stringify(engine)}], { name: "x", revision: "x", related: 1 });
      setTimeout(() => { ${then} }, 300);`;
    // Throws if the process is still running after 10 seconds.
    execFileSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", script], { timeout: 10_000, stdio: "ignore" });
  }
});

test("without the engine's Python the tab search matches words only; an unknown model stops the start", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "relay-tab-search-"));
  const absent = tabSearchEngine(dataDir, {});
  assert.deepEqual(absent.status(), { state: "absent" });
  await assert.rejects(absent.query("curry"), unavailable(/not set up on this Relay/));
  assert.throws(() => tabSearchEngine(dataDir, { RELAY_TAB_SEARCH_PYTHON: "/usr/bin/python3", RELAY_TAB_SEARCH_MODEL: "gpt" }),
    /must name a known model/);
});

test("meaning search turned off stays off when Relay starts again", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "relay-tab-search-"));
  const env = { RELAY_TAB_SEARCH_PYTHON: join(dataDir, "no-python") };
  const first = tabSearchEngine(dataDir, env);
  first.turn(false);
  await first.close();
  const again = tabSearchEngine(dataDir, env);
  try {
    assert.equal(again.status().state, "off");
    await assert.rejects(again.query("curry"), unavailable(/turned off/));
  } finally {
    await again.close();
  }
});
