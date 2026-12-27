import type { MemoryState } from "../memory/index.ts";
import type { CaseRow } from "./cases.ts";
import { type Check, type Expected, type Fact, messagesOf } from "./checks.ts";
import type { EvaluationHost } from "./host.ts";
import { type CaseInputs, exchange } from "./inputs.ts";
import { pageId, type Usable } from "./usable.ts";

/**
 * What a replay lacks. "question", "search", "messages": the question, a search
 * that the model made or a message to send again says something forgotten, or the
 * search is not recorded any more. "step": which step answered, and so what it
 * had, is not recorded. "values", "page": part of the state that it needs is not known any
 * more. "source": nobody has said which message decided the matter, or it is
 * gone. "bot": the bot's text has changed. "tools": the replies needed an app,
 * a screenshot or an app's view.
 */
export type Missing = "question" | "search" | "messages" | "step" | "values" | "page" | "source" | "bot" | "tools";

/** Something the model looked up, to be looked up again. */
export type Lookup = { tool: "memory_search"; input: { query: string } } | { tool: "project_read"; input: { project: string } };

/** The question of one check, as a side is asked it. */
export interface ReplayQuestion {
  /** The check, which the answer must name. What it expects is not told. */
  check: string;
  text: string;
  projectId: string | null;
  /** In order. Only of the question in the case itself, since nothing recorded them of another. */
  lookups: Lookup[];
}

/** All that one side is given of a case. */
export interface ReplayInputs {
  /** The time when the answer was made, which the side's clock shows. */
  at: string;
  botId: string | null;
  /** What memory held then, for the readers in the questions. */
  state: MemoryState;
  questions: ReplayQuestion[];
}

const factsOf = ({ expects, forbids }: Check) => [expects, ...forbids];
export const idsOf = (checks: Check[]): string[] => checks.flatMap(factsOf).flatMap((fact) => fact && "versionId" in fact ? [fact.versionId] : []);

/** What a case still has for a replay. Its chat must be readable. */
export function replays(host: EvaluationHost, usable: Usable, row: CaseRow, { cutoff, project, bot, reads }: CaseInputs, expected: Expected | undefined) {
  // The host reads the chat anew each time it is asked for one of these.
  const chat = host.chat(row.chatId)!, { botId, messages, runs } = chat, asked = exchange({ messages, runs }, row.messageId).question;
  const said = (id: string) => usable.message(id, { messages, runs }), readable = (id: string) => "text" in said(id);
  const tools = reads.some(({ toolId }) => toolId) ? chat.tools : [], checks = expected?.checks ?? [];

  const found = new Set(usable.values(idsOf(checks)).flatMap((value) => "unavailable" in value ? [] : value.versionId));
  const holds = (fact: Fact | null) => !fact || "content" in fact || "versionId" in fact && found.has(fact.versionId);
  /** Checks that cannot be used, because a value or message of theirs is gone. */
  const unusable = checks.filter((check) => "forgotten" in check.question || !factsOf(check).every(holds) || !messagesOf(check).every(readable)).map(({ id }) => id);

  /** What is not known any more of what a reader could see then. */
  const lacks = ({ gaps }: MemoryState, projectId: string | null): Missing[] => gaps.flatMap((gap) => gap.why !== "page" ? ["values"] : gap.projectId === projectId ? ["page"] : []);
  const stateFor = (position: number, projectIds: Array<string | null>) => usable.state(position, [...new Set(projectIds)].map((projectId) => ({ botId, projectId })));
  const both: Missing[] = asked && readable(asked.id) ? [] : ["question"];
  const compared = reads.flatMap(({ path, projectId }) => path === "project_read" ? [projectId] : []);

  function lacksRetrieval(): Missing[] {
    const lookups = reads.flatMap(({ path, toolId }) => path === "memory_search" ? [toolId === null ? undefined : usable.search(toolId, tools)] : []);
    return [...new Set([...both, ...lookups.some((lookup) => !lookup || "unavailable" in lookup) ? ["search" as const] : [],
      ...cutoff && project ? [project.id, ...compared].flatMap((id) => lacks(stateFor(cutoff.position, [id]), id)) : ["step" as const]])];
  }

  function lacksManager(): Missing[] {
    const source = expected?.source ?? null, start = source === null || !readable(source) ? undefined : before(host, source);
    /** The messages from the deciding one to the question, in the chats of both. */
    const again = start === undefined ? [] : [...new Set([row.chatId, host.chatOf(source!)!])].flatMap((id) => {
      const { messages, runs, tools } = host.chat(id)!, last = asked?.createdAt ?? "";
      return messages.filter(({ role, createdAt }) => role === "user" && createdAt >= start.message.createdAt && createdAt <= last).map((message) => {
        const run = runs.find(({ messageId }) => messageId === message.id);
        return { message, readable: "text" in usable.message(message.id, { messages, runs }), outside: !!(message.hasCapture || message.context || message.appContext) || tools.some((tool) => tool.runId === run?.id && tool.name.startsWith("app_")) };
      });
    });
    const own = project?.id ?? null;
    return [...new Set([...both, ...start === undefined ? ["source" as const] : start.position === null ? ["step" as const] : lacks(stateFor(start.position, [own]), own),
      ...bot && "changed" in bot ? ["bot" as const] : [], ...again.some(({ outside }) => outside) ? ["tools" as const] : [],
      ...again.some(({ message, readable }) => message.id !== asked?.id && !readable) ? ["messages" as const] : []])];
  }

  /**
   * What a side is given to repeat what these checks ask, with the ids of what
   * it holds text of: `messageIds` of what the checks rest on, `quotedIds` of
   * the messages that values quote, `otherIds` of the rest. A check whose project is not known as it was then is left out.
   * Call it only when nothing is missing for it.
   */
  function retrieval(wanted: Check[]): { inputs: ReplayInputs; messageIds: string[]; quotedIds: string[]; otherIds: string[] } {
    const { position, at } = cutoff!, questions: ReplayQuestion[] = [], used: Check[] = [], projectIds = [project!.id, ...compared];
    const names = new Map(stateFor(position, projectIds).projects.map(({ id, name }) => [id, name]));
    const lookups = reads.flatMap(({ path, toolId, projectId }): Lookup[] => {
      if (path === "project_read") return [{ tool: "project_read", input: { project: names.get(projectId!)! } }];
      const found = path === "memory_search" && usable.search(toolId!, tools);
      return found && "query" in found ? [{ tool: "memory_search", input: { query: found.query } }] : [];
    });
    for (const check of wanted) {
      const { question } = check, original = "messageId" in question && question.messageId === asked!.id;
      const message = "messageId" in question ? said(question.messageId) : undefined;
      // A message of another chat, or a later one of this, is asked in the project that it is in now.
      const projectId = original ? project!.id : "text" in question ? question.projectId : "messageId" in question ? projectOf(question.messageId) : null;
      if (!original && (projectId !== null && !names.has(projectId) || lacks(stateFor(position, [projectId]), projectId).includes("values"))) continue;
      projectIds.push(projectId);
      used.push(check);
      questions.push({ check: check.id, projectId, text: "text" in question ? question.text : message && "text" in message ? message.text : "", lookups: original ? lookups : [] });
    }
    const state = stateFor(position, projectIds), versions = state.memories.flatMap(({ versions }) => versions);
    return {
      inputs: { at, botId, state, questions }, messageIds: [...new Set([row.messageId, asked!.id, ...used.flatMap(messagesOf)])],
      quotedIds: [...new Set(versions.flatMap(({ sourceMessageId }) => sourceMessageId && host.chatOf(sourceMessageId) ? sourceMessageId : []))],
      otherIds: [...versions.map(({ versionId }) => versionId), ...state.projects.map(({ id, page }) => pageId(id, page.version)), ...reads.flatMap(({ path, toolId }) => path === "memory_search" ? toolId! : [])],
    };
  }

  function projectOf(messageId: string): string | null {
    const { messages, runs } = host.chat(host.chatOf(messageId)!)!;
    return exchange({ messages, runs }, messageId).run?.projectId ?? null;
  }

  return { unusable, lacksRetrieval, lacksManager, retrieval };
}

/** A message of the user, and the state of memory in which its first step began, or null when that is not recorded. */
function before(host: EvaluationHost, messageId: string) {
  const chat = host.chat(host.chatOf(messageId)!)!, { run } = exchange(chat, messageId);
  return { message: chat.messages.find(({ id }) => id === messageId)!, position: (run && host.steps.of(run.id)[0]?.seq) ?? null };
}
