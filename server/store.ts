import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type {
  Conversation,
  TrashedConversation,
  Message,
  Run,
  Snapshot,
  ToolRecord,
  ViewCommand,
  NavigateCommand,
  PresentCommand,
  Source,
  Report,
  ViewIntent,
  SurfaceContext,
  OperationProgress,
  ViewContext,
  AppContext,
  ViewState,
  Bot,
  BotInput,
  Forward,
  Checkpoint,
  MemoryCheck,
  HistoryMatch,
  HistoryPage,
  ReasoningEffort,
} from "../shared/types.ts";
import { type Chat, type Corrected, type StoredValue, type Memory, type MemoryHost, openMemory, type Placed } from "./memory/index.ts";
import { ErasedText } from "./erased-text.ts";
import { type Evaluation, type EvaluationHost, openEvaluation } from "./evaluation/index.ts";
import { ownerOnly } from "./owner-only.ts";
import { Releases } from "./releases.ts";
import { RunSteps } from "./run-steps.ts";
import { searchTerms, searchWords } from "./word-search.ts";

/** A file kept with a tool record: a built-in app's file, shown in the chat,
 * or an app's result image, kept unseen. Never sent to the model; sent to an
 * app only by its relayFile id within its own conversation. */
export interface ResultFile {
  name: string;
  mimeType: string;
  bytes: Uint8Array;
}

export interface SavedRun extends Run {
  deviceId: string;
  tabId: string;
  context?: ViewContext;
  appContext?: AppContext;
  navigationViewToken?: string;
  navigationSurface?: { appId: string; context?: SurfaceContext };
}

/** Once a view has changed, only its replacement can describe what the user sees. */
export function currentAppContext(run: SavedRun): AppContext | undefined {
  return run.navigationSurface
    ? { appId: run.navigationSurface.appId, viewToken: run.navigationViewToken, surface: run.navigationSurface.context }
    : run.appContext;
}

/** A Browser page address with its counts; lastVisit is in epoch milliseconds. */
export interface BrowserPage {
  url: string;
  title: string;
  visits: number;
  typed: number;
  lastVisit: number;
}

/**
 * Text the user highlighted on a page. A web page finds it again by the text
 * and the text around it, so it shows wherever that text is on the page; a
 * PDF also keeps where its lines are drawn.
 */
export interface Highlight {
  id: string;
  text: string;
  prefix: string;
  suffix: string;
  /** PDF only: one [page, x, y, width, height] for each highlighted line. */
  marks?: number[][];
  /** One of [highlightColors]; yellow when absent. */
  color?: string;
}

/**
 * The colours a highlight can have. The Flutter app draws each in its own
 * shade, kept in step in page_highlights.js, BrowserPDF.swift and
 * highlight_menu.dart.
 */
export const highlightColors = ["yellow", "green", "blue", "pink", "purple"];

/** One item of a stored-data category: its key, the time in epoch ms its age counts from, its size. */
export interface StoredItem {
  id: string;
  at: number;
  bytes: number;
}

export interface Device {
  id: string;
  name: string;
  /** The device's tab session as JSON, as its client saved it. */
  tabs: string;
  updatedAt: number;
}

const conversationColumns = `id, title, bot_id AS botId, project_id AS projectId, project_name(project_id) AS projectName,
  reasoning_effort AS reasoningEffort, created_at AS createdAt`;

/** Whose question reads old messages: its conversation, and the project it is about. */
type Reader = Pick<SavedRun, "conversationId" | "projectId">;

/**
 * Which messages, joined to their conversations, a question may read: its own
 * conversation's, and those of its bot or forwarded to it, in either case only
 * of its own project or of none. A message is in the project the user chose for
 * its conversation, or else in its own. A forward lifts the bot rule, never the
 * project rule. `reads` gives its values.
 */
const readable = `conversations.trashed_at IS NULL AND (conversations.id = ? OR (
  COALESCE(conversations.project_id, messages.project_id, ?) IS ?
  AND (conversations.bot_id IS ? OR EXISTS (
    SELECT 1 FROM forwards, json_each(forwards.data, '$.messageIds') AS forwarded
    WHERE forwards.target_id = ? AND forwards.source_id = conversations.id AND forwarded.value = messages.id
  ))))`;
const reads = ({ conversationId, projectId = null }: Reader, { botId }: Conversation) =>
  [conversationId, projectId, projectId, botId, conversationId];

/** How long a conversation in Trash can be restored; then the purge deletes it for good. */
const trashWindow = 24 * 60 * 60 * 1000;

export class Store implements MemoryHost, EvaluationHost {
  private db: DatabaseSync;
  private erasedText: ErasedText;
  readonly memory: Memory;
  readonly evaluation: Evaluation;
  readonly releases: Releases;
  readonly steps: RunSteps;
  readonly clock: MemoryHost["clock"] = {
    now: () => Date.now(),
    after: (ms, signal) => delay(ms, undefined, { signal, ref: false }),
  };

  /** `cases`: whether answers marked wrong become private test cases. */
  constructor(path: string, { cases = true } = {}) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    // Before the first write, which makes the other two files with the first one's mode.
    if (path !== ":memory:") ownerOnly([path, `${path}-wal`, `${path}-shm`].filter((file) => existsSync(file)), 0o600);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA secure_delete = ON;
      PRAGMA foreign_keys = ON;
      CREATE TABLE IF NOT EXISTS conversations (
        id TEXT PRIMARY KEY, session_id TEXT NOT NULL, title TEXT NOT NULL, created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS messages (
        id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL REFERENCES conversations(id), data TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS captures (
        message_id TEXT PRIMARY KEY REFERENCES messages(id), png BLOB NOT NULL
      );
      CREATE TABLE IF NOT EXISTS runs (
        id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL REFERENCES conversations(id), status TEXT NOT NULL, data TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS tools (
        id TEXT PRIMARY KEY, run_id TEXT NOT NULL REFERENCES runs(id), data TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS tool_files (
        tool_id TEXT PRIMARY KEY REFERENCES tools(id), name TEXT NOT NULL, mime_type TEXT NOT NULL, bytes BLOB NOT NULL
      );
      CREATE TABLE IF NOT EXISTS commands (
        id TEXT PRIMARY KEY, run_id TEXT NOT NULL REFERENCES runs(id), data TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS reports (
        app_id TEXT NOT NULL, resource_id TEXT NOT NULL, revision TEXT NOT NULL, data TEXT NOT NULL,
        PRIMARY KEY (app_id, resource_id, revision)
      );
      CREATE TABLE IF NOT EXISTS bots (id TEXT PRIMARY KEY, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS forwards (
        id TEXT PRIMARY KEY, source_id TEXT NOT NULL REFERENCES conversations(id),
        target_id TEXT NOT NULL REFERENCES conversations(id), data TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS checkpoints (
        conversation_id TEXT PRIMARY KEY REFERENCES conversations(id), data TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS browser_pages (
        url TEXT PRIMARY KEY, title TEXT NOT NULL, visits INTEGER NOT NULL, typed INTEGER NOT NULL,
        last_visit INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS highlights (
        id TEXT PRIMARY KEY, url TEXT NOT NULL, data TEXT NOT NULL, created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS highlights_url ON highlights(url);
      CREATE TABLE IF NOT EXISTS stored_data_cleanup (category TEXT PRIMARY KEY, days INTEGER, keep INTEGER);
      CREATE TABLE IF NOT EXISTS devices (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, tabs TEXT NOT NULL, updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS current_conversation (
        only INTEGER PRIMARY KEY CHECK (only = 1), id TEXT NOT NULL
      );
    `);
    this.erasedText = new ErasedText(this.db);
    this.releases = new Releases(this.db);
    this.steps = new RunSteps(this.db);
    // Before the columns that name a project. Memory keeps the projects, so Relay's own queries ask it for a name.
    this.memory = openMemory(this.db, this);
    this.db.function("project_name", (id) => id === null ? null : this.memory.projectName(id as string) ?? null);
    const columns = this.db.prepare("PRAGMA table_info(conversations)").all();
    if (!columns.some((column) => column.name === "bot_id")) {
      this.db.exec("ALTER TABLE conversations ADD COLUMN bot_id TEXT REFERENCES bots(id)");
    }
    if (!columns.some((column) => column.name === "reasoning_effort")) {
      this.db.exec("ALTER TABLE conversations ADD COLUMN reasoning_effort TEXT");
    }
    if (!columns.some((column) => column.name === "trashed_at")) {
      this.db.exec("ALTER TABLE conversations ADD COLUMN trashed_at TEXT");
    }
    if (!columns.some((column) => column.name === "pinned")) {
      this.db.exec("ALTER TABLE conversations ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0");
    }
    if (!columns.some((column) => column.name === "project_id")) {
      this.db.exec("ALTER TABLE conversations ADD COLUMN project_id TEXT");
    }
    if (!this.db.prepare("PRAGMA table_info(messages)").all().some((column) => column.name === "project_id")) {
      this.db.exec(`ALTER TABLE messages ADD COLUMN project_id TEXT;
        UPDATE messages SET project_id = (SELECT project_id FROM conversations WHERE conversations.id = conversation_id)`);
    }
    if (!this.db.prepare("PRAGMA table_info(stored_data_cleanup)").all().some((column) => column.name === "keep")) {
      this.db.exec("ALTER TABLE stored_data_cleanup ADD COLUMN keep INTEGER");
    }
    this.evaluation = openEvaluation(this.db, this, { cases });
    this.evaluation.start();
  }

  close() {
    this.db.close();
  }

  release() {
    return this.releases.current();
  }

  transaction<T>(work: () => T): T {
    const isPart = this.db.isTransaction;
    const [begin, commit, rollback] = isPart
      ? ["SAVEPOINT part", "RELEASE part", "ROLLBACK TO part; RELEASE part"] : ["BEGIN", "COMMIT", "ROLLBACK"];
    this.db.exec(begin);
    let result: T;
    try {
      result = work();
      this.db.exec(commit);
    } catch (error) {
      this.db.exec(rollback);
      throw error;
    }
    if (!isPart) this.erasedText.committed();
    return result;
  }

  erased() {
    this.erasedText.note();
  }

  /** Pinned conversations first, then the newest first. */
  conversations(query = ""): Conversation[] {
    return this.db
      .prepare(
        `SELECT ${conversationColumns}, pinned
        FROM conversations WHERE trashed_at IS NULL AND (instr(lower(title), ?) > 0 OR EXISTS (
          SELECT 1 FROM messages WHERE messages.conversation_id = conversations.id
          AND instr(lower(json_extract(messages.data, '$.text')), ?) > 0
        )) ORDER BY pinned DESC, rowid DESC`,
      )
      .all(query.trim().toLowerCase(), query.trim().toLowerCase())
      .map((row) => ({ ...row, pinned: row.pinned === 1 })) as unknown as Conversation[];
  }

  setPinned(id: string, pinned: boolean) {
    this.db.prepare("UPDATE conversations SET pinned = ? WHERE id = ?").run(Number(pinned), id);
  }

  /**
   * Each conversation that auto-clean may delete: not pinned, not in Trash and needed by no test case.
   * Its age counts from its last message, and its size takes in its tool
   * records, screenshots and copied images.
   */
  conversationItems(): StoredItem[] {
    const inUse = this.evaluation.chatsInUse();
    return this.db.prepare(`SELECT c.id, COALESCE(m.last, c.created_at) AS at,
      COALESCE(m.bytes, 0) + COALESCE(s.bytes, 0) + COALESCE(t.bytes, 0) AS bytes FROM conversations c
      LEFT JOIN (SELECT conversation_id, MAX(json_extract(data, '$.createdAt')) AS last,
        SUM(LENGTH(CAST(data AS BLOB))) AS bytes FROM messages GROUP BY conversation_id) m ON m.conversation_id = c.id
      LEFT JOIN (SELECT messages.conversation_id, SUM(LENGTH(png)) AS bytes FROM captures
        JOIN messages ON messages.id = captures.message_id GROUP BY messages.conversation_id) s ON s.conversation_id = c.id
      LEFT JOIN (SELECT runs.conversation_id,
        SUM(LENGTH(CAST(tools.data AS BLOB)) + COALESCE(LENGTH(tool_files.bytes), 0)) AS bytes
        FROM tools JOIN runs ON runs.id = tools.run_id LEFT JOIN tool_files ON tool_files.tool_id = tools.id
        GROUP BY runs.conversation_id) t ON t.conversation_id = c.id
      WHERE c.trashed_at IS NULL AND c.pinned = 0`).all().filter(({ id }) => !inUse.has(id as string))
      .map((row) => ({ id: row.id as string, at: Date.parse(row.at as string), bytes: row.bytes as number }));
  }

  conversation(id: string, includeTrash = false): Conversation | undefined {
    return this.db.prepare(
      `SELECT ${conversationColumns} FROM conversations WHERE id = ? AND (? OR trashed_at IS NULL)`,
    ).get(id, Number(includeTrash)) as unknown as Conversation | undefined;
  }

  trash(): TrashedConversation[] {
    return this.db.prepare(`SELECT ${conversationColumns}, trashed_at AS trashedAt FROM conversations
      WHERE trashed_at > ? ORDER BY trashed_at DESC`)
      .all(new Date(Date.now() - trashWindow).toISOString()) as unknown as TrashedConversation[];
  }

  /** Moves a conversation to Trash, unless a reply is running in it: answers whether it went. */
  trashConversation(id: string) {
    return this.markTrashed(id, new Date());
  }

  /** Like [trashConversation], but past restoring: the next purge deletes it for good. */
  discardConversation(id: string) {
    return this.markTrashed(id, new Date(0));
  }

  private markTrashed(id: string, at: Date) {
    if (this.activeRun(id)) return false;
    this.db.prepare("UPDATE conversations SET trashed_at = COALESCE(trashed_at, ?) WHERE id = ?")
      .run(at.toISOString(), id);
    return true;
  }

  restoreConversation(id: string): Conversation | undefined {
    this.db.prepare("UPDATE conversations SET trashed_at = NULL WHERE id = ? AND trashed_at > ?")
      .run(id, new Date(Date.now() - trashWindow).toISOString());
    return this.conversation(id);
  }

  expiredTrash(): Array<{ id: string; sessionId: string }> {
    return this.db.prepare("SELECT id, session_id AS sessionId FROM conversations WHERE trashed_at <= ?")
      .all(new Date(Date.now() - trashWindow).toISOString()) as unknown as Array<{ id: string; sessionId: string }>;
  }

  bots(): Bot[] {
    return this.db.prepare("SELECT data FROM bots ORDER BY rowid")
      .all().map((row) => JSON.parse(row.data as string));
  }

  bot(id: string): Bot | undefined {
    const row = this.db.prepare("SELECT data FROM bots WHERE id = ?").get(id);
    return row ? JSON.parse(row.data as string) : undefined;
  }

  saveBot(input: BotInput, id?: string): Bot {
    const existing = id ? this.bot(id) : undefined;
    if (id && !existing) throw new Error("Bot not found");
    const now = new Date().toISOString();
    const bot: Bot = {
      ...input, appIds: [...input.appIds], id: id ?? randomUUID(),
      createdAt: existing?.createdAt ?? now, updatedAt: now,
    };
    this.db.prepare("INSERT INTO bots VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data")
      .run(bot.id, JSON.stringify(bot));
    return bot;
  }

  createConversation(
    title: string, sessionId: string, botId: string | null = null, reasoningEffort: ReasoningEffort | null = null,
    projectId: string | null = null,
  ): Conversation {
    const id = randomUUID();
    this.transaction(() => {
      this.db
        .prepare(`INSERT INTO conversations (id, session_id, title, created_at, bot_id, reasoning_effort)
          VALUES (?, ?, ?, ?, ?, ?)`)
        .run(id, sessionId, title, new Date().toISOString(), botId, reasoningEffort);
      if (projectId) this.memory.placeChat(id, projectId);
    });
    return this.conversation(id)!;
  }

  /** For memory, as its host: anything else calls `memory.placeChat`, which checks the project. */
  setChatProject(id: string, projectId: string | null) {
    this.db.prepare("UPDATE conversations SET project_id = ? WHERE id = ?").run(projectId, id);
  }

  lastProject(chatId: string): string | null {
    const last = this.db.prepare("SELECT json_extract(data, '$.projectId') AS id FROM runs WHERE conversation_id = ? ORDER BY rowid DESC LIMIT 1").get(chatId) ??
      this.db.prepare(`SELECT COALESCE(conversations.project_id, messages.project_id) AS id FROM forwards
        JOIN messages ON messages.id = json_extract(forwards.data, '$.messageIds[#-1]') JOIN conversations ON conversations.id = conversation_id
        WHERE target_id = ? ORDER BY forwards.rowid DESC LIMIT 1`).get(chatId);
    return (last?.id ?? null) as string | null;
  }

  setQuestionProject(runId: string, place: Placed, replyToo: boolean) {
    const run = { ...this.run(runId)!, ...place };
    this.db.prepare("UPDATE runs SET data = ? WHERE id = ?").run(JSON.stringify(run), runId);
    this.db.prepare(`UPDATE messages SET project_id = ?1 WHERE conversation_id = ?2 AND (id = ?3 OR ?4)
      AND rowid >= (SELECT rowid FROM messages WHERE id = ?3) AND NOT EXISTS (SELECT 1 FROM messages AS next
        WHERE next.conversation_id = ?2 AND next.rowid > (SELECT rowid FROM messages WHERE id = ?3) AND next.rowid <= messages.rowid
        AND json_extract(next.data, '$.role') = 'user')`).run(run.projectId ?? null, run.conversationId, run.messageId ?? null, Number(replyToo));
  }

  sessionId(conversationId: string): string | undefined {
    return this.db
      .prepare("SELECT session_id FROM conversations WHERE id = ?")
      .get(conversationId)?.session_id as string | undefined;
  }

  setReasoningEffort(id: string, effort: ReasoningEffort | null): Conversation {
    this.requireConversation(id);
    this.db.prepare("UPDATE conversations SET reasoning_effort = ? WHERE id = ?").run(effort, id);
    return this.conversation(id)!;
  }

  renameConversation(id: string, title: string) {
    this.db
      .prepare("UPDATE conversations SET title = ? WHERE id = ?")
      .run(title, id);
  }

  deleteConversation(id: string) {
    this.transaction(() => {
      this.evaluation.chatDeleted(id);
      this.memory.chatDeleted(id);
      this.erasedText.noteLog();
      this.db.prepare(`DELETE FROM tool_files WHERE tool_id IN
        (SELECT tools.id FROM tools JOIN runs ON runs.id = tools.run_id WHERE runs.conversation_id = ?)`).run(id);
      this.db.prepare("DELETE FROM tools WHERE run_id IN (SELECT id FROM runs WHERE conversation_id = ?)").run(id);
      this.db.prepare("DELETE FROM commands WHERE run_id IN (SELECT id FROM runs WHERE conversation_id = ?)").run(id);
      this.db.prepare("DELETE FROM runs WHERE conversation_id = ?").run(id);
      this.db.prepare("DELETE FROM captures WHERE message_id IN (SELECT id FROM messages WHERE conversation_id = ?)").run(id);
      this.db.prepare("DELETE FROM messages WHERE conversation_id = ?").run(id);
      this.db.prepare("DELETE FROM checkpoints WHERE conversation_id = ?").run(id);
      this.db.prepare("DELETE FROM forwards WHERE source_id = ? OR target_id = ?").run(id, id);
      this.db.prepare("DELETE FROM conversations WHERE id = ?").run(id);
    });
  }

  /** Adds one visit, or one address-bar open, to the page's row. Either may arrive first. */
  countBrowserPage(url: string, at: number, kind: "visit" | "typed", title = "") {
    const visit = kind === "visit" ? 1 : 0;
    this.db.prepare(`INSERT INTO browser_pages VALUES (?, ?, ?, ?, ?) ON CONFLICT(url) DO UPDATE SET
      visits = visits + excluded.visits, typed = typed + excluded.typed,
      title = CASE excluded.title WHEN '' THEN title ELSE excluded.title END,
      last_visit = CASE excluded.visits WHEN 0 THEN last_visit ELSE excluded.last_visit END`)
      .run(url, title, visit, 1 - visit, at);
  }

  retitleBrowserPage(url: string, title: string) {
    this.db.prepare("UPDATE browser_pages SET title = ? WHERE url = ?").run(title, url);
  }

  browserPages(): BrowserPage[] {
    return this.db.prepare("SELECT url, title, visits, typed, last_visit AS lastVisit FROM browser_pages ORDER BY rowid")
      .all() as unknown as BrowserPage[];
  }

  /** Forgets the given pages, or every page. */
  forgetBrowserPages(urls?: string[]) {
    if (!urls) {
      this.db.exec("DELETE FROM browser_pages");
      return;
    }
    const forget = this.db.prepare("DELETE FROM browser_pages WHERE url = ?");
    this.transaction(() => {
      for (const url of urls) forget.run(url);
    });
  }

  /** Each page of the history, aged from its last visit. */
  browserPageItems(): StoredItem[] {
    return this.db.prepare(`SELECT url AS id, last_visit AS at,
      LENGTH(CAST(url AS BLOB)) + LENGTH(CAST(title AS BLOB)) AS bytes FROM browser_pages`)
      .all() as unknown as StoredItem[];
  }

  /** The highlights made at a page address, oldest first. */
  highlights(url: string): Highlight[] {
    return this.db.prepare("SELECT id, data FROM highlights WHERE url = ? ORDER BY created_at, rowid").all(url)
      .map((row) => ({ ...JSON.parse(row.data as string), id: row.id as string }));
  }

  addHighlight(url: string, { id, ...data }: Highlight, at: number) {
    this.db.prepare("INSERT OR REPLACE INTO highlights VALUES (?, ?, ?, ?)").run(id, url, JSON.stringify(data), at);
  }

  /** Whether the highlight [id] was there to change. */
  recolorHighlight(id: string, color: string) {
    return this.db.prepare("UPDATE highlights SET data = json_set(data, '$.color', ?) WHERE id = ?")
      .run(color, id).changes > 0;
  }

  forgetHighlight(id: string) {
    this.db.prepare("DELETE FROM highlights WHERE id = ?").run(id);
  }

  /** Each highlight, aged from when it was made. */
  highlightItems(): StoredItem[] {
    return this.db.prepare(`SELECT id, created_at AS at,
      LENGTH(CAST(url AS BLOB)) + LENGTH(CAST(data AS BLOB)) AS bytes FROM highlights`)
      .all() as unknown as StoredItem[];
  }

  saveDevice(id: string, name: string, tabs: string, at: number) {
    this.db.prepare(`INSERT INTO devices VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET
      name = excluded.name, tabs = excluded.tabs, updated_at = excluded.updated_at`).run(id, name, tabs, at);
  }

  /** Every device's last saved tabs, most recently updated first. */
  devices(): Device[] {
    return this.db.prepare("SELECT id, name, tabs, updated_at AS updatedAt FROM devices ORDER BY updated_at DESC")
      .all() as unknown as Device[];
  }

  setCurrentConversation(id: string) {
    this.db.prepare(`INSERT INTO current_conversation VALUES (1, ?)
      ON CONFLICT(only) DO UPDATE SET id = excluded.id`).run(id);
  }

  /** The conversation last opened on any device, unless it has since gone to Trash. */
  currentConversation(): string | undefined {
    const row = this.db.prepare("SELECT id FROM current_conversation").get();
    return row && this.conversation(row.id as string) ? row.id as string : undefined;
  }

  /** The limits chosen for a stored-data category (null: no limit), or undefined when never chosen. */
  cleanup(category: string): { days: number | null; keep: number | null } | undefined {
    return this.db.prepare("SELECT days, keep FROM stored_data_cleanup WHERE category = ?")
      .get(category) as { days: number | null; keep: number | null } | undefined;
  }

  setCleanup(category: string, days: number | null, keep: number | null) {
    this.db.prepare(`INSERT INTO stored_data_cleanup VALUES (?, ?, ?)
      ON CONFLICT(category) DO UPDATE SET days = excluded.days, keep = excluded.keep`).run(category, days, keep);
  }

  addForward(sourceId: string, targetId: string, note = ""): Forward {
    const source = this.requireConversation(sourceId);
    this.requireConversation(targetId);
    if (sourceId === targetId) throw new Error("Choose another conversation to forward");
    const forward: Forward = {
      id: randomUUID(), sourceConversationId: sourceId, targetConversationId: targetId,
      sourceTitle: source.title, note, createdAt: new Date().toISOString(),
      messageIds: this.db.prepare("SELECT id FROM messages WHERE conversation_id = ? ORDER BY rowid")
        .all(sourceId).map((row) => row.id as string),
    };
    this.db.prepare("INSERT INTO forwards VALUES (?, ?, ?, ?)")
      .run(forward.id, sourceId, targetId, JSON.stringify(forward));
    return forward;
  }

  /** What was forwarded here and may still be read: not from Trash, nor from another project. */
  forwards(conversationId: string): Forward[] {
    return this.db.prepare(`SELECT forwards.data FROM forwards JOIN conversations ON conversations.id = forwards.source_id
      WHERE target_id = ? AND conversations.trashed_at IS NULL AND (conversations.project_id IS NULL
        OR conversations.project_id = COALESCE((SELECT project_id FROM conversations WHERE id = target_id), conversations.project_id)) ORDER BY forwards.rowid`)
      .all(conversationId).map((row) => JSON.parse(row.data as string));
  }

  /** The messages `reader` may read that best match the words of `query`; the newest first among equals. */
  searchHistory(reader: Reader, query: string, before: string | null = null): HistoryMatch[] {
    const rows = this.db.prepare(`
      SELECT messages.data, json_extract(messages.data, '$.text') AS text, conversations.id FROM messages
      JOIN conversations ON conversations.id = messages.conversation_id
      WHERE ${readable} AND (? IS NULL OR messages.rowid < (SELECT rowid FROM messages WHERE id = ?)) ORDER BY messages.rowid DESC
    `).iterate(...reads(reader, this.requireConversation(reader.conversationId)), before, before);
    return searchWords(query, rows, (row) => row.text as string).slice(0, 30).map(({ item: row, term }) => {
      const message = JSON.parse(row.data as string) as Message;
      // The search reads past line breaks and curly quotes, so the term may not stand in the text as it is.
      const text = message.text.toLowerCase();
      const at = [term, ...searchTerms(query)].map((part) => text.indexOf(part)).find((index) => index >= 0) ?? 0;
      const start = Math.max(0, at - 80);
      return {
        conversationId: row.id as string, conversationTitle: this.titleFor(reader, row.id as string),
        message, snippet: message.text.slice(start, start + 320),
      };
    });
  }

  /** A conversation's title, if `reader` may read its first message, which the title repeats. */
  private titleFor(reader: Reader, id: string): string | undefined {
    const first = this.db.prepare("SELECT id FROM messages WHERE conversation_id = ? ORDER BY rowid LIMIT 1").get(id)!.id as string;
    return this.historyMessage(reader, id, first) && this.conversation(id)!.title;
  }

  /** A page of the messages `reader` may read in a conversation. */
  readHistory(reader: Reader, targetId: string, offset = 0, limit = 10): HistoryPage {
    const conversation = this.requireConversation(targetId);
    const start = Math.max(0, Math.trunc(offset) || 0);
    const size = Math.min(50, Math.max(1, Math.trunc(limit) || 10));
    const from = `FROM messages JOIN conversations ON conversations.id = messages.conversation_id
      WHERE conversation_id = ? AND ${readable}`;
    const parameters = [targetId, ...reads(reader, this.requireConversation(reader.conversationId))];
    const total = this.db.prepare(`SELECT count(*) AS total ${from}`).get(...parameters)!.total as number;
    if (!total) throw new Error("Conversation is outside this scope");
    const page = this.db.prepare(`SELECT messages.data ${from} ORDER BY messages.rowid LIMIT ? OFFSET ?`)
      .all(...parameters, size, start).map((row) => JSON.parse(row.data as string) as Message);
    return {
      conversation: { ...conversation, title: this.titleFor(reader, targetId) }, messages: page, total,
      ...(start + page.length < total ? { nextOffset: start + page.length } : {}),
    };
  }

  /** One message of a conversation, if `reader` may read it. */
  historyMessage(reader: Reader, targetId: string, messageId: string): Message | undefined {
    const row = this.db.prepare(`SELECT messages.data FROM messages JOIN conversations ON conversations.id = messages.conversation_id
      WHERE conversation_id = ? AND messages.id = ? AND ${readable}`)
      .get(targetId, messageId, ...reads(reader, this.requireConversation(reader.conversationId)));
    return row ? JSON.parse(row.data as string) : undefined;
  }

  checkpoint(conversationId: string): Checkpoint | undefined {
    const row = this.db.prepare("SELECT data FROM checkpoints WHERE conversation_id = ?").get(conversationId);
    return row ? JSON.parse(row.data as string) : undefined;
  }

  saveCheckpoint(conversationId: string, content: string): Checkpoint {
    this.requireConversation(conversationId);
    const checkpoint = { content, updatedAt: new Date().toISOString() };
    this.db.prepare("INSERT INTO checkpoints VALUES (?, ?) ON CONFLICT(conversation_id) DO UPDATE SET data = excluded.data")
      .run(conversationId, JSON.stringify(checkpoint));
    return checkpoint;
  }

  private requireConversation(id: string): Conversation {
    const conversation = this.conversation(id);
    if (!conversation) throw new Error("Conversation not found");
    return conversation;
  }

  /** A new message is in `projectId` or, as a reply is, in the project of the message before it. */
  message(conversationId: string, message: Message, projectId?: string | null) {
    const project = projectId !== undefined ? projectId
      : this.db.prepare("SELECT project_id FROM messages WHERE conversation_id = ? ORDER BY rowid DESC LIMIT 1").get(conversationId)?.project_id ?? null;
    this.db
      .prepare(
        "INSERT INTO messages (id, conversation_id, data, project_id) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data",
      )
      .run(message.id, conversationId, JSON.stringify(message), project);
  }

  recoverReplies(conversationId: string, questionId: string, history: Message[]) {
    // Snapshots and history pages use insertion order. Keep the new question
    // and any of its replies after text recovered from the preceding turn.
    const current = this.db.prepare(`SELECT id FROM messages WHERE conversation_id = ?
      AND rowid >= (SELECT rowid FROM messages WHERE id = ?) ORDER BY rowid`).all(conversationId, questionId);
    const before = this.db.prepare(`SELECT project_id FROM messages WHERE conversation_id = ?
      AND rowid < (SELECT rowid FROM messages WHERE id = ?) ORDER BY rowid DESC LIMIT 1`).get(conversationId, questionId);
    const textOf = this.db.prepare("SELECT json_extract(data, '$.text') AS text FROM messages WHERE id = ?");
    const move = this.db.prepare("UPDATE messages SET rowid = (SELECT max(rowid) + 1 FROM messages) WHERE id = ?");
    this.transaction(() => {
      for (const message of history)
        if (message.role === "assistant") {
          if (textOf.get(message.id)?.text !== message.text) this.evaluation.recovered(conversationId, message);
          this.message(conversationId, message, before?.project_id as string | null | undefined);
        }
      for (const row of current) move.run(row.id);
    });
  }

  startRun(
    conversationId: string,
    text: string,
    deviceId: string,
    tabId: string,
    context?: ViewContext,
    appContext?: AppContext,
    capture?: Uint8Array,
    responseStyle?: Run["responseStyle"],
  ): SavedRun & { messageId: string } {
    const messageId = randomUUID(), { reasoningEffort } = this.requireConversation(conversationId);
    const run: SavedRun & { messageId: string } = {
      id: randomUUID(),
      conversationId,
      messageId,
      deviceId,
      tabId,
      context,
      appContext,
      status: "running",
      startedAt: new Date().toISOString(),
      responseStyle,
      ...this.memory.begin(conversationId),
      ...this.releases.forRun(reasoningEffort),
    };
    this.transaction(() => {
      this.message(conversationId, {
        id: messageId,
        role: "user",
        ...(capture ? {hasCapture: true} : {}),
        text,
        context,
        appContext,
        createdAt: run.startedAt,
      }, run.projectId);
      if (capture) this.db.prepare("INSERT INTO captures VALUES (?, ?)").run(messageId, capture);
      this.db
        .prepare("INSERT INTO runs VALUES (?, ?, ?, ?)")
        .run(run.id, conversationId, run.status, JSON.stringify(run));
    });
    return run;
  }

  capture(conversationId: string, messageId: string): Uint8Array<ArrayBuffer> | undefined {
    return this.db.prepare(`SELECT png FROM captures
      JOIN messages ON messages.id = captures.message_id
      JOIN conversations ON conversations.id = messages.conversation_id
      WHERE captures.message_id = ? AND conversations.id = ? AND conversations.trashed_at IS NULL`)
      .get(messageId, conversationId)?.png as Uint8Array<ArrayBuffer> | undefined;
  }

  run(id: string): SavedRun | undefined {
    const row = this.db.prepare("SELECT data FROM runs WHERE id = ?").get(id);
    return row ? JSON.parse(row.data as string) : undefined;
  }

  activeRun(conversationId: string): SavedRun | undefined {
    const row = this.db
      .prepare(
        "SELECT data FROM runs WHERE conversation_id = ? AND status = 'running'",
      )
      .get(conversationId);
    return row ? JSON.parse(row.data as string) : undefined;
  }

  activeSessionRun(sessionId: string): SavedRun | undefined {
    const row = this.db
      .prepare(
        "SELECT runs.data FROM runs JOIN conversations ON conversations.id = runs.conversation_id WHERE conversations.session_id = ? AND runs.status = 'running'",
      )
      .get(sessionId);
    return row ? JSON.parse(row.data as string) : undefined;
  }

  finishRun(
    id: string,
    status: Run["status"],
    error?: string,
    usage?: Record<string, number>,
    timing?: Pick<Run, "admittedAt" | "firstTextAt">,
  ) {
    const run = this.run(id);
    if (!run || run.status !== "running") return;
    Object.assign(run, {
      status,
      error,
      usage,
      ...timing,
      finishedAt: new Date().toISOString(),
    });
    this.db
      .prepare("UPDATE runs SET status = ?, data = ? WHERE id = ?")
      .run(status, JSON.stringify(run), id);
    if (status !== "completed") {
      const rows = this.db.prepare("SELECT id FROM tools WHERE run_id = ?").all(id);
      for (const row of rows) this.finishTool(row.id as string, {
        error: error ?? `The request was ${status}.`,
      });
    }
  }

  addCheck(runId: string, check: MemoryCheck) {
    this.db.prepare("UPDATE runs SET data = json_insert(data, '$.memoryChecks[#]', json(?)) WHERE id = ?").run(JSON.stringify(check), runId);
  }

  recover() {
    const rows = this.db
      .prepare("SELECT id FROM runs WHERE status = 'running'")
      .all();
    for (const row of rows) {
      this.finishRun(
        row.id as string,
        "interrupted",
        "Relay stopped before this run finished. Send a new message to continue.",
      );
      this.failPendingCommands(
        row.id as string,
        "The originating run was interrupted.",
      );
    }
  }

  startTool(runId: string, name: string, input: unknown, step?: number): ToolRecord {
    const record: ToolRecord = {
      id: randomUUID(),
      runId,
      name,
      input,
      output: null,
      status: "running",
      createdAt: new Date().toISOString(),
      step,
      seq: this.memory.position(),
    };
    this.db
      .prepare("INSERT INTO tools VALUES (?, ?, ?)")
      .run(record.id, runId, JSON.stringify(record));
    return record;
  }

  /** Keeps a result's file; only a shown file appears in the chat. */
  finishTool(id: string, output: unknown, file?: ResultFile, shown = true): ToolRecord | undefined {
    const row = this.db.prepare("SELECT data FROM tools WHERE id = ?").get(id);
    if (!row) return;
    const record: ToolRecord = JSON.parse(row.data as string);
    if (record.status !== "running") return record;
    Object.assign(record, { status: "completed", output }, file && shown ? { file: { name: file.name, mimeType: file.mimeType } } : {});
    this.transaction(() => {
      if (file) this.db.prepare("INSERT INTO tool_files VALUES (?, ?, ?, ?)").run(id, file.name, file.mimeType, file.bytes);
      this.db.prepare("UPDATE tools SET data = ? WHERE id = ?").run(JSON.stringify(record), id);
    });
    return record;
  }

  addTool(runId: string, name: string, input: unknown, output: unknown) {
    this.finishTool(this.startTool(runId, name, input).id, output);
  }

  inUse(versionIds: string[]) {
    return this.evaluation.inUse(versionIds);
  }

  forgotten(values: StoredValue[]) {
    this.evaluation.forgotten(values);
  }

  *texts() {
    for (const { id, chatId, text, role, at } of this.db.prepare("SELECT id, conversation_id AS chatId, json_extract(data, '$.text') AS text, json_extract(data, '$.role') AS role, json_extract(data, '$.createdAt') AS at FROM messages ORDER BY rowid").iterate())
      yield { id: id as string, chatId: chatId as string, text: text as string, role: role as Message["role"], at: at as string };
    for (const { id, chatId, text } of this.db.prepare(`SELECT tools.id, conversation_id AS chatId, COALESCE(json_extract(tools.data, '$.input.query'), json_extract(tools.data, '$.input')) AS text FROM tools
      JOIN runs ON runs.id = run_id WHERE json_extract(tools.data, '$.name') GLOB 'memory_*' OR json_extract(tools.data, '$.name') GLOB 'project_*' OR json_extract(tools.data, '$.name') GLOB 'history_*'`).iterate()) yield { id: id as string, chatId: chatId as string, text: String(text ?? "") };
    for (const { id, name, objective, scope } of this.bots()) yield { id, chatId: null, text: `${name}\n${objective}\n${scope}` };
  }

  openRuns() {
    return this.db.prepare("SELECT id, conversation_id AS chatId FROM runs WHERE json_extract(data, '$.status') = 'running'").all().map((row) => ({ ...row }) as { id: string; chatId: string });
  }

  corrected(event: Corrected) {
    this.evaluation.corrected(event);
  }

  rewriteTools(names: string[], rewrite: (record: ToolRecord) => ToolRecord) {
    const update = this.db.prepare("UPDATE tools SET data = ? WHERE id = ?");
    const named = this.db.prepare("SELECT id, data FROM tools WHERE json_extract(data, '$.name') IN (SELECT value FROM json_each(?))");
    for (const row of named.all(JSON.stringify(names))) {
      const data = JSON.stringify(rewrite(JSON.parse(row.data as string)));
      if (data !== row.data) update.run(data, row.id);
    }
  }

  toolFile(conversationId: string, toolId: string): ResultFile | undefined {
    const row = this.db.prepare(`SELECT name, mime_type AS mimeType, bytes FROM tool_files
      JOIN tools ON tools.id = tool_files.tool_id JOIN runs ON runs.id = tools.run_id
      JOIN conversations ON conversations.id = runs.conversation_id
      WHERE tool_files.tool_id = ? AND conversations.id = ? AND conversations.trashed_at IS NULL`).get(toolId, conversationId);
    return row as unknown as ResultFile | undefined;
  }

  recordProgress(id: string, progress: OperationProgress) {
    const row = this.db.prepare("SELECT data FROM tools WHERE id = ?").get(id);
    if (!row) return;
    const record: ToolRecord = JSON.parse(row.data as string);
    if (record.status !== "running") return;
    record.progress = [...(record.progress ?? []), progress];
    this.db.prepare("UPDATE tools SET data = ? WHERE id = ?").run(JSON.stringify(record), id);
  }

  createPresentation(run: SavedRun, appId: string, intent: ViewIntent): PresentCommand {
    const current = this.run(run.id) ?? run;
    const shown = currentAppContext(current);
    const previous = shown?.appId === appId ? shown.surface : undefined;
    const command: PresentCommand = {
      kind: "present", id: randomUUID(), runId: run.id, deviceId: run.deviceId, tabId: run.tabId,
      expectedViewToken: current.navigationViewToken ?? run.context?.viewToken ?? run.appContext?.viewToken ?? null,
      appId, intent, expectedGeneration: previous?.generation ?? 0, status: "pending",
    };
    this.db.prepare("INSERT INTO commands VALUES (?, ?, ?)").run(command.id, run.id, JSON.stringify(command));
    return command;
  }

  createCommand(
    run: SavedRun,
    source: Source,
    sectionId: string,
    viewState?: ViewState,
    highlightIds?: string[],
  ): NavigateCommand {
    const currentRun = this.run(run.id) ?? run;
    const command: NavigateCommand = {
      kind: "navigate",
      id: randomUUID(),
      runId: run.id,
      deviceId: run.deviceId,
      tabId: run.tabId,
      expectedViewToken:
        currentRun.navigationViewToken ?? run.context?.viewToken ?? run.appContext?.viewToken ?? null,
      source,
      sectionId,
      viewState,
      highlightIds,
      status: "pending",
    };
    this.db
      .prepare("INSERT INTO commands VALUES (?, ?, ?)")
      .run(command.id, command.runId, JSON.stringify(command));
    return command;
  }

  command(id: string): ViewCommand | undefined {
    const row = this.db
      .prepare("SELECT data FROM commands WHERE id = ?")
      .get(id);
    return row ? this.normalizeCommand(JSON.parse(row.data as string)) : undefined;
  }

  private normalizeCommand(command: ViewCommand): ViewCommand {
    return "kind" in command ? command : { ...command as object, kind: "navigate" } as ViewCommand;
  }

  acknowledge(
    id: string,
    status: ViewCommand["status"],
    error?: string,
    viewToken?: string,
    context?: SurfaceContext,
  ): ViewCommand | undefined {
    const command = this.command(id);
    if (!command || command.status !== "pending") return command;
    Object.assign(command, { status, error, ...(command.kind === "present" && context ? { context } : {}) });
    this.db
      .prepare("UPDATE commands SET data = ? WHERE id = ?")
      .run(JSON.stringify(command), id);
    if (status === "applied" || (status === "failed" && command.kind === "present" && context && viewToken)) {
      const run = this.run(command.runId)!;
      if (viewToken !== undefined) run.navigationViewToken = viewToken;
      if (command.kind === "present" && context) run.navigationSurface = { appId: command.appId, context };
      if (command.kind === "navigate") run.navigationSurface = { appId: command.source.appId };
      this.db.prepare("UPDATE runs SET data = ? WHERE id = ?")
        .run(JSON.stringify(run), run.id);
    }
    return command;
  }

  failPendingCommands(runId: string, error: string) {
    const rows = this.db
      .prepare("SELECT data FROM commands WHERE run_id = ?")
      .all(runId);
    for (const row of rows) {
      const command = JSON.parse(row.data as string) as ViewCommand;
      this.acknowledge(command.id, "failed", error);
    }
  }

  saveReport(report: Report) {
    const { appId, resourceId, revision } = report.source;
    this.db
      .prepare("INSERT OR IGNORE INTO reports VALUES (?, ?, ?, ?)")
      .run(appId, resourceId, revision, JSON.stringify(report));
  }

  report(
    appId: string,
    resourceId: string,
    revision: string,
  ): Report | undefined {
    const row = this.db
      .prepare(
        "SELECT data FROM reports WHERE app_id = ? AND resource_id = ? AND revision = ?",
      )
      .get(appId, resourceId, revision);
    return row ? JSON.parse(row.data as string) : undefined;
  }

  private records<T>(conversationId: string, sql: string): T[] {
    return this.db.prepare(sql).all(conversationId).map((row) => JSON.parse(row.data as string));
  }

  chatOf(messageId: string) {
    return this.db.prepare("SELECT conversation_id AS id FROM messages WHERE id = ?").get(messageId)?.id as string | undefined;
  }

  /** Reads each list only when it is asked for, since a model step asks for a chat several times. */
  chat(id: string, trashToo = false): Chat | undefined {
    const conversation = this.conversation(id, trashToo), records = <T>(sql: string) => this.records<T>(id, sql);
    return conversation && {
      ...conversation,
      get messages() { return records<Message>("SELECT data FROM messages WHERE conversation_id = ? ORDER BY rowid"); },
      get runs() { return records<Run>("SELECT data FROM runs WHERE conversation_id = ? ORDER BY rowid"); },
      get tools() { return records<ToolRecord>("SELECT tools.data FROM tools JOIN runs ON tools.run_id = runs.id WHERE runs.conversation_id = ? ORDER BY tools.rowid"); },
    };
  }

  snapshot(conversationId: string): Snapshot | undefined {
    const conversation = this.conversation(conversationId), chat = this.chat(conversationId);
    if (!conversation || !chat) return undefined;
    return {
      conversation,
      forwards: this.forwards(conversationId),
      checkpoint: this.checkpoint(conversationId),
      ...this.memory.shownIn(conversationId),
      messages: chat.messages,
      wrongAnswers: this.evaluation.marksIn(conversationId),
      runs: chat.runs.map((run) => ({ ...run, projectName: run.projectId ? this.memory.projectName(run.projectId) ?? null : null })),
      tools: chat.tools,
      commands: this.records<ViewCommand>(conversationId, `SELECT commands.data FROM commands JOIN runs ON commands.run_id = runs.id
        WHERE runs.conversation_id = ? ORDER BY commands.rowid`).map((command) => this.normalizeCommand(command)),
    };
  }
}
