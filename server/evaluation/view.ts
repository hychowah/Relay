import type { CaseRow, Cases, Revision } from "./cases.ts";
import { type Expected, messagesOf } from "./checks.ts";
import type { Flags, Report } from "./flags.ts";
import type { EvaluationHost } from "./host.ts";
import { type CaseInputs, exchange } from "./inputs.ts";
import { lacksMessages } from "./manager.ts";
import { idsOf, type Missing, pastOf } from "./replay.ts";
import { lacksLookups } from "./retrieval.ts";
import type { Said, Searched, SeenValue, Unavailable, Usable } from "./usable.ts";

/** A message with the chat it is in, unless it is gone. */
export type Placed = Said & { chatId?: string };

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
  /** The message that decided the matter, and those that the checks name. */
  messages?: Placed[];
  /** What the model searched memory for, by the ids of its calls in `inputs`. */
  searches?: Searched[];
  /** What each kind of replay lacks; empty when it is ready. */
  missing?: { retrieval: Missing[]; manager: Missing[] };
}

/** Every value that a case names. */
export function valuesIn(inputs: CaseInputs | undefined, expected: Expected | undefined, reports: Report[]): string[] {
  return [...new Set([
    ...(inputs?.reads ?? []).flatMap(({ returned, included, leftOut }) => [...returned ?? [], ...included, ...Array.isArray(leftOut) ? leftOut : []]),
    ...reports.flatMap(({ moved }) => moved ? [...moved.before.versionIds, ...moved.after.versionIds] : []),
    ...idsOf(expected?.checks ?? []),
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
  const chat = host.chat(row.chatId)!, { botId, messages, runs } = chat, asked = exchange({ messages, runs }, row.messageId);
  const said = (id: string) => usable.message(id, { messages, runs });
  const question = asked.question ? said(asked.question.id) : null, answer = row.messageId === asked.question?.id ? null : said(row.messageId);
  if (!inputs) return { ...row, reports, question, answer };

  const expected = cases.latest(row.id, "expected"), { data } = inputs, own = data.project?.id;
  const past = pastOf(host, usable, row, data, expected?.data);
  const named = [...new Set([expected?.data.source ?? [], ...(expected?.data.checks ?? []).map(messagesOf)].flat())];
  const searches = data.reads.flatMap(({ path, toolId }) => path === "memory_search" && toolId ? toolId : []), tools = searches.length ? chat.tools : [];
  const then = data.cutoff && own ? usable.state(data.cutoff.position, [{ botId, projectId: own }]).projects.find(({ id }) => id === own) : undefined;
  return {
    ...row, reports, question, answer, inputs, expected, version: expected && usable.version(expected.revision), unusable: past.unusable, membership: cases.latest(row.id, "membership"),
    values: usable.values(valuesIn(data, expected?.data, reports)),
    messages: named.map((id) => ({ ...said(id), chatId: host.chatOf(id) })), searches: searches.map((id) => usable.search(id, tools)),
    page: then ? { project: then.name, version: then.page.version, text: then.page.text } : null,
    missing: { retrieval: lacksLookups(past), manager: lacksMessages(past) },
  };
}
