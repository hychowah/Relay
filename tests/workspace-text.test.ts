import assert from "node:assert/strict";
import test from "node:test";
import { createWorkspace } from "../server/app.ts";
import plugin from "../server/opencode-plugin.ts";
import { Store } from "../server/store.ts";

test("the model reads memory's guidance once, before the state, and never the name of the step", async (t) => {
  const store = new Store(":memory:"), workspace = createWorkspace(store, () => [], { mode: "fixture", model: "model" });
  t.after(() => store.close());
  store.startRun(store.createConversation("Chat", "session").id, "Hello", "device", "tab");
  const { guidance, step, ...state } = workspace.agentContext("session")!;
  t.mock.method(globalThis, "fetch", async () => Response.json({ guidance, step, ...state }));
  const hooks: Array<[string, (event: any) => Promise<void>]> = [];
  await plugin.setup({ options: { callbackUrl: "http://relay", callbackToken: "", imageInput: true },
    session: { hook: async (name: string, run: any) => void hooks.push([name, run]) }, tool: { transform: async () => {} } } as any);
  const event = { sessionID: "session", agent: "relay", tools: {}, options: {}, messages: [], system: [] as Array<{ text: string }> };
  for (const [name, run] of hooks) if (name === "context") await run(event);

  const [{ text }] = event.system, line = text.indexOf("\n");
  assert.match(guidance, /call memory_save in the same step, before saying noted\.$/);
  assert.equal(text.slice(0, line).split(guidance).length, 2);
  assert.deepEqual(JSON.parse(text.slice(line)), JSON.parse(JSON.stringify(state)));
});
