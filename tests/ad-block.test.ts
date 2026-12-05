import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { Hono } from "hono";
import { addAdBlock, filterLists } from "../server/ad-block.ts";

type Reply = string | Error | Response;
// Rules are sent compressed; clients' HTTP stacks unpack them.
const json = async (reply: Response) => JSON.parse(gunzipSync(Buffer.from(await reply.arrayBuffer())).toString());

function blocker(replies: Partial<Record<keyof typeof filterLists, Reply>>, folder = mkdtempSync(join(tmpdir(), "relay-ad-block-"))) {
  const app = new Hono();
  const asked: { url: string; redirect?: string }[] = [];
  const clock = { time: Date.now() };
  const fetch = async (url: string | URL | Request, init?: RequestInit) => {
    asked.push({ url: String(url), redirect: init?.redirect });
    const name = Object.entries(filterLists).find(([, address]) => address === String(url))![0] as keyof typeof filterLists;
    const reply = replies[name] ?? new Error("offline");
    if (reply instanceof Error) throw reply;
    return typeof reply === "string" ? new Response(reply) : reply;
  };
  const refresh = addAdBlock(app, folder, { fetch: fetch as typeof globalThis.fetch, now: () => clock.time });
  const get = (path: string, etag?: string) => app.request(path, { headers: etag ? { "If-None-Match": etag } : {} });
  return { app, asked, clock, refresh, get, folder, done: () => rmSync(folder, { recursive: true, force: true }) };
}

test("the lists are fetched from their pinned addresses without redirects and served as rules", async () => {
  const b = blocker({ easylist: "[Adblock Plus 2.0]\n||ads.example^\n##.ad\n||casino.example^$popup\n@@||ok.example^$document", easyprivacy: "! EasyPrivacy\n||track.example^" });
  assert.equal((await b.get("/api/ad-block/rules")).status, 503);
  await b.refresh();
  assert.deepEqual(b.asked.map(({ redirect }) => redirect), ["error", "error", "error"]);
  const reply = await b.get("/api/ad-block/rules");
  const rules = await json(reply);
  assert.deepEqual(rules.block.map((rule: { pattern: string }) => rule.pattern), ["||ads.example^", "||track.example^"]);
  assert.deepEqual(rules.hide.generic, [".ad"]);
  const webkit = await json(await b.get("/api/ad-block/webkit"));
  assert.equal(webkit.version, rules.version);
  assert.equal(webkit.lists.length, 2);
  assert.equal((await b.get("/api/ad-block/webkit", reply.headers.get("ETag")!)).status, 304);
  // Page rules go only to their own body, which every desktop client reads.
  assert.equal(rules.pages, undefined);
  assert.deepEqual(await json(await b.get("/api/ad-block/pages")),
    { version: rules.version, block: [], popup: [{ pattern: "||casino.example^" }], popupAllow: [], allowSites: ["ok.example"] });
  b.done();
});

test("a failed, oversized or foreign download keeps the last good copy, also after a restart", async () => {
  const first = blocker({ easylist: "[Adblock Plus 2.0]\n||ads.example^" });
  await first.refresh();
  const { version } = await json(await first.get("/api/ad-block/rules"));
  // Older than four days, so the next refresh fetches again.
  const old = new Date(Date.now() - 5 * 24 * 60 * 60_000);
  utimesSync(join(first.folder, "easylist.txt"), old, old);

  const huge = new Response(new ReadableStream({
    pull(controller) { controller.enqueue(new Uint8Array(1024 * 1024).fill(33)); },
  }));
  for (const reply of [huge, "<html>Not found</html>", new Response("!x", { status: 404 }), new Error("redirect")]) {
    const restarted = blocker({ easylist: reply }, first.folder);
    await restarted.refresh();
    const rules = await json(await restarted.get("/api/ad-block/rules"));
    assert.equal(rules.version, version);
    assert.deepEqual(rules.block.map((rule: { pattern: string }) => rule.pattern), ["||ads.example^"]);
  }
  first.done();
});

test("a copy younger than four days is not fetched again", async () => {
  const b = blocker({ easylist: "! list\n||ads.example^", easyprivacy: "! list", ublock: "! list" });
  await b.refresh();
  b.clock.time += 3 * 24 * 60 * 60_000;
  await b.refresh();
  assert.equal(b.asked.length, 3);
  b.clock.time += 2 * 24 * 60 * 60_000;
  await b.refresh();
  assert.equal(b.asked.length, 6);
  b.done();
});
