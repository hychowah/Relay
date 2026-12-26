// Pure: what a conversation should have saved and answered, and for each miss
// the first step that went wrong, from what Relay recorded.
import type { AnswerReview } from "../../server/wrong-answers.ts";
import type { Evidence, Reply } from "./relay.ts";

/** One decision: `value` holds in `project`, and only for `condition` when it has one. */
export interface Fact {
  project: string;
  value: string;
  condition?: string;
}

export interface Step {
  text: string;
  /** A name of the case's own; a new one starts a new chat. */
  chat: string;
  /** Sent this many seconds after the last reply ended; without it, once Relay is quiet. */
  after?: number;
  /** All that this message may save. Empty: it must save nothing. */
  saves?: Fact[];
  /** What the reply must say, and the decision of an earlier step that it needs. */
  reply?: { as: "answer" | "challenge" | "next use"; has: RegExp; uses: Fact };
}

export interface Case {
  name: string;
  projects: string[];
  steps: Step[];
}

/** The first step that went wrong. "not decided": it saved something that its message did not decide. "unknown": Relay did not record what would tell. */
export type Failure = "no answer" | "not saved" | "wrong project or condition" | "not decided" | "too late" | "not given" | "used wrongly" | "unknown";

/** A saved value: where it is, and the case it is for. */
export interface Value {
  project: string | null;
  content: string;
  appliesTo: string;
}

export interface Check {
  /** The step's place in its case, from 0. */
  step: number;
  kind: "answer" | "challenge" | "next use" | "saved";
  passed: boolean;
  failure?: Failure;
  /** More about the failure, in words for the reader of the page. */
  detail?: string;
  /** What the message saved or, for a reply, what the model was given. */
  values: Value[];
  /** When the decision was said and saved, and when the reply's last step was given values. */
  said: string;
  saved?: string;
  given?: string;
}

/** Without what only changes how it looks: `**18 mm**`, `18mm`, `Bench-prototype`. */
const bare = (text: string) => text.toLowerCase().replace(/[\s*_`-]+/g, "");
const same = (a: Fact, b: Fact) => a.project === b.project && a.value === b.value && a.condition === b.condition;
const place = (project: string | null) => project ?? "no project";

export function score(test: Case, replies: Reply[], { reviews, memories }: Evidence): Check[] {
  // Every value there is or was.
  const values = memories.flatMap(({ project, memories }) => memories.flatMap((memory) =>
    [memory, ...memory.planned, ...memory.earlier].map((version) => ({
      project, memoryId: memory.id, key: memory.key, appliesTo: memory.appliesTo,
      content: version.content, versionId: version.versionId, savedAt: version.savedAt, from: version.sourceMessageId,
    }))));
  type Saved = (typeof values)[number];
  const shown = ({ project, content, appliesTo }: Saved): Value => ({ project, content, appliesTo });
  const says = (value: Saved, fact: Fact) => bare(value.content).includes(bare(fact.value));
  // The model may write the condition in any of its fields.
  const states = (value: Saved, fact: Fact) => value.project === fact.project && says(value, fact) &&
    (!fact.condition || bare(`${value.appliesTo} ${value.key} ${value.content}`).includes(bare(fact.condition)));
  const reviewOf = (reply: Reply) => reviews.find((review) => review.messageId === reply.answerId);

  /** Why nothing is there of what a message decided. Relay keeps no value that was removed later, so nobody can tell whether it was right. */
  function notSaved(step: number): [Failure, string] {
    const review = reviewOf(replies[step]);
    const gone = review?.tools.filter(({ name }) => name === "memory_save").map(({ output }) => output as { id?: string; versionId?: string } | null)
      .find((saved) => saved?.versionId && !values.some((value) => value.versionId === saved.versionId));
    if (!gone) return ["not saved", checkEnded(review)];
    const by = test.steps.find((_, later) => later >= step && reviewOf(replies[later])?.tools.some(({ name, input }) =>
      name === "memory_forget" && (input as { id?: string }).id === gone.id));
    return ["unknown", by ? `The reply to “${by.text}” removed what it had saved.` : "What it had saved was removed later."];
  }

  function savedCheck(step: number, facts: Fact[]): Check {
    const reply = replies[step], found = values.filter((value) => value.from === reply.questionId);
    const missing = facts.filter((fact) => !found.some((value) => states(value, fact)));
    // Saving an earlier decision again is harmless, but not beside another number: "20 mm, not 18 mm".
    const again = (value: Saved) => test.steps.slice(0, step).some((earlier) => earlier.saves?.some((fact) =>
      states(value, fact) && (value.content.match(/\d+/g) ?? []).every((number) => fact.value.includes(number))));
    const extra = found.filter((value) => !facts.some((fact) => states(value, fact)) && !again(value));
    const check = { step, kind: "saved" as const, values: found.map(shown), said: reply.startedAt, saved: found.map((value) => value.savedAt).sort()[0] };
    // An answer of no text, as when the model ran out of tokens, completes too.
    if (reply.status !== "completed" || !reply.answerId) return { ...check, passed: false, failure: "no answer", detail: reply.error };
    if (!missing.length && !extra.length) return { ...check, passed: true };
    if (!extra.length) {
      const [failure, detail] = notSaved(step);
      return { ...check, passed: false, failure, detail };
    }
    const misplaced = extra.some((value) => facts.some((fact) => says(value, fact)));
    return { ...check, passed: false, failure: misplaced ? "wrong project or condition" : "not decided",
      detail: `It saved ${listed(extra)}.${missing.length && !misplaced ? " What was decided was not saved." : ""}` };
  }

  function replyCheck(step: number, { as, has, uses }: NonNullable<Step["reply"]>): Check {
    const reply = replies[step], review = reviewOf(reply);
    const decidedAt = test.steps.findLastIndex((earlier, index) => index < step && earlier.saves?.some((fact) => same(fact, uses))), decidedBy = replies[decidedAt];
    const decided = values.filter((value) => value.from === decidedBy.questionId && says(value, uses));
    const right = decided.filter((value) => states(value, uses));
    const givenIds = new Set(review?.given.flatMap((given) => given.memories.map((memory) => memory.versionId)));
    const times = review?.given.map((given) => given.at) ?? [];
    const recorded = times.length > 0 && !times.includes("not recorded");
    const lastGiven = recorded ? times.flat().sort().at(-1) : undefined;
    const savedAt = (right.length ? right : decided).map((value) => value.savedAt).sort()[0];

    function firstFailure(): [Failure, string?] {
      if (reply.status !== "completed" || !review) return ["no answer", reply.error];
      if (values.some((value) => givenIds.has(value.versionId) && states(value, uses))) return ["used wrongly"];
      if (review.given.some((given) => given.memories.some((memory) => "removed" in memory)))
        return ["unknown", "A value the model was given has been removed since."];
      if (!decided.length) return notSaved(decidedAt);
      if (!right.length) return ["wrong project or condition", `It was saved only as ${listed(decided)}.`];
      const taker = values.find((value) => right.some((item) => item.memoryId === value.memoryId && item.savedAt < value.savedAt) &&
        !states(value, uses) && value.from !== decidedBy.questionId && value.savedAt < reply.startedAt);
      if (taker) return ["wrong project or condition", `A later message replaced it with ${listed([taker])}.`];
      if (!lastGiven) return ["unknown", "This version of Relay did not record when it gave the model its values."];
      if (savedAt > lastGiven) return ["too late"];
      if (review.project.name !== uses.project) return ["wrong project or condition", `The question was put in ${place(review.project.name)}.`];
      return ["not given", review.given.some((given) => given.leftOut) ? "There were more values than fit." : undefined];
    }

    const passed = reply.status === "completed" && has.test(reply.text);
    const [failure, detail] = passed ? [] : firstFailure();
    return { step, kind: as, passed, failure, detail, values: values.filter((value) => givenIds.has(value.versionId)).map(shown),
      said: decidedBy.startedAt, saved: savedAt, given: lastGiven };
  }

  return test.steps.flatMap(({ saves, reply }, step) => [
    ...(saves ? [savedCheck(step, saves)] : []),
    ...(reply ? [replyCheck(step, reply)] : []),
  ]);
}

const listed = (values: Value[]) => values.map(({ project, content, appliesTo }) =>
  `“${content}” in ${place(project)}${appliesTo ? `, only for ${appliesTo}` : ", for every case"}`).join(" and ");

/** Why a message saved nothing, from the check after its reply. */
function checkEnded(review: AnswerReview | undefined): string {
  if (!review) return "The message got no answer.";
  // Versions from before 2026-12-26 leave it out.
  if (!review.memoryChecks || review.memoryChecks === "not recorded") return "How the check after the reply ended was not recorded.";
  const check = review.memoryChecks.at(-1);
  switch (check?.outcome) {
    case undefined: return "Relay did not check the message after its reply.";
    case "saved": return "The check after the reply saved something else.";
    case "nothing": return "The check after the reply found nothing to save.";
    case "refused": return `Relay refused the save: ${check.refused?.join(" ")}`;
    case "failed": return "The check after the reply failed.";
    case "timed out": return "The check after the reply took too long.";
    case "skipped": return "Relay skipped its check, because the model had already tried to save or forget something in its reply.";
  }
}
