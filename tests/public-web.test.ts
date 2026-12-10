import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { createPublicWeb } from "../server/public-web.ts";

// A stand-in for Exa's hosted search server, answering as it does: server-sent events.
async function fakeExa(answer: (call: { name: string; arguments: Record<string, unknown> }) => { status?: number; result?: unknown }) {
  const calls: { name: string; arguments: Record<string, unknown> }[] = [];
  const server = createServer(async (request, response) => {
    let body = "";
    for await (const part of request) body += part;
    const { id, method, params } = JSON.parse(body);
    assert.equal(method, "tools/call");
    calls.push(params);
    const { status = 200, result } = answer(params);
    if (status !== 200) return response.writeHead(status).end();
    response.writeHead(200, { "Content-Type": "text/event-stream" })
      .end(`event: message\ndata: ${JSON.stringify({ result, jsonrpc: "2.0", id })}\n\n`);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`, calls, close: () => server.close() };
}

test("web searches and page reads go to Exa after the network check and return its text", async () => {
  const exa = await fakeExa(({ name }) => ({ result: { content: [{ type: "text", text: `${name} answer` }] } }));
  let checks = 0;
  const web = createPublicWeb(async () => { checks++; }, exa.url);
  try {
    assert.equal(await web.search("boiling point of water at altitude"), "web_search_exa answer");
    assert.equal(await web.read("https://example.com/a", 0), "web_fetch_exa answer");
    assert.equal(await web.read("https://example.com/a", 2998), "web_fetch_exa answer");
    assert.deepEqual(exa.calls, [
      { name: "web_search_exa", arguments: { query: "boiling point of water at altitude" } },
      { name: "web_fetch_exa", arguments: { urls: ["https://example.com/a"] } },
      { name: "web_fetch_exa", arguments: { urls: ["https://example.com/a"], offset: 2998 } },
    ]);
    assert.equal(checks, 3);
  } finally {
    exa.close();
  }
});

test("Exa's errors and limit reach the agent as plain messages, and a failed network check sends nothing", async () => {
  const exa = await fakeExa(({ name }) => name === "web_search_exa" ? { status: 429 }
    : { result: { content: [{ type: "text", text: "Error fetching URL(s): https://example.com/a: CRAWL_UNKNOWN_ERROR" }], isError: true } });
  try {
    await assert.rejects(createPublicWeb(async () => {}, exa.url).search("news"), /limit is used up/);
    await assert.rejects(createPublicWeb(async () => {}, exa.url).read("https://example.com/a", 0), /CRAWL_UNKNOWN_ERROR/);
    await assert.rejects(createPublicWeb(async () => { throw new Error("NordVPN is not connected"); }, exa.url).search("news"),
      /NordVPN/);
    assert.equal(exa.calls.length, 2);
  } finally {
    exa.close();
  }
});
