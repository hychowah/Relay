// Whether what a study gives stands in the request that left. It says that a
// model was sent something, and never that the model used it.
import type { Delivered, Evidence } from "../../server/evaluation/index.ts";

/** Every text in a request, wherever it stands. */
const texts = (value: unknown): string[] => typeof value === "string" ? [value] : typeof value === "object" && value !== null ? Object.values(value).flatMap(texts) : [];

/** `ranked` names the field of the evidence with its passages. */
export function delivered(body: string, { data }: Evidence, pictures: Buffer[], ranked: string): Delivered {
  const sent = texts(JSON.parse(body)), has = (text: string) => sent.some((one) => one.includes(text));
  const passages = (data as Record<string, unknown> | null)?.[ranked], all = Array.isArray(passages) ? passages.map((one) => JSON.stringify(one)) : [], there = all.filter(has).length;
  const same = pictures.filter((picture) => has(picture.toString("base64"))).length;
  // The pictures of a request stand in it as base64, alone or behind what kind they are.
  const shown = sent.filter((one) => /^(data:image\/\w+;base64,)?[A-Za-z0-9+/]{60,}={0,2}$/.test(one)).length;
  return { text: has(JSON.stringify(data)) ? "whole" : there ? "partly" : "not", passages: { sent: there, of: all.length }, pictures: { same, changed: Math.min(shown, pictures.length) - same, of: pictures.length } };
}
