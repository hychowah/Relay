import type { DatabaseSync } from "node:sqlite";
import type { MemoryVersion, SavedMemory } from "../../shared/types.ts";
import { type MemoryHost, timeNow } from "./host.ts";
import type { MemoryScope } from "./stages/contracts.ts";

/** What is no longer known of a past state. */
export type Gap =
  /** All of it: it is from before Relay kept a history. */
  | { why: "not recorded" }
  /** Values of this owner were forgotten since; neither id: shared ones. */
  | { why: "forgotten"; botId: string | null; projectId: string | null }
  /** Relay has no copy of this version of the project's page. */
  | { why: "page"; projectId: string; version: number };

/** What a change did, in order. It holds ids, numbers and names, never a value. */
export interface Change {
  /** The ids of values, as in `undone` and `moved`. */
  saved: string[];
  undone: string[];
  /** Values that a correction took to another project; `to` is null when they do not stand there. */
  moved: Array<{ from: string; to: string | null }>;
  /** An owner's states from change `from` up to, not including, `to` once held a value forgotten since. */
  forgotten: Array<MemoryScope & { from: number; to: number }>;
  /** Names not to save again. `was` is since when that held before, null for an unknown time; without it, it did not. */
  names: Array<MemoryScope & { key: string; was?: string | null }>;
  /** Projects made. */
  projects: string[];
  renamed: Array<{ projectId: string; from: string }>;
  pages: Array<{ projectId: string; version: number }>;
  /** Questions put in another project. */
  questions: Array<{ runId: string; from: string | null; to: string | null }>;
  /** The chat put in another project. */
  chats: Array<{ from: string | null; to: string | null }>;
  /** What was already missing from a state that was loaded. */
  gaps: Gap[];
}

const nothing = (): Change => ({
  saved: [], undone: [], moved: [], forgotten: [], names: [], projects: [], renamed: [], pages: [], questions: [], chats: [], gaps: [],
});

/** A memory without its values. */
export type MemoryPlace = MemoryScope & { id: string; key: string; appliesTo: string; createdAt: string };

/** A value that Undo or a correction took out of a memory. */
export interface EndedValue {
  memoryId: string;
  version: MemoryVersion;
}

/** Who made a change: the run, or with none the user; and the chat it was made in. */
export interface Maker {
  runId?: string;
  chatId?: string;
}

/** A value from its row, without `seq`, the number of the change that saved it. */
export function versionOf(data: unknown): MemoryVersion {
  const { seq: _, ...version } = JSON.parse(data as string) as MemoryVersion & { seq?: number };
  return version;
}

/** Every value there is or was, but the forgotten. `since` is the change that saved it, the first one for a value from before. */
export const values = `(SELECT memory_versions.id AS version_id, memory_id, bot_id, project_id, key, applies_to, created_at, made, data, NULL AS until_seq, memory_versions.rowid AS place
    FROM memory_versions JOIN memories ON memories.id = memory_id
  UNION ALL SELECT version_id, memory_id, bot_id, project_id, key, applies_to, created_at, made, data, until_seq, place FROM ended_memories)`;
const nextMade = "(SELECT COALESCE(max(made), 0) + 1 FROM (SELECT made FROM memories UNION ALL SELECT made FROM ended_memories))";
export const since = "COALESCE(json_extract(data, '$.seq'), (SELECT min(seq) FROM memory_changes))";

/** A value with its memory. `ended`: it was undone or moved, and is kept only privately, for tests. */
export type StoredValue = SavedMemory & { ended: boolean };

/** A value as the record of a run gives it, with its project and the case it is for. Only the id of one that is no longer in memory. */
export type RecordedValue = (MemoryVersion & Pick<SavedMemory, "projectId" | "key" | "appliesTo">) | { versionId: string; removed: true };

/** A value that a run saved. */
export interface MemorySave {
  value: RecordedValue;
  /** The change that made it usable. */
  position: number;
  at: string;
  releaseId: string | null;
  /** How it left memory: `movedTo` is the value a correction made of it, or null for none. When it was forgotten is not kept with it. Null: it is still here, also when a newer one replaced it. */
  ended: { how: "undone" | "moved"; position: number; at: string; movedTo?: string | null } | { how: "forgotten" } | null;
}

type HistoryHost = Pick<MemoryHost, "transaction" | "clock" | "release" | "erased" | "inUse">;

/**
 * The numbered changes to memory, and the values that Undo and corrections
 * took away. Those are kept privately, to rebuild past states for tests:
 * nothing else reads them. A forget erases them. So does deleting their chat,
 * unless they have a new place, and an Undo of one without a chat; but one
 * that a test uses stays until none does.
 */
export class History {
  private db: DatabaseSync;
  private host: HistoryHost;
  /** The change under way. */
  private current?: { seq: number; did: Change };

  constructor(db: DatabaseSync, host: HistoryHost) {
    this.db = db;
    this.host = host;
  }

  /** The number of the last change. */
  position(): number {
    return this.db.prepare("SELECT max(seq) AS seq FROM memory_changes").get()!.seq as number;
  }

  /** The number of the change under way. */
  get changing(): number {
    return this.current!.seq;
  }

  /** The baseline: no state before it is known. */
  first(): number {
    return this.db.prepare("SELECT min(seq) AS seq FROM memory_changes").get()!.seq as number;
  }

  /**
   * Runs `work` as one change, whole or not at all, and gives it a number if
   * it notes anything. Within another change it is a part of that one, whose
   * `by` counts.
   */
  change<T>(work: () => T, by: Maker = {}): T {
    const outer = this.current;
    if (outer) {
      const did = structuredClone(outer.did);
      try { return this.host.transaction(work); }
      catch (error) {
        outer.did = did;
        throw error;
      }
    }
    // Numbers are never used twice, so one that a run or a test names stays the same change.
    const last = this.db.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'memory_changes'").get()!.seq as number;
    const current = this.current = { seq: last + 1, did: nothing() };
    try {
      return this.host.transaction(() => {
        const done = work();
        const did = Object.entries(current.did).filter(([, entries]) => entries.length);
        if (did.length) this.db.prepare("INSERT INTO memory_changes (seq, at, run_id, chat_id, release_id, data) VALUES (?, ?, ?, ?, ?, ?)")
          .run(current.seq, timeNow(this.host), by.runId ?? null, by.chatId ?? null, this.host.release(), JSON.stringify(Object.fromEntries(did)));
        if (current.did.forgotten.length) this.host.erased();
        return done;
      });
    } finally {
      this.current = undefined;
    }
  }

  /** Adds to the change under way. */
  note<K extends keyof Change>(kind: K, ...entries: Change[K]) {
    (this.current!.did[kind] as unknown[]).push(...entries);
  }

  /**
   * Makes a memory, which has no value yet. Its number is its place in every
   * list. The row's own would not do: it goes with the row when the last value
   * is taken out, while that value stays here for past states, and the next
   * memory can get the same. Nor would a time, since clocks go back.
   */
  addMemory({ id, botId, projectId, key, appliesTo, createdAt }: MemoryPlace) {
    this.db.prepare(`INSERT INTO memories (id, bot_id, project_id, key, applies_to, created_at, made) VALUES (?, ?, ?, ?, ?, ?, ${nextMade})`)
      .run(id, botId, projectId, key, appliesTo, createdAt);
  }

  /** The names of this owner not to save again, unless the user says them again after `at`. */
  names({ botId, projectId }: MemoryScope): Array<{ key: string; at: string | null }> {
    return this.db.prepare("SELECT key, forgotten_at AS at FROM forgotten_memories WHERE scope = ? ORDER BY key")
      .all(projectId ?? botId ?? "").map((row) => ({ key: row.key as string, at: row.at as string | null }));
  }

  /** From `at` on, only what the user says again brings this name back. A later time that is there already stays. */
  forgetName(owner: MemoryScope, key: string, at: string | null) {
    const before = this.names(owner).find((name) => name.key === key);
    this.note("names", { botId: owner.botId, projectId: owner.projectId, key, ...(before ? { was: before.at } : {}) });
    this.db.prepare(`INSERT INTO forgotten_memories VALUES (?, ?, ?)
      ON CONFLICT(scope, key) DO UPDATE SET forgotten_at = max(COALESCE(forgotten_at, ''), excluded.forgotten_at)`)
      .run(owner.projectId ?? owner.botId ?? "", key, at);
  }

  /** Stores a value that the change under way saves. */
  save(memoryId: string, version: MemoryVersion) {
    this.db.prepare("INSERT INTO memory_versions VALUES (?, ?, ?)")
      .run(version.versionId, memoryId, JSON.stringify({ ...version, seq: this.current!.seq }));
    this.note("saved", version.versionId);
  }

  /** Takes a value out of memory and keeps it here. `movedTo` is the value that a correction put in its place, or null. */
  end(versionId: string, movedTo?: string | null) {
    this.db.prepare(`INSERT INTO ended_memories (version_id, memory_id, bot_id, project_id, key, applies_to, created_at, made, data, until_seq, how, moved_to, place)
      SELECT version_id, memory_id, bot_id, project_id, key, applies_to, created_at, made, data, ?, ?, ?, place FROM ${values} WHERE version_id = ?`)
      .run(this.current!.seq, movedTo === undefined ? "undone" : "moved", movedTo ?? null, versionId);
    this.db.prepare("DELETE FROM memory_versions WHERE id = ?").run(versionId);
    if (movedTo === undefined) this.note("undone", versionId);
    else this.note("moved", { from: versionId, to: movedTo });
  }

  /** The undone values that were saved from a chat. */
  undoneFrom(chatId: string): string[] {
    return this.db.prepare("SELECT version_id AS id FROM ended_memories WHERE how = 'undone' AND json_extract(data, '$.sourceConversationId') = ? ORDER BY rowid")
      .all(chatId).map((row) => row.id as string);
  }

  /**
   * The values kept only privately that nothing needs once chat `chatId` is
   * gone, with their copies: undone, or taken out by a correction without a new
   * place. One with a chat is still there for the user to forget. One that a
   * test uses stays with its copies, since erasing any takes them all.
   */
  unneeded(chatId: string | null): EndedValue[] {
    const last = this.db.prepare("SELECT version_id AS id FROM ended_memories WHERE moved_to IS NULL AND COALESCE(json_extract(data, '$.sourceConversationId'), ?1, '') = COALESCE(?1, '')")
      .all(chatId).map((row) => this.withCopies([row.id as string]));
    return this.ended(last.filter((copies) => !this.host.inUse(copies)).flat());
  }

  /** These ended values, each with the memory it was in. */
  ended(versionIds: string[]): EndedValue[] {
    return this.db.prepare("SELECT memory_id AS memoryId, data FROM ended_memories WHERE version_id IN (SELECT value FROM json_each(?)) ORDER BY rowid")
      .all(JSON.stringify(versionIds)).map(({ memoryId, data }) => ({ memoryId: memoryId as string, version: versionOf(data) }));
  }

  /** Whether this value was undone and is still here. */
  isUndone(versionId: string): boolean {
    return this.db.prepare("SELECT 1 FROM ended_memories WHERE version_id = ? AND how = 'undone'").get(versionId) !== undefined;
  }

  /** The memory that an ended value was in. */
  endedPlace(versionId: string) {
    return this.db.prepare("SELECT memory_id AS id, bot_id AS botId, project_id AS projectId, key FROM ended_memories WHERE version_id = ?")
      .get(versionId) as unknown as Pick<MemoryPlace, "id" | "botId" | "projectId" | "key">;
  }

  /** The values taken out of a memory, also of an earlier one of the same owner, name and case: it got a new id when it was saved again. */
  endedOf(memoryId: string): string[] {
    return this.db.prepare(`SELECT version_id AS id FROM ended_memories WHERE memory_id = ?1 OR EXISTS (
      SELECT 1 FROM memories WHERE id = ?1 AND bot_id IS ended_memories.bot_id AND project_id IS ended_memories.project_id
        AND key = ended_memories.key AND applies_to = ended_memories.applies_to)`).all(memoryId).map((row) => row.id as string);
  }

  /** These values with the copies that corrections left of them in other projects. */
  withCopies(versionIds: string[]): string[] {
    return this.db.prepare(`WITH RECURSIVE copies(id) AS (SELECT value FROM json_each(?)
      UNION SELECT version_id FROM ended_memories JOIN copies ON moved_to = copies.id) SELECT id FROM copies`)
      .all(JSON.stringify(versionIds)).map((row) => row.id as string);
  }

  /**
   * Erases values for good, with their copies, and notes which past states
   * lack something from now on. Gives the owners who had them.
   */
  erase(versionIds: string[]): MemoryScope[] {
    const gone = JSON.stringify(this.withCopies(versionIds));
    const lacking = this.db.prepare(`SELECT DISTINCT bot_id AS botId, project_id AS projectId, ${since} AS "from", COALESCE(until_seq, ?) AS "to"
      FROM ${values} WHERE version_id IN (SELECT value FROM json_each(?))`)
      .all(this.current!.seq, gone).map((row) => ({ ...row })) as unknown as Change["forgotten"];
    this.db.prepare("DELETE FROM memory_versions WHERE id IN (SELECT value FROM json_each(?))").run(gone);
    this.db.prepare("DELETE FROM ended_memories WHERE version_id IN (SELECT value FROM json_each(?))").run(gone);
    this.note("forgotten", ...lacking);
    return lacking.map(({ botId, projectId }) => ({ botId, projectId }));
  }

  /** These values, or all, with their memories, also those kept only privately. One forgotten is left out. */
  valuesById(versionIds?: string[]): StoredValue[] {
    return this.db.prepare(`SELECT memory_id AS id, bot_id AS botId, project_id AS projectId, key, applies_to AS appliesTo, data, until_seq IS NOT NULL AS ended
      FROM ${values} WHERE ?1 IS NULL OR version_id IN (SELECT value FROM json_each(?1))`).all(versionIds ? JSON.stringify(versionIds) : null)
      .map(({ data, ended, ...memory }) => ({ ...memory as Pick<SavedMemory, "id" | "botId" | "projectId" | "key" | "appliesTo">, ...versionOf(data), ended: ended === 1 }));
  }

  /** Every value these owners had after change `n` with its memory: the memories in the order they were made, and the values of each in the order they were saved. */
  valuesAt(n: number, owners: MemoryScope[]) {
    return this.db.prepare(`SELECT memory_id AS id, bot_id AS botId, project_id AS projectId, key, applies_to AS appliesTo, created_at AS createdAt, data
      FROM ${values} WHERE ${since} <= ?1 AND (until_seq IS NULL OR until_seq > ?1)
        AND COALESCE(project_id, bot_id, '') IN (SELECT value FROM json_each(?2)) ORDER BY made, ${since}, place`)
      .all(n, JSON.stringify(owners.map(({ botId, projectId }) => projectId ?? botId ?? "")))
      .map(({ data, ...memory }) => ({ ...memory as unknown as MemoryPlace, version: versionOf(data) }));
  }

  /** The values that a run saved, with the change that made each usable, and how it left memory if it did. */
  savedBy(runId: string): Array<{ versionId: string } & Omit<MemorySave, "value">> {
    return this.db.prepare(`SELECT saved.value AS versionId, change.seq AS position, change.at, change.release_id AS releaseId, how, until_seq AS until, moved_to AS movedTo,
        (SELECT at FROM memory_changes WHERE seq = until_seq) AS endedAt, EXISTS (SELECT 1 FROM memory_versions WHERE id = saved.value) AS here
      FROM memory_changes AS change, json_each(change.data, '$.saved') AS saved LEFT JOIN ended_memories ON version_id = saved.value
      WHERE change.run_id = ? ORDER BY change.seq, saved.key`).all(runId).map(({ how, until, movedTo, endedAt, here, ...save }) => ({
      ...save as { versionId: string; position: number; at: string; releaseId: string | null },
      ended: here ? null : how === null ? { how: "forgotten" }
        : { how: how as "undone" | "moved", position: until as number, at: endedAt as string, ...(how === "moved" ? { movedTo: movedTo as string | null } : {}) },
    }));
  }

  /** Since when each change is recorded. */
  began(): string {
    return this.db.prepare("SELECT at FROM memory_changes ORDER BY seq LIMIT 1").get()!.at as string;
  }

  /** All that was done after change `n`. */
  after(n: number): Change {
    const all = nothing();
    for (const row of this.db.prepare("SELECT data FROM memory_changes WHERE seq > ? ORDER BY seq").all(n))
      for (const [kind, entries] of Object.entries(JSON.parse(row.data as string)))
        (all[kind as keyof Change] as unknown[]).push(...entries as unknown[]);
    return all;
  }

  /** Every change after `from`, up to and with `to`. `runId`: who made it, null for the user and for a chat deleted since. `placed`: the questions that it put in another project. */
  between(from: number, to: number): Array<{ position: number; runId: string | null; placed: string[] }> {
    return this.db.prepare("SELECT seq, run_id AS runId, data FROM memory_changes WHERE seq > ? AND seq <= ? ORDER BY seq").all(from, to).map(({ seq, runId, data }) =>
      ({ position: seq as number, runId: runId as string | null, placed: ((JSON.parse(data as string) as Partial<Change>).questions ?? []).map((question) => question.runId) }));
  }

  /** What was missing from the states loaded up to change `n`. */
  loadedGaps(n: number): Gap[] {
    return this.db.prepare("SELECT value FROM memory_changes, json_each(data, '$.gaps') WHERE seq <= ?").all(n).map((row) => JSON.parse(row.value as string));
  }

  /** Keeps what a deleted chat left behind, without its links to it. */
  unlink(chatId: string) {
    this.db.prepare(`UPDATE ended_memories SET data = json_remove(data, '$.sourceConversationId', '$.sourceMessageId')
      WHERE json_extract(data, '$.sourceConversationId') = ?`).run(chatId);
    this.db.prepare("UPDATE memory_changes SET run_id = NULL, chat_id = NULL, data = json_remove(data, '$.questions', '$.chats') WHERE chat_id = ?").run(chatId);
  }
}
