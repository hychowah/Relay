import type { DatabaseSync } from "node:sqlite";
import type { MemoryVersion } from "../../shared/types.ts";
import { MemoryError } from "./error.ts";
import type { Gap, History, MemoryPlace } from "./history.ts";
import { firstLine, type ProjectStore } from "./project-store.ts";
import type { MemoryScope } from "./stages/contracts.ts";

/** What some readers could see after one change, as plain data that an empty memory can load. */
export interface MemoryState {
  /**
   * Every project, since each reader is told the others' names. `text` is the
   * page of a reader's own project, of another only the line that says what it
   * is about, and null when Relay has no copy.
   */
  projects: Array<{ id: string; name: string; createdAt: string; page: { version: number; text: string | null } }>;
  /** Each with its values as they were saved: which of them stands follows from their dates. */
  memories: Array<MemoryPlace & { versions: MemoryVersion[] }>;
  /** Names not to save again unless the user says them again after `at`; null: nobody knows when they were forgotten. */
  forgotten: Array<MemoryScope & { key: string; at: string | null }>;
  /** Empty when all of the state is known. */
  gaps: Gap[];
}

/** Past states of memory: `at` rebuilds one, and `load` puts one in an empty memory. */
export function memoryStates(db: DatabaseSync, history: History, projects: ProjectStore) {
  const same = (a: MemoryScope, b: MemoryScope) => a.botId === b.botId && a.projectId === b.projectId;

  /** The state is today's with every later change taken off. */
  function at(n: number, readers: MemoryScope[]): MemoryState {
    if (n < history.first()) return { projects: [], memories: [], forgotten: [], gaps: [{ why: "not recorded" }] };
    const ids = (of: keyof MemoryScope) => [...new Set(readers.flatMap((reader) => reader[of] ?? []))];
    const owners: MemoryScope[] = [{ botId: null, projectId: null },
      ...ids("botId").map((botId) => ({ botId, projectId: null })), ...ids("projectId").map((projectId) => ({ botId: null, projectId }))];
    const later = history.after(n), loaded = history.loadedGaps(n);
    const gaps: Gap[] = loaded.filter((gap) => gap.why === "not recorded");
    for (const owner of owners)
      if (later.forgotten.some((entry) => same(entry, owner) && entry.from <= n && n < entry.to) ||
        loaded.some((gap) => gap.why === "forgotten" && same(gap, owner))) gaps.push({ why: "forgotten", ...owner });

    const memories = new Map<string, MemoryState["memories"][number]>();
    for (const { version, ...memory } of history.valuesAt(n, owners)) {
      if (!memories.has(memory.id)) memories.set(memory.id, { ...memory, versions: [] });
      memories.get(memory.id)!.versions.push(version);
    }
    const known = projects.list().filter(({ id }) => !later.projects.includes(id)).map(({ id, name, createdAt, page }) => {
      const version = page.version - later.pages.filter(({ projectId }) => projectId === id).length;
      const missing = loaded.some((gap) => gap.why === "page" && gap.projectId === id && gap.version === version);
      const text = missing ? undefined : projects.pageAt(id, version);
      if (text === undefined) gaps.push({ why: "page", projectId: id, version });
      return {
        id, name: later.renamed.find(({ projectId }) => projectId === id)?.from ?? name, createdAt,
        page: { version, text: text === undefined ? null : ids("projectId").includes(id) ? text : firstLine(text) },
      };
    });
    const forgotten = owners.flatMap((owner) => history.names(owner).flatMap(({ key, at }) => {
      const next = later.names.find((entry) => same(entry, owner) && entry.key === key);
      if (!next) return [{ ...owner, key, at }];
      return next.was === undefined ? [] : [{ ...owner, key, at: next.was }];
    }));
    return { projects: known, memories: [...memories.values()], forgotten, gaps };
  }

  function load(state: MemoryState) {
    if (db.prepare("SELECT id FROM projects UNION ALL SELECT id FROM memories UNION ALL SELECT version_id FROM ended_memories UNION ALL SELECT key FROM forgotten_memories").get())
      throw new MemoryError("conflict", "Only an empty memory can take a state.");
    history.change(() => {
      for (const { id, name, createdAt, page } of state.projects) {
        db.prepare("INSERT INTO projects (id, name, created_at, page, page_version) VALUES (?, ?, ?, ?, ?)").run(id, name, createdAt, page.text ?? "", page.version);
        if (page.version && page.text !== null) db.prepare("INSERT INTO project_pages VALUES (?, ?, ?)").run(id, page.version, page.text);
        history.note("projects", id);
      }
      for (const { key, at, ...owner } of state.forgotten) history.forgetName(owner, key, at);
      for (const { versions, ...memory } of state.memories) {
        history.addMemory(memory);
        for (const version of versions) history.save(memory.id, version);
      }
      history.note("gaps", ...state.gaps);
    });
  }

  return { at, load };
}
