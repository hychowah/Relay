import type { MemoryState } from "../memory/index.ts";
import type { CaseRow, Cases, Revision } from "./cases.ts";
import { type Check, type Expected, type Fact, messagesOf } from "./checks.ts";
import type { Flags, Report } from "./flags.ts";
import type { EvaluationHost } from "./host.ts";
import { type CaseInputs, exchange } from "./inputs.ts";
import type { Said, SeenValue, Unavailable, Usable } from "./usable.ts";

/**
 * What a replay lacks. "question", "search", "messages": the question, a search
 * that the model made or a message to send again says something forgotten. "step": which step answered, and so what it had, is not
 * recorded. "values", "page": part of the state that it needs is not known any
 * more. "source": nobody has said which message decided the matter, or it is
 * gone. "bot": the bot's text has changed. "tools": the replies needed an app,
 * a screenshot or an app's view.
 */
export type Missing = "question" | "search" | "messages" | "step" | "values" | "page" | "source" | "bot" | "tools";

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
  /** What an edit of the checks must name. */
  version?: string;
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
export function valuesIn(inputs: CaseInputs | undefined, expected: Expected | undefined, reports: Report[]): string[] {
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
export function view(host: EvaluationHost, flags: Flags, cases: Cases, usable: Usable, row: CaseRow): CaseView {
  const unavailable = blocked(host, flags, cases, row);
  if (unavailable) return { ...row, unavailable };
  const inputs = cases.latest(row.id, "inputs"), reports = flags.of(row.id);
  // The host reads the chat anew each time it is asked for one of these.
  const chat = host.chat(row.chatId)!, { botId, messages, runs } = chat, asked = exchange({ messages, runs }, row.messageId);
  const said = (id: string) => usable.message(id, { messages, runs }), readable = (id: string) => "text" in said(id);
  const question = asked.question ? said(asked.question.id) : null, answer = row.messageId === asked.question?.id ? null : said(row.messageId);
  if (!inputs) return { ...row, reports, question, answer };

  const expected = cases.latest(row.id, "expected"), { data } = inputs, ids = valuesIn(data, expected?.data, reports);
  const values = usable.values(ids), found = new Set(values.flatMap((value) => "unavailable" in value ? [] : value.versionId));
  const holds = (fact: Fact | null) => !fact || "content" in fact || "versionId" in fact && found.has(fact.versionId);
  const unusable = (expected?.data.checks ?? []).filter((check) => "forgotten" in check.question || !factsOf(check).every(holds) ||
    !messagesOf(check).every(readable)).map(({ id }) => id);

  const reader = [{ botId, projectId: data.project?.id ?? null }];
  const lacks = (state: MemoryState): Missing[] => state.gaps.flatMap((gap) => gap.why !== "page" ? ["values"] : gap.projectId === data.project?.id ? ["page"] : []);
  const then = data.cutoff && usable.state(data.cutoff.position, reader);
  const tools = data.reads.some(({ toolId }) => toolId) ? chat.tools : [];
  const own = then?.projects.find(({ id }) => id === data.project?.id);
  const both: Missing[] = question && "text" in question ? [] : ["question"];
  const source = expected?.data.source ?? null, start = source === null || !readable(source) ? undefined : before(host, source);
  /** The messages from the deciding one to the question, in the chats of both. */
  const again = start === undefined ? [] : [...new Set([row.chatId, host.chatOf(source!)!])].flatMap((id) => {
    const { messages, runs, tools } = host.chat(id)!, last = asked.question?.createdAt ?? "";
    return messages.filter(({ role, createdAt }) => role === "user" && createdAt >= start.message.createdAt && createdAt <= last).map((message) => {
      const run = runs.find(({ messageId }) => messageId === message.id);
      return { message, readable: "text" in usable.message(message.id, { messages, runs }), outside: !!(message.hasCapture || message.context || message.appContext) || tools.some((tool) => tool.runId === run?.id && tool.name.startsWith("app_")) };
    });
  });
  return {
    ...row, reports, question, answer, inputs, expected, version: expected && usable.version(expected.revision), unusable, membership: cases.latest(row.id, "membership"), values,
    page: own ? { project: own.name, version: own.page.version, text: own.page.text } : null,
    missing: {
      retrieval: [...new Set([...both, ...data.reads.some(({ toolId }) => toolId && "unavailable" in usable.search(toolId, tools)) ? ["search" as const] : [], ...then ? lacks(then) : ["step" as const]])],
      manager: [...new Set([...both, ...start === undefined ? ["source" as const] : start.position === null ? ["step" as const] : lacks(usable.state(start.position, reader)),
        ...data.bot && "changed" in data.bot ? ["bot" as const] : [], ...again.some(({ outside }) => outside) ? ["tools" as const] : [],
        ...again.some(({ message, readable }) => message.id !== asked.question?.id && !readable) ? ["messages" as const] : []])],
    },
  };
}

/** A message of the user, and the state of memory in which its first step began, or null when that is not recorded. */
function before(host: EvaluationHost, messageId: string) {
  const chat = host.chat(host.chatOf(messageId)!)!, { run } = exchange(chat, messageId);
  return { message: chat.messages.find(({ id }) => id === messageId)!, position: (run && host.steps.of(run.id)[0]?.seq) ?? null };
}
