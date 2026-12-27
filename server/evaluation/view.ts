import type { MemoryState, StoredValue } from "../memory/index.ts";
import type { CaseRow, Cases, Revision } from "./cases.ts";
import type { Check, Expected, Fact } from "./checks.ts";
import type { Flags, Report } from "./flags.ts";
import type { EvaluationHost } from "./host.ts";
import { type CaseInputs, exchange } from "./inputs.ts";

/**
 * Why something cannot be used. "trash": its chat is in Trash. "project": the
 * user put the question in another project, and no report of the case is about that. "gone": Relay holds it no more.
 */
export type Unavailable = "trash" | "project" | "gone";

/**
 * What a replay lacks. "step": which step answered, and so what it had, is not
 * recorded. "values", "page": part of the state that it needs is not known any
 * more. "source": nobody has said which message decided the matter, or it is
 * gone. "bot": the bot's text has changed. "tools": the replies needed an app,
 * a screenshot or an app's view.
 */
export type Missing = "question" | "step" | "values" | "page" | "source" | "bot" | "tools";

/** A message of the chat, or why it cannot be read. */
export type Said = { id: string; text: string; at: string } | { id: string; unavailable: Unavailable };

/** A value with its source: the chat and message where the user said it, in `words`. Null for a hand edit, and once that chat is deleted. */
export type SeenValue = (Omit<StoredValue, "sourceConversationId" | "sourceMessageId"> & { source: { chatId: string; messageId: string } | null }) |
  { versionId: string; unavailable: Unavailable };

export interface CaseView extends CaseRow {
  /** Set when nothing of the case may be used now. The rest of it is then left out. */
  unavailable?: Unavailable;
  reports?: Report[];
  question?: Said | null;
  answer?: Said | null;
  /** What the answer was given. Nothing learned later is in it. */
  inputs?: Revision<CaseInputs>;
  /** The page as it was then; its text is null when it is not known. */
  page?: { project: string; version: number; text: string | null } | null;
  expected?: Revision<Expected>;
  /** The checks that cannot be used, because a value or message of theirs is gone. */
  unusable?: string[];
  membership?: Revision<{ set: "regression" | "unseen" }>;
  /** Every value that the inputs, the checks and the corrections name. */
  values?: SeenValue[];
  /** What each kind of replay lacks; empty when it is ready. */
  missing?: { retrieval: Missing[]; manager: Missing[] };
}

const idsOf = (facts: Array<Fact | null>) => facts.flatMap((fact) => fact && "versionId" in fact ? [fact.versionId] : []);
const factsOf = ({ expects, forbids }: Check) => [expects, ...forbids];

/** Every value that a case names. */
function valuesIn(inputs: CaseInputs | undefined, expected: Expected | undefined, reports: Report[]): string[] {
  return [...new Set([
    ...(inputs?.reads ?? []).flatMap(({ returned, included, leftOut }) => [...returned ?? [], ...included, ...Array.isArray(leftOut) ? leftOut : []]),
    ...reports.flatMap(({ moved }) => moved ? [...moved.before.versionIds, ...moved.after.versionIds] : []),
    ...idsOf((expected?.checks ?? []).flatMap(factsOf)),
  ])];
}

/** Why nothing of the case may be used now, if so: what could be read then must still be readable. */
export function blocked(host: EvaluationHost, flags: Flags, cases: Cases, row: CaseRow): Unavailable | undefined {
  if (!host.chat(row.chatId)) return "trash";
  const then = cases.latest(row.id, "inputs")?.data, run = then?.runId ? host.run(then.runId) : undefined;
  return then?.project && run?.projectFirst && (run.projectId ?? null) !== then.project.id && !flags.of(row.id).some(({ kind }) => kind === "project") ? "project" : undefined;
}

/** A case as a person reviews it, worked out anew at each read. */
export function view(host: EvaluationHost, flags: Flags, cases: Cases, row: CaseRow): CaseView {
  const unavailable = blocked(host, flags, cases, row);
  if (unavailable) return { ...row, unavailable };
  const inputs = cases.latest(row.id, "inputs"), reports = flags.of(row.id);
  const chat = host.chat(row.chatId)!, { messages } = chat, asked = exchange(chat, row.messageId);
  const said = (id: string): Said => {
    const chatId = host.chatOf(id), message = chatId === row.chatId ? messages.find((item) => item.id === id) : host.chat(chatId ?? "")?.messages.find((item) => item.id === id);
    if (!message) return { id, unavailable: chatId ? "trash" : "gone" };
    return { id, text: message.text, at: message.createdAt };
  };
  const usable = (id: string) => "text" in said(id);
  const question = asked.question ? said(asked.question.id) : null, answer = row.messageId === asked.question?.id ? null : said(row.messageId);
  if (!inputs) return { ...row, reports, question, answer };

  const expected = cases.latest(row.id, "expected"), { data } = inputs, ids = valuesIn(data, expected?.data, reports);
  const found = new Map(host.memory.values(ids).map((value) => [value.versionId, value]));
  const values = ids.map((versionId): SeenValue => {
    const value = found.get(versionId);
    if (!value) return { versionId, unavailable: "gone" };
    const { sourceConversationId: chatId, sourceMessageId: messageId, ...rest } = value;
    return { ...rest, source: chatId && messageId ? { chatId, messageId } : null };
  });
  const holds = (fact: Fact | null) => !fact || !("versionId" in fact) || found.has(fact.versionId);
  const unusable = (expected?.data.checks ?? []).filter((check) => !factsOf(check).every(holds) ||
    [check.source, "messageId" in check.question ? check.question.messageId : null].some((id) => id !== null && !usable(id))).map(({ id }) => id);

  const reader = [{ botId: chat.botId, projectId: data.project?.id ?? null }];
  const lacks = (state: MemoryState): Missing[] => state.gaps.flatMap((gap): Missing[] =>
    gap.why !== "page" ? ["values"] : gap.projectId === data.project?.id ? ["page"] : []);
  const then = data.cutoff && host.memory.stateAt(data.cutoff.position, reader);
  const own = then?.projects.find(({ id }) => id === data.project?.id);
  const both: Missing[] = question && "text" in question ? [] : ["question"];
  const source = expected?.data.source ?? null, start = source === null || !usable(source) ? undefined : before(host, source);
  /** The replies from the deciding message to the questioned one, in the chats of both. */
  const between = start === undefined ? [] : [...new Set([row.chatId, host.chatOf(source!)!])].flatMap((id) => {
    const { messages, runs, tools } = host.chat(id)!, first = start.message.createdAt, last = asked.question?.createdAt ?? "";
    const from = messages.filter(({ role, createdAt }) => role === "user" && createdAt >= first && createdAt <= last), used = new Set(runs.filter((run) => from.some((message) => message.id === run.messageId)).map((run) => run.id));
    return [...from.map((message) => !!(message.hasCapture || message.context || message.appContext)), ...tools.filter((tool) => used.has(tool.runId)).map((tool) => tool.name.startsWith("app_"))];
  });
  return {
    ...row, reports, question, answer, inputs, expected, unusable, membership: cases.latest(row.id, "membership"), values,
    page: own ? { project: own.name, version: own.page.version, text: own.page.text } : null,
    missing: {
      retrieval: [...new Set([...both, ...then ? lacks(then) : ["step" as const]])],
      manager: [...new Set([...both, ...start === undefined ? ["source" as const] : start.position === null ? ["step" as const] : lacks(host.memory.stateAt(start.position, reader)),
        ...data.bot && "changed" in data.bot ? ["bot" as const] : [], ...between.includes(true) ? ["tools" as const] : []])],
    },
  };
}

/** A message of the user, and the state of memory in which its first step began, or null when that is not recorded. */
function before(host: EvaluationHost, messageId: string) {
  const chat = host.chat(host.chatOf(messageId)!)!, { run } = exchange(chat, messageId);
  return { message: chat.messages.find(({ id }) => id === messageId)!, position: (run && host.steps.of(run.id)[0]?.seq) ?? null };
}
