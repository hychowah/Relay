import { agentMemories } from "../../server/memory/memories.ts";
import { MemoryStore } from "../../server/memory/memory-store.ts";
import { ProjectStore } from "../../server/memory/project-store.ts";
import type { Store } from "../../server/store.ts";

/** The parts behind `store.memory`, for tests of memory's own rules. Relay uses only its interface. */
export function inside(store: Store) {
  const db = store["db"], projects = new ProjectStore(db, store), memory = new MemoryStore(db, store, projects);
  return { memory, projects, agent: agentMemories(store, projects, memory) };
}
