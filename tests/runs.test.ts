import test from "node:test";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { createWorkspace, type AgentHarness, type ProviderControls, type RegisteredApp } from "../server/app.ts";
import { Store } from "../server/store.ts";
import type { ProviderSettings } from "../shared/types.ts";

// How each way an agent run can end is recorded, and what may still happen
// around a run while it stops.

const source = { appId: "rooms", resourceId: "plan", revision: "v1", title: "Plan", sourceUrl: "https://rooms.test/plan" };
const question = { text: "Question", deviceId: "desktop", tabId: "tab" };
const busy = "Wait for current replies or settings changes to finish, then save again.";

function gate() {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => { open = resolve; });
  return { opened, open };
}

async function until(condition: () => boolean) {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (condition()) return;
    await delay(10);
  }
  assert.fail("Expected state did not arrive.");
}

function setup(harness: Partial<AgentHarness> = {}, apps: RegisteredApp[] = []) {
  const store = new Store(":memory:");
  const settings = { mode: "fixture", model: "fixture", hasKey: false } satisfies ProviderSettings;
  const controls: ProviderControls = {
    async get() { return settings; },
    async models() { return []; },
    async update() { return settings; },
  };
  const workspace = createWorkspace(store, () => apps, { mode: "fixture", model: "fixture" }, controls);
  workspace.setHarness({
    complete: async () => "",
    async deleteSession() {},
    async createSession() { return "session-1"; },
    async prompt() {},
    async inspect() { return { messages: [], status: "running" }; },
    async interrupt() {},
    ...harness,
  });
  const post = (path: string, body: unknown = {}) => workspace.app.request(path, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  const ask = async () => {
    const conversation = await (await post("/api/conversations")).json();
    const run = await (await post(`/api/conversations/${conversation.id}/messages`, question)).json();
    return { conversationId: conversation.id as string, runId: run.id as string };
  };
  const switchProvider = () => post("/api/settings/provider", { mode: "fixture", model: "fixture" });
  return { store, workspace, post, ask, switchProvider };
}

test("an agent failure, reported or thrown, fails the run and its pending commands", async () => {
  for (const kind of ["reported", "thrown"]) {
    const turn = gate();
    const { store, workspace, ask } = setup({
      async inspect(_session, scope) {
        if (scope !== "turn") return { messages: [], status: "idle" };
        await turn.opened;
        if (kind === "thrown") throw new Error("Provider refused");
        return { messages: [], status: "error", error: "Provider refused" };
      },
    });
    try {
      const { runId } = await ask();
      await delay(10);
      const command = store.createCommand(store.run(runId)!, source, "plan");
      turn.open();
      await until(() => store.run(runId)!.status !== "running");
      assert.equal(store.run(runId)!.status, "failed", kind);
      assert.equal(store.run(runId)!.error, "Provider refused", kind);
      assert.equal(store.command(command.id)!.status, "failed", kind);
      assert.equal(store.command(command.id)!.error, "The agent request failed.", kind);
    } finally {
      turn.open();
      await workspace.close();
      store.close();
    }
  }
});

test("a Stop the agent does not confirm leaves the run interrupted and answers with the agent's error", async () => {
  const { store, workspace, post, ask } = setup({
    async interrupt() { throw new Error("Agent unreachable"); },
  });
  try {
    const { runId } = await ask();
    await delay(10);
    const command = store.createCommand(store.run(runId)!, source, "plan");
    const response = await post(`/api/runs/${runId}/cancel`);
    assert.equal(response.status, 502);
    assert.deepEqual(await response.json(), { error: "Agent unreachable" });
    assert.equal(store.run(runId)!.status, "interrupted");
    assert.equal(store.run(runId)!.error, "The agent did not confirm cancellation.");
    assert.equal(store.command(command.id)!.status, "failed");
    assert.equal(store.command(command.id)!.error, "The request was cancelled.");
  } finally {
    await workspace.close();
    store.close();
  }
});

test("closing Relay during a run ends it at once and queues no work after the interrupt", async () => {
  for (const stage of ["inspection", "admission"]) {
    const calls: string[] = [];
    const held = gate();
    const { store, workspace, post, ask, switchProvider } = setup({
      async inspect(_session, scope) {
        if (stage === "inspection" && scope !== "turn") await held.opened;
        return { messages: [], status: "running" };
      },
      async prompt() {
        calls.push("admitting");
        if (stage === "admission") await held.opened;
        calls.push("admitted");
      },
      async interrupt() { calls.push("interrupted"); },
    });
    try {
      const { conversationId, runId } = await ask();
      if (stage === "admission") await until(() => calls.includes("admitting"));
      else await delay(10);
      const command = store.createCommand(store.run(runId)!, source, "plan");
      const closing = workspace.close();
      assert.equal(store.run(runId)!.status, "interrupted", stage);
      assert.equal(store.run(runId)!.error, "Relay stopped before this run finished.", stage);
      assert.equal(store.command(command.id)!.error, "Relay stopped.", stage);
      const message = await post(`/api/conversations/${conversationId}/messages`, question);
      assert.equal(message.status, 503, stage);
      assert.deepEqual(await message.json(), { error: "Relay is stopping." });
      assert.equal((await switchProvider()).status, 503, stage);
      held.open();
      await closing;
      assert.deepEqual(calls, stage === "inspection" ? ["interrupted"] : ["admitting", "admitted", "interrupted"]);
      assert.equal(store.run(runId)!.status, "interrupted", stage);
    } finally {
      held.open();
      await workspace.close();
      store.close();
    }
  }
});

test("tools are refused while a Stop is under way and create no view command", async () => {
  const read = gate();
  const interrupt = gate();
  const app: RegisteredApp = {
    id: "rooms", name: "Rooms", description: "Fixture",
    integration: {
      async read() {
        await read.opened;
        return { source, sections: [{ id: "plan", title: "Plan", text: "Desk by the window" }] };
      },
      async open() { return { url: "https://rooms.test/view", origin: "https://rooms.test", native: true }; },
    },
  };
  const { store, workspace, post, ask } = setup({ interrupt: () => interrupt.opened }, [app]);
  try {
    const { conversationId, runId } = await ask();
    await delay(10);
    const navigating = workspace.toolHandler("session-1", "app_navigate", { appId: "rooms", resourceId: "plan", revision: "v1" });
    await delay(10);
    const cancel = post(`/api/runs/${runId}/cancel`);
    await delay(10);
    assert.deepEqual(
      await workspace.toolHandler("session-1", "app_present", { appId: "rooms", intent: { viewId: "main" } }),
      { error: "The request was cancelled." },
    );
    read.open();
    assert.deepEqual(await navigating, { error: "The request is no longer running." });
    assert.deepEqual(store.snapshot(conversationId)!.commands, []);
    interrupt.open();
    assert.equal((await cancel).status, 200);
    assert.equal(store.run(runId)!.status, "cancelled");
  } finally {
    read.open();
    interrupt.open();
    await workspace.close();
    store.close();
  }
});

test("a provider switch waits for the after-reply memory check and for trash cleanup", async () => {
  const check = gate();
  const cleanup = gate();
  let checking = false;
  const { store, workspace, ask, switchProvider } = setup({
    async inspect() {
      return { messages: [{ id: "reply", role: "assistant", text: "Answer", createdAt: new Date().toISOString() }], status: "idle" };
    },
    async complete() {
      checking = true;
      await check.opened;
      return "";
    },
    deleteSession: () => cleanup.opened,
  });
  try {
    const { runId } = await ask();
    await until(() => checking);
    assert.equal(store.run(runId)!.status, "completed");
    const refused = await switchProvider();
    assert.equal(refused.status, 409);
    assert.deepEqual(await refused.json(), { error: busy });
    check.open();
    await until(() => !store.activeRun(store.run(runId)!.conversationId));
    await delay(10);
    assert.equal((await switchProvider()).status, 200);

    const old = store.createConversation("Old", "old-session");
    store.discardConversation(old.id);
    const purging = workspace.purgeTrash();
    assert.equal((await switchProvider()).status, 409);
    cleanup.open();
    await purging;
    assert.equal((await switchProvider()).status, 200);
  } finally {
    check.open();
    cleanup.open();
    await workspace.close();
    store.close();
  }
});
