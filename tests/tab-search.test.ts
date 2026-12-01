import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { Hono } from "hono";
import { addTabSearch, openaiEmbedder, TabSearchUnavailable, type Embed } from "../server/tab-search.ts";
import { ProviderNetworkError } from "../server/provider-network.ts";
import { liveProviders } from "../shared/provider.ts";

// A text's vector points along the first of these words it holds; none, zero.
const topics = ["curry", "guitar", "bank"];
const fakeEmbed: Embed = async (texts) => texts.map((text) => {
  const vector = new Float32Array(topics.length);
  const topic = topics.findIndex((word) => text.toLowerCase().includes(word));
  if (topic >= 0) vector[topic] = 1;
  return vector;
});

function tabSearch(embed: Embed = fakeEmbed) {
  const app = new Hono();
  addTabSearch(app, embed);
  const send = (method: string, path: string, body: unknown) => app.request(path, {
    method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  return {
    index: (tabId: string, title: string, text: string) =>
      send("PUT", `/api/tab-search/pages/${tabId}`, { title, text }),
    similarResponse: (query: unknown, tabIds: unknown) => send("POST", "/api/tab-search/similar", { query, tabIds }),
    async similar(query: string, tabIds: string[]) {
      const response = await this.similarResponse(query, tabIds);
      assert.equal(response.status, 200);
      return await response.json() as { scores: Record<string, number>; missing: string[] };
    },
  };
}

test("tab search scores the tabs close in meaning by their closest chunk, each chunk with the title", async () => {
  const inputs: string[] = [];
  const s = tabSearch(async (texts) => { inputs.push(...texts); return fakeEmbed(texts); });
  assert.equal((await s.index("a", "Dinner", "Chicken curry with rice")).status, 204);
  assert.equal((await s.index("b", "Lesson", `${"x".repeat(2_000)}Three guitar chords`)).status, 204);
  // A blank page has nothing to embed; OpenAI would refuse empty text.
  assert.equal((await s.index("blank", "", " ")).status, 204);
  assert.deepEqual(inputs, ["Dinner\nChicken curry with rice", `Lesson\n${"x".repeat(2_000)}`, "Lesson\nThree guitar chords"]);
  assert.deepEqual(await s.similar("guitar", ["a", "b", "blank"]), { scores: { b: 1 }, missing: [] });
  assert.deepEqual(await s.similar("bank", ["a", "b"]), { scores: {}, missing: [] });
});

test("tab search replaces a tab's page, and names tabs it has nothing for as missing", async () => {
  let failing = false;
  const s = tabSearch(async (texts) => {
    if (failing) throw new TabSearchUnavailable("Matching words only: OpenAI could not be reached.");
    return fakeEmbed(texts);
  });
  await s.index("a", "Dinner", "Chicken curry");
  await s.index("a", "Lesson", "Guitar chords");
  assert.deepEqual(await s.similar("curry", ["a", "closed"]), { scores: {}, missing: ["closed"] });
  assert.deepEqual(Object.keys((await s.similar("guitar", ["a"])).scores), ["a"]);

  failing = true;
  const failed = await s.index("a", "Dinner", "Chicken curry");
  assert.equal(failed.status, 503);
  assert.match(await failed.text(), /could not be reached/);
  failing = false;
  assert.deepEqual(await s.similar("guitar", ["a"]), { scores: {}, missing: ["a"] });
});

test("tab search leaves a tab still embedding out of both lists", async () => {
  let release = () => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  // Only the page waits; the query is embedded at once.
  const s = tabSearch(async (texts) => {
    if (texts[0].startsWith("Dinner\n")) await held;
    return fakeEmbed(texts);
  });
  const indexing = s.index("a", "Dinner", "Chicken curry");
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(await s.similar("curry", ["a"]), { scores: {}, missing: [] });
  release();
  assert.equal((await indexing).status, 204);
});

test("tab search keeps the last 500 tabs", async () => {
  const s = tabSearch();
  for (let tab = 0; tab <= 500; tab++) await s.index(`${tab}`, "Dinner", "Chicken curry");
  const { scores, missing } = await s.similar("curry", ["0", "1", "500"]);
  assert.deepEqual(missing, ["0"]);
  assert.deepEqual(Object.keys(scores), ["1", "500"]);
});

test("tab search refuses malformed requests and reports why meaning search is unavailable", async () => {
  let embed = fakeEmbed;
  const s = tabSearch((texts) => embed(texts));
  assert.equal((await s.index("a", "Title only", undefined as unknown as string)).status, 400);
  assert.equal((await s.similarResponse(" ", ["a"])).status, 400);
  assert.equal((await s.similarResponse("curry", [1])).status, 400);
  assert.equal((await s.similarResponse("curry", Array.from({ length: 501 }, (_, i) => `${i}`))).status, 400);

  await s.index("a", "Dinner", "Chicken curry");
  embed = async () => { throw new TabSearchUnavailable("Matching words only: add an OpenAI key."); };
  // Also with nothing indexed, so the client does not send its pages in vain.
  for (const tabIds of [["a"], ["b"]]) {
    const unavailable = await s.similarResponse("curry", tabIds);
    assert.equal(unavailable.status, 503);
    assert.match(await unavailable.text(), /add an OpenAI key/);
  }
});

test("the OpenAI embedder sends the model, 512 dimensions and the key after a VPN check, and fails without sending", async () => {
  const bodies: unknown[] = [];
  let status = 200;
  const server = createServer((req, res) => {
    assert.equal(req.url, "/v1/embeddings");
    assert.equal(req.headers.authorization, "Bearer synthetic-key");
    let body = "";
    req.on("data", (part) => body += part).on("end", () => {
      bodies.push(JSON.parse(body));
      res.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify({ data: [
        { index: 1, embedding: [0, 1] }, { index: 0, embedding: [1, 0] },
      ] }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const original = liveProviders.openai.baseURL;
  liveProviders.openai.baseURL = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
  let key: string | undefined = "synthetic-key", connected = true, checks = 0;
  const embed = openaiEmbedder(() => key, async () => {
    checks++;
    if (!connected) throw new ProviderNetworkError("NordVPN is not connected in WSL. No API request was sent.");
  });
  try {
    assert.deepEqual(await embed(["first", "second"]), [Float32Array.from([1, 0]), Float32Array.from([0, 1])]);
    assert.deepEqual(bodies, [{ model: "text-embedding-3-small", dimensions: 512, input: ["first", "second"] }]);
    assert.equal(checks, 1);

    connected = false;
    await assert.rejects(embed(["third"]), (error) => error instanceof TabSearchUnavailable && /NordVPN is not connected/.test(error.message));
    connected = true;
    status = 401;
    await assert.rejects(embed(["third"]), /did not accept the key/);
    key = undefined;
    await assert.rejects(embed(["third"]), /add an OpenAI key/);
    const unreadable = openaiEmbedder(() => { throw new Error("ENOENT: /private/openai-key"); });
    await assert.rejects(unreadable(["third"]), (error) =>
      error instanceof TabSearchUnavailable && /add an OpenAI key/.test(error.message) && !/private/.test(error.message));
    assert.equal(bodies.length, 2);
    assert.equal(checks, 3);
  } finally {
    liveProviders.openai.baseURL = original;
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
