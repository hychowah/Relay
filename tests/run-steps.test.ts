import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import { createWorkspace } from "../server/app.ts";
import { Harness } from "../server/harness.ts";
import type { LiveMode, ProviderConnection } from "../server/provider-connection.ts";
import { startProviderGateway } from "../server/provider-gateway.ts";
import { stepHeader, stepNamed } from "../server/run-steps.ts";
import { Store } from "../server/store.ts";

const summary = `## Objective
- Continue.
## Requirements
- (none)
## Decisions
- (none)
## Work State
### Completed
- (none)
### Active
- (none)
### Blocked
- (none)
## Next Move
1. Answer.
## Relevant Files
- (none)
## Important Context
- (none)`;

/** A provider's streamed answer in its own format: a text and maybe a call of `tool`. `full` says that the context has no more room, and `cut` breaks off. */
function answer(mode: LiveMode, text: string, { tool, full, cut }: { tool?: string; full?: boolean; cut?: boolean } = {}) {
  const model = `${mode}-real-model`, input = full ? 2_000_000 : 20, args = '{"query":"housing"}', events: object[] = [];
  if (mode === "deepseek") {
    const chunk = (delta: object, finish_reason: string | null = null) => events.push({ id: "c", object: "chat.completion.chunk", created: 1, model,
      choices: [{ index: 0, delta, finish_reason }], ...(finish_reason ? { usage: { prompt_tokens: input, completion_tokens: 2, total_tokens: input + 2 } } : {}) });
    chunk({ role: "assistant", content: text });
    if (tool) chunk({ tool_calls: [{ index: 0, id: "call", type: "function", function: { name: tool, arguments: args } }] });
    if (!cut) chunk({}, tool ? "tool_calls" : "stop");
  } else if (mode === "anthropic") {
    events.push({ type: "message_start", message: { id: "m", type: "message", role: "assistant", model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: input, output_tokens: 0 } } },
      { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }, { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } });
    if (!cut) events.push({ type: "content_block_stop", index: 0 }, ...(tool ? [
      { type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "call", name: tool, input: {} } },
      { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: args } }, { type: "content_block_stop", index: 1 }] : []),
    { type: "message_delta", delta: { stop_reason: tool ? "tool_use" : "end_turn", stop_sequence: null }, usage: { output_tokens: 2 } }, { type: "message_stop" });
  } else {
    const items: object[] = [{ type: "message", id: "msg", role: "assistant", status: "completed", content: [{ type: "output_text", text, annotations: [] }] },
      ...(tool ? [{ type: "function_call", id: "fc", call_id: "call", name: tool, arguments: args, status: "completed" }] : [])];
    events.push({ type: "response.created", response: { id: "r", object: "response", status: "in_progress", model, output: [] } },
      { type: "response.output_item.added", output_index: 0, item: { ...items[0], status: "in_progress", content: [] } },
      { type: "response.content_part.added", item_id: "msg", output_index: 0, content_index: 0, part: { type: "output_text", text: "", annotations: [] } },
      { type: "response.output_text.delta", item_id: "msg", output_index: 0, content_index: 0, delta: text });
    if (!cut) events.push({ type: "response.output_item.done", output_index: 0, item: items[0] }, ...(tool ? [
      { type: "response.output_item.added", output_index: 1, item: { ...items[1], status: "in_progress", arguments: "" } },
      { type: "response.function_call_arguments.delta", item_id: "fc", output_index: 1, delta: args },
      { type: "response.function_call_arguments.done", item_id: "fc", output_index: 1, arguments: args },
      { type: "response.output_item.done", output_index: 1, item: items[1] }] : []),
    { type: "response.completed", response: { id: "r", object: "response", status: "completed", model, output: items, usage: { input_tokens: input, output_tokens: 2, total_tokens: input + 2,
      input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } } } });
  }
  const lines = events.map((event) => `${"type" in event ? `event: ${event.type}\n` : ""}data: ${JSON.stringify(event)}\n\n`).join("") + (mode === "deepseek" && !cut ? "data: [DONE]\n\n" : "");
  return new Response(new ReadableStream({
    async start(controller) {
      controller.enqueue(new TextEncoder().encode(lines));
      if (!cut) return controller.close();
      await delay(200);
      controller.error(new Error("cut"));
    },
  }), { headers: { "content-type": "text/event-stream" } });
}

for (const [mode, model] of [["deepseek", "deepseek-flash"], ["anthropic", "claude-sonnet-5-5"], ["openai", "gpt-6.2-sol"]] as const)
  test(`each request to ${mode} is a step of its run, also after a retry and a compaction, and an answer is tied only to a step that surely wrote it`, { timeout: 60_000 }, async () => {
    mkdirSync(resolve("tmp"), { recursive: true });
    const dataDir = mkdtempSync(resolve("tmp/run-steps-")), store = new Store(":memory:");
    const plan = [
      (tool: string) => answer(mode, "Let me look.", { tool, full: true }),
      () => Response.json({ type: "error", error: { type: "api_error", message: "busy" } }, { status: 500 }),
      () => answer(mode, "It is 18 mm."),
      () => answer(mode, "Half an ans", { cut: true }),
      () => answer(mode, "A whole answer."),
    ];
    const forwarded: string[] = [];
    let compactions = 0;
    const connection: ProviderConnection = {
      status: async () => ({ hasKey: true, keyStatus: "" }),
      async send(_mode, _path, { headers, body }) {
        forwarded.push(...new Headers(headers).keys());
        const request = JSON.parse(Buffer.from(body!).toString());
        if (JSON.stringify(request).includes("<template>")) { compactions++; return answer(mode, summary); }
        return plan.shift()!(request.tools.map((tool: any) => tool.function?.name ?? tool.name).find((name: string) => name.endsWith("memory_search")));
      },
    };
    const workspace = createWorkspace(store, () => [], { mode, model });
    const gateway = await startProviderGateway(mode, connection, (step, delivery) => store.steps.answered(stepNamed(step), delivery));
    let harness: Harness | undefined;
    try {
      harness = await Harness.start({ dataDir, mode, model, gateway, toolHandler: workspace.toolHandler, contextHandler: workspace.agentContext });
      workspace.setHarness(Object.assign(Object.create(harness), { complete: async () => '{"memories":[]}' }));
      const chat = store.createConversation("Chat", await harness.createSession("Chat"));
      const ask = async (text: string) => {
        const response = await workspace.app.request(`/api/conversations/${chat.id}/messages`, { method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ text, deviceId: "device", tabId: "tab" }) });
        const { id } = await response.json() as { id: string };
        while (store.run(id)!.status === "running") await delay(50);
        assert.equal(store.run(id)!.status, "completed", store.run(id)!.error);
        const { messages, tools } = store.snapshot(chat.id)!;
        const textOf = (messageId: string | null) => messages.find((message) => message.id === messageId)?.text ?? null;
        return { steps: store.steps.of(id).map(({ step, delivered, messageId }) => [step, delivered, textOf(messageId)]),
          tools: tools.filter((tool) => tool.runId === id).map(({ name, step }) => [name, step]), texts: messages.map((message) => message.text) };
      };
      const answered = { status: 200, model: `${mode}-real-model` };
      const first = await ask("What is the housing limit?");
      assert.equal(compactions, 1);
      assert.deepEqual(first.steps, [[1, answered, "Let me look."], [2, { status: 500 }, null], [3, answered, "It is 18 mm."]]);
      assert.deepEqual(first.tools, [["memory_search", 1]]);
      const second = await ask("And the cover?");
      assert.deepEqual(second.steps, [[1, answered, null], [2, answered, "A whole answer."]]);
      assert.ok(second.texts.includes("Half an ans"), "It stays in the chat, and its step reads: not recorded");
      assert.ok(forwarded.includes("content-type") && !forwarded.includes(stepHeader), "The step's name never leaves this computer");
    } finally {
      await workspace.close();
      await harness?.close();
      await gateway.close();
      store.close();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
