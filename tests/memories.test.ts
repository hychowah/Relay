import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { createWorkspace, type AgentHarness } from "../server/app.ts";
import { addMemories } from "../server/memories.ts";
import { Store } from "../server/store.ts";
import type { Inspection } from "../server/harness.ts";
import type { Memory, Snapshot } from "../shared/types.ts";

async function until(condition: () => boolean) {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (condition()) return;
    await delay(20);
  }
  assert.fail("Expected state did not arrive.");
}

// A chat whose agent replies at once, and whose after-reply check answers with `check`.
function setup(t: TestContext, check: (prompt: string) => Promise<string>) {
  const store = new Store(":memory:");
  const workspace = createWorkspace(store, () => [], { mode: "fixture", model: "fixture" });
  addMemories(workspace.app, store);
  const states = new Map<string, Inspection>();
  const checks: string[] = [];
  let agentSaves: Record<string, unknown> | undefined;
  const harness: AgentHarness = {
    async createSession() {
      const id = `session-${states.size + 1}`;
      states.set(id, { messages: [], status: "idle" });
      return id;
    },
    async deleteSession() {},
    async prompt(sessionId) {
      if (agentSaves) await workspace.toolHandler(sessionId, "memory_save", agentSaves);
      states.get(sessionId)!.messages.push({ id: `reply-${sessionId}`, role: "assistant", text: "Done.", createdAt: new Date().toISOString() });
    },
    async inspect(sessionId) { return states.get(sessionId)!; },
    async interrupt() {},
    async complete(prompt) { checks.push(prompt); return check(prompt); },
  };
  workspace.setHarness(harness);
  t.after(async () => { await workspace.close(); store.close(); });
  const request = (path: string, method = "GET", body?: unknown) => workspace.app.request(path, {
    method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body),
  });
  const snapshot = async (id: string) => await (await request(`/api/conversations/${id}`)).json() as Snapshot;
  return {
    checks, request, snapshot,
    agentWillSave(input: Record<string, unknown>) { agentSaves = input; },
    async chat(text: string) {
      const { id } = await (await request("/api/conversations", "POST", {})).json();
      assert.equal((await request(`/api/conversations/${id}/messages`, "POST", { text, deviceId: "desktop", tabId: "chat" })).status, 202);
      await until(() => !store.activeRun(id) && !store.snapshot(id)!.runs.some((run) => run.status === "running"));
      // close waits for the reply's task; these fake checks settle at once,
      // before close aborts them.
      await workspace.close().catch(() => {});
      return snapshot(id);
    },
  };
}

const proposal = (entries: unknown[]) => JSON.stringify({ memories: entries });

test("the after-reply check saves a stated preference as the agent's own save, citing the message", async (t) => {
  const { chat, checks, request, snapshot } = setup(t, async () => "```json\n" + proposal([{ scope: "shared", key: "Answer length",
    content: "Prefers short answers.", evidence: "i prefer   SHORT answers" }]) + "\n```");
  const after = await chat("Thanks for that. I prefer short answers.");
  assert.equal(checks.length, 1);
  assert.match(checks[0], /I prefer short answers\./);
  assert.equal(after.runs[0].status, "completed");
  const [record] = after.tools;
  assert.equal(record.name, "memory_save");
  assert.equal(record.status, "completed");
  const memory = record.output as Memory;
  assert.equal(memory.key, "answer length");
  assert.equal(memory.content, "Prefers short answers.");
  assert.equal(memory.sourceMessageId, after.messages.find((message) => message.role === "user")!.id);
  assert.equal(memory.userEdited, false);
  assert.deepEqual(after.memoryIds, [memory.id]);
  await request(`/api/memories/${memory.id}`, "DELETE");
  assert.deepEqual((await snapshot(after.conversation.id)).memoryIds, []);
});

test("the check is skipped when the agent already saved during the reply", async (t) => {
  const { chat, checks, agentWillSave } = setup(t, async () => assert.fail("The check must not run"));
  agentWillSave({ scope: "shared", key: "tone", content: "Plain English." });
  const after = await chat("Always use plain English.");
  assert.equal(checks.length, 0);
  assert.equal(after.tools.length, 1);
});

test("a failing or unreadable check saves nothing and leaves the reply completed", async (t) => {
  for (const [answer, warnings] of [[async () => { throw new Error("provider down"); }, 1], [async () => "not json", 0],
    [async () => proposal([{ scope: "shared", key: "tone", content: "Plain.", evidence: "plain English" }, { scope: "team" }]), 0],
    [async () => proposal([{ scope: "shared", key: "editor", content: "Uses Vim.", evidence: "I use Vim" }]), 0],
  ] as const) {
    const { chat } = setup(t, answer);
    const warn = t.mock.method(console, "warn", () => {});
    const after = await chat("Always use plain English.");
    assert.equal(after.runs[0].status, "completed");
    assert.deepEqual([after.tools, after.memoryIds], [[], []]);
    assert.equal(warn.mock.callCount(), warnings);
    warn.mock.restore();
  }
});

test("the check never re-creates a key the user forgot", async (t) => {
  const { chat, request } = setup(t, async () => proposal([
    { scope: "shared", key: "tone", content: "Plain English.", evidence: "always use plain English" },
  ]));
  const forgotten = await (await request("/api/memories", "POST", { key: "tone", content: "Formal." })).json() as Memory;
  await request(`/api/memories/${forgotten.id}`, "DELETE");
  const after = await chat("Please always use plain English.");
  assert.deepEqual([after.tools, after.memoryIds], [[], []]);
});
