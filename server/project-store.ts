import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { Project } from "../shared/types.ts";

/**
 * The projects, each with one page. The page is the user's: only they save it,
 * and the agent only suggests one. A waiting suggestion is always for the page
 * as it stands, because any change to the page drops it. `Store` opens the
 * database and holds the one instance, as `store.projects`.
 */
export class ProjectStore {
  private db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
    this.db.exec(`CREATE TABLE IF NOT EXISTS projects (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, created_at TEXT NOT NULL,
      page TEXT NOT NULL DEFAULT '', page_version INTEGER NOT NULL DEFAULT 0, suggestion TEXT
    )`);
  }

  private read(where: string, ...values: string[]): Project[] {
    return this.db.prepare(`SELECT * FROM projects ${where} ORDER BY rowid`).all(...values).map((row) => ({
      id: row.id as string, name: row.name as string, createdAt: row.created_at as string,
      page: { version: row.page_version as number, text: row.page as string },
      suggestion: row.suggestion === null ? null : JSON.parse(row.suggestion as string),
    }));
  }

  list(): Project[] {
    return this.read("");
  }

  get(id: string): Project | undefined {
    return this.read("WHERE id = ?", id)[0];
  }

  create(name: string): Project {
    const id = randomUUID();
    this.db.prepare("INSERT INTO projects (id, name, created_at) VALUES (?, ?, ?)").run(id, name, new Date().toISOString());
    return this.get(id)!;
  }

  rename(id: string, name: string): Project | undefined {
    this.db.prepare("UPDATE projects SET name = ? WHERE id = ?").run(name, id);
    return this.get(id);
  }

  /** Puts `text` in place of page `version`. Undefined when that is no longer the page. */
  savePage(id: string, version: number, text: string): Project | undefined {
    const saved = this.db.prepare(`UPDATE projects SET page = ?, page_version = page_version + 1, suggestion = NULL
      WHERE id = ? AND page_version = ?`).run(text, id, version).changes;
    return saved ? this.get(id) : undefined;
  }

  /** Suggests `text` in place of page `version` and of an earlier suggestion. Undefined when that is no longer the page. */
  suggest(id: string, version: number, text: string, conversationId: string): Project["suggestion"] | undefined {
    const suggestion = { id: randomUUID(), text, conversationId, createdAt: new Date().toISOString() };
    const saved = this.db.prepare("UPDATE projects SET suggestion = ? WHERE id = ? AND page_version = ?")
      .run(JSON.stringify(suggestion), id, version).changes;
    return saved ? suggestion : undefined;
  }

  /** The ids of the suggestions made in a conversation that still wait for the user. */
  openSuggestions(conversationId: string): string[] {
    return this.read("WHERE json_extract(suggestion, '$.conversationId') = ?", conversationId).map((project) => project.suggestion!.id);
  }

  /** Makes the suggestion the page. Undefined when it no longer waits: forgotten, dismissed or replaced since the user saw it. */
  acceptSuggestion(id: string, suggestionId: string): Project | undefined {
    const saved = this.db.prepare(`UPDATE projects SET page = json_extract(suggestion, '$.text'), page_version = page_version + 1,
      suggestion = NULL WHERE id = ? AND json_extract(suggestion, '$.id') = ?`).run(id, suggestionId).changes;
    return saved ? this.get(id) : undefined;
  }

  /** Drops the suggestion if it still waits, and leaves a newer one. */
  dismissSuggestion(id: string, suggestionId: string) {
    this.db.prepare("UPDATE projects SET suggestion = NULL WHERE id = ? AND json_extract(suggestion, '$.id') = ?").run(id, suggestionId);
  }

  /** Drops what waits in one project, or in every project. */
  dropSuggestions(id: string | null) {
    this.db.prepare("UPDATE projects SET suggestion = NULL WHERE ? IS NULL OR id = ?").run(id, id);
  }
}
