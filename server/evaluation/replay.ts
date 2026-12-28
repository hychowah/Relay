import type { Bot, Message, Run } from "../../shared/types.ts";
import type { Chat, MemoryState } from "../memory/index.ts";
import type { CaseRow } from "./cases.ts";
import { type Check, type Expected, type Fact, messagesOf } from "./checks.ts";
import type { EvaluationHost } from "./host.ts";
import { type CaseInputs, exchange, type InputRead } from "./inputs.ts";
import { type Recorded, recorded } from "./recording.ts";
import { pageId, type Usable } from "./usable.ts";

/**
 * What a replay of a case lacks. "question", "search", "messages": the question, a search
 * that the model made or a message to send again says something forgotten, or the
 * search is not recorded any more. "changed": what a lookup could see changed
 * before the answer, or its project is not known. "step": which step answered, and so what it
 * had, is not recorded. "values", "page": part of the state that it needs is not known any
 * more. "source": nobody has said which message decided the matter, or it is
 * gone. "bot": the bot's text has changed. "tools": the replies needed an app,
 * a screenshot or an app's view. "calls": only to play back what the model did,
 * which is not all recorded, or says something forgotten.
 */
export type Missing = "question" | "search" | "changed" | "messages" | "step" | "values" | "page" | "source" | "bot" | "tools" | "calls";

/** Something the model looked up, to be looked up again. `projectId`: where the question was then, since the model can move it after a search. */
export type Lookup = { projectId: string | null } & ({ tool: "memory_search"; input: { query: string } } | { tool: "project_read"; input: { project: string } });

/** The question of one check, as a side is asked it. */
export interface ReplayQuestion {
  /** The check, which the answer must name. What it expects is not told. */
  check: string;
  text: string;
  projectId: string | null;
  /** In order. Only of the question in the case itself, since nothing recorded them of another. */
  lookups: Lookup[];
}

/** All that one side is given of a case, to look up again what an answer had looked up. */
export interface ReplayInputs {
  /** The time when the answer was made, which the side's clock shows. */
  at: string;
  botId: string | null;
  /** What memory held then, for the readers in the questions. */
  state: MemoryState;
  questions: ReplayQuestion[];
}

/** A chat as it really was. */
export interface ReplayChat {
  id: string;
  botId: string | null;
  /** All that can still be read of what was said in it up to the question, in order. */
  messages: Array<Pick<Message, "id" | "role" | "text" | "createdAt">>;
  /** Its questions from before the start, with the project that each was in then. */
  runs: Array<Pick<Run, "projectId" | "projectBy"> & { messageId: string }>;
}

/** All that one side is given of a case, to go through its messages again. All times are in milliseconds after the message that decided the matter. */
export interface ManagerInputs {
  /** When that message was said. */
  at: string;
  /** What memory held just before, in every project. */
  state: MemoryState;
  /** How much the model was to think about the question. */
  effort: string | null;
  bots: Array<Pick<Bot, "id" | "name" | "objective" | "scope">>;
  chats: ReplayChat[];
  /** The user's messages to say again, in order. `chosen`: the project that the user had chosen for the chat by then. `begins`: how long Relay then took to its first step, for which memory is read. */
  events: Array<{ messageId: string; chatId: string; after: number; chosen: string | null; begins: number }>;
  /** What the checks ask: one of those messages or, without a `messageId`, a question in a new chat of the project, `after` so long. */
  questions: Array<{ check: string; text: string; projectId: string | null } & ({ messageId: string } | { botId: string | null; after: number })>;
}

/** How long after the last message a question is asked that is not one of them: long enough for any check after a reply to have ended. */
export const followUpAfter = 5 * 60_000;

/** A value that a side found: by its id or, when the state had none of that id, as the side has it. What is left out of that is not known. */
export type Found = { versionId: string } | { key: string; content: string; projectId?: string | null; appliesTo?: string };

/** What a side sends back for one question. */
export interface ReplayAnswer {
  check: string;
  retrieved: Found[];
  /** Of that, what the model would have been given. */
  given: Found[];
}

/** What a side sends back for one question of the messages that it went through again. */
export interface ManagerAnswer extends ReplayAnswer {
  /** The project that the question was in at its last reading. */
  inProject: string | null;
  /** Other projects that it looked into. */
  compared: string[];
  /** When it was last read. Null: this memory does not tell. */
  readAt: number | null;
  /** The reply, or "" when none came. Null: no model was asked, so there is none that depends on what memory gave. */
  text: string | null;
  /** How long the reply took. */
  replyMs: number;
  /** The model looked in the chats themselves, so that a right answer need not come from memory. */
  searchedChats: boolean;
}

/** All that a side sends back of the messages that it went through again. */
export interface ManagerResult {
  /** Every value that its memory says it saved, when it could be used and, if it was taken out again, until when. `from`: the message that said it or, where memory does not tell that, whose answer or check saved it. */
  saves: Array<{ value: Found; from: string; after: number; until: number | null }>;
  answers: ManagerAnswer[];
  /** How much later than at its time a message was said at most, because the reply before it in its chat was not over. */
  lateMs: number;
  /** What it met that a replay does not have: a tool, or with a recording what a check would have said, or what the model would have done about a call that this memory refused and the original did not. */
  lacked: Array<"tools" | "check" | "refused">;
}

const factsOf = ({ expects, forbids }: Check) => [expects, ...forbids];
export const idsOf = (checks: Check[]): string[] => checks.flatMap(factsOf).flatMap((fact) => fact && "versionId" in fact ? [fact.versionId] : []);

/** What a case still has for a replay. Its chat must be readable. */
export function replays(host: EvaluationHost, usable: Usable, row: CaseRow, { cutoff, project, bot, reads, effort }: CaseInputs, expected: Expected | undefined) {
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
  /** Every project that the question was in or looked into, by its readings. */
  const readIn = [...new Set([project?.id ?? null, ...reads.map(({ projectId }) => projectId)])];
  const lookedUp = reads.flatMap((read, index) => read.path === "memory_search" || read.path === "project_read" ? [{ ...read, from: askedFrom(index) }] : []);

  /** The project that the question was in at a reading. Undefined when nothing tells it. `project_read` records the other project, so the readings around it tell: a move is a change to memory. */
  function askedFrom(index: number): string | null | undefined {
    const read = reads[index], own = ({ path }: InputRead) => path !== "project_read";
    if (own(read)) return read.projectId;
    const [before, after] = [reads.slice(0, index).findLast(own), reads.slice(index).find(own)];
    return [before, after].find((other) => other && (other.position === read.position || before?.projectId === after?.projectId))?.projectId;
  }

  /** What is missing to repeat a lookup in the state of the answer, the only one that a side gets. */
  function lacksLookup({ path, position, projectId, from }: (typeof lookedUp)[number]): Missing[] {
    if (from === undefined || position === null) return ["changed"];
    const compares = path === "project_read", reader = compares ? projectId : from;
    const [then, last] = [position, cutoff!.position].map((n) => stateFor(n, [reader]));
    if ([then, last].some((state) => lacks(state, reader).includes("values"))) return ["values"];
    const seen = ({ memories, projects }: MemoryState) => JSON.stringify(compares ? [memories.filter((memory) => memory.projectId === reader), projects.find(({ id }) => id === reader)] : memories);
    return seen(then) === seen(last) ? [] : ["changed"];
  }

  function lacksRetrieval(): Missing[] {
    const searches = lookedUp.flatMap(({ path, toolId }) => path === "memory_search" ? [toolId === null ? undefined : usable.search(toolId, tools)] : []);
    return [...new Set([...both, ...searches.some((search) => !search || "unavailable" in search) ? ["search" as const] : [],
      ...cutoff && project ? [...[project.id, ...compared].flatMap((id) => lacks(stateFor(cutoff.position, [id]), id)), ...lookedUp.flatMap(lacksLookup)] : ["step" as const]])];
  }

  /** The user's messages from the deciding one to the question, in the chats of both, and the state of memory before them. Undefined when nobody has named a message from before the question that can still be read. */
  function course() {
    const source = expected?.source ?? null;
    if (source === null || !asked || !readable(source)) return undefined;
    const start = before(host, source);
    const chats = [...new Set([row.chatId, host.chatOf(source)!])].map((id) => {
      const chat = host.chat(id)!, last = messagesUpTo(chat, asked), { runs, tools } = chat, bot = chat.botId === null ? null : usable.bot(chat.botId, start.message.createdAt);
      const again = last.filter(({ role, createdAt }) => role === "user" && createdAt >= start.message.createdAt).map((message) => {
        const run = runs.find(({ messageId }) => messageId === message.id);
        return { message, chatId: id, chat, first: firstPlace(run), run, readable: "text" in usable.message(message.id, chat),
          outside: !!(message.hasCapture || message.context || message.appContext) || tools.some((tool) => tool.runId === run?.id && tool.name.startsWith("app_")) };
      });
      return { id, chat, bot, last, again };
    });
    const again = chats.flatMap((chat) => chat.again).sort((a, b) => a.message.createdAt.localeCompare(b.message.createdAt));
    return again.some(({ message }) => message.id === asked.id) ? { start, chats, again } : undefined;
  }

  function lacksManager(): Missing[] {
    const found = course(), again = found?.again ?? [];
    const state = found && found.start.position !== null ? stateFor(found.start.position, readIn) : undefined;
    return [...new Set([...both, ...!found ? ["source" as const] : !state ? ["step" as const] : readIn.flatMap((id) => lacks(state, id)),
      ...bot && "changed" in bot || found?.chats.some(({ bot }) => bot && "changed" in bot) ? ["bot" as const] : [], ...again.some(({ outside }) => outside) ? ["tools" as const] : [],
      ...again.some(({ message, readable }) => message.id !== asked?.id && !readable) ? ["messages" as const] : [],
      // A chat that the user had put in a project from after the start.
      ...state && again.some(({ first }) => first.by === "user" && first.id !== null && !state.projects.some(({ id }) => id === first.id)) ? ["changed" as const] : []])];
  }

  /**
   * What a side is given to go through the messages again for these checks, with
   * the same ids as `retrieval`, and `places`: where Relay has the questions
   * now. A check is left out when its project was not there yet, or when it
   * expects a value that Relay has from elsewhere since. Call it only when nothing is missing for it.
   */
  function manager(wanted: Check[]): { inputs: ManagerInputs; messageIds: string[]; quotedIds: string[]; otherIds: string[]; places: unknown } {
    const { start: { message, position }, chats, again } = course()!, startsAt = Date.parse(message.createdAt), after = ({ createdAt }: Message) => Date.parse(createdAt) - startsAt;
    const every = [null, ...usable.state(position!, []).projects.map(({ id }) => id)], botIds = [...new Set(chats.map(({ chat }) => chat.botId))];
    const state = usable.state(position!, botIds.flatMap((botId) => every.map((projectId) => ({ botId, projectId }))));
    const events = again.map((item) => ({ messageId: item.message.id, chatId: item.chatId, after: after(item.message), chosen: item.first.by === "user" ? item.first.id : null,
      begins: Math.max(0, Date.parse((item.run && host.steps.of(item.run.id)[0]?.at) ?? item.message.createdAt) - Date.parse(item.message.createdAt)) }));
    const said = new Set(events.map(({ messageId }) => messageId)), there = new Set(state.memories.flatMap(({ versions }) => versions.map(({ versionId }) => versionId)));
    const comes = (fact: Fact | null) => !fact || !("versionId" in fact) || there.has(fact.versionId) || usable.values([fact.versionId]).some((value) => "source" in value && value.source && said.has(value.source.messageId));
    const used: Check[] = [], questions: ManagerInputs["questions"] = [];
    for (const check of wanted) {
      const { question } = check;
      if ("forgotten" in question || !comes(check.expects)) continue;
      if ("messageId" in question && said.has(question.messageId)) {
        const { message, first } = again.find(({ message }) => message.id === question.messageId)!;
        questions.push({ check: check.id, text: message.text, projectId: first.id, messageId: message.id });
      } else {
        const projectId = "text" in question ? question.projectId : projectOf(question.messageId), found = "text" in question ? question : usable.message(question.messageId);
        if (!("text" in found) || !every.includes(projectId) || lacks(stateFor(position!, [projectId]), projectId).includes("values")) continue;
        questions.push({ check: check.id, text: found.text, projectId, botId, after: events.at(-1)!.after + followUpAfter });
      }
      used.push(check);
    }
    const inputs: ManagerInputs = {
      at: message.createdAt, state, effort, bots: [...new Map(chats.flatMap(({ bot }) => bot && "name" in bot ? [[bot.id, { id: bot.id, name: bot.name, objective: bot.objective, scope: bot.scope }]] : [])).values()], events, questions,
      chats: chats.map(({ id, chat, last }) => ({
        id, botId: chat.botId,
        messages: last.flatMap(({ id, role, createdAt }) => { const found = usable.message(id, chat); return "text" in found ? [{ id, role, text: found.text, createdAt }] : []; }),
        runs: chat.runs.flatMap((run) => run.messageId && run.startedAt < message.createdAt ? [{ messageId: run.messageId, ...placeAt(run, message.createdAt) }] : []),
      })),
    };
    const { quotedIds, otherIds } = heldBy(state);
    return { inputs, messageIds: [...new Set([row.messageId, ...inputs.chats.flatMap(({ messages }) => messages.map(({ id }) => id)), ...used.flatMap(messagesOf)])], quotedIds, otherIds: [...otherIds, ...inputs.bots.map(({ id }) => id)],
      places: again.map(({ run }) => run?.projectId ?? null) };
  }

  /** The ids of what a state holds text of: the messages that its values quote, and the values and pages themselves. */
  function heldBy({ memories, projects }: MemoryState) {
    const versions = memories.flatMap(({ versions }) => versions);
    return { quotedIds: [...new Set(versions.flatMap(({ sourceMessageId }) => sourceMessageId && host.chatOf(sourceMessageId) ? sourceMessageId : []))],
      otherIds: [...versions.map(({ versionId }) => versionId), ...projects.map(({ id, page }) => pageId(id, page.version))] };
  }

  /**
   * What a side is given to repeat what these checks ask, with the ids of what
   * it holds text of: `messageIds` of what the checks rest on, `quotedIds` of
   * the messages that values quote, `otherIds` of the rest. A check whose project is not known as it was then is left out.
   * Call it only when nothing is missing for it.
   */
  function retrieval(wanted: Check[]): { inputs: ReplayInputs; messageIds: string[]; quotedIds: string[]; otherIds: string[] } {
    const { position, at } = cutoff!, questions: ReplayQuestion[] = [], used: Check[] = [], projectIds = [project!.id, ...compared, ...lookedUp.map(({ from }) => from!)];
    const names = new Map(stateFor(position, projectIds).projects.map(({ id, name }) => [id, name]));
    const lookups = lookedUp.flatMap(({ path, toolId, projectId, from }): Lookup[] => {
      if (path === "project_read") return [{ tool: "project_read", input: { project: names.get(projectId!)! }, projectId: from! }];
      const found = usable.search(toolId!, tools);
      return "query" in found ? [{ tool: "memory_search", input: { query: found.query }, projectId: from! }] : [];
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
    const state = stateFor(position, projectIds), { quotedIds, otherIds } = heldBy(state);
    return {
      inputs: { at, botId, state, questions }, messageIds: [...new Set([row.messageId, asked!.id, ...used.flatMap(messagesOf)])],
      quotedIds, otherIds: [...otherIds, ...reads.flatMap(({ path, toolId }) => path === "memory_search" ? toolId! : [])],
    };
  }

  /**
   * Whether anything that is not said again changed what the question could
   * read before its answer, or put a question of these chats elsewhere: another
   * chat, a message from before the start whose reply or check was not over, or
   * the user's own hand. No side gets that. Call it only when nothing is missing for `manager`.
   */
  function elsewhere(): boolean {
    const { start, chats, again } = course()!, own = new Set(again.map(({ run }) => run?.id)), here = new Set(chats.flatMap(({ chat }) => chat.runs.map(({ id }) => id)));
    const changes = host.memory.changes(start.position!, cutoff!.position), isOwn = ({ runId }: (typeof changes)[number]) => runId !== null && own.has(runId);
    if (changes.some((change) => !isOwn(change) && change.placed.some((id) => here.has(id)))) return true;
    const seen = (position: number) => {
      const { projects, ...state } = stateFor(position, readIn);
      return JSON.stringify([state, projects.map(({ name, page }) => [name, page.text])]);
    };
    // Between two changes of the messages themselves nothing may change.
    const positions = changes.filter(isOwn).map(({ position }) => position), from = [start.position!, ...positions], until = [...positions.map((position) => position - 1), cutoff!.position];
    return from.some((position, index) => position < until[index] && seen(position) !== seen(until[index]));
  }

  /** What the model really did about those messages. Undefined when it is not known of each. Call it only when nothing is missing for `manager`. */
  function recording(): Recorded[] | undefined {
    const all = course()!.again.map(({ chat, message }) => recorded(host, usable, chat, message.id));
    return all.every((one) => one !== undefined) ? all : undefined;
  }

  /** Where a question was at a time. Not even the agent's own later choice may show, so its last reading before then tells, which it does unless the user had already put it elsewhere. */
  function placeAt(run: Run, at: string): Pick<Run, "projectId" | "projectBy"> {
    if (run.projectFirst && run.projectFirst.at < at) return { projectId: run.projectId ?? null, projectBy: run.projectBy };
    const first = firstPlace(run), read = host.memory.record(run.id).reads.findLast(({ path, at: then }) => path !== "check" && path !== "project_read" && then !== null && then < at);
    return !read || read.projectId === first.id ? { projectId: first.id, projectBy: first.by } : { projectId: read.projectId, projectBy: "carried" };
  }

  function projectOf(messageId: string): string | null {
    const { messages, runs } = host.chat(host.chatOf(messageId)!)!;
    return exchange({ messages, runs }, messageId).run?.projectId ?? null;
  }

  return { unusable, lacksRetrieval, lacksManager, retrieval, manager, elsewhere, recording };
}

/** What was said in a chat by the time of a question, which is the last of its own chat. */
function messagesUpTo({ messages }: Chat, asked: Message): Message[] {
  const own = messages.findIndex(({ id }) => id === asked.id);
  return own < 0 ? messages.filter(({ createdAt }) => createdAt <= asked.createdAt) : messages.slice(0, own + 1);
}

/** Where a question was put before any correction, and who settled it. */
const firstPlace = (run: Run | undefined) => run?.projectFirst ?? { id: run?.projectId ?? null, by: run?.projectBy };
/** A message of the user, and the state of memory in which its first step began, or null when that is not recorded. */
function before(host: EvaluationHost, messageId: string) {
  const chat = host.chat(host.chatOf(messageId)!)!, { run } = exchange(chat, messageId);
  return { message: chat.messages.find(({ id }) => id === messageId)!, position: (run && host.steps.of(run.id)[0]?.seq) ?? null };
}
