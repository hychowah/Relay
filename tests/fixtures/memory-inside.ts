import { History } from "../../server/memory/history.ts";
import { agentMemories } from "../../server/memory/memories.ts";
import { MemoryStore } from "../../server/memory/memory-store.ts";
import { ProjectStore } from "../../server/memory/project-store.ts";
import { Reads } from "../../server/memory/reads.ts";
import type { Store } from "../../server/store.ts";

/** The parts behind `store.memory`, for tests of memory's own rules. Relay uses only its interface. */
export function inside(store: Store) {
  const db = store["db"], history = new History(db, store), projects = new ProjectStore(db, store, history);
  const memory = new MemoryStore(db, store, projects, history);
  return { memory, projects, agent: agentMemories(store, projects, memory, history, new Reads(db, store, history)) };
}
