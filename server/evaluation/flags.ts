import type { DatabaseSync } from "node:sqlite";
import type { WrongAnswer } from "../../shared/types.ts";
import type { EvaluationHost } from "./host.ts";

/** The reports that an answer was wrong, by the user or the agent: one of each for an answer. */
export class Flags {
  private db: DatabaseSync;
  private host: EvaluationHost;

  constructor(db: DatabaseSync, host: EvaluationHost) {
    this.db = db;
    this.host = host;
    db.exec(`CREATE TABLE IF NOT EXISTS flags (
        id INTEGER PRIMARY KEY, chat_id TEXT NOT NULL, message_id TEXT NOT NULL, by TEXT NOT NULL, note TEXT NOT NULL, at TEXT NOT NULL,
        UNIQUE (message_id, by)
      );
      CREATE INDEX IF NOT EXISTS flags_chat ON flags(chat_id)`);
    this.carryMarks();
  }

  /**
   * Until 2026-12-27 a mark was a row of `wrong_answers`, one for an answer. An
   * older release that runs here again makes and fills that table anew, so
   * this then repeats for what was marked there, and removes the reports of
   * the chats that it deleted.
   */
  private carryMarks() {
    if (!this.db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'wrong_answers'").get()) return;
    this.host.transaction(() => {
      for (const { data } of this.db.prepare("SELECT data FROM wrong_answers ORDER BY rowid").all()) {
        const { messageId, by, note, at } = JSON.parse(data as string) as WrongAnswer;
        const chatId = this.host.chatOf(messageId);
        if (chatId) this.add(chatId, { messageId, by, note, at });
      }
      this.db.exec("DROP TABLE wrong_answers");
      for (const { id } of this.db.prepare("SELECT DISTINCT chat_id AS id FROM flags").all())
        if (!this.host.chat(id as string, true)) this.chatDeleted(id as string);
    });
  }

  private add(chatId: string, { messageId, by, note, at }: WrongAnswer) {
    this.db.prepare(`INSERT INTO flags (chat_id, message_id, by, note, at) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT (message_id, by) DO UPDATE SET note = excluded.note, at = excluded.at`).run(chatId, messageId, by, note, at);
  }

  /** Undefined when the chat has no such answer. */
  flag(chatId: string, messageId: string, by: WrongAnswer["by"], note: string): WrongAnswer | undefined {
    if (!this.host.chat(chatId)?.messages.some((message) => message.id === messageId && message.role === "assistant")) return undefined;
    this.add(chatId, { messageId, by, note, at: new Date(this.host.clock.now()).toISOString() });
    return this.marksIn(chatId).find((mark) => mark.messageId === messageId);
  }

  unflag(chatId: string, messageId: string) {
    this.db.prepare("DELETE FROM flags WHERE chat_id = ? AND message_id = ?").run(chatId, messageId);
  }

  /** The mark on each answer: the user's report, or else the agent's. */
  marksIn(chatId: string): WrongAnswer[] {
    return this.db.prepare(`SELECT message_id AS messageId, by, note, at FROM flags AS mark WHERE chat_id = ?
      AND (by = 'user' OR NOT EXISTS (SELECT 1 FROM flags WHERE message_id = mark.message_id AND by = 'user')) ORDER BY id`)
      .all(chatId).map((row) => ({ ...row }) as unknown as WrongAnswer);
  }

  chatDeleted(chatId: string) {
    this.db.prepare("DELETE FROM flags WHERE chat_id = ?").run(chatId);
  }
}
