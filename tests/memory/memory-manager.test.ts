import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { type AgentHarness, createWorkspace } from "../../server/app.ts";
import type { Inspection } from "../../server/harness.ts";
import { Store } from "../../server/store.ts";
import type { Conversation, Run } from "../../shared/types.ts";
import type { ManagerModule } from "../../server/memory/index.ts";
import * as invented from "../fixtures/invented-memory.ts";

test("a manager with only what ManagerModule asks for, and tables of its own, answers a question through Relay's own calls", { timeout: 20_000 }, async (t) => {
  const store = new Store(":memory:"), { openMemory }: ManagerModule = invented, memory = openMemory(store["db"], store);
  // Relay finds no other memory here, so a call beyond MemoryManager throws and fails this test. Its projects are not in the table of the real one.
  Object.assign(store, { memory });
  const at = "2026-12-01T09:00:00.000Z";
  memory.load({ projects: [{ id: "hand", name: "Hand", createdAt: at, page: { version: 0, text: "" } }], forgotten: [], gaps: [], memories: [{ id: "cover", botId: null, projectId: null, key: "cover", appliesTo: "", createdAt: at,
    versions: [{ versionId: "loaded", content: "The cover is 3 mm.", origin: "stated", statedAt: at, savedAt: at }] }] });
  store.releases.use({ provider: "fixture", model: "model", effort: "default", prompt: "" }, memory.describe());

  const workspace = createWorkspace(store, () => [], { mode: "fixture", model: "model" }), sessions = new Map<string, Inspection>();
  // It saves what it is told, and answers a question from what the step and a search give it, after it marks its last answer as wrong.
  workspace.setHarness({
    async createSession() { sessions.set(`session-${sessions.size}`, { messages: [], status: "idle" }); return `session-${sessions.size - 1}`; },
    async deleteSession() {},
    async interrupt() {},
    async inspect(id) { return sessions.get(id)!; },
    async prompt(id, text) {
      const { step, notes } = workspace.agentContext(id) as unknown as { step: string; notes: Array<{ content: string }> };
      const tool = (name: string, input: object) => workspace.toolHandler(id, name, input, { step }) as Promise<any>;
      if (text.endsWith("?")) assert.deepEqual(await tool("answer_wrong", { note: "It said too little." }), { messageId: "reply-0", by: "agent" });
      const reply = text.endsWith("?") ? [...notes, ...await tool("memory_search", { query: "housing" })].map(({ content }) => content).join(" ")
        : `Saved ${(await tool("memory_save", { key: "housing", content: text, words: text })).key}.`;
      sessions.get(id)!.messages.push({ id: `reply-${sessions.get(id)!.messages.length}`, role: "assistant", text: reply, createdAt: new Date().toISOString() });
    },
    async complete(prompt) { return prompt.endsWith("?") ? "[]" : '[{"key":"material","content":"It is steel.","words":"steel"}]'; },
  } satisfies AgentHarness);
  t.after(async () => { await workspace.close(); store.close(); });

  const post = async <T>(path: string, body: object) => {
    const response = await workspace.app.request(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    assert.ok(response.ok, await response.clone().text());
    return await response.json() as T;
  };
  const chat = await post<Conversation>("/api/conversations", {});
  store.setChatProject(chat.id, "hand");
  const ask = async (text: string) => {
    const { id } = await post<Run>(`/api/conversations/${chat.id}/messages`, { text, deviceId: "device", tabId: "tab" });
    while (store.run(id)!.status !== "failed" && !store.run(id)!.memoryChecks) await delay(20);
    const { status, error, memoryChecks, releaseId, projectId } = store.run(id)!, { reads, saves } = memory.record(id);
    assert.deepEqual([status, error, releaseId, projectId], ["completed", undefined, store.releases.current(), "hand"]);
    return { reply: store.chat(chat.id)!.messages.at(-1)!.text, check: memoryChecks![0].outcome, steps: store.steps.of(id).map(({ seq }) => seq),
      reads: reads.map(({ step, path, position }) => [step, path, position]), saves: saves.map(({ position }) => position) };
  };
  assert.deepEqual(await ask("The housing is 18 mm steel."),
    { reply: "Saved housing.", check: "saved", steps: [1], reads: [[1, "context", 1]], saves: [2, 3] });
  assert.deepEqual(await ask("How thick are the cover and the housing?"),
    { reply: "The cover is 3 mm. The housing is 18 mm steel. It is steel. The housing is 18 mm steel.", check: "nothing", steps: [3],
      reads: [[1, "context", 3], [1, "memory_search", 3]], saves: [] });
});
