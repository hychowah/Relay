// Records how a tab search model does on the evaluation set in
// tests/fixtures/tab-search-eval, through the service's own engine and routes:
//
//   RELAY_TAB_SEARCH_PYTHON=<venv>/bin/python node --import tsx tools/tab-search-eval.ts [model]
//
// It writes tmp/tab-search-eval/<model>.json: each query's (and each page
// title's) title and best chunk score against every page, and timings: the engine's load, each page,
// warm queries, queries while pages are being indexed, the similar route over
// every page, and GPU memory. flutter/test/tab_search_eval_test.dart turns the
// scores into the quality report. Not a test: it needs the engine and a GPU.
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { Hono } from "hono";
import { defaultTabSearchModel, tabSearchEngine } from "../server/tab-search-engine.ts";
import { addTabSearch, type PageVectors } from "../server/tab-search.ts";

const model = process.argv[2] ?? defaultTabSearchModel;
const fixtures = new URL("../tests/fixtures/tab-search-eval/", import.meta.url);
const pages = JSON.parse(readFileSync(new URL("pages.json", fixtures), "utf8")) as { id: string; title: string; text: string }[];
// The labelled queries, then each page's title, for the exact-title check.
const queries = [...new Set([
  ...(JSON.parse(readFileSync(new URL("queries.json", fixtures), "utf8")) as { q: string }[]).map((q) => q.q),
  ...pages.map((page) => page.title),
])];

const gpuBefore = gpuMemory();
const started = performance.now();
const engine = tabSearchEngine({ ...process.env, RELAY_TAB_SEARCH_MODEL: model });
while (engine.status().state === "starting") await new Promise((resolve) => setTimeout(resolve, 20));
const loadMs = Math.round(performance.now() - started);
if (engine.status().state !== "ready") throw new Error(`The engine did not start: ${engine.status().error}`);

try {
  const vectors = new Map<string, PageVectors>();
  const pageMs: number[] = [];
  for (const page of pages) {
    const at = performance.now();
    vectors.set(page.id, await engine.page(page.title, page.text));
    pageMs.push(performance.now() - at);
  }
  const scores: Record<string, Record<string, { title: number | null; body: number | null }>> = {};
  for (const query of queries) {
    const vector = await engine.query(query);
    scores[query] = {};
    for (const [id, page] of vectors) {
      scores[query][id] = {
        title: page.title ? round(dot(page.title, vector)) : null,
        body: page.chunks.length ? round(Math.max(...page.chunks.map((chunk) => dot(chunk, vector)))) : null,
      };
    }
  }

  const warmMs: number[] = [];
  for (const query of [...queries, ...queries]) {
    const at = performance.now();
    await engine.query(query);
    warmMs.push(performance.now() - at);
  }

  // Queries while every page is indexed again, one page at a time as the service does.
  let indexing = true;
  const reindex = (async () => {
    while (indexing) for (const page of pages) if (indexing) await engine.page(page.title, page.text);
  })();
  const busyMs: number[] = [];
  for (const query of queries) {
    await new Promise((resolve) => setTimeout(resolve, 5));
    const at = performance.now();
    await engine.query(query);
    busyMs.push(performance.now() - at);
  }
  indexing = false;
  await reindex;

  // The similar route with every page indexed and no query cached.
  const app = new Hono();
  addTabSearch(app, engine);
  for (const page of pages) await app.request(`/api/tab-search/pages/${page.id}`, json("PUT", { title: page.title, text: page.text }));
  const routeMs: number[] = [];
  for (const query of queries) {
    const at = performance.now();
    const response = await app.request("/api/tab-search/similar", json("POST", { query: `${query} `.repeat(2).trim(), tabIds: pages.map((p) => p.id) }));
    if (!response.ok) throw new Error(`similar answered ${response.status}`);
    routeMs.push(performance.now() - at);
  }

  const status = engine.status();
  const report = {
    model, revision: status.revision, device: status.device, runtime: status.runtime, dimensions: status.dimensions,
    related: engine.related,
    loadMs, engineLoadMs: status.loadMs, torchReservedMB: status.memoryMB,
    gpuMemoryMB: gpuBefore === undefined ? null : gpuMemory()! - gpuBefore,
    pageMs: stats(pageMs), warmQueryMs: stats(warmMs), queryWhileIndexingMs: stats(busyMs), similarRouteMs: stats(routeMs),
    truncatedPages: [...vectors.values()].filter((page) => page.truncated).length,
    maxChunks: Math.max(...[...vectors.values()].map((page) => page.chunks.length)),
    scores,
  };
  mkdirSync(new URL("../tmp/tab-search-eval/", import.meta.url), { recursive: true });
  writeFileSync(new URL(`../tmp/tab-search-eval/${model}.json`, import.meta.url), `${JSON.stringify(report)}\n`);
  const { scores: _, ...summary } = report;
  console.log(JSON.stringify(summary, null, 1));
} finally {
  await engine.close();
}

function json(method: string, body: unknown) {
  return { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) };
}

function dot(a: Float32Array, b: Float32Array) {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += a[i] * b[i];
  return sum;
}

function round(value: number) {
  return Math.round(value * 10_000) / 10_000;
}

function stats(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  const at = (p: number) => round(sorted[Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1)]);
  return { p50: at(0.5), p95: at(0.95), max: round(sorted.at(-1)!) };
}

/** The whole GPU's used memory in MB, from nvidia-smi; undefined without one. */
function gpuMemory() {
  for (const smi of ["/usr/lib/wsl/lib/nvidia-smi", "nvidia-smi"]) {
    try {
      return Number(execFileSync(smi, ["--query-gpu=memory.used", "--format=csv,noheader,nounits"], { encoding: "utf8" }).trim());
    } catch {
      // Not there; try the next.
    }
  }
  return undefined;
}
