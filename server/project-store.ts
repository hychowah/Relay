import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { Conversation, Project, Run } from "../shared/types.ts";
import { lineSays } from "./word-search.ts";

/** Whether nobody has settled which project the question is for. */
export const undecided = (run: Pick<Run, "projectId" | "projectBy">) => run.projectBy !== "user" && (!run.projectId || run.projectBy === "carried");

/**
 * The projects, each with one page. The page is the user's: only they save it,
 * and the agent only suggests one. A waiting suggestion is always for the page
 * as it stands, because any change to the page drops it, or makes it anew where
 * lines it takes out are still there. `project_pages` keeps each version as it
 * was saved, to show what an answer was given, until a forget. `Store` opens
 * the database and holds the one instance, as `store.projects`.
 */
export class ProjectStore {
  private db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
    this.db.exec(`CREATE TABLE IF NOT EXISTS projects (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, created_at TEXT NOT NULL,
      page TEXT NOT NULL DEFAULT '', page_version INTEGER NOT NULL DEFAULT 0, suggestion TEXT
    );
    CREATE TABLE IF NOT EXISTS project_pages (
      project_id TEXT NOT NULL REFERENCES projects(id), version INTEGER NOT NULL, text TEXT NOT NULL, PRIMARY KEY (project_id, version)
    )`);
  }

  private read(where: string, ...values: Array<string | null>): Project[] {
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

  /**
   * The project a new question starts in: the one the user chose for its
   * conversation, or else the last question's or, in a new forward, that of the
   * last message forwarded.
   */
  startOf({ id, projectId }: Conversation): Pick<Run, "projectId" | "projectBy"> {
    if (projectId) return { projectId, projectBy: "user" };
    const last = this.db.prepare("SELECT json_extract(data, '$.projectId') AS id FROM runs WHERE conversation_id = ? ORDER BY rowid DESC LIMIT 1").get(id) ??
      this.db.prepare(`SELECT COALESCE(conversations.project_id, messages.project_id) AS id FROM forwards
        JOIN messages ON messages.id = json_extract(forwards.data, '$.messageIds[#-1]') JOIN conversations ON conversations.id = conversation_id
        WHERE target_id = ? ORDER BY forwards.rowid DESC LIMIT 1`).get(id);
    return { projectId: last?.id as string | null | undefined ?? null, ...(this.list().length ? { projectBy: "carried" as const } : {}) };
  }

  /**
   * Puts a question in another project or in none: its run, and its messages,
   * by which other conversations find them. When the agent moves one that was
   * already answered in a project, the reply stays, because it was written with
   * that project's page and memories.
   */
  place(runId: string, projectId: string | null, by: Run["projectBy"]) {
    const run = JSON.parse(this.db.prepare("SELECT data FROM runs WHERE id = ?").get(runId)!.data as string) as Run;
    const projectFirst = run.projectFirst ?? (by === "user" ? { id: run.projectId ?? null, by: run.projectBy, at: new Date().toISOString() } : undefined);
    this.db.prepare("UPDATE runs SET data = ? WHERE id = ?").run(JSON.stringify({ ...run, projectId, projectBy: by, projectFirst }), runId);
    const replyStays = by === "agent" && run.status !== "running" && Boolean(run.projectId);
    this.db.prepare(`UPDATE messages SET project_id = ?1 WHERE conversation_id = ?2 AND (id = ?3 OR NOT ?4)
      AND rowid >= (SELECT rowid FROM messages WHERE id = ?3) AND NOT EXISTS (SELECT 1 FROM messages AS next
        WHERE next.conversation_id = ?2 AND next.rowid > (SELECT rowid FROM messages WHERE id = ?3) AND next.rowid <= messages.rowid
        AND json_extract(next.data, '$.role') = 'user')`).run(projectId, run.conversationId, run.messageId ?? null, Number(replyStays));
  }

  /** Something was saved in the question's project, so that is the agent's choice from now on, even where it was only carried there. */
  settle(run: Pick<Run, "id" | "projectId" | "projectBy">) {
    if (run.projectBy === "carried") this.place(run.id, run.projectId ?? null, "agent");
  }

  /** Puts `text` in place of page `version`. Undefined when that is no longer the page. */
  savePage(id: string, version: number, text: string): Project | undefined {
    const forgotten = this.get(id)?.suggestion?.takesOut ?? [];
    const saved = this.db.prepare(`UPDATE projects SET page = ?, page_version = page_version + 1, suggestion = NULL
      WHERE id = ? AND page_version = ?`).run(text, id, version).changes;
    if (!saved) return undefined;
    // A copy of a page that still says what was forgotten would outlive the user's taking it out.
    if (!this.takeOut(id, forgotten)) this.db.prepare("INSERT INTO project_pages VALUES (?, ?, ?)").run(id, version + 1, text);
    return this.get(id);
  }

  /** Suggests the page without those of `lines` it has. False when it has none. */
  private takeOut(id: string, lines: string[]): boolean {
    const { page } = this.get(id)!, all = page.text.split("\n");
    const takesOut = all.filter((line) => lines.includes(line));
    if (takesOut.length) this.suggest(id, page.version, all.filter((line) => !lines.includes(line)).join("\n").trim(), null, takesOut);
    return takesOut.length > 0;
  }

  /** The page as it was at `version`. Undefined when Relay has no copy: saved before 2026-12-26 and since replaced, or not kept because of a forget. */
  pageAt(id: string, version: number): string | undefined {
    const { page } = this.get(id)!;
    if (version === page.version) return page.text;
    // Version 0 is the page before the user wrote one.
    return version === 0 ? "" : this.db.prepare("SELECT text FROM project_pages WHERE project_id = ? AND version = ?")
      .get(id, version)?.text as string | undefined;
  }

  /**
   * Suggests `text` in place of page `version` and of an earlier suggestion,
   * whose forgotten lines stay on record. Undefined when that is no longer the page.
   */
  suggest(id: string, version: number, text: string, conversationId: string | null,
    takesOut = this.get(id)?.suggestion?.takesOut): Project["suggestion"] | undefined {
    const suggestion = { id: randomUUID(), text, conversationId, createdAt: new Date().toISOString(), takesOut };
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
    const project = this.get(id);
    return project?.suggestion?.id === suggestionId ? this.savePage(id, project.page.version, project.suggestion.text) : undefined;
  }

  /**
   * Drops the suggestion if it still waits, and leaves a newer one. Dismissing
   * Relay's own keeps the lines it takes out. Dismissing the agent's in its
   * place decides nothing about them, so Relay's waits again.
   */
  dismissSuggestion(id: string, suggestionId: string) {
    const suggestion = this.get(id)?.suggestion;
    if (suggestion?.id !== suggestionId) return;
    this.db.prepare("UPDATE projects SET suggestion = NULL WHERE id = ?").run(id);
    if (suggestion.conversationId !== null) this.takeOut(id, suggestion.takesOut ?? []);
  }

  /**
   * Follows a forgotten memory's `values` into one project or, for a memory of
   * no project, into every one. The agent's waiting suggestion and the kept
   * versions of the page may hold them in any words, so those go. The page
   * itself is the user's: where lines of it plainly say a value, and none that
   * still `stands`, Relay suggests it without them.
   */
  forget(id: string | null, key: string, values: string[], stands: string[]) {
    this.db.prepare("DELETE FROM project_pages WHERE ? IS NULL OR project_id = ?").run(id, id);
    for (const { id: projectId, page, suggestion } of this.read("WHERE ? IS NULL OR id = ?", id, id)) {
      const says = (line: string) => (value: string) => lineSays(line, key, value);
      const lines = page.text.split("\n").filter((line) => suggestion?.takesOut?.includes(line) ||
        values.some(says(line)) && !stands.some(says(line)));
      if (!this.takeOut(projectId, lines) && suggestion) this.dismissSuggestion(projectId, suggestion.id);
    }
  }
}
