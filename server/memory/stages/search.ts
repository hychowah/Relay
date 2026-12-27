import { searchWords } from "../../word-search.ts";
import type { Search } from "./contracts.ts";

export const search: Search = {
  searchTool: "Find shared preferences and the memories of this conversation's bot and this message's project by any of the words given, best match first, with their earlier values, the user's words and the messages they came from. Use it for why or when something was decided or changed, and when memoriesLeftOut is above 0. Empty query lists the newest. Current values override conflicting old conversation details.",

  /** Those with any word of the query in their name, their case, or a value that stands or is planned. Without a query, all, and all alike. */
  find: (query, memories) => query.trim()
    ? searchWords(query, memories, (memory) => [memory.key, memory.appliesTo, memory.content, ...memory.planned.map((version) => version.content)].join(" "))
      .map(({ item, relevance }) => ({ memory: item, relevance }))
    : memories.map((memory) => ({ memory, relevance: 0 })),
};
