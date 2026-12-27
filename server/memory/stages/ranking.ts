import type { Memory } from "../../../shared/types.ts";
import { rankMatches } from "../../word-search.ts";
import { memoryScopes, type Ranking, scopeOf } from "./contracts.ts";

const width = (memory: Memory) => memoryScopes.indexOf(scopeOf(memory));

export const ranking: Ranking = {
  limit: 20,

  /** The best match first. Equals, as all are without a query, go by scope, the narrowest first, and then by date, the newest first. */
  order: (query, { matches, total }) => rankMatches(query, {
    matches: matches.toSorted(({ item: a }, { item: b }) => width(b) - width(a) || b.statedAt.localeCompare(a.statedAt)), total,
  }).map(({ item }) => item),
};
