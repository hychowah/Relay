import type { DatabaseSync } from "node:sqlite";
import type { WrongAnswer } from "../../shared/types.ts";
import type { Corrected } from "../memory/index.ts";
import type { EvaluationHost } from "./host.ts";

/** One report that an answer was wrong, or that its question was in the wrong project. */
export interface Report extends Omit<WrongAnswer, "note"> {
  id: number;
  kind: "wrong" | "project";
  /** Null: it said something that the user has forgotten since. */
  note: string | null;
  /** The user's last message when it was reported, where the mistake came to light. Null: nothing was said since the answer. */
  foundIn: string | null;
  /** The number of the change to memory by which the user's correction moved things. */
  position: number | null;
  /** What that change took from the one project to the other. */
  moved: Pick<Corrected, "before" | "after"> | null;
  /** The case it is in. Null: it never was in one. A deleted case's id stays, so that it is not made again. */
  caseId: string | null;
  /** When it was taken back. */
  withdrawnAt: string | null;
}

export type NewReport = Pick<Report, "messageId" | "by" | "kind" | "note" | "at"> & Partial<Pick<Report, "foundIn" | "position" | "moved">>;

/** The reports, by the user and the agent. */
export class Flags {
  private db: DatabaseSync;
  private host: EvaluationHost;

  constructor(db: DatabaseSync, host: EvaluationHost) {
    this.db = db;
    this.host = host;
    db.exec(`CREATE TABLE IF NOT EXISTS flags (
        id INTEGER PRIMARY KEY, chat_id TEXT NOT NULL, message_id TEXT NOT NULL, by TEXT NOT NULL, kind TEXT NOT NULL, note TEXT, at TEXT NOT NULL,
        found_in TEXT, change_seq INTEGER, moved TEXT, case_id TEXT, withdrawn_at TEXT
      );
      CREATE INDEX IF NOT EXISTS flags_chat ON flags(chat_id);
      CREATE INDEX IF NOT EXISTS flags_message ON flags(message_id);
      CREATE INDEX IF NOT EXISTS flags_case ON flags(case_id)`);
  }

  /**
   * Until 2026-12-27 a mark was a row of `wrong_answers`, one for an answer. An
   * older release that runs here again makes and fills that table anew, so
   * this then repeats for what was marked there. Gives the reports made of
   * them, or undefined when no such table was here.
   * `reportOf` makes a report of a mark in a chat.
   */
  carryMarks(reportOf: (chatId: string, mark: WrongAnswer) => NewReport): Array<{ chatId: string; report: Report }> | undefined {
    if (!this.db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'wrong_answers'").get()) return undefined;
    const carried = this.db.prepare("SELECT data FROM wrong_answers ORDER BY rowid").all().flatMap(({ data }) => {
      const mark = JSON.parse(data as string) as WrongAnswer, chatId = this.host.chatOf(mark.messageId);
      return chatId ? [{ chatId, report: this.add(chatId, reportOf(chatId, mark)) }] : [];
    });
    this.db.exec("DROP TABLE wrong_answers");
    return carried;
  }

  private read(where: string, ...values: Array<string | number>): Report[] {
    return this.db.prepare(`SELECT id, message_id AS messageId, by, kind, note, at, found_in AS foundIn, change_seq AS position, moved,
      case_id AS caseId, withdrawn_at AS withdrawnAt FROM flags WHERE ${where} ORDER BY id`).all(...values)
      .map((row) => ({ ...row, moved: row.moved === null ? null : JSON.parse(row.moved as string) }) as unknown as Report);
  }

  /**
   * Adds a report. The user has one mark for an answer, and the agent one for
   * each message in which it found the mistake: marking it again changes that.
   */
  add(chatId: string, { messageId, by, kind, note, at, foundIn = null, position = null, moved = null }: NewReport): Report {
    const same = kind === "wrong" && this.standing(messageId).find((report) => report.kind === kind && report.by === by && (by === "user" || report.foundIn === foundIn));
    if (same) this.db.prepare("UPDATE flags SET note = ?, at = ?, found_in = ? WHERE id = ?").run(note, at, foundIn, same.id);
    const id = same ? same.id : this.db.prepare("INSERT INTO flags (chat_id, message_id, by, kind, note, at, found_in, change_seq, moved) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(chatId, messageId, by, kind, note, at, foundIn, position, moved && JSON.stringify(moved)).lastInsertRowid as number;
    return this.read("id = ?", id)[0];
  }

  /** The reports about a message that were not taken back. */
  standing(messageId: string): Report[] {
    return this.read("message_id = ? AND withdrawn_at IS NULL", messageId);
  }

  /** The chats that have reports. */
  chats(): string[] {
    return this.db.prepare("SELECT DISTINCT chat_id AS id FROM flags").all().map(({ id }) => id as string);
  }

  /** The reports in a case, also those taken back. */
  of(caseId: string): Report[] {
    return this.read("case_id = ?", caseId);
  }

  /** The reports that stand and never were in a case, each with its chat. */
  withoutCase(): Array<{ chatId: string; report: Report }> {
    return this.db.prepare("SELECT id, chat_id AS chatId FROM flags WHERE case_id IS NULL AND withdrawn_at IS NULL ORDER BY id").all()
      .map(({ id, chatId }) => ({ chatId: chatId as string, report: this.read("id = ?", id as number)[0] }));
  }

  putIn(caseId: string, id: number) {
    this.db.prepare("UPDATE flags SET case_id = ? WHERE id = ?").run(caseId, id);
  }

  withdraw(id: number, at: string) {
    this.db.prepare("UPDATE flags SET withdrawn_at = ? WHERE id = ?").run(at, id);
  }

  remove(id: number) {
    this.db.prepare("DELETE FROM flags WHERE id = ?").run(id);
  }

  /** The mark on each answer: the user's, or else the agent's last. */
  marksIn(chatId: string): WrongAnswer[] {
    return this.db.prepare(`SELECT message_id AS messageId, by, COALESCE(note, '') AS note, at FROM flags AS mark WHERE chat_id = ? AND kind = 'wrong' AND withdrawn_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM flags WHERE message_id = mark.message_id AND kind = 'wrong' AND withdrawn_at IS NULL
        AND (by = 'user', id) > (mark.by = 'user', mark.id)) ORDER BY id`)
      .all(chatId).map((row) => ({ ...row }) as unknown as WrongAnswer);
  }

  /** Takes out the notes that `gone` picks. */
  clearNotes(gone: (note: string, caseId: string | null) => boolean) {
    const clear = this.db.prepare("UPDATE flags SET note = NULL WHERE id = ?");
    for (const { id, note, caseId } of this.read("note <> ''")) if (gone(note!, caseId)) clear.run(id);
  }

  chatDeleted(chatId: string) {
    this.db.prepare("DELETE FROM flags WHERE chat_id = ?").run(chatId);
  }
}
