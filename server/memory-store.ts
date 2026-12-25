import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { Memory, MemoryValue, MemoryVersion, SavedMemory, ToolRecord } from "../shared/types.ts";

/** Keys and cases compare trimmed, in lowercase and with single spaces. */
export const tidy = (text: string) => text.trim().toLowerCase().replace(/\s+/g, " ");

/** The day on this computer's calendar, as YYYY-MM-DD. */
export const localDay = (at: string | number = Date.now()) => new Date(at).toLocaleDateString("sv");

/** Which of `versions`, all told or all inferred, stand on `today`. */
function newest(versions: MemoryVersion[], today: string) {
  const dated = ({ appliesFrom = "" }: MemoryVersion) => /^\d{4}-\d{2}-\d{2}$/.test(appliesFrom);
  const from = (version: MemoryVersion) => tidy(version.appliesFrom ?? "");
  const waits = (version: MemoryVersion, day: string) =>
    version.appliesFrom !== undefined && !(dated(version) && version.appliesFrom <= day);
  const values = versions.toSorted((a, b) => a.statedAt.localeCompare(b.statedAt))
    .filter((version, index, sorted) => !sorted.slice(index + 1).some((later) =>
      (later.endsPlans || from(later) === from(version)) && waits(version, localDay(later.statedAt))));
  // The day a value counts from. A date already past when the user named it does not make the statement older.
  const since = (version: MemoryVersion) => {
    const said = localDay(version.statedAt);
    return dated(version) && version.appliesFrom! > said ? version.appliesFrom! : said;
  };
  const now = values.filter((version) => !waits(version, today))
    .reduce<MemoryVersion | undefined>((best, version) => best && since(best) > since(version) ? best : version, undefined);
  return { now, planned: values.filter((version) => waits(version, today)) };
}

/**
 * Which of a memory's values stand on `today`. The user's newest statement
 * does, however late it was saved. A value for later stands beside it as
 * planned until its date comes, or, when it waits for something that is not a
 * date, until the user replaces it or ends the plans. An inferred value counts
 * only while the user has not said what holds now, or in place of no plan.
 */
function standing(versions: MemoryVersion[], today: string) {
  const told = newest(versions.filter((version) => version.origin !== "inferred"), today);
  if (told.now) return told;
  const inferred = newest(versions.filter((version) => version.origin === "inferred"), today);
  return { now: inferred.now, planned: told.planned.length ? told.planned : inferred.planned };
}

/** Whether a value outlives a forget the user asked for at `at`: only what they said themselves, then or later, does. */
const outlives = (value: MemoryValue, at: string) => value.origin !== "inferred" && value.statedAt >= at;

/** The memories' tables. `Store` opens the database and holds the one instance, as `store.memory`. */
export class MemoryStore {
  private db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS memories (
        id TEXT PRIMARY KEY, bot_id TEXT REFERENCES bots(id), key TEXT NOT NULL,
        applies_to TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL DEFAULT ''
      );
      CREATE TABLE IF NOT EXISTS memory_versions (
        id TEXT PRIMARY KEY, memory_id TEXT NOT NULL REFERENCES memories(id) ON DELETE CASCADE, data TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS memory_versions_memory ON memory_versions(memory_id);
      CREATE TABLE IF NOT EXISTS forgotten_memories (
        scope TEXT NOT NULL, key TEXT NOT NULL, forgotten_at TEXT, PRIMARY KEY (scope, key)
      );
      CREATE TABLE IF NOT EXISTS run_memories (
        run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE, model TEXT NOT NULL, versions TEXT NOT NULL,
        characters INTEGER NOT NULL, left_out INTEGER NOT NULL, steps INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS run_memories_run ON run_memories(run_id);
    `);
    this.migrate();
    this.db.exec("CREATE UNIQUE INDEX IF NOT EXISTS memory_name ON memories (COALESCE(bot_id, ''), key, applies_to)");
    // Before 2026-12-26 a forget left the records of past runs as they were.
    const exists = this.db.prepare("SELECT 1 FROM memories WHERE id = ?");
    this.clearRecords(({ id }) => id !== undefined && !exists.get(id));
  }

  /** Before 2026-12-25 a memory held one value, in its own row, and a forgotten key had no date, which stays unknown. */
  private migrate() {
    const has = (table: string, column: string) =>
      this.db.prepare(`PRAGMA table_info(${table})`).all().some((row) => row.name === column);
    if (!has("forgotten_memories", "forgotten_at")) this.db.exec("ALTER TABLE forgotten_memories ADD COLUMN forgotten_at TEXT");
    if (!has("memories", "data")) return;
    this.atomic(() => {
      this.db.exec(`
        DROP INDEX IF EXISTS memory_scope_key;
        ALTER TABLE memories ADD COLUMN applies_to TEXT NOT NULL DEFAULT '';
        ALTER TABLE memories ADD COLUMN created_at TEXT NOT NULL DEFAULT '';
      `);
      const said = this.db.prepare("SELECT json_extract(data, '$.createdAt') AS at FROM messages WHERE id = ?");
      for (const row of this.db.prepare("SELECT id, data FROM memories ORDER BY rowid").all()) {
        const { content, createdAt, updatedAt, userEdited, sourceConversationId, sourceMessageId } = JSON.parse(row.data as string);
        this.insert(row.id as string, {
          versionId: randomUUID(), content, origin: userEdited ? "hand edit" : "stated",
          statedAt: (!userEdited && said.get(sourceMessageId ?? "")?.at as string) || updatedAt,
          savedAt: updatedAt, sourceConversationId, sourceMessageId,
        });
        this.db.prepare("UPDATE memories SET created_at = ? WHERE id = ?").run(createdAt, row.id);
      }
      this.db.exec("ALTER TABLE memories DROP COLUMN data");
    });
  }

  private atomic<T>(work: () => T): T {
    this.db.exec("BEGIN");
    try {
      const result = work();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  private insert(memoryId: string, version: MemoryVersion) {
    this.db.prepare("INSERT INTO memory_versions VALUES (?, ?, ?)").run(version.versionId, memoryId, JSON.stringify(version));
  }

  private versions(memoryId: string): MemoryVersion[] {
    return this.db.prepare("SELECT data FROM memory_versions WHERE memory_id = ? ORDER BY rowid")
      .all(memoryId).map((row) => JSON.parse(row.data as string));
  }

  /** A bot's own memories, or the shared ones. */
  list(botId: string | null = null): Memory[] {
    const today = localDay();
    return this.db.prepare(`SELECT id, bot_id AS botId, key, applies_to AS appliesTo, created_at AS createdAt
      FROM memories WHERE bot_id IS ? ORDER BY rowid`).all(botId).map((row) => {
      const versions = this.versions(row.id as string);
      const { now, planned } = standing(versions, today);
      const value = now ?? planned.at(-1)!;
      const others = planned.filter((version) => version !== value);
      return {
        ...row as Pick<Memory, "id" | "botId" | "key" | "appliesTo" | "createdAt">, ...value, planned: others,
        earlier: versions.filter((version) => version !== value && !others.includes(version))
          .sort((a, b) => b.statedAt.localeCompare(a.statedAt)),
      };
    });
  }

  /**
   * Adds a value to the memory these name, new or not. Refuses one that would
   * not stand: the user has said something newer, or an inferred value meets
   * anything the user said, edited or forgot.
   */
  save(name: { botId: string | null; key: string; appliesTo?: string }, value: MemoryValue): SavedMemory {
    const key = tidy(name.key), appliesTo = tidy(name.appliesTo ?? "");
    if (!key || !value.content.trim()) throw new Error("Memory key and content are required");
    const forgotten = this.db.prepare("SELECT forgotten_at AS at FROM forgotten_memories WHERE scope = ? AND key = ?")
      .get(name.botId ?? "", key);
    if (forgotten && !outlives(value, (forgotten.at as string | null) ?? ""))
      throw new Error("The user forgot this memory. Save it only if they state it again.");
    return this.atomic(() => {
      const existing = this.db.prepare("SELECT id FROM memories WHERE bot_id IS ? AND key = ? AND applies_to = ?")
        .get(name.botId, key, appliesTo)?.id as string | undefined;
      const id = existing ?? randomUUID(), savedAt = new Date().toISOString();
      const version: MemoryVersion = { ...value, versionId: randomUUID(), savedAt };
      const { now, planned } = standing([...this.versions(id), version], localDay());
      if (now !== version && !planned.includes(version)) throw new Error("The user has already said something newer or plainer about this.");
      if (!existing) this.db.prepare("INSERT INTO memories VALUES (?, ?, ?, ?, ?)").run(id, name.botId, key, appliesTo, savedAt);
      this.insert(id, version);
      return { id, botId: name.botId, key, appliesTo, ...version };
    });
  }

  /** Takes back one value, so the value before it stands again. Taking back the only one forgets the memory, as of `at`. */
  undo(versionId: string, at?: string) {
    const memoryId = this.db.prepare("SELECT memory_id FROM memory_versions WHERE id = ?").get(versionId)?.memory_id as string | undefined;
    if (!memoryId) throw new Error("Memory not found");
    if (this.versions(memoryId).length === 1) this.remove(memoryId, [], at);
    else this.db.prepare("DELETE FROM memory_versions WHERE id = ?").run(versionId);
  }

  /**
   * Forgets a memory with every value it had, or, when the user asked at
   * `asked` and the agent does it later, every value but those they said since.
   */
  forget(id: string, asked?: string) {
    this.remove(id, asked === undefined ? [] : this.versions(id).filter((version) => outlives(version, asked)), asked);
  }

  /** Removes a memory's values but `kept`, from the records of past runs too. Only what the user says at `at` or later brings its key back. */
  private remove(id: string, kept: MemoryVersion[], at = new Date().toISOString()) {
    const row = this.db.prepare("SELECT bot_id, key FROM memories WHERE id = ?").get(id);
    if (!row) throw new Error("Memory not found");
    const keptIds = kept.map((version) => version.versionId);
    this.atomic(() => {
      this.db.prepare(`INSERT INTO forgotten_memories VALUES (?, ?, ?)
        ON CONFLICT(scope, key) DO UPDATE SET forgotten_at = max(COALESCE(forgotten_at, ''), excluded.forgotten_at)`)
        .run(row.bot_id ?? "", row.key, at);
      if (kept.length) this.db.prepare("DELETE FROM memory_versions WHERE memory_id = ? AND id NOT IN (SELECT value FROM json_each(?))")
        .run(id, JSON.stringify(keptIds));
      else this.db.prepare("DELETE FROM memories WHERE id = ?").run(id);
      this.clearRecords((entry) => entry.id === undefined
        ? tidy(entry.key ?? "") === row.key && (entry.scope === "bot") === (row.bot_id !== null)
        : entry.id === id && !keptIds.includes(entry.versionId ?? ""));
    });
  }

  /**
   * Takes forgotten values out of the tool records of past runs. A search's
   * result and a save keep the memory's key; clients show a save's `content`,
   * so there the key stands in for it. A refused save has no memory's id.
   */
  private clearRecords(forgotten: (entry: { id?: string; versionId?: string; scope: string; key?: string }) => boolean) {
    const update = this.db.prepare("UPDATE tools SET data = ? WHERE id = ?");
    for (const row of this.db.prepare(`SELECT id, data FROM tools
      WHERE json_extract(data, '$.name') IN ('memory_search', 'memory_save', 'memory_forget')`).all()) {
      const record = JSON.parse(row.data as string) as ToolRecord;
      const input = record.input as { id: string; scope: string; key: string }, output = record.output as Partial<SavedMemory> | null;
      if (Array.isArray(output)) record.output = output.map((entry) =>
        forgotten({ ...entry, versionId: undefined }) ? { id: entry.id, scope: entry.scope, key: entry.key, forgotten: true } : entry);
      else if (record.name === "memory_save" && output && forgotten({ ...input, id: output.id, versionId: output.versionId })) {
        record.input = { scope: input.scope, key: input.key };
        if (output.id) record.output = { id: output.id, versionId: output.versionId, key: output.key, content: output.key, forgotten: true };
      } else if (record.name === "memory_forget" && output?.key && forgotten({ ...input, versionId: undefined }))
        record.output = { key: output.key, forgotten: true };
      const data = JSON.stringify(record);
      if (data !== row.data) update.run(data, row.id);
    }
  }

  /** The keys forgotten among the shared memories and the bot's own, and not stated again since. */
  forgottenKeys(botId: string | null): string[] {
    return this.db.prepare(`SELECT DISTINCT key FROM forgotten_memories WHERE (scope = '' OR scope = ?) AND NOT EXISTS (
      SELECT 1 FROM memories WHERE COALESCE(bot_id, '') = scope AND memories.key = forgotten_memories.key) ORDER BY key`)
      .all(botId ?? "").map((row) => row.key as string);
  }

  /** Keeps the memories a deleted conversation left, without their link to it. */
  unlink(conversationId: string) {
    this.db.prepare(`UPDATE memory_versions SET data = json_remove(data, '$.sourceConversationId', '$.sourceMessageId')
      WHERE json_extract(data, '$.sourceConversationId') = ?`).run(conversationId);
  }

  /** What a run's steps gave the model, in order. A value since undone or forgotten has only its id. */
  given(runId: string) {
    const value = this.db.prepare(`SELECT memories.key, memory_versions.data FROM memory_versions
      JOIN memories ON memories.id = memory_versions.memory_id WHERE memory_versions.id = ?`);
    return this.db.prepare(`SELECT model, versions, characters, left_out AS leftOut, steps FROM run_memories
      WHERE run_id = ? ORDER BY rowid`).all(runId).map(({ versions, ...row }) => ({
      ...row, memories: (JSON.parse(versions as string) as string[]).map((versionId) => {
        const found = value.get(versionId);
        return found ? { key: found.key, ...JSON.parse(found.data as string) as MemoryVersion } : { versionId, removed: true };
      }),
    }));
  }

  /** Records what one step of a run gave the model. Steps in a row given the same share a row. */
  recordGiven(runId: string, model: string, given: { versionIds: string[]; characters: number; leftOut: number }) {
    const versions = JSON.stringify(given.versionIds);
    const last = this.db.prepare("SELECT rowid, versions, left_out FROM run_memories WHERE run_id = ? ORDER BY rowid DESC LIMIT 1").get(runId);
    if (last?.versions === versions && last.left_out === given.leftOut) this.db.prepare("UPDATE run_memories SET steps = steps + 1 WHERE rowid = ?").run(last.rowid);
    else this.db.prepare("INSERT INTO run_memories VALUES (?, ?, ?, ?, ?, 1)").run(runId, model, versions, given.characters, given.leftOut);
  }
}
