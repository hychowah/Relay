// Scripted models for the study beside handbook.ts. They know no answer: each
// repeats an entry of the handbook. Three more stand for Relay's agent in the chats.
import type { StudyModels } from "../../../server/evaluation/index.ts";
import { type Speaker, wires } from "../wire.ts";

interface Found { title: string; parts: Array<{ sheet: number; sort: string; text: string }> }
const between = (text: string, name: string) => new RegExp(`<${name}>\\n([\\s\\S]*)\\n</${name}>`).exec(text)![1];
const words = (text: string) => new Set(text.toLowerCase().match(/[a-z0-9]{3,}/g));

/** The answer to a prompt, with the text of the request that it stands in. */
export function answerTo(prompt: string, seesPicture: boolean): string {
  const question = words(between(prompt, "question")), sources = between(prompt, "sources");
  const entries = (sources.startsWith("{") ? JSON.parse(sources.split("\n")[0]).results as Found[] : []).flatMap(({ title, parts }) => parts.map((part) => ({ title, ...part })));
  const shared = ({ text }: { text: string }) => [...words(text)].filter((word) => question.has(word)).length, best = entries.sort((a, b) => shared(b) - shared(a))[0];
  if (!best) return "I cannot tell without a source.\n\nSources: none";
  return `${best.sort === "drawing" && seesPicture ? "The drawing shows 96 mm between the flanges." : best.text} [1]\n\nSources:\n[1] ${best.title}, sheet ${best.sheet}`;
}

function scripted() {
  return wires(({ body }) => {
    const content = (body.messages ?? body.input).findLast(({ role }: { role: string }) => role === "user").content;
    const parts = (typeof content === "string" ? [{ text: content }] : content) as Array<{ type?: string; text?: string }>;
    return { text: answerTo(parts.find(({ text }) => text)!.text!, parts.some(({ type }) => type === "image" || type === "input_image")) };
  }).connection;
}

type Part = { type?: string; role?: string; text?: string; content?: string | Part[]; output?: string | Part[] };
const textOf = (content: string | Part[] = "") => typeof content === "string" ? content : content.map(({ text = "" }) => text).join("\n");
const call = (operation: string, given: object, appId = "handbook") => ({ tool: "app_call", input: { appId, operation, arguments: given } });

/** An agent that asks the handbook for the entries to a message, sees the first as it is printed and answers with it, when `asks` says so. Else it answers at once. */
const agent = (asks: (message: string) => boolean): Speaker => ({ body, check }) => {
  if (check) return { text: '{"memories":[]}' };
  const all: Part[] = body.messages ?? body.input, [message] = textOf(all.find(({ role }) => role === "user")!.content).split("\n\n<relay_");
  const results = all.flatMap((one) => one.role === "tool" ? [textOf(one.content)] : one.type === "function_call_output" ? [textOf(one.output)] : Array.isArray(one.content) ? one.content.filter(({ type }) => type === "tool_result").map(({ content }) => textOf(content)) : []);
  if (!asks(message)) return { text: "I do not have a source for this." };
  if (!results.length) return { calls: [{ tool: "app_discover", input: { appId: "handbook" } }, call("handbook.find", { text: message })] };
  const found = /^{"data":({"results":.*?})}$/m.exec(results[1])?.[1], [first] = found ? (JSON.parse(found) as { results: Array<Found & { edition: string; parts: Array<{ entry: string }> }> }).results : [];
  if (results.length === 2) return { text: "I look.", calls: [first ? call("handbook.sheet", { edition: first.edition, entry: first.parts[0].entry }) : call("browser.search", { objective: message, queries: ["Tessel T3"] }, "browser")] };
  return { text: first ? `${first.parts[0].text} See ${first.title}, sheet ${first.parts[0].sheet}.` : "I found no source for this." };
};
const agentThat = (asks: (message: string) => boolean) => wires(agent(asks)).connection;

/** `script-text` takes no pictures, `script-picture` does. In the chats `script-unasked` always asks the handbook, `script-named` only when the message names it, and `script-never` never. */
export const handbookModels: StudyModels["free"] = {
  "script-text": { provider: "deepseek", connection: scripted() },
  "script-picture": { provider: "anthropic", connection: scripted() },
  "script-unasked": { provider: "anthropic", connection: agentThat(() => true) },
  "script-named": { provider: "openai", connection: agentThat((message) => message.includes("Handbook")) },
  "script-never": { provider: "deepseek", connection: agentThat(() => false) },
};
