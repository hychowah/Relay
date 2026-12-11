import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createKeyGate } from "../server/key-gate.ts";
import { listProviderModels } from "../server/provider-models.ts";
import { liveProviders, pickListedModel } from "../shared/provider.ts";
import { ProviderSettingsStore } from "../server/provider-settings.ts";
import { Store } from "../server/store.ts";
import { createWorkspace } from "../server/app.ts";
import { startKeyGate } from "./fixtures/key-gate.ts";

test("model discovery goes through key-gate with each provider's labels and Anthropic's paging", async () => {
  for (const mode of ["deepseek", "anthropic", "openai"] as const) {
    let requests = 0;
    const keyGate = await startKeyGate((req, res) => {
      requests++;
      assert.equal(req.headers[liveProviders[mode].auth.header], liveProviders[mode].auth.prefix + `fake-${mode}-key`);
      const url = new URL(req.url!, "http://localhost");
      assert.equal(url.pathname, "/v1/models");
      assert.equal(req.method, "GET");
      if (mode === "anthropic") {
        assert.equal(req.headers["anthropic-version"], "2023-06-01");
        assert.equal(url.searchParams.get("limit"), "100");
      }
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify(url.searchParams.get("after_id") === "model-a"
        ? {data: [{id:"model-b", display_name:"Model B"}, {id:"model-a", display_name:"Model A"}, {id:"retired", lifecycle:"retired"}], has_more:false}
        : {data: [{id:"model-a", display_name:"Model A"}], has_more:mode === "anthropic", last_id:"model-a"}));
    });
    try {
      assert.deepEqual(await listProviderModels(mode, createKeyGate(keyGate.dataDir, keyGate.url)),
        mode === "anthropic" ? [{id:"model-a",name:"Model A"},{id:"model-b",name:"Model B"}] : [{id:"model-a",name:"Model A"}]);
      assert.equal(requests, mode === "anthropic" ? 2 : 1);
    } finally { await keyGate.close(); }
  }
});

test("model discovery shows key-gate's refusal and says when the provider rejects key-gate's key", async () => {
  let status = 401, requests = 0;
  const keyGate = await startKeyGate((_req, res) => {
    requests++;
    res.writeHead(status, {"Content-Type":"application/json"}).end(JSON.stringify({error:"upstream echoed fake-anthropic-key"}));
  });
  const link = createKeyGate(keyGate.dataDir, keyGate.url);
  const rejects = (message: string, code: number) => assert.rejects(listProviderModels("anthropic", link),
    (error: Error & {status?: number}) => { assert.equal(error.message, message); assert.equal(error.status, code); return true; });
  try {
    await rejects("Claude did not accept the key key-gate holds for it.", 400);
    status = 500;
    await rejects("Claude could not list models (500).", 502);
    keyGate.setNordVPN(false);
    requests = 0;
    await rejects("NordVPN is not connected, so key-gate refused the request. Connect NordVPN and try again. No API request was sent.", 403);
    assert.equal(requests, 0);
  } finally { await keyGate.close(); }
});

test("loading models refuses an old client's typed key, saves nothing and checks the page's origin", async () => {
  const dir = await mkdtemp(join(tmpdir(),"relay-model-discovery-"));
  const store = new Store(":memory:");
  const settings = new ProviderSettingsStore(dir, {});
  settings.save(settings.prepare({mode:"deepseek",model:"saved-model"}));
  const before = await readFile(join(dir,"provider.json"),"utf8");
  let calls = 0;
  const workspace = createWorkspace(store, () => [], {mode:"deepseek",model:"saved-model"}, {
    get:async mode=>({...settings.status(mode), hasKey:false}),
    update:async()=>{throw new Error("Discovery must not update settings");},
    // As runtime.ts wires it.
    models:async input=>{
      settings.prepare({...input,model:settings.status(input.mode).model});
      calls++;
      return [{id:"offered-model",name:"Offered model"}];
    },
  });
  const post = (body:unknown, origin="http://localhost")=>workspace.app.request("/api/settings/provider/models",{
    method:"POST",headers:{"Content-Type":"application/json",Origin:origin},body:JSON.stringify(body),
  });
  try {
    const response = await post({mode:"deepseek"});
    assert.equal(response.status,200);
    assert.equal(response.headers.get("cache-control"),"no-store");
    assert.deepEqual(await response.json(),{models:[{id:"offered-model",name:"Offered model",supportsReasoningEffort:false}]});
    const typed = await post({mode:"anthropic",apiKey:"synthetic-typed-key"});
    assert.equal(typed.status,400);
    const text = await typed.text();
    assert.match(text,/Relay no longer takes API keys: key-gate keeps them\. Set one with sudo key-gate set-key anthropic, then clear the key field\./);
    assert.ok(!text.includes("synthetic-typed-key"));
    assert.equal((await post({mode:"deepseek"},"https://unrelated.test")).status,403);
    assert.equal((await post({mode:"unsupported"})).status,400);
    assert.equal(calls,1);
    assert.equal(await readFile(join(dir,"provider.json"),"utf8"),before);
  } finally {
    await workspace.close(); store.close(); await rm(dir,{recursive:true,force:true});
  }
});

test("a loaded model list keeps the current model, then the default, and never picks a non-chat first entry", () => {
  const openai = ["text-embedding-3-large", "tts-1", "whisper-1", "dall-e-3", "omni-moderation-latest", "gpt-6.1-terra", "gpt-6.2-sol"]
    .map(id => ({id}));
  assert.equal(pickListedModel("openai", "", openai), "gpt-6.2-sol", "First setup starts with no model and gets the default");
  assert.equal(pickListedModel("openai", "gpt-6.1-terra", openai), "gpt-6.1-terra");
  assert.equal(pickListedModel("openai", "", openai.filter(model => model.id !== "gpt-6.2-sol")), "",
    "Without the default the user must choose");
});
