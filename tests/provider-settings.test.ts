import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { ProviderSettingsStore } from "../server/provider-settings.ts";
import { Store } from "../server/store.ts";
import { createWorkspace } from "../server/app.ts";
import type { ProviderMode, ProviderSettings, ProviderUpdate } from "../shared/types.ts";
import { createKeyGate } from "../server/key-gate.ts";
import { startKeyGate } from "./fixtures/key-gate.ts";

test("thinking effort retains provider defaults, validates model support, and survives reload", async () => {
  const dir = await mkdtemp(join(tmpdir(), "relay-provider-effort-"));
  try {
    let settings = new ProviderSettingsStore(dir, {});
    assert.equal(settings.status().reasoningEffort, undefined);
    for (const reasoningEffort of ["none", "low", "medium", "high", "xhigh", "max", "default"] as const) {
      const input = { mode: "openai" as const, model: "gpt-6.1-terra", reasoningEffort };
      assert.equal(settings.prepare(input).reasoningEffort, reasoningEffort);
    }
    for (const reasoningEffort of ["none", "low", "high", "max", "default"] as const) {
      settings.save(settings.prepare({ mode: "deepseek", model: "deepseek-flash", reasoningEffort }));
      settings = new ProviderSettingsStore(dir, {});
      assert.equal(settings.status().reasoningEffort, reasoningEffort);
      const unchanged = settings.prepare({ mode: "deepseek", model: "deepseek-v4-pro" });
      assert.equal(unchanged.reasoningEffort, reasoningEffort);
    }
    for (const reasoningEffort of ["medium", "xhigh", "ultra", 1, null]) {
      assert.throws(() => settings.prepare({ mode: "deepseek", model: "deepseek-flash", reasoningEffort } as ProviderUpdate), /supported thinking effort/);
    }
    assert.throws(() => settings.prepare({ mode: "deepseek", model: "unverified-model", reasoningEffort: "max" }), /supported for/);
    settings.save(settings.prepare({ mode: "deepseek", model: "deepseek-flash", reasoningEffort: "max" }));
    assert.equal(settings.prepare({ mode: "deepseek", model: "unverified-model" }).reasoningEffort, undefined);
    assert.equal(settings.prepare({ mode: "fixture", model: "deepseek-flash" }).reasoningEffort, "max");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("provider settings persist privately and override environment defaults, and never need a key", async () => {
  const dir = await mkdtemp(join(tmpdir(), "relay-provider-"));
  try {
    let settings = new ProviderSettingsStore(dir, {
      RELAY_PROVIDER: "fixture",
      DEEPSEEK_MODEL: "initial-model",
    });
    assert.deepEqual(settings.status(), { mode: "fixture", model: "initial-model" });
    settings.save(settings.prepare({ mode: "deepseek", model: " selected-model " }));
    assert.equal((await stat(join(dir, "provider.json"))).mode & 0o777, 0o600);
    settings = new ProviderSettingsStore(dir, {
      RELAY_PROVIDER: "fixture",
      DEEPSEEK_MODEL: "ignored-env-model",
    });
    assert.deepEqual(settings.status(), { mode: "deepseek", model: "selected-model" });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a provider.json saved before key-gate loses its keys on load and is rewritten privately", async () => {
  const dir = await mkdtemp(join(tmpdir(), "relay-provider-legacy-"));
  try {
    await writeFile(join(dir, "provider.json"), JSON.stringify({mode: "anthropic", connections: {
      deepseek: {model: "deepseek-flash", apiKey: "synthetic-deepseek", reasoningEffort: "high"},
      anthropic: {model: "claude-sonnet-5-5", apiKey: "synthetic-claude"},
    }}), {mode: 0o644});
    const settings = new ProviderSettingsStore(dir, {});
    assert.deepEqual(JSON.parse(await readFile(join(dir, "provider.json"), "utf8")), {mode: "anthropic", connections: {
      deepseek: {model: "deepseek-flash", reasoningEffort: "high"},
      anthropic: {model: "claude-sonnet-5-5"},
    }});
    assert.equal((await stat(join(dir, "provider.json"))).mode & 0o777, 0o600);
    assert.deepEqual(settings.status(), {mode: "anthropic", model: "claude-sonnet-5-5"});
    assert.deepEqual(settings.status("deepseek"), {mode: "deepseek", model: "deepseek-flash", reasoningEffort: "high"});
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("provider HTTP settings show key-gate's status without a pass, refuse typed keys, and enforce origin, active-work and apply gates", async () => {
  const dir = await mkdtemp(join(tmpdir(), "relay-provider-api-"));
  const store = new Store(":memory:");
  const settings = new ProviderSettingsStore(dir, {});
  const keyGate = await startKeyGate(() => assert.fail("Settings reach no provider"));
  const link = createKeyGate(keyGate.dataDir, keyGate.url);
  // As runtime.ts wires it.
  const status = async (mode?: ProviderMode): Promise<ProviderSettings> => {
    const saved = settings.status(mode);
    return saved.mode === "fixture" ? {...saved, hasKey: false} : {...saved, ...await link.status(saved.mode)};
  };
  let updateStarted = false;
  let applyGate: Promise<void> | undefined;
  let failApply: (error: Error) => void = () => {};
  let running = false;
  const workspace = createWorkspace(
    store,
    () => [],
    { mode: "fixture", model: "fixture" },
    {
      get: status,
      models: async () => [],
      update: async (input) => {
        const next = settings.prepare(input);
        updateStarted = true;
        if (applyGate !== undefined) await applyGate;
        settings.save(next);
        return status();
      },
    },
  );
  workspace.setHarness({
    complete: async () => "",
    async deleteSession() {},
    async createSession() {
      return "synthetic-session";
    },
    async prompt() {
      running = true;
    },
    async inspect() {
      return { messages: [], status: running ? "running" : "idle" };
    },
    async interrupt() {
      running = false;
    },
  });
  const post = (path: string, body: unknown, origin = "http://localhost") =>
    workspace.app.request(path, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: origin },
      body: JSON.stringify(body),
    });
  const change: ProviderUpdate = { mode: "deepseek", model: "model-a" };
  const passes = await Promise.all(["anthropic", "deepseek", "openai"].map(mode => readFile(join(keyGate.dataDir, "key-gate", mode), "utf8")));
  try {
    for (const reasoningEffort of ["medium", "xhigh"]) {
      const response = await post("/api/settings/provider", { ...change, reasoningEffort });
      assert.equal(response.status, 400);
    }
    const typed = await post("/api/settings/provider", { ...change, apiKey: "synthetic-typed-key" });
    assert.equal(typed.status, 400);
    const refusal = await typed.text();
    assert.match(refusal, /Configure credentials on the Relay server, then clear the key field\./);
    assert.ok(!refusal.includes("synthetic-typed-key"));
    assert.equal(
      (await post("/api/settings/provider", change, "https://unrelated.test"))
        .status,
      403,
    );
    assert.equal(updateStarted, false);
    const response = await post("/api/settings/provider", change);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      mode: "deepseek",
      model: "model-a",
      hasKey: true,
      keyStatus: "key-gate holds the DeepSeek key",
    });
    assert.ok(!(await readFile(join(dir, "provider.json"), "utf8")).includes("synthetic-typed-key"));
    for (const path of ["/api/settings/provider", "/api/settings/provider?mode=openai", "/api/config"]) {
      const publicText = await (await workspace.app.request(path)).text();
      for (const pass of passes) assert.ok(!publicText.includes(pass.trim()), "No pass appears in public output");
      assert.ok(!publicText.includes("apiKey"));
    }
    assert.deepEqual(await (await workspace.app.request("/api/settings/provider?mode=fixture")).json(),
      { mode: "fixture", model: "deepseek-flash", hasKey: false }, "The fixture has no key status");
    for (const reasoningEffort of ["none", "low", "high", "max", "default"]) {
      const response = await post("/api/settings/provider", { mode: "deepseek", model: "deepseek-flash", reasoningEffort });
      assert.equal(response.status, 200);
      assert.equal((await response.json()).reasoningEffort, reasoningEffort);
      assert.equal((await (await workspace.app.request("/api/settings/provider")).json()).reasoningEffort, reasoningEffort);
    }
    // Restore the initial selection before exercising restart failure recovery.
    await post("/api/settings/provider", change);
    const conversation = await (await post("/api/conversations", {})).json();
    updateStarted = false;
    applyGate = new Promise<void>((_resolve, reject) => {
      failApply = reject;
    });
    const applying = post("/api/settings/provider", {
      mode: "deepseek",
      model: "would-fail",
    });
    for (let attempt = 0; !updateStarted && attempt < 100; attempt++)
      await delay(10);
    assert.equal(updateStarted, true);
    const message = { text: "A question", deviceId: "desktop", tabId: "tab" };
    assert.equal(
      (await post(`/api/conversations/${conversation.id}/messages`, message))
        .status,
      409,
    );
    assert.equal((await post("/api/conversations", {})).status, 409);
    assert.equal((await post("/api/settings/provider", change)).status, 409);
    failApply(new Error("Synthetic restart failed"));
    assert.equal((await applying).status, 502);
    assert.deepEqual(settings.status(), { mode: "deepseek", model: "model-a" });
    applyGate = undefined;
    assert.equal(
      (
        await post("/api/settings/provider", {
          mode: "fixture",
          model: "deepseek-flash",
        })
      ).status,
      200,
    );
    assert.equal(
      (await post(`/api/conversations/${conversation.id}/messages`, message))
        .status,
      202,
    );
    assert.equal((await post("/api/settings/provider", change)).status, 409);
  } finally {
    await workspace.close();
    store.close();
    await keyGate.close();
    await rm(dir, { recursive: true, force: true });
  }
});


test("Claude and DeepSeek keep separate models and thinking effort across switching", async () => {
  const dir = await mkdtemp(join(tmpdir(), "relay-provider-switch-"));
  try {
    let settings = new ProviderSettingsStore(dir, {});
    settings.save(settings.prepare({mode:"deepseek", model:"deepseek-flash", reasoningEffort:"high"}));
    settings.save(settings.prepare({mode:"anthropic", model:"claude-sonnet-5-5"}));
    assert.equal(settings.status().reasoningEffort, undefined);
    const terra = {mode:"openai" as const, model:"gpt-6.1-terra", reasoningEffort:"xhigh" as const};
    settings.save(settings.prepare(terra));
    settings = new ProviderSettingsStore(dir, {});
    settings.save(settings.prepare({mode:"deepseek", model:settings.status("deepseek").model}));
    assert.deepEqual(settings.status(), {mode:"deepseek", model:"deepseek-flash", reasoningEffort:"high"});
    settings.save(settings.prepare({mode:"fixture", model:"deepseek-flash"}));
    assert.deepEqual(settings.status("openai"), terra);
    assert.deepEqual(settings.status("anthropic"), {mode:"anthropic", model:"claude-sonnet-5-5"});
    assert.equal((await stat(join(dir,"provider.json"))).mode & 0o777, 0o600);
    assert.throws(() => settings.prepare({mode:"anthropic", model:"claude-sonnet-5-5", reasoningEffort:"high"}), /supported for/);
    assert.throws(() => settings.prepare({mode:"anthropic", model:"deepseek-flash", reasoningEffort:"high"}), /supported for/,
      "A model name alone cannot enable another provider's options");
  } finally { await rm(dir, {recursive:true, force:true}); }
});
