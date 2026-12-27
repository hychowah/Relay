import { randomUUID } from "node:crypto";
import type { DatabaseSync, StatementSync } from "node:sqlite";
import type { Project, Run } from "../../shared/types.ts";
import { lineSays } from "../word-search.ts";
import type { History } from "./history.ts";
import { type MemoryHost, timeNow } from "./host.ts";

/** What a page says first, to know its project by. */
export const firstLine = (page: string) => page.split("\n").map((line) => line.trim()).find((line) => line && !line.startsWith("#"))?.slice(0, 200) ?? "";

/** Whether nobody has settled which project the question is for. */
export const undecided = (run: Pick<Run, "projectId" | "projectBy">) => run.projectBy !== "user" && (!run.projectId || run.projectBy === "carried");

/**
 * The projects, each with one page. The page is the user's: only they save it,
 * and the agent only suggests one. A waiting suggestion is always for the page
 * as it stands, because any change to the page drops it, or makes it anew where
 * lines it takes out are still there. `project_pages` keeps each version as it
 * was saved, to show what an answer was given, until a forget.
 */
export class ProjectStore {
  private db: DatabaseSync;
  private host: MemoryHost;
  private history: History;
  private names: StatementSync;

  constructor(db: DatabaseSync, host: MemoryHost, history: History) {
    this.db = db;
    this.host = host;
    this.history = history;
    this.names = db.prepare("SELECT name FROM projects WHERE id = ?");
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
    this.history.change(() => {
      this.db.prepare("INSERT INTO projects (id, name, created_at) VALUES (?, ?, ?)").run(id, name, timeNow(this.host));
      this.history.note("projects", id);
    });
    return this.get(id)!;
  }

  rename(id: string, name: string): Project | undefined {
    const from = this.nameOf(id);
    if (from !== undefined && from !== name) this.history.change(() => {
      this.db.prepare("UPDATE projects SET name = ? WHERE id = ?").run(name, id);
      this.history.note("renamed", { projectId: id, from });
    });
    return this.get(id);
  }

  /** Asked for each chat and run of a list, so it is prepared once. */
  nameOf(id: string): string | undefined {
    return this.names.get(id)?.name as string | undefined;
  }

  /**
   * The project a new question starts in: the one the user chose for its
   * chat, or else the last question's or, in a new forward, that of the last
   * message forwarded.
   */
  startOf(chatId: string): Pick<Run, "projectId" | "projectBy"> {
    const { projectId } = this.host.chat(chatId)!;
    if (projectId) return { projectId, projectBy: "user" };
    return { projectId: this.host.lastProject(chatId), ...(this.list().length ? { projectBy: "carried" as const } : {}) };
  }

  /**
   * Puts a question in another project or in none. When the agent moves one
   * that was already answered in a project, the reply stays, because it was
   * written with that project's page and memories.
   */
  place(runId: string, projectId: string | null, by: Run["projectBy"]) {
    const run = this.host.run(runId)!;
    const projectFirst = run.projectFirst ?? (by === "user" ? { id: run.projectId ?? null, by: run.projectBy, at: timeNow(this.host) } : undefined);
    const replyStays = by === "agent" && run.status !== "running" && Boolean(run.projectId);
    this.history.change(() => {
      this.host.setQuestionProject(runId, { projectId, projectBy: by, projectFirst }, !replyStays);
      const from = run.projectId ?? null;
      if (from !== projectId) this.history.note("questions", { runId, from, to: projectId });
    });
  }

  /** Something was saved in the question's project, so that is the agent's choice from now on, even where it was only carried there. */
  settle(run: Pick<Run, "id" | "projectId" | "projectBy">) {
    if (run.projectBy === "carried") this.place(run.id, run.projectId ?? null, "agent");
  }

  /** Puts `text` in place of page `version`. Undefined when that is no longer the page. */
  savePage(id: string, version: number, text: string): Project | undefined {
    const forgotten = this.get(id)?.suggestion?.takesOut ?? [];
    return this.history.change(() => {
      const saved = this.db.prepare(`UPDATE projects SET page = ?, page_version = page_version + 1, suggestion = NULL
        WHERE id = ? AND page_version = ?`).run(text, id, version).changes;
      if (!saved) return undefined;
      this.history.note("pages", { projectId: id, version: version + 1 });
      // A copy of a page that still says what was forgotten would outlive the user's taking it out.
      if (!this.takeOut(id, forgotten)) this.db.prepare("INSERT INTO project_pages VALUES (?, ?, ?)").run(id, version + 1, text);
      return this.get(id);
    });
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

  /** The page as an answer was given it: which project's, and its text unless Relay has no copy. */
  pageGiven(id: string | null | undefined, version: number | null) {
    if (!id || version === null) return null;
    const text = this.pageAt(id, version);
    return { project: this.nameOf(id)!, version, ...(text === undefined ? { removed: true as const } : { text }) };
  }

  /**
   * Suggests `text` in place of page `version` and of an earlier suggestion,
   * whose forgotten lines stay on record. Undefined when that is no longer the page.
   */
  suggest(id: string, version: number, text: string, conversationId: string | null,
    takesOut = this.get(id)?.suggestion?.takesOut): Project["suggestion"] | undefined {
    const suggestion = { id: randomUUID(), text, conversationId, createdAt: timeNow(this.host), takesOut };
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

  /** Every page that is there, as it stands and in its kept versions. */
  pages(): Array<{ projectId: string; version: number; text: string }> {
    return this.db.prepare("SELECT id AS projectId, page_version AS version, page AS text FROM projects UNION SELECT project_id, version, text FROM project_pages")
      .all().map((row) => ({ ...row }) as unknown as { projectId: string; version: number; text: string });
  }

  /** Drops the kept versions of a project's page or, with null, of every page: they may hold a forgotten value in any words. */
  dropCopies(id: string | null) {
    this.db.prepare("DELETE FROM project_pages WHERE ? IS NULL OR project_id = ?").run(id, id);
  }

  /**
   * Follows the `values` of a memory that is gone into one project or, for a
   * memory of no project, into every one. The agent's waiting suggestion may
   * hold them in any words, so it goes. The page itself is the user's: where
   * lines of it plainly say a value, and none that still `stands`, Relay
   * suggests it without them.
   */
  forget(id: string | null, key: string, values: string[], stands: string[]) {
    for (const { id: projectId, page, suggestion } of this.read("WHERE ? IS NULL OR id = ?", id, id)) {
      const says = (line: string) => (value: string) => lineSays(line, key, value);
      const lines = page.text.split("\n").filter((line) => suggestion?.takesOut?.includes(line) ||
        values.some(says(line)) && !stands.some(says(line)));
      if (!this.takeOut(projectId, lines) && suggestion) this.dismissSuggestion(projectId, suggestion.id);
    }
  }
}
