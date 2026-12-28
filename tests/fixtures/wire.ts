import type { ProviderConnection } from "../../server/provider-connection.ts";

interface Said { text?: string; calls?: Array<{ tool: string; input: object }> }
/** What a made-up model answers to a request whose tool results so far are `results`: text, tool calls, or first the one and then the other. */
export type Speaker = (asked: { body: any; check: boolean; results: number }) => Said;

/** A made-up provider that answers as each of the three does, with some reasoning before each answer, and keeps what reached it. */
export function wires(speak: Speaker) {
  const sent: Array<{ mode: string; path: string; headers: Record<string, string>; body: any }> = [];
  const connection: ProviderConnection = {
    status: async () => ({ hasKey: true, keyStatus: "Made up" }),
    async send(mode, path, request) {
      const body = JSON.parse(Buffer.from(request.body!).toString());
      sent.push({ mode, path, headers: request.headers as Record<string, string>, body });
      const text = JSON.stringify(body), results = text.match(/"type":"tool_result"|"type":"function_call_output"|"role":"tool"/g)?.length ?? 0;
      return new Response(formats[mode as keyof typeof formats](speak({ body, check: text.includes("<relay_memory_check>"), results }), results), { headers: { "content-type": "text/event-stream" } });
    },
  };
  return { sent, connection };
}

const events = (list: object[]) => list.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("");

const formats = {
  deepseek: ({ text, calls = [] }: Said, n: number) => {
    const chunk = (delta: object, finish_reason: string | null = null) => ({ id: "made", object: "chat.completion.chunk", created: 0, model: "made", choices: [{ index: 0, delta, finish_reason }] });
    return `${events([chunk({ role: "assistant", reasoning_content: "Thinking." }), ...text ? [chunk({ content: text })] : [],
      ...calls.map(({ tool, input }, index) => chunk({ tool_calls: [{ index, id: `call_${n}_${index}`, type: "function", function: { name: tool, arguments: JSON.stringify(input) } }] })),
      chunk({}, calls.length ? "tool_calls" : "stop"), { choices: [], usage: { prompt_tokens: 1000, completion_tokens: 100 } }])}data: [DONE]\n\n`;
  },
  anthropic: ({ text, calls = [] }: Said, n: number) => {
    const blocks = [
      { content_block: { type: "thinking", thinking: "", signature: "" }, deltas: [{ type: "thinking_delta", thinking: "Thinking." }, { type: "signature_delta", signature: "c2lnbmVk" }] },
      { content_block: { type: "redacted_thinking", data: "aGlkZGVu" }, deltas: [] },
      ...text ? [{ content_block: { type: "text", text: "" }, deltas: [{ type: "text_delta", text }] }] : [],
      ...calls.map(({ tool, input }, index) => ({ content_block: { type: "tool_use", id: `tool_${n}_${index}`, name: tool, input: {} }, deltas: [{ type: "input_json_delta", partial_json: JSON.stringify(input) }] })),
    ];
    return events([
      { type: "message_start", message: { id: `msg_${n}`, type: "message", role: "assistant", model: "made", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1000, output_tokens: 0 } } },
      ...blocks.flatMap(({ content_block, deltas }, index) => [{ type: "content_block_start", index, content_block }, ...deltas.map((delta) => ({ type: "content_block_delta", index, delta })), { type: "content_block_stop", index }]),
      { type: "message_delta", delta: { stop_reason: calls.length ? "tool_use" : "end_turn", stop_sequence: null }, usage: { output_tokens: 100 } }, { type: "message_stop" },
    ]);
  },
  openai: ({ text, calls = [] }: Said, n: number) => {
    const output = [
      { type: "reasoning", id: `rs_${n}`, summary: [{ type: "summary_text", text: "Thinking." }], encrypted_content: "c2VhbGVk" },
      ...text ? [{ type: "message", id: `msg_${n}`, role: "assistant", status: "completed", content: [{ type: "output_text", text, annotations: [] }] }] : [],
      ...calls.map(({ tool, input }, index) => ({ type: "function_call", id: `fc_${n}_${index}`, call_id: `call_${n}_${index}`, name: tool, arguments: JSON.stringify(input), status: "completed" })),
    ], response = { id: `resp_${n}`, object: "response", model: "made" };
    return events([{ type: "response.created", response: { ...response, status: "in_progress", output: [] } },
      ...output.flatMap((item, output_index) => [
        { type: "response.output_item.added", output_index, item: { ...item, ..."arguments" in item ? { arguments: "" } : "content" in item ? { content: [] } : { summary: [], encrypted_content: null } } },
        "arguments" in item ? { type: "response.function_call_arguments.delta", item_id: item.id, output_index, delta: item.arguments } : "content" in item ? { type: "response.output_text.delta", item_id: item.id, output_index, content_index: 0, delta: text }
          : { type: "response.reasoning_summary_text.delta", item_id: item.id, output_index, summary_index: 0, delta: "Thinking." },
        { type: "response.output_item.done", output_index, item },
      ]),
      { type: "response.completed", response: { ...response, status: "completed", output, usage: { input_tokens: 1000, output_tokens: 100, total_tokens: 1100 } } }]);
  },
};
