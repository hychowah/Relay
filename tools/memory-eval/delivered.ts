// Whether what a study gives stands in the request that left. It says that a
// model was sent something, and never that the model used it.
import type { Delivered, Evidence } from "../../server/evaluation/index.ts";

/** Every text in a request, wherever it stands. */
const texts = (value: unknown): string[] => typeof value === "string" ? [value] : typeof value === "object" && value !== null ? Object.values(value).flatMap(texts) : [];
/** Every picture in a request, as base64, alone or behind what kind it is. The mark on a model's reasoning is base64 too, and is none. */
const picturesIn = (value: unknown): string[] => {
  if (typeof value !== "object" || value === null) return [];
  const { type, source, image_url } = value as { type?: unknown; source?: { data?: unknown }; image_url?: unknown }, own = type === "image" ? source?.data : type === "input_image" ? image_url : type === "image_url" ? (image_url as { url?: unknown } | undefined)?.url : undefined;
  return typeof own === "string" ? [own] : Object.values(value).flatMap(picturesIn);
};
/** So much of the beginning tells what was cut from what was never sent. */
const beginning = 200;

/** `ranked` names the field of the evidence with its passages. */
export function delivered(body: string, { data }: Pick<Evidence, "data">, pictures: Buffer[], ranked: string): Delivered {
  const request: unknown = JSON.parse(body), sent = texts(request), has = (text: string) => sent.some((one) => one.includes(text)), all = JSON.stringify(data);
  const passages = (data as Record<string, unknown> | null)?.[ranked], each = Array.isArray(passages) ? passages.map((one) => JSON.stringify(one)) : [], there = each.filter(has).length;
  const same = pictures.filter((picture) => has(picture.toString("base64"))).length;
  return { text: has(all) ? "whole" : there || has(all.slice(0, beginning)) ? "partly" : "not", passages: { sent: there, of: each.length }, pictures: { same, changed: Math.min(picturesIn(request).length, pictures.length) - same, of: pictures.length } };
}
