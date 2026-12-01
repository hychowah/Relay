import type { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { liveProviders } from "../shared/provider.ts";
import { ProviderNetworkError, createProviderRequest, requireNordVPN } from "./provider-network.ts";

/**
 * Meaning search for the tab search. A client sends the title and text of
 * each Browser page it may share (not VPN tabs, not pages with a password
 * field) when the page loads. The text is cut into chunks, embedded with
 * OpenAI text-embedding-3-small at 512 dimensions, and dropped. Only vectors
 * stay, in memory, by tab, for the last 500 tabs. A query is embedded on its
 * own.
 *
 * `PUT /api/tab-search/pages/:tabId {title, text}` → 204, or 503 `{error}`.
 * `POST /api/tab-search/similar {query, tabIds}` → `{scores: {tabId: score},
 * missing: [tabId]}`, or 503 `{error}`. `scores` holds only the tabs close in
 * meaning. `missing` names tabs with nothing indexed and nothing on the way:
 * send their pages again, then ask again.
 *
 * Nothing is written to disk or given to the agent, its tools or app views.
 */
export function addTabSearch(app: Hono, embed: Embed) {
  // Map order is index order, so the first key is the oldest.
  const pages = new Map<string, Float32Array[]>();
  // The latest index request of each tab still embedding.
  const indexing = new Map<string, symbol>();
  // Index embeddings run one at a time, so a client restoring many tabs does
  // not start a VPN check and an OpenAI request for each at once.
  let queue = Promise.resolve();

  app.put("/api/tab-search/pages/:tabId", async (c) => {
    const tabId = c.req.param("tabId");
    const { title, text } = await c.req.json() as { title?: unknown; text?: unknown };
    if (typeof title !== "string" || typeof text !== "string")
      throw new HTTPException(400, { message: "Send the page's title and text." });
    // A failed re-index leaves the tab missing, never with an older page's vectors.
    pages.delete(tabId);
    const request = Symbol();
    indexing.set(tabId, request);
    // A blank page is kept with nothing to compare: OpenAI refuses empty text.
    const parts = chunks(title, text);
    const job = parts.length ? queue.then(() => embed(parts)) : Promise.resolve<Float32Array[]>([]);
    if (parts.length) queue = job.then(() => {}, () => {});
    try {
      const vectors = await unavailableAs503(job);
      // A newer request for this tab replaces this one.
      if (indexing.get(tabId) === request) {
        pages.set(tabId, vectors);
        for (const oldest of pages.keys()) {
          if (pages.size <= maxTabs) break;
          pages.delete(oldest);
        }
      }
    } finally {
      if (indexing.get(tabId) === request) indexing.delete(tabId);
    }
    return c.body(null, 204);
  });

  app.post("/api/tab-search/similar", async (c) => {
    const { query, tabIds } = await c.req.json() as { query?: unknown; tabIds?: unknown };
    if (typeof query !== "string" || !query.trim() || !Array.isArray(tabIds) || tabIds.length > maxTabs ||
      !tabIds.every((id) => typeof id === "string"))
      throw new HTTPException(400, { message: `Send a query and at most ${maxTabs} tab ids.` });
    const ids = tabIds as string[];
    const missing = ids.filter((id) => !pages.has(id) && !indexing.has(id));
    const scores: Record<string, number> = {};
    // Embedded even with nothing to compare, so a client learns that meaning
    // search cannot run before it sends its pages again.
    if (ids.length) {
      const [wanted] = await unavailableAs503(embed([query]));
      // Read after the wait: a page indexed again meanwhile is in flight now.
      for (const id of ids) {
        const chunks = pages.get(id);
        if (!chunks) continue;
        // A page is as close as its closest chunk.
        const score = Math.max(...chunks.map((chunk) => dot(chunk, wanted)));
        if (score >= related) scores[id] = score;
      }
    }
    return c.json({ scores, missing });
  });
}

/** Unit-length vectors, one for each text, in order. */
export type Embed = (texts: string[]) => Promise<Float32Array[]>;

/** Meaning search cannot run now; the message says why and what to do. */
export class TabSearchUnavailable extends Error {}

/**
 * Embeds with the OpenAI key [apiKey] gives at each call, so a key saved later
 * works without a restart. Every request checks the VPN first. Any failure is
 * a [TabSearchUnavailable] that holds no page text, query or key.
 */
export function openaiEmbedder(apiKey: () => string | undefined, requireNetwork = requireNordVPN): Embed {
  return async (texts) => {
    let key: string | undefined;
    try {
      key = apiKey();
    } catch {
      // Such as a key file that is gone; its path stays out of the message.
    }
    if (!key) throw new TabSearchUnavailable("Matching words only: add an OpenAI key in Provider and model to also match by meaning.");
    let response: Response;
    try {
      response = await createProviderRequest(liveProviders.openai, key, requireNetwork)("/v1/embeddings", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ model, dimensions, input: texts }),
        signal: AbortSignal.timeout(15_000),
      });
    } catch (error) {
      throw new TabSearchUnavailable(error instanceof ProviderNetworkError
        ? `Matching words only. ${error.message}`
        : "Matching words only: OpenAI could not be reached.");
    }
    if (!response.ok) throw new TabSearchUnavailable(response.status === 401 || response.status === 403
      ? "Matching words only: OpenAI did not accept the key for embeddings."
      : `Matching words only: OpenAI could not match by meaning (${response.status}).`);
    const { data } = await response.json() as { data: { index: number; embedding: number[] }[] };
    return data.sort((a, b) => a.index - b.index).map((row) => Float32Array.from(row.embedding));
  };
}

const model = "text-embedding-3-small", dimensions = 512;
const maxTabs = 500;
// About 6,000 tokens a page at most: 12 chunks of 2,000 characters, each well
// under the model's 8,191-token input, even in Chinese.
const chunkLength = 2_000, maxChunks = 12;
// Measured on 2026-12-01 with synthetic pages: queries that say what they
// want scored 0.26–0.63 against their page, vague single words such as
// "food" 0.13–0.22, and unrelated queries at most 0.29.
const related = 0.25;

/** Each chunk carries the title, so a chunk deep in the page still says what page it is from. */
function chunks(title: string, text: string) {
  if (!title.trim() && !text.trim()) return [];
  const parts = [];
  for (let at = 0; at < text.length && parts.length < maxChunks; at += chunkLength)
    parts.push(`${title}\n${text.slice(at, at + chunkLength)}`);
  return parts.length ? parts : [title];
}

function dot(a: Float32Array, b: Float32Array) {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += a[i] * b[i];
  return sum;
}

async function unavailableAs503<T>(work: Promise<T>) {
  try {
    return await work;
  } catch (error) {
    if (error instanceof TabSearchUnavailable) throw new HTTPException(503, { message: error.message });
    throw error;
  }
}
