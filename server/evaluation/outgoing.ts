import type { LiveProvider } from "./host.ts";

// What leaves this computer in a comparison with a real model: in the words that
// the user is asked with, and as the requests that Relay lets through. What is
// new in one of the two needs its place in the other. A study's requests pass
// here too, and its words are in `study-prompt.ts`.

/** What of each case is sent. */
export const sends = [
  "What you and Relay said in the chats of the case up to its question, with the times, and the questions of its checks.",
  "The name, objective and scope of the bot of those chats, if they have one.",
  "The names of all your projects, and the first line of each one's page.",
  "The whole page of each project that a question is in, that the model puts it in, which can be any of yours, or that it compares it with.",
  "Your memories, of those projects, of that bot and those for everything: what each is called and says, for what and from when it holds, the values before it, and your own words that it was taken from, also from other chats.",
  "The names of memories that you had forgotten.",
  "What the version saves, forgets and suggests on the way, and its own instructions to the model.",
  "All that is from memory is as it was just before the message that decided the matter.",
];

type Form = (value: unknown) => boolean;
const is = (...values: unknown[]): Form => (value) => values.includes(value);
const text: Form = (value) => typeof value === "string", count: Form = (value) => typeof value === "number";
const plain = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const list = (item: Form): Form => (value) => Array.isArray(value) && value.every(item);
const either = (...forms: Form[]): Form => (value) => forms.some((form) => form(value));
/** An object with each of these fields, maybe some of the others, and nothing else. */
const only = (needed: Record<string, Form>, others: Record<string, Form> = {}): Form => (value) => plain(value) && Object.keys(needed).every((name) => Object.hasOwn(value, name)) &&
  Object.entries(value).every(([name, item]) => [needed, others].some((forms) => Object.hasOwn(forms, name) && forms[name](item)));

const described = { name: text, description: text }, type = (name: string) => ({ type: is(name) });
const json = { "content-type": is("application/json") }, accept = { accept: is("*/*") };
const matches = (pattern: RegExp): Form => (value) => typeof value === "string" && pattern.test(value);
const cached = { cache_control: only(type("ephemeral")) }, block = only({ ...type("text"), text }, cached);
const betas = ["interleaved-thinking-2025-05-14", "thinking-binding-controls-2026-08-01"];

/**
 * The one address of each provider that Relay's agent asks, and all that it
 * sends there: recorded from the agent (OpenCode 2.3.0), and each name looked
 * up on 2026-12-28 in the provider's own reference. So there is no tool that the provider runs
 * itself, no address or file that it would fetch, no dearer way to be served,
 * and nothing that it is asked to keep. The beta names of Claude only say how it
 * treats its own reasoning, and without the second it refuses what the agent sends.
 */
const requests = (more: Record<"anthropic" | "openai", { asked: Form[]; results: Form[] }> & { deepseek: { asked: Form[] } }): Record<LiveProvider, { path: string; headers: Form; body: Form }> => ({
  // https://api-docs.deepseek.com/api/create-chat-completion
  deepseek: {
    path: "/v1/chat/completions", headers: only(json, accept),
    body: only({ model: text, stream: is(true), messages: list(either(
      only({ role: is("system", "user"), content: text }),
      only({ role: is("user"), content: either(...more.deepseek.asked) }),
      only({ role: is("assistant"), content: either(text, is(null)) }, { reasoning_content: text, tool_calls: list(only({ ...type("function"), id: text, function: only({ name: text, arguments: text }) })) }),
      only({ role: is("tool"), tool_call_id: text, content: text }),
    )) }, {
      stream_options: only({ include_usage: is(true) }), max_tokens: count, reasoning_effort: text,
      tools: list(only({ ...type("function"), function: only({ ...described, parameters: plain }, { strict: is(false) }) })),
    }),
  },
  // https://platform.claude.com/docs/en/api/messages/create
  anthropic: {
    path: "/v1/messages?beta=true", headers: only({ ...json, "anthropic-version": is("2023-06-01") }, { ...accept, "anthropic-beta": (value) => text(value) && (value as string).split(",").every((name) => betas.includes(name)) }),
    body: only({ model: text, stream: is(true), max_tokens: count, messages: list(either(
      only({ role: is("user"), content: list(either(block, ...more.anthropic.asked, only({ ...type("tool_result"), tool_use_id: text, content: either(text, ...more.anthropic.results) }, { ...cached, is_error: is(true) }))) }),
      only({ role: is("assistant"), content: list(either(block, only({ ...type("thinking"), thinking: text, signature: text }), only({ ...type("redacted_thinking"), data: text }), only({ ...type("tool_use"), id: text, name: text, input: plain }, cached))) }),
      // When a day begins in the middle of an answer, it tells the date. So it does below.
      only({ role: is("system"), content: list(block) }),
    )) }, {
      system: list(block), tools: list(only({ ...described, input_schema: plain }, cached)),
      thinking: only({ ...type("adaptive"), block_binding: only({ prefix_mismatch_behavior: is("drop_block") }) }),
    }),
  },
  // https://developers.openai.com/api/reference/resources/responses/methods/create
  openai: {
    path: "/v1/responses", headers: only(json, accept),
    // Without `store` it keeps the answer for 30 days.
    body: only({ model: text, stream: is(true), store: is(false), input: list(either(
      only({ ...type("message"), role: is("user"), content: list(either(only({ ...type("input_text"), text }), ...more.openai.asked)) }),
      only({ ...type("message"), role: is("developer"), content: text }),
      only({ ...type("message"), role: is("assistant"), content: list(only({ ...type("output_text"), text })) }, { id: text, status: is("completed"), phase: is(null, "commentary", "final_answer") }),
      only({ ...type("reasoning"), summary: list(only({ ...type("summary_text"), text })) }, { id: text, encrypted_content: either(text, is(null)) }),
      only({ ...type("function_call"), call_id: text, name: text, arguments: text }, { id: text }),
      only({ ...type("function_call_output"), call_id: text, output: either(text, ...more.openai.results) }),
    )) }, {
      instructions: text, include: list(is("reasoning.encrypted_content")), prompt_cache_key: text, text: only({ verbosity: text }), max_output_tokens: count,
      tools: list(only({ ...type("function"), ...described, parameters: plain }, { strict: is(false) })),
    }),
  },
});

const textAlone = requests({ deepseek: { asked: [] }, anthropic: { asked: [], results: [] }, openai: { asked: [], results: [] } });
const inline = matches(/^data:image\/(png|jpeg);base64,[A-Za-z0-9+/]+={0,2}$/);
/**
 * A picture in the user's message, in the request itself and not by its address:
 * whole, or made into a smaller JPEG by the agent when it is large. Recorded and
 * looked up as above, on 2026-12-29, for DeepSeek on 2026-12-30.
 */
const pictures = {
  // https://api-docs.deepseek.com/guides/vision/
  deepseek: only({ ...type("image_url"), image_url: only({ url: inline }) }),
  // https://platform.claude.com/docs/en/build-with-claude/vision
  anthropic: only({ ...type("image"), source: only({ ...type("base64"), media_type: is("image/png", "image/jpeg"), data: matches(/^[A-Za-z0-9+/]+={0,2}$/) }) }),
  // https://developers.openai.com/api/docs/guides/images-vision
  openai: only({ ...type("input_image"), image_url: inline }),
};
/** The result of a tool can also be a list: with such a picture, or in two texts where the agent cut a long one. Recorded and looked up on 2026-12-30. */
const withPictures = requests({
  // One from a tool's result comes in a user's message of its own, after the results.
  deepseek: { asked: [list(either(only({ ...type("text"), text }), pictures.deepseek))] },
  // https://platform.claude.com/docs/en/agents-and-tools/tool-use/handle-tool-calls
  anthropic: { asked: [pictures.anthropic], results: [list(either(only({ ...type("text"), text }), pictures.anthropic))] },
  // https://developers.openai.com/api/reference/resources/responses/methods/create
  openai: { asked: [pictures.openai], results: [list(either(only({ ...type("input_text"), text }), pictures.openai))] },
});

export interface Outgoing { path: string; headers: Record<string, string>; body: string }

/** Whether a side may send this to the model of this name, `pictures`: also with pictures. What is not on the list is refused whole, so that a new version of the agent shows. */
export function mayLeave(provider: LiveProvider, model: string, sent: Record<string, unknown>, { pictures = false } = {}): sent is Record<string, unknown> & Outgoing {
  const { path, headers, body } = (pictures ? withPictures : textAlone)[provider];
  if (sent.path !== path || !headers(sent.headers) || typeof sent.body !== "string") return false;
  try {
    const asked = JSON.parse(sent.body);
    return body(asked) && asked.model === model;
  } catch { return false; }
}
