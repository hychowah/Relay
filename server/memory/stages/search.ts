import { matchWords } from "../../word-search.ts";
import type { Search } from "./contracts.ts";

export const search: Search = {
  /** Those with any word of the query in their name, their case, or a value that stands or is planned. Without a query, all. */
  find: (query, memories) => query.trim()
    ? matchWords(query, memories, (memory) => [memory.key, memory.appliesTo, memory.content, ...memory.planned.map((version) => version.content)].join(" "))
    : { matches: memories.map((item) => ({ item, whole: true, held: [] })), total: memories.length },
};
