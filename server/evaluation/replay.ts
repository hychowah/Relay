import type { Bot, Message, Run } from "../../shared/types.ts";
import type { MemoryState } from "../memory/index.ts";
import type { CaseRow } from "./cases.ts";
import { type Check, type Expected, type Fact, messagesOf } from "./checks.ts";
import type { EvaluationHost } from "./host.ts";
import { type CaseInputs, exchange } from "./inputs.ts";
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

/** A value that a side found: by its id or, when the state had none of that id, as the side has it. What is left out of that is not known. */
export type Found = { versionId: string } | { key: string; content: string; projectId?: string | null; appliesTo?: string };

/**
 * What the model would have had of memory for a question: each reading, in
 * order, with what it gave. It holds no text: a value is told by its place in
 * the `given` of the answer, from 0.
 */
export interface Had<Value = number> {
  readings: Array<{ by: "context" | Lookup["tool"]; given: Value[] }>;
  /** The length of all of it. What was given twice counts twice. */
  characters: number;
  /** How long memory really took to give it, though the time of a replay stands still. */
  ms: number;
}

/** What a side sends back for one question. */
export interface ReplayAnswer {
  check: string;
  retrieved: Found[];
  /** Of that, what the model would have been given. */
  given: Found[];
  /** Only where lookups are repeated, and not in a result from before 2026-12-29. */
  had?: Had;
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

/** What of a case can still be read for a replay, whichever way it is tried. Its chat must be readable. */
export function pastOf(host: EvaluationHost, usable: Usable, row: CaseRow, inputs: CaseInputs, expected: Expected | undefined) {
  // The host reads the chat anew each time it is asked for one of these.
  const chat = host.chat(row.chatId)!, { botId, messages, runs } = chat, asked = exchange({ messages, runs }, row.messageId).question;
  const said = (id: string) => usable.message(id, { messages, runs }), readable = (id: string) => "text" in said(id), checks = expected?.checks ?? [];

  const found = new Set(usable.values(idsOf(checks)).flatMap((value) => "unavailable" in value ? [] : value.versionId));
  const holds = (fact: Fact | null) => !fact || "content" in fact || "versionId" in fact && found.has(fact.versionId);

  return {
    host, usable, row, inputs, expected, botId, asked, said,
    /** Checks that cannot be used, because a value or message of theirs is gone. */
    unusable: checks.filter((check) => "forgotten" in check.question || !factsOf(check).every(holds) || !messagesOf(check).every(readable)).map(({ id }) => id),
    lacksQuestion: (asked && readable(asked.id) ? [] : ["question"]) as Missing[],
    /** Memory at a position, for a question of this chat in these projects. */
    stateFor: (position: number, projectIds: Array<string | null>) => usable.state(position, [...new Set(projectIds)].map((projectId) => ({ botId, projectId }))),
    /** Where the question of another message is now. */
    projectOf(messageId: string): string | null {
      const { messages, runs } = host.chat(host.chatOf(messageId)!)!;
      return exchange({ messages, runs }, messageId).run?.projectId ?? null;
    },
    /** The ids of what a state holds text of: the messages that its values quote, and the values and pages themselves. */
    heldBy({ memories, projects }: MemoryState) {
      const versions = memories.flatMap(({ versions }) => versions);
      return { quotedIds: [...new Set(versions.flatMap(({ sourceMessageId }) => sourceMessageId && host.chatOf(sourceMessageId) ? sourceMessageId : []))],
        otherIds: [...versions.map(({ versionId }) => versionId), ...projects.map(({ id, page }) => pageId(id, page.version))] };
    },
  };
}
export type Past = ReturnType<typeof pastOf>;

/** What is not known any more of what a reader could see then. */
export const lacksIn = ({ gaps }: MemoryState, projectId: string | null): Missing[] => gaps.flatMap((gap) => gap.why !== "page" ? ["values"] : gap.projectId === projectId ? ["page"] : []);
