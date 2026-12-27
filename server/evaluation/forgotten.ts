import type { DatabaseSync } from "node:sqlite";
import type { StoredValue } from "../memory/index.ts";
import { mentioning } from "../word-search.ts";
import type { Cases } from "./cases.ts";
import type { Check, Fact } from "./checks.ts";
import type { Flags } from "./flags.ts";
import type { EvaluationHost } from "./host.ts";

const gone = { forgotten: true } as const;

/**
 * The reach of a forget. Its words go out of notes, checks and the copy of a
 * bot's text. All else that says them stays where it is, and only its id is
 * kept here, so that no test uses it again: messages, searches, bots, versions
 * of a page, values whose words say more than they hold, and runs under
 * way, whose reply can say what the model was given before.
 */
export class Forgotten {
  private db: DatabaseSync;
  private host: EvaluationHost;

  constructor(db: DatabaseSync, host: EvaluationHost) {
    this.db = db;
    this.host = host;
    // `at`: a bot's text can have changed since.
    db.exec("CREATE TABLE IF NOT EXISTS case_forgotten (id TEXT PRIMARY KEY, chat_id TEXT, at TEXT NOT NULL)");
  }

  /** What a version of a page is called here. */
  static page = (projectId: string, version: number) => `${projectId} page ${version}`;

  /** When something forgotten was last found in what has this id. */
  at(id: string | null): string | undefined {
    return this.db.prepare("SELECT at FROM case_forgotten WHERE id = ?").get(id)?.at as string | undefined;
  }

  /** Names a revision of a case's checks as a person sees it now. Any forget changes it, so that nobody saves back what they still have before them. */
  version(revision: number): string {
    const last = this.at("the last forget");
    return last ? `${revision}/${last}` : `${revision}`;
  }

  /** Whether the chat had something forgotten in it, which its agent can still have before it. */
  inChat(chatId: string): boolean {
    return this.db.prepare("SELECT 1 FROM case_forgotten WHERE chat_id = ?").get(chatId) !== undefined;
  }

  /** A reply from before the last forget that is stored only now: nobody can tell any more whether it says what was forgotten. */
  recovered(chatId: string, { id, createdAt }: { id: string; createdAt: string }) {
    const last = this.at("the last forget");
    if (last && createdAt <= last) this.mark(id, chatId, last);
  }

  private mark(id: string, chatId: string | null, at: string) {
    this.db.prepare("INSERT INTO case_forgotten VALUES (?, ?, ?) ON CONFLICT (id) DO UPDATE SET at = excluded.at").run(id, chatId, at);
  }

  /** Called while the values still name the chat they are from. */
  chatDeleted(chatId: string) {
    for (const { versionId, words, sourceMessageId } of this.host.memory.values()) {
      const at = words && sourceMessageId && this.host.chatOf(sourceMessageId) === chatId && this.at(sourceMessageId);
      if (at) this.mark(versionId, null, at);
    }
    this.db.prepare("DELETE FROM case_forgotten WHERE chat_id = ?").run(chatId);
  }

  /**
   * Finds what says one of these values by its words. The same said in other
   * words is seen only in a case that is about the value: all that a person
   * wrote there goes.
   */
  forget(values: StoredValue[], flags: Flags, cases: Cases) {
    const at = new Date(this.host.clock.now()).toISOString(), ids = new Set(values.map(({ versionId }) => versionId)), sources = new Set(values.map(({ sourceMessageId }) => sourceMessageId));
    const says = mentioning(values);
    for (const { id, chatId, text } of this.host.texts()) if (sources.has(id) || says(text)) this.mark(id, chatId, at);
    for (const { projectId, version, text } of this.host.memory.pages()) if (says(text)) this.mark(Forgotten.page(projectId, version), null, at);
    for (const { versionId, words } of this.host.memory.values()) if (words && says(words)) this.mark(versionId, null, at);
    for (const { id, chatId } of this.host.openRuns()) this.mark(id, chatId, at);
    this.mark("the last forget", null, at);

    const answers = new Set<string>();
    const isAbout = (fact: Fact | null) => !!fact && "versionId" in fact && ids.has(fact.versionId), about = new Set<string>();
    for (const { id, messageId } of cases.all()) {
      const checks = cases.revisions(id, "expected").flatMap(({ data }) => data.checks);
      if (checks.some(({ expects, forbids }) => [expects, ...forbids].some(isAbout)) ||
        flags.of(id).some(({ moved }) => moved && [...moved.before.versionIds, ...moved.after.versionIds].some((versionId) => ids.has(versionId)))) {
        about.add(id);
        answers.add(messageId);
      }
      const clean = (text: string) => about.has(id) || says(text);
      const fact = <F extends Fact | null>(value: F) => value && "content" in value && clean(`${value.key} ${value.appliesTo} ${value.content}`) ? gone : value;
      const check = (item: Check): Check => {
        const question = "text" in item.question && clean(item.question.text) ? gone : item.question;
        return { ...item, question, expects: fact(item.expects), forbids: item.forbids.map(fact) };
      };
      for (const { revision, data } of cases.revisions(id, "expected")) cases.replace(id, "expected", revision, { ...data, checks: data.checks.map(check) });
      for (const { revision, data } of cases.revisions(id, "inputs")) if (data.bot && "name" in data.bot && says(`${data.bot.name}\n${data.bot.objective}\n${data.bot.scope}`))
        cases.replace(id, "inputs", revision, { ...data, bot: { id: data.bot.id, changed: true } });
    }
    flags.clearNotes((note, caseId) => about.has(caseId ?? "") || says(note));
    // The agent's note stands in the record of its call too.
    this.host.rewriteTools(["answer_wrong"], (record) => {
      const input = record.input as { note?: string }, output = record.output as { note?: string; messageId?: string } | null;
      return answers.has(output?.messageId ?? "") || says(`${input.note ?? ""}\n${output?.note ?? ""}`) ? { ...record, input: { ...input, note: "" }, output: output && { ...output, note: "" } } : record;
    });
    this.host.erased();
  }
}
