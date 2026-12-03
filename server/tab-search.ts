import { createHash } from "node:crypto";
import type { Hono } from "hono";
import { HTTPException } from "hono/http-exception";

/**
 * Meaning search for the tab search. A client sends the title and text of
 * each Browser page it may share (not VPN tabs, not pages with a password
 * field) when the page loads. The [Embedder] turns a page into vectors on
 * this machine, and the text is dropped: only vectors stay, in memory, by
 * tab, for the last 500 tabs. A query is embedded on its own; the last 512
 * queries' vectors are kept in memory.
 *
 * `PUT /api/tab-search/pages/:tabId {title, text}` → 204 once the page is
 * indexed, already was, or a newer page of the tab replaced it; or 503
 * `{error}`. Pages are embedded one at a time, oldest first, and a tab's
 * newer page replaces one still waiting. A page whose title and text another
 * tab already holds reuses that tab's vectors.
 * `DELETE /api/tab-search/pages/:tabId` → 204: forgets a closed tab.
 * `POST /api/tab-search/similar {query, tabIds}` → `{scores: {tabId: score},
 * missing: [tabId]}`, or 503 `{error}`. `scores` holds only the tabs close in
 * meaning: a page scores its closest vector, title or chunk, and counts when
 * that reaches the embedder's `related`. `missing` names tabs with nothing
 * indexed and nothing on the way: send their pages again, then ask again.
 * `GET /api/tab-search/status` → the embedder's [EmbedderStatus] with the
 * number of `indexed` pages, those `pending`, and those `truncated`.
 * `PUT /api/tab-search/meaning {on}` → that status, after turning meaning
 * search on or off for every device.
 *
 * Only whether meaning search is on is written to disk; no page text or
 * query is written, logged, or given to the agent, its tools or app views.
 */
export function addTabSearch(app: Hono, embedder: Embedder) {
  // Map order is index order, so the first key is the oldest.
  const pages = new Map<string, Indexed>();
  // The latest index request of each tab not yet settled.
  const indexing = new Map<string, symbol>();
  // The newest page of each tab not yet sent to the embedder.
  const waiting = new Map<string, Waiting>();
  const queries = new Map<string, Float32Array>();
  let working = false;

  async function work() {
    if (working) return;
    working = true;
    for (const [tabId, page] of waiting) {
      waiting.delete(tabId);
      try {
        const vectors = await page.embedder();
        if (indexing.get(tabId) === page.request) {
          keep(tabId, { hash: page.hash, ...vectors });
          indexing.delete(tabId);
        }
        page.settle();
      } catch (error) {
        // A failed page leaves the tab missing, never with an older page's vectors.
        if (indexing.get(tabId) === page.request) indexing.delete(tabId);
        page.settle(error);
      }
    }
    working = false;
  }

  function keep(tabId: string, page: Indexed) {
    pages.delete(tabId);
    pages.set(tabId, page);
    for (const oldest of pages.keys()) {
      if (pages.size <= maxTabs) break;
      pages.delete(oldest);
    }
  }

  async function queryVector(query: string) {
    let vector = queries.get(query);
    if (vector) {
      queries.delete(query);
    } else {
      vector = await embedder.query(query);
      if (queries.size >= maxQueries) queries.delete(queries.keys().next().value!);
    }
    queries.set(query, vector);
    return vector;
  }

  app.put("/api/tab-search/pages/:tabId", async (c) => {
    const tabId = c.req.param("tabId");
    const { title, text } = await c.req.json() as { title?: unknown; text?: unknown };
    if (typeof title !== "string" || typeof text !== "string")
      throw new HTTPException(400, { message: "Send the page's title and text." });
    const hash = createHash("sha256").update(`${title}\0${text}`).digest("hex");
    const request = Symbol();
    indexing.set(tabId, request);
    waiting.get(tabId)?.settle();
    waiting.delete(tabId);
    const same = pages.get(tabId)?.hash === hash
      ? pages.get(tabId)
      : [...pages.values()].find((page) => page.hash === hash);
    if (same) {
      keep(tabId, same);
      indexing.delete(tabId);
      return c.body(null, 204);
    }
    pages.delete(tabId);
    const settled = new Promise<void>((resolve, reject) => {
      waiting.set(tabId, {
        hash, request,
        embedder: () => embedder.page(title, text),
        settle: (error?: unknown) => error ? reject(error) : resolve(),
      });
    });
    void work();
    await unavailableAs503(settled);
    return c.body(null, 204);
  });

  app.delete("/api/tab-search/pages/:tabId", (c) => {
    const tabId = c.req.param("tabId");
    pages.delete(tabId);
    indexing.delete(tabId);
    waiting.get(tabId)?.settle();
    waiting.delete(tabId);
    return c.body(null, 204);
  });

  app.post("/api/tab-search/similar", async (c) => {
    const { query, tabIds } = await c.req.json() as { query?: unknown; tabIds?: unknown };
    const wanted = typeof query === "string" ? query.normalize("NFC").trim() : "";
    if (!wanted || !Array.isArray(tabIds) || tabIds.length > maxTabs ||
      !tabIds.every((id) => typeof id === "string"))
      throw new HTTPException(400, { message: `Send a query and at most ${maxTabs} tab ids.` });
    const ids = tabIds as string[];
    const missing = ids.filter((id) => !pages.has(id) && !indexing.has(id));
    const scores: Record<string, number> = {};
    // Embedded even with nothing to compare, so a client learns that meaning
    // search cannot run before it sends its pages again.
    if (ids.length) {
      const vector = await unavailableAs503(queryVector(wanted));
      // Read after the wait: a page indexed again meanwhile is in flight now.
      for (const id of ids) {
        const page = pages.get(id);
        if (!page?.vectors.length) continue;
        const score = Math.max(...page.vectors.map((part) => dot(part, vector)));
        if (score >= embedder.related) scores[id] = score;
      }
    }
    return c.json({ scores, missing });
  });

  const status = () => ({
    ...embedder.status(),
    indexed: pages.size,
    pending: indexing.size,
    truncated: [...pages.values()].filter((page) => page.truncated).length,
  });

  app.get("/api/tab-search/status", (c) => c.json(status()));

  app.put("/api/tab-search/meaning", async (c) => {
    const { on } = await c.req.json() as { on?: unknown };
    if (typeof on !== "boolean") throw new HTTPException(400, { message: "Send on: true or false." });
    embedder.turn(on);
    return c.json(status());
  });
}

/**
 * Turns text into unit-length vectors of one space that stays fixed while
 * the process runs: a model change is a restart, so vectors of two spaces
 * never meet. Every call resolves with vectors already checked (dimensions,
 * finite, unit length) or rejects with [TabSearchUnavailable], whose message
 * says why only words match. Calls never wait for the model to load.
 */
export interface Embedder {
  /** The cosine at or above which a page counts as related, calibrated for the model. */
  readonly related: number;
  /** The query's vector, made with the model's own query instruction. */
  query(text: string): Promise<Float32Array>;
  /**
   * The title's vector first, none when it is blank, then one for each chunk
   * of the text, each chunk carrying the title. `truncated` says text past the
   * last chunk was left out. A blank page has no vectors.
   */
  page(title: string, text: string): Promise<PageVectors>;
  status(): EmbedderStatus;
  /**
   * Turns meaning search on or off for every device. While off, calls reject
   * saying so and no model is loaded. Turning it on loads the same model, so
   * vectors already held stay comparable.
   */
  turn(on: boolean): void;
}

export interface PageVectors {
  vectors: Float32Array[];
  truncated: boolean;
}

/** What the embedder runs and how it is doing; nothing in it is page text or a query. */
export interface EmbedderStatus {
  /** `absent`: this Relay has no engine set up; `off`: meaning search is turned off. */
  state: "absent" | "off" | "starting" | "ready" | "failed";
  model?: string;
  revision?: string;
  device?: string;
  runtime?: string;
  dimensions?: number;
  memoryMB?: number;
  loadMs?: number;
  /** How long the last query took, from sending it to its checked vector. */
  queryMs?: number;
  /** Why the embedder last failed. */
  error?: string;
}

/** Meaning search cannot run now; the message says why and what to do. */
export class TabSearchUnavailable extends Error {}

interface Indexed extends PageVectors {
  hash: string;
}

interface Waiting {
  hash: string;
  request: symbol;
  embedder: () => Promise<PageVectors>;
  settle: (error?: unknown) => void;
}

const maxTabs = 500, maxQueries = 512;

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
