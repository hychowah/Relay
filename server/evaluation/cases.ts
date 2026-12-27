import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { Expected } from "./checks.ts";
import type { CaseInputs } from "./inputs.ts";

/** "withdrawn": every report was taken back before a person had decided. */
export type CaseStatus = "preparing" | "candidate" | "confirmed" | "deferred" | "dismissed" | "withdrawn";

export interface CaseRow {
  id: string;
  chatId: string;
  /** The answer in question or, for a question without one, the question. */
  messageId: string;
  /** 1, or higher for a problem that a person split off. */
  part: number;
  status: CaseStatus;
  createdAt: string;
}

/** The parts of a case, each with versions of its own. */
export interface CaseParts {
  inputs: CaseInputs;
  expected: Expected;
  /** Where a confirmed case belongs: "unseen" ones are kept for a first use. */
  membership: { set: "regression" | "unseen" };
}

/** One version of a part. An earlier one is never changed by a later, but a forget reaches them all. */
export interface Revision<T> {
  revision: number;
  at: string;
  /** Who made what is in it. For checks that a person has not touched it is Relay, also when they named the source. */
  by: "relay" | "user";
  data: T;
}

/**
 * The private test cases: one for each answer in question, and another where a
 * person splits off a second problem with it. A case in status
 * "preparing" is all there is of the work to do, so what is waiting survives a
 * restart, and a case is prepared once.
 */
export class Cases {
  private db: DatabaseSync;
  /** Called after each change to a case by which it can stop using values. */
  private freed: () => void;

  constructor(db: DatabaseSync, freed: () => void) {
    this.db = db;
    this.freed = freed;
    db.exec(`CREATE TABLE IF NOT EXISTS cases (
        id TEXT PRIMARY KEY, chat_id TEXT NOT NULL, message_id TEXT NOT NULL, part INTEGER NOT NULL, status TEXT NOT NULL, created_at TEXT NOT NULL,
        UNIQUE (message_id, part)
      );
      CREATE INDEX IF NOT EXISTS cases_chat ON cases(chat_id);
      CREATE INDEX IF NOT EXISTS cases_waiting ON cases(status) WHERE status = 'preparing';
      CREATE TABLE IF NOT EXISTS case_revisions (
        case_id TEXT NOT NULL REFERENCES cases(id) ON DELETE CASCADE, part TEXT NOT NULL, revision INTEGER NOT NULL, at TEXT NOT NULL, by TEXT NOT NULL,
        data TEXT NOT NULL, PRIMARY KEY (case_id, part, revision)
      )`);
  }

  private read(where: string, ...values: string[]): CaseRow[] {
    return this.db.prepare(`SELECT id, chat_id AS chatId, message_id AS messageId, part, status, created_at AS createdAt FROM cases WHERE ${where} ORDER BY rowid`)
      .all(...values).map((row) => ({ ...row }) as unknown as CaseRow);
  }

  all = () => this.read("1");
  waiting = () => this.read("status = 'preparing'");
  get = (id: string): CaseRow | undefined => this.read("id = ?", id)[0];
  /** The case of a message, the first of its parts. */
  about = (messageId: string): CaseRow | undefined => this.read("message_id = ?", messageId).toSorted((a, b) => a.part - b.part)[0];

  /** The first case of a message, or another part of it. */
  create(chatId: string, messageId: string, at: string): CaseRow {
    const id = randomUUID();
    this.db.prepare(`INSERT INTO cases (id, chat_id, message_id, part, status, created_at)
      SELECT ?1, ?2, ?3, COALESCE(max(part), 0) + 1, 'preparing', ?4 FROM cases WHERE message_id = ?3`).run(id, chatId, messageId, at);
    return this.get(id)!;
  }

  setStatus(id: string, status: CaseStatus) {
    this.db.prepare("UPDATE cases SET status = ? WHERE id = ?").run(status, id);
    if (status === "dismissed" || status === "withdrawn") this.freed();
  }

  remove(id: string) {
    this.db.prepare("DELETE FROM cases WHERE id = ?").run(id);
    this.freed();
  }

  /** What this frees memory erases afterwards, when nothing of the chat is left here. */
  chatDeleted(chatId: string) {
    this.db.prepare("DELETE FROM cases WHERE chat_id = ?").run(chatId);
  }

  revise<P extends keyof CaseParts>(id: string, part: P, by: Revision<unknown>["by"], at: string, data: CaseParts[P]) {
    this.db.prepare(`INSERT INTO case_revisions (case_id, part, revision, at, by, data)
      SELECT ?1, ?2, COALESCE(max(revision), 0) + 1, ?3, ?4, ?5 FROM case_revisions WHERE case_id = ?1 AND part = ?2`).run(id, part, at, by, JSON.stringify(data));
    this.freed();
  }

  /** Every version of a part, in order. */
  revisions<P extends keyof CaseParts>(id: string, part: P): Array<Revision<CaseParts[P]>> {
    return this.db.prepare("SELECT revision, at, by, data FROM case_revisions WHERE case_id = ? AND part = ? ORDER BY revision").all(id, part)
      .map((row) => ({ ...row, data: JSON.parse(row.data as string) }) as unknown as Revision<CaseParts[P]>);
  }

  /** Only for a forget. */
  replace<P extends keyof CaseParts>(id: string, part: P, revision: number, data: CaseParts[P]) {
    this.db.prepare("UPDATE case_revisions SET data = ? WHERE case_id = ? AND part = ? AND revision = ?").run(JSON.stringify(data), id, part, revision);
  }

  /** The bytes that the versions of each case take. */
  sizes(): Map<string, number> {
    return new Map(this.db.prepare("SELECT case_id AS id, SUM(LENGTH(CAST(data AS BLOB))) AS bytes FROM case_revisions GROUP BY case_id").all()
      .map(({ id, bytes }) => [id as string, bytes as number]));
  }

  /** The newest version of a part. Undefined while the case is being prepared. */
  latest<P extends keyof CaseParts>(id: string, part: P): Revision<CaseParts[P]> | undefined {
    const row = this.db.prepare("SELECT revision, at, by, data FROM case_revisions WHERE case_id = ? AND part = ? ORDER BY revision DESC LIMIT 1").get(id, part);
    return row && { ...row, data: JSON.parse(row.data as string) } as unknown as Revision<CaseParts[P]>;
  }
}
