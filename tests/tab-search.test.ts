import test from "node:test";
import assert from "node:assert/strict";
import { Hono } from "hono";
import { addTabSearch, TabSearchUnavailable, type Embedder, type EmbedderStatus } from "../server/tab-search.ts";

// A text's vector points along the first of these words it holds; none, zero.
const topics = ["curry", "guitar", "bank"];
function vector(text: string) {
  const values = new Float32Array(topics.length);
  const topic = topics.findIndex((word) => text.toLowerCase().includes(word));
  if (topic >= 0) values[topic] = 1;
  return values;
}

/** Embeds a page's title and its "|"-separated chunks; [hold] keeps a page waiting until it resolves. */
function fakeEmbedder(options: { related?: number; hold?: (title: string) => Promise<void> | undefined } = {}) {
  const calls: string[] = [];
  let failure: string | undefined;
  let on = true;
  const embedder: Embedder & { calls: string[]; fail(message?: string): void } = {
    related: options.related ?? 0.5,
    calls,
    fail: (message) => { failure = message; },
    async query(text) {
      calls.push(`query ${text}`);
      if (failure) throw new TabSearchUnavailable(failure);
      return vector(text);
    },
    async page(title, text) {
      calls.push(`page ${title}`);
      await options.hold?.(title);
      if (failure) throw new TabSearchUnavailable(failure);
      const chunks = text.split("|").filter((part) => part.trim());
      return { vectors: (title.trim() ? [title, ...chunks] : chunks).map(vector), truncated: chunks.length > 2 };
    },
    status: (): EmbedderStatus => on ? { state: "ready", model: "fake", device: "fake device" } : { state: "off", model: "fake" },
    turn: (value) => { on = value; },
  };
  return embedder;
}

function tabSearch(embedder: Embedder = fakeEmbedder()) {
  const app = new Hono();
  addTabSearch(app, embedder);
  const send = (method: string, path: string, body?: unknown) => app.request(path, {
    method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body),
  });
  return {
    index: (tabId: string, title: string, text: string) =>
      send("PUT", `/api/tab-search/pages/${tabId}`, { title, text }),
    forget: (tabId: string) => send("DELETE", `/api/tab-search/pages/${tabId}`),
    status: async () => await (await send("GET", "/api/tab-search/status")).json(),
    turn: (on: unknown) => send("PUT", "/api/tab-search/meaning", { on }),
    similarResponse: (query: unknown, tabIds: unknown) => send("POST", "/api/tab-search/similar", { query, tabIds }),
    async similar(query: string, tabIds: string[]) {
      const response = await this.similarResponse(query, tabIds);
      assert.equal(response.status, 200);
      return await response.json() as { scores: Record<string, number>; missing: string[] };
    },
  };
}

const tick = () => new Promise((resolve) => setImmediate(resolve));

test("tab search scores a page by its closest vector, title or chunk, from the embedder's related score", async () => {
  const s = tabSearch(fakeEmbedder({ related: 0.5 }));
  assert.equal((await s.index("a", "Dinner", "Chicken curry with rice")).status, 204);
  assert.equal((await s.index("b", "Guitar lesson", "Three chords|Strumming")).status, 204);
  assert.equal((await s.index("blank", "", " ")).status, 204);
  assert.deepEqual(await s.similar("curry", ["a", "b", "blank"]), { scores: { a: 1 }, missing: [] });
  assert.deepEqual(await s.similar("guitar", ["a", "b"]), { scores: { b: 1 }, missing: [] });
  const strict = tabSearch(fakeEmbedder({ related: 1.5 }));
  await strict.index("a", "Dinner", "Chicken curry");
  assert.deepEqual(await strict.similar("curry", ["a"]), { scores: {}, missing: [] });
});

test("tab search replaces a tab's page, forgets a closed tab, and names tabs it has nothing for as missing", async () => {
  const embedder = fakeEmbedder();
  const s = tabSearch(embedder);
  await s.index("a", "Dinner", "Chicken curry");
  await s.index("a", "Lesson", "Guitar chords");
  assert.deepEqual(await s.similar("curry", ["a", "closed"]), { scores: {}, missing: ["closed"] });
  assert.deepEqual(Object.keys((await s.similar("guitar", ["a"])).scores), ["a"]);
  assert.equal((await s.forget("a")).status, 204);
  assert.deepEqual(await s.similar("guitar", ["a"]), { scores: {}, missing: ["a"] });

  await s.index("a", "Lesson", "Guitar chords");
  embedder.fail("Matching words only: the meaning model is loading.");
  const failed = await s.index("a", "Dinner", "Chicken curry");
  assert.equal(failed.status, 503);
  assert.match(await failed.text(), /is loading/);
  embedder.fail();
  // A failed page leaves the tab missing, never with the older page's vectors.
  assert.deepEqual(await s.similar("guitar", ["a"]), { scores: {}, missing: ["a"] });
});

test("tab search embeds the same title and text once, for the tab and for another tab", async () => {
  const embedder = fakeEmbedder();
  const s = tabSearch(embedder);
  await s.index("a", "Dinner", "Chicken curry");
  await s.index("a", "Dinner", "Chicken curry");
  await s.index("b", "Dinner", "Chicken curry");
  assert.deepEqual(embedder.calls, ["page Dinner"]);
  assert.deepEqual(Object.keys((await s.similar("curry", ["a", "b"])).scores), ["a", "b"]);
});

test("a tab's newer page replaces one still waiting or embedding, and a closed tab keeps nothing", async () => {
  const gates = new Map<string, () => void>();
  const embedder = fakeEmbedder({
    hold: (title) => title === "Slow" ? new Promise<void>((resolve) => gates.set(title, resolve)) : undefined,
  });
  const s = tabSearch(embedder);
  const slow = s.index("first", "Slow", "Bank account");
  await tick();
  // "a" waits behind "first"; its newer page replaces the waiting one, which is never sent.
  const older = s.index("a", "Dinner", "Chicken curry");
  const newer = s.index("a", "Lesson", "Guitar chords");
  // "c" closes while its page waits.
  const closing = s.index("c", "Dinner", "Curry again");
  await tick();
  assert.equal((await s.forget("c")).status, 204);
  assert.deepEqual(await s.similar("guitar", ["a", "c"]), { scores: {}, missing: ["c"] });
  gates.get("Slow")!();
  assert.deepEqual((await Promise.all([slow, older, newer, closing])).map((r) => r.status), [204, 204, 204, 204]);
  assert.deepEqual(embedder.calls.filter((call) => call.startsWith("page")), ["page Slow", "page Lesson"]);
  assert.deepEqual(await s.similar("guitar", ["a", "c"]), { scores: { a: 1 }, missing: ["c"] });

  // A tab that closes or navigates while its page is embedding keeps nothing of it.
  const embedding = s.index("first", "Slow", "Chicken curry");
  await tick();
  await s.forget("first");
  gates.get("Slow")!();
  await embedding;
  assert.deepEqual(await s.similar("curry", ["first"]), { scores: {}, missing: ["first"] });
  const navigating = s.index("first", "Slow", "Chicken curry");
  await tick();
  const navigated = s.index("first", "Lesson", "Guitar chords");
  gates.get("Slow")!();
  await Promise.all([navigating, navigated]);
  assert.deepEqual(await s.similar("curry", ["first"]), { scores: {}, missing: [] });
  assert.deepEqual(Object.keys((await s.similar("guitar", ["first"])).scores), ["first"]);
});

test("tab search leaves a tab still embedding out of both lists", async () => {
  let release = () => {};
  const s = tabSearch(fakeEmbedder({ hold: () => new Promise<void>((resolve) => { release = resolve; }) }));
  const indexing = s.index("a", "Dinner", "Chicken curry");
  await tick();
  assert.deepEqual(await s.similar("curry", ["a"]), { scores: {}, missing: [] });
  assert.equal((await s.status()).pending, 1);
  release();
  assert.equal((await indexing).status, 204);
});

test("tab search embeds a repeated query once and keeps the last 500 tabs", async () => {
  const embedder = fakeEmbedder();
  const s = tabSearch(embedder);
  for (let tab = 0; tab <= 500; tab++) await s.index(`${tab}`, "Dinner", `Chicken curry ${tab}`);
  const { scores, missing } = await s.similar("curry", ["0", "1", "500"]);
  assert.deepEqual(missing, ["0"]);
  assert.deepEqual(Object.keys(scores), ["1", "500"]);
  // The same query in another Unicode form or with spaces around it is the same query.
  await s.similar(" Café curry", ["1"]);
  await s.similar("Café curry ", ["1"]);
  await s.similar("café curry", ["1"]);
  assert.deepEqual(embedder.calls.filter((call) => call.startsWith("query")), ["query curry", "query Café curry", "query café curry"]);
});

test("tab search refuses malformed requests, reports why meaning search is unavailable, and its status", async () => {
  const embedder = fakeEmbedder();
  const s = tabSearch(embedder);
  assert.equal((await s.index("a", "Title only", undefined as unknown as string)).status, 400);
  assert.equal((await s.similarResponse(" ", ["a"])).status, 400);
  assert.equal((await s.similarResponse("curry", [1])).status, 400);
  assert.equal((await s.similarResponse("curry", Array.from({ length: 501 }, (_, i) => `${i}`))).status, 400);

  await s.index("a", "Dinner", "Chicken curry|More|And more");
  embedder.fail("Matching words only: the meaning model is not set up.");
  // Also with nothing indexed, so the client does not send its pages in vain.
  for (const tabIds of [["a"], ["b"]]) {
    const unavailable = await s.similarResponse("bank", tabIds);
    assert.equal(unavailable.status, 503);
    assert.match(await unavailable.text(), /not set up/);
  }
  assert.deepEqual(await s.status(), {
    state: "ready", model: "fake", device: "fake device", indexed: 1, pending: 0, truncated: 1,
  });
});

test("meaning search turns off and on for every device, answering with the status", async () => {
  const s = tabSearch();
  assert.equal((await s.turn("no")).status, 400);
  const off = await s.turn(false);
  assert.equal(off.status, 200);
  assert.deepEqual(await off.json(), { state: "off", model: "fake", indexed: 0, pending: 0, truncated: 0 });
  assert.equal((await s.status()).state, "off");
  assert.equal((await (await s.turn(true)).json()).state, "ready");
});
