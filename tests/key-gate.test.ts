import test from "node:test";
import assert from "node:assert/strict";
import { createServer, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createKeyGate } from "../server/key-gate.ts";
import { refusal } from "../server/provider-connection.ts";
import { startKeyGate } from "./fixtures/key-gate.ts";

test("send puts the pass in each provider's place, keeps only the allowed headers, and reads a pass written after start", async () => {
  const received: Array<{url: string|undefined; method: string|undefined; headers: IncomingHttpHeaders; body: string}> = [];
  const server = createServer(async (req, res) => {
    let body = ""; for await (const chunk of req) body += chunk;
    received.push({url: req.url, method: req.method, headers: req.headers, body});
    res.writeHead(200, {"Content-Type": "application/json"}).end("{}");
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const dataDir = await mkdtemp(join(tmpdir(), "relay-key-gate-link-"));
  const link = createKeyGate(dataDir, `http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  try {
    const missing = await link.send("deepseek", "/v1/models", {method: "GET"});
    assert.equal(missing.status, 503);
    assert.equal(missing.headers.get("x-should-retry"), "false");
    assert.deepEqual(await refusal(missing), {
      reason: `Relay has no key-gate pass for DeepSeek. Give it one with: sudo key-gate add relay-deepseek deepseek > "$RELAY_DATA_DIR/key-gate/deepseek". No API request was sent.`,
      retry: false,
    });
    assert.equal(received.length, 0, "Without a pass nothing is sent");
    await mkdir(join(dataDir, "key-gate"));
    for (const mode of ["anthropic", "deepseek", "openai"])
      await writeFile(join(dataDir, "key-gate", mode), `pass-for-${mode}\n`);
    const headers = {"content-type": "application/json", accept: "text/event-stream", "anthropic-version": "2023-06-01",
      "anthropic-beta": "synthetic-beta", cookie: "must-not-forward", authorization: "Bearer agent-token", "x-api-key": "agent-token",
      "user-agent": "agent"};
    for (const mode of ["anthropic", "deepseek", "openai"] as const) {
      const answer = await link.send(mode, "/v1/messages?beta=true", {method: "POST", headers, body: new TextEncoder().encode('{"a":1}')});
      assert.equal(answer.status, 200);
    }
    assert.deepEqual(received.map(request => [request.url, request.method, request.body]),
      Array(3).fill(["/v1/messages?beta=true", "POST", '{"a":1}']));
    const [anthropic, deepseek, openai] = received.map(request => request.headers);
    assert.equal(anthropic["x-api-key"], "pass-for-anthropic");
    assert.equal(anthropic.authorization, undefined);
    assert.equal(deepseek.authorization, "Bearer pass-for-deepseek");
    assert.equal(openai.authorization, "Bearer pass-for-openai");
    for (const sent of [deepseek, openai]) assert.equal(sent["x-api-key"], undefined);
    for (const sent of received.map(request => request.headers)) {
      assert.equal(sent["content-length"], "7");
      assert.equal(sent["content-type"], "application/json");
      assert.equal(sent.accept, "text/event-stream");
      assert.equal(sent["anthropic-version"], "2023-06-01");
      assert.equal(sent["anthropic-beta"], "synthetic-beta");
      assert.equal(sent.cookie, undefined);
      assert.notEqual(sent["user-agent"], "agent");
    }
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(dataDir, {recursive: true, force: true});
  }
});

test("with key-gate down Relay answers itself, and an abort throws", async () => {
  const probe = createServer();
  await new Promise<void>(resolve => probe.listen(0, "127.0.0.1", resolve));
  const port = (probe.address() as AddressInfo).port;
  await new Promise<void>(resolve => probe.close(() => resolve()));
  const keyGate = await startKeyGate(() => assert.fail("Nothing is sent"));
  try {
    const link = createKeyGate(keyGate.dataDir, `http://127.0.0.1:${port}`);
    const answer = await link.send("openai", "/v1/models", {method: "GET"});
    assert.equal(answer.status, 503);
    assert.deepEqual(await refusal(answer), {
      reason: `Relay could not reach key-gate at 127.0.0.1:${port}; check that the key-gate service is running. No API request was sent.`,
      retry: false,
    });
    assert.deepEqual(await link.status("openai"), {hasKey: false,
      keyStatus: `Relay could not reach key-gate at 127.0.0.1:${port}; check that the key-gate service is running. No API request was sent.`});
    const aborted = new AbortController(); aborted.abort();
    await assert.rejects(createKeyGate(keyGate.dataDir, keyGate.url).send("openai", "/v1/models", {method: "GET", signal: aborted.signal}),
      (error: Error) => error.name === "AbortError");
  } finally { await keyGate.close(); }
});

test("status gives one sentence for each answer key-gate can give", async () => {
  const keyGate = await startKeyGate(() => assert.fail("A status question reaches no provider"), {keys: ["anthropic"]});
  try {
    const link = createKeyGate(keyGate.dataDir, keyGate.url);
    keyGate.setNordVPN(false);
    assert.deepEqual(await link.status("anthropic"), {hasKey: true, keyStatus: "key-gate holds the Claude key"});
    assert.deepEqual(await link.status("openai"), {hasKey: false,
      keyStatus: "key-gate holds no OpenAI key; set it with sudo key-gate set-key openai"});
    const passes = join(keyGate.dataDir, "key-gate");
    await writeFile(join(passes, "deepseek"), await readFile(join(passes, "openai")));
    assert.deepEqual(await link.status("deepseek"), {hasKey: false,
      keyStatus: "Relay's DeepSeek pass belongs to key-gate's openai service"});
    await writeFile(join(passes, "deepseek"), "a-cancelled-pass\n");
    assert.deepEqual(await link.status("deepseek"), {hasKey: false,
      keyStatus: "key-gate does not know this pass: it is wrong or was cancelled. No API request was sent."});
    await rm(join(passes, "openai"));
    assert.match((await link.status("openai")).keyStatus, /^Relay has no key-gate pass for OpenAI/);
    for (const mode of ["anthropic", "deepseek", "openai"] as const)
      assert.ok(!JSON.stringify(await link.status(mode)).includes("kg-"), "No status shows a pass");
  } finally { await keyGate.close(); }
});

test("status says so when key-gate's answer is not a status answer", async () => {
  const server = createServer((_req, res) => res.writeHead(200, {"Content-Type": "application/json"}).end("{}"));
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const keyGate = await startKeyGate(() => assert.fail("Nothing is sent"));
  try {
    const link = createKeyGate(keyGate.dataDir, `http://127.0.0.1:${(server.address() as AddressInfo).port}`);
    assert.deepEqual(await link.status("anthropic"), {hasKey: false, keyStatus: "key-gate gave no status answer (200)"});
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await keyGate.close();
  }
});
