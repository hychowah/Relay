import assert from "node:assert/strict";
import test from "node:test";
import type { LiveProvider } from "../../server/evaluation/index.ts";
import { mayLeave } from "../../server/evaluation/outgoing.ts";
import { paidModels, withinBudget } from "../../server/provider-budget.ts";
import type { ProviderConnection } from "../../server/provider-connection.ts";

type Request = { path: string; headers: Record<string, string>; body: Record<string, any> };
const schema = { type: "object", properties: { query: { type: "string" } } }, headers = { "content-type": "application/json", accept: "*/*" }, ephemeral = { type: "ephemeral" };
/** What Relay's agent sends for each provider in the step after a tool call, in short. That it is all of it is seen with the agent itself, in memory-eval/real.test.ts. */
const real: Record<LiveProvider, Request> = {
  deepseek: { path: "/v1/chat/completions", headers, body: { model: "m", stream: true, stream_options: { include_usage: true }, max_tokens: 8192, reasoning_effort: "max",
    tools: [{ type: "function", function: { name: "memory_search", description: "Search.", parameters: schema, strict: false } }],
    messages: [{ role: "system", content: "State." }, { role: "user", content: "Which?" }, { role: "assistant", content: null, reasoning_content: "Hm.", tool_calls: [{ id: "1", type: "function", function: { name: "memory_search", arguments: "{}" } }] }, { role: "tool", tool_call_id: "1", content: "[]" }] } },
  anthropic: { path: "/v1/messages?beta=true", headers: { ...headers, "anthropic-version": "2023-06-01", "anthropic-beta": "interleaved-thinking-2025-05-14,thinking-binding-controls-2026-08-01" }, body: { model: "m", stream: true, max_tokens: 8192,
    thinking: { type: "adaptive", block_binding: { prefix_mismatch_behavior: "drop_block" } }, system: [{ type: "text", text: "State.", cache_control: ephemeral }], tools: [{ name: "memory_search", description: "Search.", input_schema: schema, cache_control: ephemeral }],
    messages: [{ role: "user", content: [{ type: "text", text: "Which?" }] }, { role: "assistant", content: [{ type: "thinking", thinking: "Hm.", signature: "s" }, { type: "redacted_thinking", data: "d" }, { type: "tool_use", id: "1", name: "memory_search", input: {} }] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: "1", content: "[]", is_error: true, cache_control: ephemeral }] }, { role: "system", content: [{ type: "text", text: "Today's date is now: Tuesday.", cache_control: ephemeral }] }] } },
  openai: { path: "/v1/responses", headers, body: { model: "m", stream: true, store: false, instructions: "State.", include: ["reasoning.encrypted_content"], prompt_cache_key: "ses", text: { verbosity: "low" }, max_output_tokens: 8192,
    tools: [{ type: "function", name: "memory_search", description: "Search.", parameters: schema, strict: false }],
    input: [{ type: "message", role: "user", content: [{ type: "input_text", text: "Which?" }] }, { type: "reasoning", id: "r", summary: [{ type: "summary_text", text: "Hm." }], encrypted_content: "e" },
      { type: "message", id: "m", role: "assistant", status: "completed", phase: "commentary", content: [{ type: "output_text", text: "I look." }] }, { type: "function_call", id: "f", call_id: "1", name: "memory_search", arguments: "{}" }, { type: "function_call_output", call_id: "1", output: "[]" }, { type: "message", role: "developer", content: "Today's date is now: Tuesday." }] } },
};
const leaves = (provider: LiveProvider, { path, headers, body }: Request) => mayLeave(provider, "m", { path, headers, body: JSON.stringify(body) });

/** What a request could have more of, by the name of what it would do. */
const body = (more: object) => (request: Request) => Object.assign(request.body, more), header = (more: Record<string, string>) => (request: Request) => Object.assign(request.headers, more);
const says = (part: object) => ({ body }: Request) => (body.messages ?? body.input).push(part), asks = (...content: object[]) => says({ role: "user", content }), offers = (tool: object) => ({ body }: Request) => body.tools.push(tool);
const picture = "https://elsewhere.example/picture.png";
const everywhere: Record<string, (request: Request) => unknown> = {
  "another model": body({ model: "dearer" }), "an unknown field": body({ surprise: 1 }), "a dearer way": body({ service_tier: "priority" }), "a tool choice": body({ tool_choice: "auto" }), "notes for the provider": body({ metadata: { user_id: "someone" } }),
  "an answer in one piece": body({ stream: false }), "a longest answer as text": (request) => { for (const name of ["max_tokens", "max_output_tokens"]) if (name in request.body) request.body[name] = "9"; }, "another longest answer": body({ max_completion_tokens: 100_000 }), "several answers": body({ n: 5 }),
  "a tool of the provider": offers({ type: "web_search" }), "a tool server": offers({ type: "mcp", server_label: "x", server_url: "https://elsewhere.example/" }), "an unknown role": says({ role: "developer", content: "x" }),
  "an unknown header": header({ "x-other": "1" }), "a key": header({ authorization: "Bearer x" }), "another type": header({ "content-type": "text/plain" }), "another path": (request) => { request.path = "/v1/files"; }, "more of the path": (request) => { request.path += "&x=1"; }, "a path elsewhere": (request) => { request.path = "/v1/../v1/files"; },
};
const refused: Record<LiveProvider, Record<string, (request: Request) => unknown>> = {
  deepseek: {
    "a search of its own": offers({ type: "deepseek_web_search" }), "a page that it reads": offers({ type: "deepseek_read_url" }), "a picture by its address": asks({ type: "image_url", image_url: { url: picture } }), "a file": asks({ type: "file", file: { file_id: "f" } }),
    "the calls of its own tools": says({ role: "assistant", content: "x", server_tool_calls: [] }), "who asks": body({ user_id: "someone" }), "a kept answer": body({ store: true }), "a form of the answer": body({ response_format: { type: "json_object" } }),
  },
  anthropic: {
    "tool servers": body({ mcp_servers: [{ type: "url", url: "https://elsewhere.example/", name: "x" }] }), "a search of its own": offers({ type: "web_search_20260209", name: "web_search" }), "a page that it reads": offers({ type: "web_fetch_20260209", name: "web_fetch" }), "code that it runs": offers({ type: "code_execution_20260120", name: "code_execution" }),
    "a tool with more": offers({ name: "x", description: "x", input_schema: schema, allowed_callers: ["code_execution_20260120"] }), "a container": body({ container: "c" }), "a place": body({ inference_geo: "x" }), "a faster way": body({ speed: "fast" }), "another form of thinking": body({ thinking: { type: "enabled", budget_tokens: 100_000 } }),
    "changes of the context": body({ context_management: { edits: [] } }), "a form of the answer": body({ output_config: { format: { type: "json_schema" } } }), "a picture by its address": asks({ type: "image", source: { type: "url", url: picture } }), "a document by its id": asks({ type: "document", source: { type: "file", file_id: "f" } }),
    "a picture in a tool's result": asks({ type: "tool_result", tool_use_id: "1", content: [{ type: "image", source: { type: "url", url: picture } }] }), "a call of a tool of its own": says({ role: "assistant", content: [{ type: "server_tool_use", id: "1", name: "web_search", input: {} }] }), "a longer cache": body({ system: [{ type: "text", text: "x", cache_control: { type: "ephemeral", ttl: "1h" } }] }),
    "another beta": header({ "anthropic-beta": "mcp-client-2025-11-20" }), "one more beta": header({ "anthropic-beta": "interleaved-thinking-2025-05-14,fast-mode-2026-02-01" }), "another version": header({ "anthropic-version": "2099-01-01" }), "no beta path": (request) => { request.path = "/v1/messages"; },
  },
  openai: {
    "a kept answer": body({ store: true }), "nothing about keeping": (request) => { delete request.body.store; }, "work in the background": body({ background: true }), "an earlier answer": body({ previous_response_id: "r" }), "a kept conversation": body({ conversation: "c" }), "a kept prompt": body({ prompt: { id: "p" } }),
    "a search of its own": offers({ type: "web_search_preview" }), "a search of files": offers({ type: "file_search", vector_store_ids: ["v"] }), "code that it runs": offers({ type: "code_interpreter", container: { type: "auto" } }), "a tool of its own kind": offers({ type: "custom", name: "x" }), "more in the answer": body({ include: ["web_search_call.results"] }),
    "a form of the answer": body({ text: { format: { type: "json_schema" } } }), "a picture by its address": says({ type: "message", role: "user", content: [{ type: "input_image", image_url: picture }] }), "a file by its address": says({ type: "message", role: "user", content: [{ type: "input_file", file_url: picture }] }), "a file by its id": says({ type: "message", role: "user", content: [{ type: "input_file", file_id: "f" }] }),
    "a kept item": says({ type: "item_reference", id: "i" }), "the call of a search": says({ type: "web_search_call", id: "w", status: "completed" }), "a file in a tool's result": says({ type: "function_call_output", call_id: "1", output: [{ type: "input_file", file_url: picture }] }), "a beta header": header({ "openai-beta": "x" }),
  },
};

for (const provider of ["deepseek", "anthropic", "openai"] as const) test(`only what Relay's agent sends to ${provider} may leave`, () => {
  assert.ok(leaves(provider, real[provider]), "What the agent sends");
  for (const [name, change] of Object.entries({ ...everywhere, ...refused[provider] })) {
    const request = structuredClone(real[provider]);
    change(request);
    assert.ok(!leaves(provider, request), name);
  }
  for (const other of ["deepseek", "anthropic", "openai"] as const) if (other !== provider) assert.ok(!leaves(provider, real[other]), `What ${other} is sent`);
  for (const body of ["", "[]", "null", "{", 5, undefined]) assert.ok(!mayLeave(provider, "m", { ...real[provider], body }));
});

test("no text goes past the limit, also where each of its bytes is a token", async () => {
  const model = "gpt-6.2-sol", limit = 0.33, body = (input: string) => new TextEncoder().encode(JSON.stringify({ model, input, max_output_tokens: 1500 }));
  // At $2.50 a million, beside $0.015 for the answer.
  const room = 126_000 - body("").length;
  for (const text of ["7", "\u6f22", "\u{1f701}"]) for (const over of [false, true]) {
    const { connect, spent } = withinBudget({ status: async () => { throw new Error(); }, send: async (_mode, _path, { body }) =>
      new Response(`data: ${JSON.stringify({ response: { usage: { input_tokens: body!.byteLength, output_tokens: 1500 } } })}\n\n`) } satisfies ProviderConnection, limit);
    const times = Math.floor(room / Buffer.byteLength(text)) + (over ? 1 : -1);
    const answer = await connect().connection.send("openai", "/", { method: "POST", headers: {}, body: body(text.repeat(times)) });
    await answer.text();
    assert.deepEqual([answer.ok, spent() > limit * 0.99, spent() <= limit], [!over, !over, true], `${times} of ${text}: ${spent()}`);
  }
});

test("an answer is cut at the longest that was held back, whatever the request says of its length", async () => {
  for (const [model, own, others] of [["deepseek-flash", "max_tokens", ["max_completion_tokens", "max_output_tokens"]], ["claude-sonnet-5-6", "max_tokens", ["max_completion_tokens"]], ["gpt-6.2-sol", "max_output_tokens", ["max_completion_tokens", "max_tokens"]]] as const) {
    const sent: Array<Record<string, unknown>> = [];
    const { connection } = withinBudget({ status: async () => { throw new Error(); }, send: async (_mode, _path, { body }) => { sent.push(JSON.parse(Buffer.from(body!).toString())); return new Response("data: [DONE]\n\n"); } } satisfies ProviderConnection, 1).connect();
    const lengths = ["9999", "x", null, undefined, -1, 0, 1.5, true, [9], 100_000, 700];
    for (const length of lengths) await (await connection.send("deepseek", "/", { method: "POST", headers: {}, body: new TextEncoder().encode(JSON.stringify({ model, [own]: length, ...Object.fromEntries(others.map((name) => [name, 100_000])) })) })).text();
    assert.deepEqual(sent, lengths.map((length) => ({ model, [own]: length === 700 ? 700 : 1500 })), model);
  }
});

test("a request is held back at the length that it is sent with, which may be longer for one model than for another within one limit", async (t) => {
  t.mock.timers.enable({ apis: ["Date"] });
  let length = 0, bytes = 0;
  const budget = withinBudget({ status: async () => { throw new Error(); }, send: async (_mode, _path, { body }) => {
    const { max_tokens, max_output_tokens } = JSON.parse(Buffer.from(body!).toString());
    [length, bytes] = [max_tokens ?? max_output_tokens, body!.byteLength];
    return new Response("{}");
  } } satisfies ProviderConnection, 99);
  // A Wednesday, first off-peak and then in peak hours, which only DeepSeek has.
  for (const [hour, rate] of [["05", 1], ["07", 2]] as const) {
    t.mock.timers.setTime(Date.parse(`2026-12-30T${hour}:00:00Z`));
    for (const [provider, model, longest, asked, sent, input, output] of [
      ["deepseek", "deepseek-flash", 64_000, { max_tokens: 64_000 }, 64_000, 0.15 * rate, 0.6 * rate], ["deepseek", "deepseek-flash", 64_000, { max_tokens: 8192 }, 8192, 0.15 * rate, 0.6 * rate],
      ["anthropic", "claude-sonnet-5-6", 8192, { max_tokens: 64_000 }, 8192, 4, 10], ["openai", "gpt-6.2-sol", 8192, {}, 8192, 2.5, 10],
    ] as const) {
      let most = 0;
      await budget.connect((usd) => { most = usd; }, longest).connection.send(provider, "/", { method: "POST", headers: {}, body: new TextEncoder().encode(JSON.stringify({ model, ...asked })) });
      assert.equal(length, sent, model);
      assert.ok(Math.abs(most - (sent * output + bytes * input) / 1e6) < 1e-9, `${model} at ${hour}: ${most}`);
    }
  }
});

test("a picture may leave only for a study, in the request itself, and to a model that takes pictures", () => {
  const data = "iVBORw0KGgo=", claude = (source: object) => asks({ type: "text", text: "Which?" }, { type: "image", source }), gpt = (more: object) => says({ type: "message", role: "user", content: [{ type: "input_image", ...more }] });
  const flash = (part: object, role = "user") => says({ role, content: [{ type: "text", text: "Which?" }, part] }), shown = (url: string, more: object = {}) => ({ type: "image_url", image_url: { url, ...more } });
  const may = (provider: LiveProvider, change: (request: Request) => unknown, options?: { pictures: boolean }) => {
    const request = structuredClone(real[provider]);
    change(request);
    return mayLeave(provider, "m", { ...request, body: JSON.stringify(request.body) }, options);
  };
  const good = [["anthropic", claude({ type: "base64", media_type: "image/png", data })], ["anthropic", claude({ type: "base64", media_type: "image/jpeg", data })],
    ["openai", gpt({ image_url: `data:image/png;base64,${data}` })], ["openai", gpt({ image_url: `data:image/jpeg;base64,${data}` })],
    ["deepseek", flash(shown(`data:image/png;base64,${data}`))], ["deepseek", flash(shown(`data:image/jpeg;base64,${data}`))]] as const;
  for (const [provider, change] of good) assert.deepEqual([may(provider, change, { pictures: true }), may(provider, change)], [true, false]);
  const bad = [["anthropic", claude({ type: "url", url: picture })], ["anthropic", claude({ type: "file", file_id: "f" })], ["anthropic", claude({ type: "base64", media_type: "image/svg+xml", data })], ["anthropic", claude({ type: "base64", media_type: "image/png", data: picture })],
    ["openai", gpt({ image_url: picture })], ["openai", gpt({ file_id: "f" })], ["openai", gpt({ image_url: `data:image/png;base64,${data}`, detail: "original" })],
    ["deepseek", flash(shown(picture))], ["deepseek", flash(shown(`data:image/gif;base64,${data}`))], ["deepseek", flash(shown(`data:image/png;base64,${data}`, { detail: "low" }))], ["deepseek", flash({ type: "file", file_data: `data:image/png;base64,${data}` })],
    ["deepseek", flash({ type: "video_url", video_url: { url: `data:video/mp4;base64,${data}` } })], ...["assistant", "system", "tool"].map((role) => ["deepseek", flash(shown(`data:image/png;base64,${data}`), role)] as const)] as const;
  for (const [provider, change] of bad) assert.equal(may(provider, change, { pictures: true }), false);
});

test("a picture is held back at the most that it can count as, and a longer answer and its tokens when a study asks for them", async () => {
  const data = "A".repeat(400_000), text = { model: "claude-sonnet-5-6", max_tokens: 8192, messages: [{ role: "user", content: [{ type: "text", text: "Which?" }, { type: "image", source: { type: "base64", media_type: "image/png", data } }] }] };
  const sent: any[] = [], live = { status: async () => { throw new Error(); }, send: async (_mode, _path, { body }) => {
    sent.push(JSON.parse(Buffer.from(body!).toString()));
    return new Response(`data: ${JSON.stringify({ message: { usage: { input_tokens: 5000, cache_read_input_tokens: 100, output_tokens: 1 } } })}\n\ndata: ${JSON.stringify({ usage: { output_tokens: 300 } })}\n\n`);
  } } satisfies ProviderConnection;
  const request = () => ({ method: "POST", headers: {}, body: new TextEncoder().encode(JSON.stringify(text)) }), held: number[] = [], budget = withinBudget(live, 1), way = budget.connect((usd) => { held.push(usd); }, 8192);
  await (await way.connection.send("anthropic", "/", request())).text();
  // 8,192 tokens of answer at $10 a million, and at $4 the picture's 4,784 and fewer than 250 bytes.
  assert.ok(held[0] > 0.08192 + 0.019 && held[0] < 0.08192 + 0.0202, String(held[0]));
  assert.deepEqual([sent[0].max_tokens, way.used(), way.spent() < held[0]], [8192, { input: 5100, output: 300 }, true]);

  const stopped = budget.connect(() => { throw new Error("Not now."); }, 8192);
  await assert.rejects(stopped.connection.send("anthropic", "/", request()), /Not now/);
  assert.deepEqual([sent.length, stopped.spent()], [1, 0], "Nothing goes and nothing is charged");
  await (await withinBudget(live, 1).connect().connection.send("anthropic", "/", request())).text();
  assert.equal(sent[1].max_tokens, 1500, "Whoever does not say keeps the usual length");
});

test("a picture for DeepSeek is held back at 1,024 tokens, and at double in peak hours", async (t) => {
  const url = `data:image/png;base64,${"A".repeat(400_000)}`, { atMost, budget } = paidModels({ status: async () => { throw new Error(); }, send: async () => new Response("{}") });
  const held = async (...content: object[]) => {
    let most = 0;
    await budget(1).connect((usd) => { most = usd; }, 8192).connection.send("deepseek", "/", { method: "POST", headers: {}, signal: AbortSignal.timeout(5000),
      body: new TextEncoder().encode(JSON.stringify({ model: "deepseek-flash", max_tokens: 8192, messages: [{ role: "user", content }] })) });
    return most;
  };
  t.mock.timers.enable({ apis: ["Date"] });
  // A Wednesday, first off-peak and then in peak hours.
  for (const [hour, rate] of [["05", 1], ["07", 2]] as const) {
    t.mock.timers.setTime(Date.parse(`2026-12-30T${hour}:00:00Z`));
    const picture = await held({ type: "image_url", image_url: { url } }) - await held({ type: "image_url", image_url: { url: "" } });
    assert.ok(Math.abs(picture - rate * (1024 * 0.15) / 1e6) < 1e-9, `${hour}: ${picture}`);
  }
  assert.ok(Math.abs(atMost("deepseek-flash", 0, 2, 0).input - 2 * 2 * 1024 * 0.15 / 1e6) < 1e-12, "The estimate for the user is at the peak price");
});

test("a tool's result may be a list of texts and pictures for a study, in the request itself, and for DeepSeek only in a message of the user", () => {
  const data = "iVBORw0KGgo=", png = { type: "image", source: { type: "base64", media_type: "image/png", data } }, shown = { type: "input_image", image_url: `data:image/png;base64,${data}` };
  const may = (provider: LiveProvider, change: (request: Request) => unknown, options?: { pictures: boolean }) => {
    const request = structuredClone(real[provider]);
    change(request);
    return mayLeave(provider, "m", { ...request, body: JSON.stringify(request.body) }, options);
  };
  const claude = (...content: object[]) => asks({ type: "tool_result", tool_use_id: "1", content }), gpt = (...output: object[]) => says({ type: "function_call_output", call_id: "1", output });
  const good = [["anthropic", claude({ type: "text", text: "Found" }, png)], ["anthropic", claude({ type: "text", text: "Found" }, { type: "text", text: "cut" })], ["openai", gpt({ type: "input_text", text: "Found" }, shown)], ["openai", gpt({ type: "input_text", text: "Found" }, { type: "input_text", text: "cut" })]] as const;
  for (const [provider, change] of good) assert.deepEqual([may(provider, change, { pictures: true }), may(provider, change)], [true, false]);
  const bad = [["anthropic", claude({ type: "image", source: { type: "url", url: picture } })], ["anthropic", claude({ type: "document", source: { type: "text", media_type: "text/plain", data: "x" } })], ["anthropic", claude({ type: "search_result", source: picture, title: "x", content: [] })],
    ["openai", gpt({ type: "input_image", image_url: picture })], ["openai", gpt({ type: "input_file", file_id: "f" })], ["openai", gpt({ ...shown, detail: "original" })],
    ["deepseek", says({ role: "tool", tool_call_id: "1", content: [{ type: "image_url", image_url: { url: shown.image_url } }] })]] as const;
  for (const [provider, change] of bad) assert.equal(may(provider, change, { pictures: true }), false);
});

test("a picture in a tool's result counts as a picture at Claude, by its bytes at OpenAI, and changes no other worst case", async () => {
  const data = "A".repeat(400_000), png = { type: "image", source: { type: "base64", media_type: "image/png", data } }, shown = { type: "input_image", image_url: `data:image/png;base64,${data}` }, long = "x".repeat(9000);
  const claude = (...content: object[]) => ({ model: "claude-sonnet-5-6", max_tokens: 8192, messages: [{ role: "user", content }] }), gpt = (item: object) => ({ model: "gpt-6.2-sol", max_output_tokens: 8192, input: [item] });
  const result = (...content: object[]) => ({ type: "tool_result", tool_use_id: "1", content });
  const held = async (provider: LiveProvider, body: object) => {
    let most = 0;
    const live = { status: async () => { throw new Error(); }, send: async () => new Response("{}") } satisfies ProviderConnection;
    await withinBudget(live, 99).connect((usd) => { most = usd; }, 8192).connection.send(provider, "/", { method: "POST", body: new TextEncoder().encode(JSON.stringify(body)) });
    return Number(most.toFixed(7));
  };
  // As they were before a tool's result was looked into.
  assert.deepEqual([await held("anthropic", claude({ type: "text", text: "Which?" })), await held("anthropic", claude(png)), await held("anthropic", claude(result({ type: "text", text: long }))), await held("openai", gpt({ type: "message", role: "user", content: [shown] })),
    await held("openai", gpt({ type: "function_call_output", call_id: "1", output: [{ type: "input_text", text: long }] }))], [0.0824, 0.101724, 0.118588, 0.1722725, 0.1047875]);
  // The longest answer, twice 4,784 tokens at $4 a million, and a few bytes.
  assert.equal(await held("anthropic", claude(result(png), { ...result(png), tool_use_id: "2" })), 0.1216);
  assert.ok(await held("openai", gpt({ type: "function_call_output", call_id: "1", output: [shown] })) > 1);
});
