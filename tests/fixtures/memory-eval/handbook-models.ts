// Scripted models for the study beside handbook.ts. They know no answer: each
// repeats the entry of its sources that shares the most words with the question.
import type { StudyModels } from "../../../server/evaluation/index.ts";
import { wires } from "../wire.ts";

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

/** `script-text` takes no pictures, `script-picture` does. */
export const handbookModels: StudyModels["free"] = {
  "script-text": { provider: "deepseek", connection: scripted() },
  "script-picture": { provider: "anthropic", connection: scripted() },
};
