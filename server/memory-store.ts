import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { Memory, MemoryInput, Message } from "../shared/types.ts";

/** The memories' tables. `Store` opens the database and holds the one instance, as `store.memory`. */
export class MemoryStore {
  private db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS memories (
        id TEXT PRIMARY KEY, bot_id TEXT REFERENCES bots(id), key TEXT NOT NULL, data TEXT NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS memory_scope_key ON memories (COALESCE(bot_id, ''), key);
      CREATE TABLE IF NOT EXISTS forgotten_memories (
        scope TEXT NOT NULL, key TEXT NOT NULL, PRIMARY KEY (scope, key)
      );
    `);
  }

  /** A bot's own memories, or the shared ones. */
  list(botId: string | null = null): Memory[] {
    return this.db.prepare("SELECT data FROM memories WHERE bot_id IS ? ORDER BY rowid")
      .all(botId).map((row) => JSON.parse(row.data as string));
  }

  save(input: MemoryInput, id?: string, fromAgent = false): Memory {
    const row = id ? this.db.prepare("SELECT data FROM memories WHERE id = ?").get(id) : undefined;
    const existing: Memory | undefined = row ? JSON.parse(row.data as string) : undefined;
    if (id && !existing) throw new Error("Memory not found");
    const botId = input.botId === undefined ? existing?.botId ?? null : input.botId;
    if (botId !== null && !this.db.prepare("SELECT 1 FROM bots WHERE id = ?").get(botId)) throw new Error("Bot not found");
    const key = input.key.trim().toLowerCase().replace(/\s+/g, " ");
    if (!key || !input.content.trim()) throw new Error("Memory key and content are required");
    if (existing && (existing.botId !== botId || existing.key !== key)) {
      throw new Error("Memory scope and stable key cannot change");
    }
    const sameKey = this.list(botId).find((memory) => memory.key === key);
    const previous = existing ?? sameKey;
    if (fromAgent && previous?.userEdited) throw new Error("This memory was edited by the user");
    if (fromAgent && this.db.prepare("SELECT key FROM forgotten_memories WHERE scope = ? AND key = ?")
      .get(botId ?? "", key)) throw new Error("This memory was forgotten by the user");
    const sourceConversationId = input.sourceConversationId ?? previous?.sourceConversationId;
    const sourceMessageId = input.sourceMessageId ?? previous?.sourceMessageId;
    if (fromAgent && (!input.sourceConversationId || !input.sourceMessageId)) {
      throw new Error("Agent memory requires a source user message");
    }
    if (sourceConversationId) {
      const source = this.db.prepare("SELECT bot_id FROM conversations WHERE id = ?").get(sourceConversationId);
      if (!source) throw new Error("Conversation not found");
      if (botId !== null && source.bot_id !== botId) throw new Error("Memory source belongs to another scope");
    }
    if (sourceMessageId) {
      const sourceRow = this.db.prepare("SELECT conversation_id, data FROM messages WHERE id = ?").get(sourceMessageId);
      if (!sourceRow || sourceRow.conversation_id !== sourceConversationId) {
        throw new Error("Memory source message does not belong to its conversation");
      }
      if (fromAgent && (JSON.parse(sourceRow.data as string) as Message).role !== "user") {
        throw new Error("Agent memory requires a source user message");
      }
    }
    const now = new Date().toISOString();
    const memory: Memory = {
      id: previous?.id ?? randomUUID(), botId, key, content: input.content,
      sourceConversationId, sourceMessageId,
      createdAt: previous?.createdAt ?? now, updatedAt: now,
      userEdited: !fromAgent || previous?.userEdited === true,
    };
    this.db.exec("BEGIN");
    try {
      this.db.prepare("INSERT INTO memories VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data")
        .run(memory.id, botId, key, JSON.stringify(memory));
      if (!fromAgent) this.db.prepare("DELETE FROM forgotten_memories WHERE scope = ? AND key = ?")
        .run(botId ?? "", key);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
    return memory;
  }

  forget(id: string) {
    const row = this.db.prepare("SELECT bot_id, key FROM memories WHERE id = ?").get(id);
    if (!row) throw new Error("Memory not found");
    this.db.exec("BEGIN");
    try {
      this.db.prepare("INSERT OR IGNORE INTO forgotten_memories VALUES (?, ?)").run(row.bot_id ?? "", row.key);
      this.db.prepare("DELETE FROM memories WHERE id = ?").run(id);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  /** The keys the user forgot among the shared memories and the bot's own. */
  forgottenKeys(botId: string | null): string[] {
    return this.db.prepare("SELECT DISTINCT key FROM forgotten_memories WHERE scope = '' OR scope = ? ORDER BY key")
      .all(botId ?? "").map((row) => row.key as string);
  }

  /** Keeps the memories a deleted conversation left, without their link to it. */
  unlink(conversationId: string) {
    this.db.prepare(`UPDATE memories SET data = json_remove(data, '$.sourceConversationId', '$.sourceMessageId')
      WHERE json_extract(data, '$.sourceConversationId') = ?`).run(conversationId);
  }
}
