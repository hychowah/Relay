import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { MemoryVersion } from "../../shared/types.ts";
import { clearFreeSpace, uncleared } from "./history.ts";
import { type MemoryHost, timeNow } from "./host.ts";

const memoryColumns = `id TEXT PRIMARY KEY, bot_id TEXT, key TEXT NOT NULL,
        applies_to TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL DEFAULT '', project_id TEXT REFERENCES projects(id)`;

/** Makes memory's tables where they are missing, and brings those of an older database up to date. */
export function openTables(db: DatabaseSync, host: Pick<MemoryHost, "transaction" | "clock">) {
  const has = (table: string) => db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?").get(table) !== undefined;
  const noHistory = has("memories") && !(has("memory_changes") && db.prepare("SELECT 1 FROM memory_changes").get());
  // Before the memories that name a project.
  db.exec(`CREATE TABLE IF NOT EXISTS projects (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, created_at TEXT NOT NULL,
      page TEXT NOT NULL DEFAULT '', page_version INTEGER NOT NULL DEFAULT 0, suggestion TEXT
    );
    CREATE TABLE IF NOT EXISTS project_pages (
      project_id TEXT NOT NULL REFERENCES projects(id), version INTEGER NOT NULL, text TEXT NOT NULL, PRIMARY KEY (project_id, version)
    )`);
  db.exec(`
      CREATE TABLE IF NOT EXISTS memories (
        ${memoryColumns}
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
        characters INTEGER NOT NULL, left_out INTEGER NOT NULL, steps INTEGER NOT NULL, page_version INTEGER, project_id TEXT, times TEXT
      );
      CREATE INDEX IF NOT EXISTS run_memories_run ON run_memories(run_id);
    `);
  migrate(db, host);
  releaseBots(db, host);
  db.exec(`DROP INDEX IF EXISTS memory_name;
      CREATE UNIQUE INDEX IF NOT EXISTS memory_place ON memories (COALESCE(project_id, bot_id, ''), key, applies_to)`);
  // An older release was here, and leaves deleted text in the file's free space, or Relay stopped before it cleared that.
  db.exec("CREATE TABLE IF NOT EXISTS memory_clearing (only INTEGER PRIMARY KEY CHECK (only = 1))");
  if (noHistory) db.exec("INSERT OR IGNORE INTO memory_clearing VALUES (1)");
  if (uncleared(db)) clearFreeSpace(db);
  // An older release works beside these but does not know them: its changes get
  // no number, and its forgets do not reach them. Emptying both before it runs
  // makes this release begin a new history after it.
  host.transaction(() => {
    db.exec(`CREATE TABLE IF NOT EXISTS memory_changes (
        seq INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, run_id TEXT, chat_id TEXT, data TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS ended_memories (
        version_id TEXT PRIMARY KEY, memory_id TEXT NOT NULL, bot_id TEXT, project_id TEXT, key TEXT NOT NULL, applies_to TEXT NOT NULL,
        created_at TEXT NOT NULL, data TEXT NOT NULL, until_seq INTEGER NOT NULL, how TEXT NOT NULL, moved_to TEXT, place INTEGER NOT NULL
      )`);
    // The baseline: what is here now is known from this change on, and no state before it.
    if (!db.prepare("SELECT 1 FROM memory_changes").get()) db.prepare("INSERT INTO memory_changes (at, data) VALUES (?, '{}')").run(timeNow(host));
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
  if (!has("memories", "project_id")) db.exec("ALTER TABLE memories ADD COLUMN project_id TEXT REFERENCES projects(id)");
  if (!has("run_memories", "page_version")) db.exec("ALTER TABLE run_memories ADD COLUMN page_version INTEGER");
  if (!has("run_memories", "project_id")) db.exec("ALTER TABLE run_memories ADD COLUMN project_id TEXT");
  if (!has("run_memories", "times")) db.exec("ALTER TABLE run_memories ADD COLUMN times TEXT");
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
