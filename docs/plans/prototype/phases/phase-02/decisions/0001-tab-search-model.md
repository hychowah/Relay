# 0001 Tab search model

Status: accepted, 2026-12-02. Measured on the backend's RTX 4070 under WSL,
not yet over the tailnet.

## Decision

The tab search embeds with `Qwen/Qwen3-Embedding-0.6B` (revision
`97b0c614`), in bfloat16 with CUDA graphs; a page is related from a cosine
of 0.335. `microsoft/harrier-oss-v1-270m` (`31de22b6`, related from 0.355)
stays as the smaller choice. `harrier-oss-v1-0.6b` was dropped after a probe:
Qwen3's memory, fewer cross-language finds (0.877). Qwen3 alone reaches the
90% cross-language target within the 2 GB budget.

## Quality

51 synthetic pages (20 English, 12 Japanese, 10 Simplified, 9 Traditional
Chinese) and 130 queries, 65 held out: 46 cross-language, 24 natural, 23
keyword, 18 unrelated, 15 typos, 4 ambiguous. Held-out half:

| Held out | R@1 | R@3 | R@8 | MRR | nDCG@8 | FP | Cross R@3 | Typo top 3 | Title top 1 |
|---|---|---|---|---|---|---|---|---|---|
| Qwen3, both | 0.717 | 0.887 | 0.909 | 0.982 | 0.910 | 0.333 | 0.920 | 1.000 | 1.000 |
| Qwen3, meaning only | 0.640 | 0.795 | 0.805 | 0.884 | 0.815 | 0.333 | 0.920 | 0.625 | 1.000 |
| Harrier, both | 0.685 | 0.863 | 0.921 | 0.943 | 0.890 | 0.222 | 0.891 | 1.000 | 1.000 |
| Words only | 0.365 | 0.388 | 0.388 | 0.506 | 0.411 | 0 | 0.130 | 1.000 | 1.000 |
| Before: Qwen3, old ranking | 0.676 | 0.842 | 0.853 | 0.938 | 0.857 | 0.333 | 0.920 | 0.750 | 1.000 |
| Before: words, old matching | 0.284 | 0.299 | 0.299 | 0.417 | 0.322 | 0 | 0.130 | 0.375 | 1.000 |

FP is the share of unrelated queries that list any tab. "Before" is the
client ranking at `f11a20a`: words first, meaning only to order ties.

- Met: cross-language recall at 3 of 90% (Qwen3: 0.920); typo top 3 of 90%
  (1.000, 8 held-out typos); every page first for its exact title.
- Not met: Harrier's cross-language recall at 3 is 0.891; it misses "gear
  backlash" (the 齿轮侧隙 page).
- Weak, no target: 3 of 9 held-out unrelated queries list a page with Qwen3
  (1 of 9 when tuning). Scores overlap: a relevant page can score 0.24, an
  unrelated Japanese query 0.45 against a Japanese page. `related` was chosen
  on the tuning half only (best recall at 8 less false positives).
- The set is small and written for this test: one query moves a number by
  1/23 to 1/9.

## Speed and memory

`tools/tab-search-eval.ts` through the service's own engine and routes:

| Measure | Target | Qwen3 | Harrier |
|---|---|---|---|
| Warm query p50 / p95 | 20 / 50 ms | 6.1 / 7.0 ms | 3.8 / 5.1 ms |
| Query while pages index, p95 | none | 17.5 ms | 9.0 ms |
| Similar route over 51 pages, p95 | none | 7.7 ms | 6.1 ms |
| Page indexing p95 | 3 s | 26 ms | 12 ms |
| GPU memory (whole process) | 2 GB | 1.46 GB | 0.83 GB |
| Cold start | none | 8.7 s | 6.3 s |
| Word matching, 51 tabs, p95 | 5 ms | 2.3 ms | |

Without CUDA graphs a warm query took 30–36 ms at p50, as WSL makes kernel
launches slow; the engine captures a graph per input length and checks it
against the plain path at start. bfloat16 vectors keep a cosine of 0.996 to
float32 ones. With no network interface the engine loaded and answered.

Not measured: end-to-end over the tailnet (target 120 ms p95), and input
methods on the Mac, Windows and Android.

## Consequences

- Meaning search needs the host's NVIDIA GPU and the pinned venv
  ([setup](../../../../../running.md#tab-search-by-meaning)); otherwise the
  search matches words only and says why. No CPU, Apple or AMD path.
- A model change is a restart with another `RELAY_TAB_SEARCH_MODEL`; a new
  model needs its own `related` from this evaluation.
- Should unrelated queries listing a page bother the user, try a higher
  `related` or a reranker on the top results, measured on this set.
