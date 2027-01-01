import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { MemoryVersion } from "../../shared/types.ts";
import { since, values } from "./history.ts";
import { type MemoryHost, timeNow } from "./host.ts";

const memoryColumns = `id TEXT PRIMARY KEY, bot_id TEXT, key TEXT NOT NULL,
        applies_to TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL DEFAULT '', project_id TEXT`;

/** Makes memory's tables where they are missing, and brings those of an older database up to date. */
export function openTables(db: DatabaseSync, host: Pick<MemoryHost, "transaction" | "clock" | "erased">) {
  const has = (table: string) => db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?").get(table) !== undefined;
  const noHistory = has("memories") && !(has("memory_changes") && db.prepare("SELECT 1 FROM memory_changes").get());
  // Before the memories that name a project.
  db.exec(`CREATE TABLE IF NOT EXISTS projects (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, created_at TEXT NOT NULL,
      page TEXT NOT NULL DEFAULT '', page_version INTEGER NOT NULL DEFAULT 0, suggestion TEXT
    );
    CREATE TABLE IF NOT EXISTS project_pages (
      project_id TEXT NOT NULL, version INTEGER NOT NULL, text TEXT NOT NULL, PRIMARY KEY (project_id, version)
    )`);
  db.exec(`
      CREATE TABLE IF NOT EXISTS memories (
        ${memoryColumns}
      );
      CREATE TABLE IF NOT EXISTS memory_versions (
        id TEXT PRIMARY KEY, memory_id TEXT NOT NULL REFERENCES memories(id) ON DELETE CASCADE, data TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS memory_versions_memory ON memory_versions(memory_id);
      CREATE TABLE IF NOT EXISTS memory_rewrites (
        id TEXT PRIMARY KEY, memory_id TEXT NOT NULL REFERENCES memories(id) ON DELETE CASCADE,
        base_id TEXT NOT NULL, run_id TEXT NOT NULL, chat_id TEXT NOT NULL, data TEXT NOT NULL,
        UNIQUE(chat_id, memory_id)
      );
      CREATE TABLE IF NOT EXISTS forgotten_memories (
        scope TEXT NOT NULL, key TEXT NOT NULL, forgotten_at TEXT, PRIMARY KEY (scope, key)
      );
      CREATE TABLE IF NOT EXISTS memory_reads (
        id INTEGER PRIMARY KEY, run_id TEXT NOT NULL, chat_id TEXT NOT NULL, step INTEGER, path TEXT, tool_id TEXT, seq INTEGER, at TEXT,
        release_id TEXT, project_id TEXT, page_version INTEGER, returned TEXT, included TEXT NOT NULL, left_out TEXT NOT NULL,
        characters INTEGER NOT NULL, model TEXT
      );
      CREATE INDEX IF NOT EXISTS memory_reads_run ON memory_reads(run_id);
      CREATE INDEX IF NOT EXISTS memory_reads_chat ON memory_reads(chat_id);
    `);
  migrate(db, host);
  releaseBots(db, host);
  if (has("run_memories")) carryReads(db, host);
  db.exec(`DROP INDEX IF EXISTS memory_name;
      CREATE UNIQUE INDEX IF NOT EXISTS memory_place ON memories (COALESCE(project_id, bot_id, ''), key, applies_to)`);
  // An older release works beside these but does not know them: its changes get
  // no number, and its forgets do not reach them. Emptying both before it runs
  // makes this release begin a new history after it.
  host.transaction(() => {
    // It also leaves deleted text in the file's free space.
    if (noHistory) host.erased();
    db.exec(`CREATE TABLE IF NOT EXISTS memory_changes (
        seq INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, run_id TEXT, chat_id TEXT, data TEXT NOT NULL, release_id TEXT
      );
      CREATE TABLE IF NOT EXISTS ended_memories (
        version_id TEXT PRIMARY KEY, memory_id TEXT NOT NULL, bot_id TEXT, project_id TEXT, key TEXT NOT NULL, applies_to TEXT NOT NULL,
        created_at TEXT NOT NULL, data TEXT NOT NULL, until_seq INTEGER NOT NULL, how TEXT NOT NULL, moved_to TEXT, place INTEGER NOT NULL
      )`);
    if (!db.prepare("PRAGMA table_info(memory_changes)").all().some((column) => column.name === "release_id"))
      db.exec("ALTER TABLE memory_changes ADD COLUMN release_id TEXT");
    for (const table of ["memories", "ended_memories"]) if (!db.prepare(`PRAGMA table_info(${table})`).all().some((column) => column.name === "made"))
      db.exec(`ALTER TABLE ${table} ADD COLUMN made INTEGER`);
    numberMemories(db);
    // The baseline: what is here now is known from this change on, and no state before it.
    if (!db.prepare("SELECT 1 FROM memory_changes").get()) db.prepare("INSERT INTO memory_changes (at, data) VALUES (?, '{}')").run(timeNow(host));
  });
}

/**
 * Numbers the memories in the order in which they were made, when some have no
 * number: those from before 2026-12-28, or of an older release that ran since.
 * The rows of those that are there tell their order. One that was taken out
 * whole and has no number goes after the last that was made before it. That is
 * told by the change that saved the first value that each still has, which no
 * clock affects, and only for values from before the history by the date. Once
 * an earlier value was erased, that change can be later than the memory, whose
 * place among those made in between is then a guess.
 */
function numberMemories(db: DatabaseSync) {
  if (!db.prepare("SELECT 1 FROM (SELECT made FROM memories UNION ALL SELECT made FROM ended_memories) WHERE made IS NULL").get()) return;
  type Row = { id: string; made: number | null; seq: number; at: string; place: number };
  const firsts = `SELECT memory_id AS id, max(made) AS made, min(${since}) AS seq, max(iif(json_extract(data, '$.seq') IS NULL, created_at, '')) AS at, min(place) AS place
    FROM ${values} GROUP BY memory_id`;
  const order = db.prepare(`SELECT memories.id, memories.made, seq, at, place FROM memories LEFT JOIN (${firsts}) AS first ON first.id = memories.id ORDER BY memories.rowid`).all() as Row[];
  const ended = db.prepare(`SELECT * FROM (${firsts}) WHERE id NOT IN (SELECT id FROM memories) ORDER BY made IS NULL, made, seq, at, place`).all() as Row[];
  const before = (one: Row, other: Row) => one.seq !== other.seq ? one.seq < other.seq : one.at !== other.at ? one.at < other.at : one.place < other.place;
  for (const row of ended) {
    const next = row.made === null ? order.findLastIndex((one) => before(one, row)) + 1 : order.findIndex(({ made }) => made === null || made > row.made!);
    order.splice(next < 0 ? order.length : next, 0, row);
  }
  for (const [index, { id }] of order.entries()) {
    db.prepare("UPDATE memories SET made = ? WHERE id = ?").run(index + 1, id);
    db.prepare("UPDATE ended_memories SET made = ? WHERE memory_id = ?").run(index + 1, id);
  }
}

/**
 * Until 2026-12-27 steps in a row that were given the same shared a row. Makes
 * a row for each. An older release that runs here again makes and fills that
 * table anew, so this then repeats for what it recorded, and removes the
 * readings of the chats that it deleted.
 */
function carryReads(db: DatabaseSync, host: Pick<MemoryHost, "transaction">) {
  host.transaction(() => {
    const columns = db.prepare("PRAGMA table_info(run_memories)").all().map(({ name }) => name);
    for (const column of ["page_version INTEGER", "project_id TEXT", "times TEXT"])
      if (!columns.includes(column.split(" ")[0])) db.exec(`ALTER TABLE run_memories ADD COLUMN ${column}`);
    db.exec("DELETE FROM memory_reads WHERE run_id NOT IN (SELECT id FROM runs)");
    const add = db.prepare(`INSERT INTO memory_reads (run_id, chat_id, at, project_id, page_version, included, left_out, characters, model)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    for (const { run_id, chat_id, times, steps, project_id, page_version, versions, left_out, characters, model } of db.prepare(`SELECT run_memories.*, conversation_id AS chat_id
      FROM run_memories JOIN runs ON runs.id = run_id ORDER BY run_memories.rowid`).all()) {
      const at = JSON.parse(times as string | null ?? "[]") as string[];
      for (let step = 0; step < (steps as number); step++)
        add.run(run_id, chat_id, at[step] ?? null, project_id, page_version, versions, String(left_out), characters, model);
    }
    db.exec("DROP TABLE run_memories");
  });
}

/** Until 2026-12-27 a memory's bot was a foreign key to the host's table. SQLite can only make the table anew without it. */
function releaseBots(db: DatabaseSync, host: Pick<MemoryHost, "transaction">) {
  if (!db.prepare("PRAGMA foreign_key_list(memories)").all().some((key) => key.table === "bots")) return;
  // Or else dropping the old table would delete every value with it.
  db.exec("PRAGMA foreign_keys = OFF");
  try {
    host.transaction(() => db.exec(`CREATE TABLE memories_without_key (${memoryColumns});
      INSERT INTO memories_without_key (rowid, id, bot_id, key, applies_to, created_at, project_id)
        SELECT rowid, id, bot_id, key, applies_to, created_at, project_id FROM memories;
      DROP TABLE memories;
      ALTER TABLE memories_without_key RENAME TO memories`));
  } finally {
    db.exec("PRAGMA foreign_keys = ON");
  }
}

/** Before 2026-12-25 a memory held one value, in its own row, and a forgotten key had no date, which stays unknown. */
function migrate(db: DatabaseSync, host: Pick<MemoryHost, "transaction">) {
  const has = (table: string, column: string) =>
    db.prepare(`PRAGMA table_info(${table})`).all().some((row) => row.name === column);
  if (!has("forgotten_memories", "forgotten_at")) db.exec("ALTER TABLE forgotten_memories ADD COLUMN forgotten_at TEXT");
  if (!has("memories", "project_id")) db.exec("ALTER TABLE memories ADD COLUMN project_id TEXT");
  if (!has("memories", "data")) return;
  host.transaction(() => {
    db.exec(`
        DROP INDEX IF EXISTS memory_scope_key;
        ALTER TABLE memories ADD COLUMN applies_to TEXT NOT NULL DEFAULT '';
        ALTER TABLE memories ADD COLUMN created_at TEXT NOT NULL DEFAULT '';
      `);
    const said = db.prepare("SELECT json_extract(data, '$.createdAt') AS at FROM messages WHERE id = ?");
    for (const row of db.prepare("SELECT id, data FROM memories ORDER BY rowid").all()) {
      const { content, createdAt, updatedAt, userEdited, sourceConversationId, sourceMessageId } = JSON.parse(row.data as string);
      const version: MemoryVersion = {
        versionId: randomUUID(), content, origin: userEdited ? "hand edit" : "stated",
        statedAt: (!userEdited && said.get(sourceMessageId ?? "")?.at as string) || updatedAt,
        savedAt: updatedAt, sourceConversationId, sourceMessageId,
      };
      db.prepare("INSERT INTO memory_versions VALUES (?, ?, ?)").run(version.versionId, row.id, JSON.stringify(version));
      db.prepare("UPDATE memories SET created_at = ? WHERE id = ?").run(createdAt, row.id);
    }
    db.exec("ALTER TABLE memories DROP COLUMN data");
  });
}
