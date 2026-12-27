import type { Memory } from "../../../shared/types.ts";
import { memoryScopes, type Ranking, scopeOf } from "./contracts.ts";

const width = (memory: Memory) => memoryScopes.indexOf(scopeOf(memory));

export const ranking: Ranking = {
  limit: 20,

  /** The best match first. Equals, as all are without a query, go by scope, the narrowest first, and then by date, the newest first. */
  order: (found) => found.toSorted((a, b) => b.relevance - a.relevance || width(b.memory) - width(a.memory) || b.memory.statedAt.localeCompare(a.memory.statedAt))
    .map(({ memory }) => memory),
};
