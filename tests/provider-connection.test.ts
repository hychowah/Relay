import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { startProviderGateway } from "../server/provider-gateway.ts";
import { listProviderModels } from "../server/provider-models.ts";
import { providerConnection } from "../server/runtime.ts";

async function workspace(t: TestContext) {
  const previous = process.env.RELAY_PROVIDER_ACCESS;
  t.after(() => {
    if (previous === undefined) delete process.env.RELAY_PROVIDER_ACCESS;
    else process.env.RELAY_PROVIDER_ACCESS = previous;
  });
  const dir = await mkdtemp(join(tmpdir(), "relay-direct-"));
  t.after(() => rm(dir, {recursive: true, force: true}));
  await mkdir(join(dir, "provider-keys"));
  return dir;
}

test("direct model discovery uses the provider's HTTPS API and local key", async t => {
  const dir = await workspace(t);
  process.env.RELAY_PROVIDER_ACCESS = "direct";
  const connection = providerConnection(dir);
  const sent: Request[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    sent.push(new Request(url, init));
    return Response.json({data: [{id: "chat"}]});
  });
  for (const mode of ["anthropic", "deepseek", "openai"] as const) {
    await writeFile(join(dir, "provider-keys", mode), `synthetic-${mode}\n`);
    const status = await connection.status(mode);
    assert.ok(status.hasKey);
    assert.doesNotMatch(status.keyStatus, /synthetic/);
    assert.deepEqual(await listProviderModels(mode, connection), [{id:"chat", name:"chat"}]);
    const request = sent.pop()!;
    assert.equal(request.url, `https://api.${mode}.com/v1/models${mode === "anthropic" ? "?limit=100" : ""}`);
    assert.equal(request.redirect, "error");
    assert.equal(request.headers.get("authorization"), mode === "anthropic" ? null : `Bearer synthetic-${mode}`);
    assert.equal(request.headers.get("x-api-key"), mode === "anthropic" ? "synthetic-anthropic" : null);
  }
});

test("direct chat streams through the token gateway, rotates keys and masks upstream errors", {timeout: 5000}, async t => {
  const dir = await workspace(t);
  const file = join(dir, "provider-keys", "openai");
  process.env.RELAY_PROVIDER_ACCESS = "direct";
  const connection = providerConnection(dir);
  const gateway = await startProviderGateway("openai", connection);
  t.after(() => gateway.close());
  const local = fetch;
  const chat = () => local(gateway.url + "/responses", {
    method: "POST", headers: {authorization: "Bearer " + gateway.token}, body: "{}",
  });
  let status = 200;
  const stream = new TransformStream<Uint8Array, Uint8Array>();
  const writer = stream.writable.getWriter();
  const sent: string[] = [];
  t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    const credential = new Headers(init.headers).get("authorization")!;
    sent.push(credential);
    return status === 200
      ? new Response(stream.readable, {headers: {"content-type": "text/event-stream"}})
      : new Response(credential, {status});
  });
  assert.equal((await connection.status("openai")).hasKey, false);
  assert.match(await (await chat()).text(), /provider-keys\/openai/);
  await writeFile(file, "first");
  const first = chat();
  await writer.write(new TextEncoder().encode("data: reply\n\n"));
  const reader = (await first).body!.getReader();
  assert.equal(new TextDecoder().decode((await reader.read()).value), "data: reply\n\n");
  await writer.close();
  assert.ok((await reader.read()).done);
  status = 401;
  await writeFile(file, "second");
  const error = await chat();
  assert.equal(error.status, 401);
  assert.doesNotMatch(await error.text(), /second/);
  assert.deepEqual(sent, ["Bearer first", "Bearer second"]);
  for (status of [429, 503]) {
    const transient = await chat();
    assert.equal(transient.status, status);
    assert.doesNotMatch(await transient.text(), /second/);
    await assert.rejects(listProviderModels("openai", connection), {
      status: 502, message: `OpenAI could not list models (${status}).`,
    });
  }
});

test("key-gate remains the default even with a direct key and a VPN refusal or outage", async t => {
  const dir = await workspace(t);
  await writeFile(join(dir, "provider-keys", "deepseek"), "synthetic-direct");
  await mkdir(join(dir, "key-gate"));
  await writeFile(join(dir, "key-gate", "deepseek"), "synthetic-pass");
  delete process.env.RELAY_PROVIDER_ACCESS;
  const connection = providerConnection(dir);
  const sent: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string) => {
    sent.push(url);
    if (sent.length > 1) throw new Error("down");
    return new Response("VPN refused", {status: 503});
  });
  await assert.rejects(listProviderModels("deepseek", connection), /VPN refused/);
  await assert.rejects(listProviderModels("deepseek", connection), /no usable answer/);
  assert.deepEqual(sent, Array(2).fill("http://127.0.0.1:3280/v1/models"));
  process.env.RELAY_PROVIDER_ACCESS = "typo";
  assert.throws(() => providerConnection(dir), /RELAY_PROVIDER_ACCESS/);
});
