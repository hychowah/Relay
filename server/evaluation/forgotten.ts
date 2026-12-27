import type { StoredValue } from "../memory/index.ts";
import { mentioning } from "./broad-match.ts";
import type { Cases } from "./cases.ts";
import type { Check, Fact } from "./checks.ts";
import type { Flags } from "./flags.ts";
import type { Comparisons } from "./comparisons.ts";
import type { EvaluationHost } from "./host.ts";
import type { Usable } from "./usable.ts";

const gone = { forgotten: true } as const;

/**
 * The reach of a forget. Its words go out of all text that evaluation holds
 * itself: notes, checks and the copy of a bot's text, and each result of a comparison that used them goes whole. What says them elsewhere
 * can no longer be used (`usable.ts`). It is found by its words. The same said
 * in other words is seen only in a case that is about the value: all that a
 * person wrote there goes.
 */
export function forget(host: EvaluationHost, usable: Usable, flags: Flags, cases: Cases, comparisons: Comparisons, values: StoredValue[]) {
  const ids = new Set(values.map(({ versionId }) => versionId)), says = mentioning(values);
  const reached = usable.forget(values, says);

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
  comparisons.forget(ids, reached, says);
  flags.clearNotes((note, caseId) => about.has(caseId ?? "") || says(note));
  // The agent's note stands in the record of its call too.
  host.rewriteTools(["answer_wrong"], (record) => {
    const input = record.input as { note?: string }, output = record.output as { note?: string; messageId?: string } | null;
    return answers.has(output?.messageId ?? "") || says(`${input.note ?? ""}\n${output?.note ?? ""}`) ? { ...record, input: { ...input, note: "" }, output: output && { ...output, note: "" } } : record;
  });
  host.erased();
}
