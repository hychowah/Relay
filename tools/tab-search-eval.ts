// Records how a tab search model does on the evaluation set in
// tests/fixtures/tab-search-eval, through the service's own engine and routes:
//
//   RELAY_TAB_SEARCH_PYTHON=<venv>/bin/python node --import tsx tools/tab-search-eval.ts [model]
//
// It writes tmp/tab-search-eval/<model>.json: each query's (and each page
// title's) score for every page, as the similar route scores it, and timings:
// the engine's load, each page, the similar route over every page, warm
// queries, queries while pages are being indexed, and GPU memory.
// flutter/test/tab_search_eval_test.dart applies `related` to the scores and
// turns them into the quality report. Not a test: it needs the engine and a GPU.
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Hono } from "hono";
import { defaultTabSearchModel, tabSearchEngine } from "../server/tab-search-engine.ts";
import { addTabSearch } from "../server/tab-search.ts";

const model = process.argv[2] ?? defaultTabSearchModel;
const fixtures = new URL("../tests/fixtures/tab-search-eval/", import.meta.url);
const output = new URL("../tmp/tab-search-eval/", import.meta.url);
const pages = JSON.parse(readFileSync(new URL("pages.json", fixtures), "utf8")) as { id: string; title: string; text: string }[];
// The labelled queries, then each page's title, for the exact-title check.
const queries = [...new Set([
  ...(JSON.parse(readFileSync(new URL("queries.json", fixtures), "utf8")) as { q: string }[]).map((q) => q.q),
  ...pages.map((page) => page.title),
])];

const gpuBefore = gpuMemory();
const started = performance.now();
const engine = tabSearchEngine(fileURLToPath(output), { ...process.env, RELAY_TAB_SEARCH_MODEL: model });
while (engine.status().state === "starting") await new Promise((resolve) => setTimeout(resolve, 20));
const loadMs = Math.round(performance.now() - started);
if (engine.status().state !== "ready") throw new Error(`The engine did not start: ${engine.status().error}`);

try {
  // The service's own routes, with no score left out, so the report can choose `related`.
  const app = new Hono();
  addTabSearch(app, { ...engine, related: Number.NEGATIVE_INFINITY });
  const pageMs: number[] = [];
  for (const page of pages) {
    const at = performance.now();
    const response = await app.request(`/api/tab-search/pages/${page.id}`, json("PUT", { title: page.title, text: page.text }));
    if (!response.ok) throw new Error(`indexing answered ${response.status}`);
    pageMs.push(performance.now() - at);
  }
  // No query is cached yet, so each one's time includes embedding it.
  const scores: Record<string, Record<string, number>> = {};
  const routeMs: number[] = [];
  for (const query of queries) {
    const at = performance.now();
    const response = await app.request("/api/tab-search/similar", json("POST", { query, tabIds: pages.map((p) => p.id) }));
    if (!response.ok) throw new Error(`similar answered ${response.status}`);
    routeMs.push(performance.now() - at);
    const found = (await response.json() as { scores: Record<string, number> }).scores;
    scores[query] = Object.fromEntries(Object.entries(found).map(([id, score]) => [id, round(score)]));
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

  const { truncated } = await (await app.request("/api/tab-search/status")).json() as { truncated: number };
  const status = engine.status();
  const report = {
    model, revision: status.revision, device: status.device, runtime: status.runtime, dimensions: status.dimensions,
    related: engine.related,
    loadMs, engineLoadMs: status.loadMs, torchReservedMB: status.memoryMB,
    gpuMemoryMB: gpuBefore === undefined ? null : gpuMemory()! - gpuBefore,
    pageMs: stats(pageMs), warmQueryMs: stats(warmMs), queryWhileIndexingMs: stats(busyMs), similarRouteMs: stats(routeMs),
    truncatedPages: truncated,
    scores,
  };
  mkdirSync(output, { recursive: true });
  writeFileSync(new URL(`${model}.json`, output), `${JSON.stringify(report)}\n`);
  const { scores: _, ...summary } = report;
  console.log(JSON.stringify(summary, null, 1));
} finally {
  await engine.close();
}

function json(method: string, body: unknown) {
  return { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) };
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
