import type { DatabaseSync } from "node:sqlite";
import type { MemoryVersion, ToolRecord } from "../../shared/types.ts";
import type { Chat, MemoryScope, MemoryState, StoredValue } from "../memory/index.ts";
import type { EvaluationHost } from "./host.ts";
import { type CaseInputs, exchange } from "./inputs.ts";

/**
 * Why something cannot be used. "trash": its chat is in Trash. "project": the
 * user put the question in another project, and no report of the case is about that. "gone": Relay
 * holds it no more. "forgotten": it says something that the user has forgotten.
 */
export type Unavailable = "trash" | "project" | "gone" | "forgotten";

/** A message of a chat, or why it cannot be read. */
export type Said = { id: string; text: string; at: string } | { id: string; unavailable: Unavailable };

/** The words of a search of memory, or why they cannot be read. */
export type Searched = { id: string; query: string } | { id: string; unavailable: Unavailable };

/** A value with its source: the chat and message where the user said it, in `words`. Null for a hand edit, and once that chat is deleted. */
export type SeenValue = (Omit<StoredValue, "sourceConversationId" | "sourceMessageId"> & { source: { chatId: string; messageId: string } | null }) |
  { versionId: string; unavailable: Unavailable };

export const pageId = (projectId: string, version: number) => `${projectId} page ${version}`;
const lastForget = "the last forget";
/** Ends the time of each mark that this release has dealt with. An older one writes the time alone, so its marks can be told by that, whatever its clock said. */
const seen = " seen";

/**
 * What a case may use of the user's records: each answer is the content, or
 * why it must not be used. What says something forgotten stays where it is in
 * Relay, and only its id is kept here: messages, calls of the tools for memory,
 * projects and earlier chats, bots, versions of a page, values whose words say
 * more than they hold, and runs under way, whose reply and calls can say what
 * the model was given before. So whatever a
 * person is shown or a model is given of a case is read here and not from the
 * host. Two places read text there to choose: `draft.ts` what to propose, whose
 * checks hold ids and a question made of a memory's name, and `review.ts` which
 * messages to offer, whose text then comes from here.
 */
export class Usable {
  private db: DatabaseSync;
  private host: EvaluationHost;

  constructor(db: DatabaseSync, host: EvaluationHost) {
    this.db = db;
    this.host = host;
    // `at`: a bot's text can have changed since.
    db.exec("CREATE TABLE IF NOT EXISTS case_forgotten (id TEXT PRIMARY KEY, chat_id TEXT, at TEXT NOT NULL)");
  }

  /** `near`: what was already read of a chat, which saves reading it again for each of its messages. */
  message(id: string, near?: Pick<Chat, "messages" | "runs">): Said {
    const chatId = this.host.chatOf(id), known = near?.messages.find((message) => message.id === id);
    const chat = known ? near : this.host.chat(chatId ?? ""), message = known ?? chat?.messages.find((message) => message.id === id);
    if (!message) return { id, unavailable: chatId ? "trash" : "gone" };
    const reply = message.role === "assistant" ? exchange(chat!, id).run : undefined;
    return this.forgottenAt(id) || reply && this.forgottenAt(reply.id) ? { id, unavailable: "forgotten" } : { id, text: message.text, at: message.createdAt };
  }

  /** What the model searched memory for, by one of these calls of its chat. */
  search(id: string, tools: ToolRecord[]): Searched {
    const call = tools.find((tool) => tool.id === id);
    if (!call) return { id, unavailable: "gone" };
    return this.forgottenAt(id) || this.forgottenAt(call.runId) ? { id, unavailable: "forgotten" } : { id, query: String((call.input as { query?: unknown }).query ?? "") };
  }

  /** Whether one of these calls of a chat can still be used: neither it nor its answer says something forgotten, and a forget has not emptied it. */
  call(id: string, tools: ToolRecord[]): { id: string } | { id: string; unavailable: Unavailable } {
    const { runId, name, input, output } = tools.find((tool) => tool.id === id)!, emptied = (output as { forgotten?: true } | null)?.forgotten || name === "memory_save" && (input as { content?: unknown }).content === undefined;
    return emptied || this.forgottenAt(id) || this.forgottenAt(runId) ? { id, unavailable: "forgotten" } : { id };
  }

  /** The values with these ids, in order. One whose words say something forgotten comes without them. */
  values(ids: string[]): SeenValue[] {
    const found = new Map(this.host.memory.values(ids).map((value) => [value.versionId, value]));
    return ids.map((versionId) => {
      const value = found.get(versionId);
      if (!value) return { versionId, unavailable: "gone" };
      const { sourceConversationId: chatId, sourceMessageId: messageId, ...rest } = this.worded(value);
      return { ...rest, source: chatId && messageId ? { chatId, messageId } : null };
    });
  }

  /** Of the values with these ids, those that Relay still has. */
  kept(ids: string[]): Array<Exclude<SeenValue, { unavailable: Unavailable }>> {
    return this.values(ids).flatMap((value) => "unavailable" in value ? [] : value);
  }

  /** A bot with its text as it was at `at`, or `changed` when that is not known any more or says something forgotten. */
  bot(id: string, at: string | undefined): NonNullable<CaseInputs["bot"]> {
    const bot = this.host.bot(id);
    if (!bot || !at || bot.updatedAt > at || bot.updatedAt <= (this.forgottenAt(id) ?? "")) return { id, changed: true };
    return { id, name: bot.name, objective: bot.objective, scope: bot.scope, appIds: bot.appIds };
  }

  /** A past state of memory for these readers. A page that says something forgotten is a gap in it, and a value whose words do comes without them. */
  state(position: number, readers: MemoryScope[]): MemoryState {
    const state = this.host.memory.stateAt(position, readers);
    const gone = state.projects.filter(({ id, page }) => this.forgottenAt(pageId(id, page.version)));
    return {
      ...state,
      projects: state.projects.map((project) => gone.includes(project) ? { ...project, page: { ...project.page, text: null } } : project),
      memories: state.memories.map((memory) => ({ ...memory, versions: memory.versions.map((version) => this.worded(version)) })),
      gaps: [...state.gaps, ...gone.map(({ id, page }) => ({ why: "page" as const, projectId: id, version: page.version }))],
    };
  }

  /** Names a revision of a case's checks as a person sees it now. Any forget changes it, so that nobody saves back what they still have before them. */
  version(revision: number): string {
    const last = this.forgottenAt(lastForget);
    return last ? `${revision}/${last}` : `${revision}`;
  }

  /** The chats that had something forgotten in them. */
  chats(): string[] {
    return this.db.prepare("SELECT DISTINCT chat_id AS id FROM case_forgotten WHERE chat_id IS NOT NULL").all().map(({ id }) => id as string);
  }

  /** Whether the chat had something forgotten in it, which its agent can still have before it. */
  forgottenIn(chatId: string): boolean {
    return this.db.prepare("SELECT 1 FROM case_forgotten WHERE chat_id = ?").get(chatId) !== undefined;
  }

  /**
   * A forget of these values: from now on nothing that `says` them can be used,
   * nor the messages they came from. Gives the ids of what it reached, whether
   * or not an earlier forget had reached that too.
   */
  forget(values: StoredValue[], says: (text: string) => boolean): Set<string> {
    const reached = new Set<string>(), reach = (id: string, chatId: string | null) => { reached.add(id); this.mark(id, chatId, at); };
    const at = new Date(this.host.clock.now()).toISOString(), sources = new Set(values.map(({ sourceMessageId }) => sourceMessageId));
    const going = new Set(values.map(({ versionId }) => versionId));
    /** What is there without a chat. The marks of a page, a value or a bot that has gone since go too. */
    const there = [lastForget];
    for (const { id, chatId, text } of this.host.texts()) {
      if (chatId === null) there.push(id);
      if (sources.has(id) || says(text)) reach(id, chatId);
    }
    for (const { projectId, version, text } of this.host.memory.pages()) {
      there.push(pageId(projectId, version));
      if (says(text)) reach(pageId(projectId, version), null);
    }
    for (const { versionId, words, sourceMessageId } of this.host.memory.values()) if (!going.has(versionId)) {
      there.push(versionId);
      if (words && (says(words) || reached.has(sourceMessageId ?? ""))) reach(versionId, null);
      // Also by its message from before: an older release that deletes the chat takes that link away.
      else if (words && this.forgottenAt(sourceMessageId ?? "")) this.mark(versionId, null, at);
    }
    for (const { id, chatId } of this.host.openRuns()) reach(id, chatId);
    this.mark(lastForget, null, at);
    this.db.prepare("DELETE FROM case_forgotten WHERE chat_id IS NULL AND id NOT IN (SELECT value FROM json_each(?))").run(JSON.stringify(there));
    return reached;
  }

  /** What the forgets of an older release reached since this one last ran, asked once at each start. Undefined when there were none. */
  reachedBefore(): Set<string> | undefined {
    const ids = new Set(this.db.prepare("SELECT id FROM case_forgotten WHERE at NOT LIKE ?").all(`%${seen}`).map(({ id }) => id as string));
    this.db.prepare("UPDATE case_forgotten SET at = at || ? WHERE at NOT LIKE ?").run(seen, `%${seen}`);
    return ids.has(lastForget) ? ids : undefined;
  }

  /** A reply from before the last forget that is stored only now: nobody can tell any more whether it says what was forgotten. */
  recovered(chatId: string, { id, createdAt }: { id: string; createdAt: string }) {
    const last = this.forgottenAt(lastForget);
    if (last && createdAt <= last) this.mark(id, chatId, last);
  }

  /** Called while the values still name the chat they are from. */
  chatDeleted(chatId: string) {
    for (const { versionId, words, sourceMessageId } of this.host.memory.values()) {
      const at = words && sourceMessageId && this.host.chatOf(sourceMessageId) === chatId && this.forgottenAt(sourceMessageId);
      if (at) this.mark(versionId, null, at);
    }
    this.db.prepare("DELETE FROM case_forgotten WHERE chat_id = ?").run(chatId);
  }

  /** When something forgotten was last found in what has this id. */
  private forgottenAt(id: string): string | undefined {
    return (this.db.prepare("SELECT at FROM case_forgotten WHERE id = ?").get(id)?.at as string | undefined)?.replace(seen, "");
  }

  private mark(id: string, chatId: string | null, at: string) {
    this.db.prepare("INSERT INTO case_forgotten VALUES (?, ?, ?) ON CONFLICT (id) DO UPDATE SET at = excluded.at").run(id, chatId, at + seen);
  }

  private worded<V extends MemoryVersion>(value: V): V {
    if (!value.words || !this.forgottenAt(value.versionId) && !this.forgottenAt(value.sourceMessageId ?? "")) return value;
    const { words: _, ...rest } = value;
    return rest as V;
  }
}
