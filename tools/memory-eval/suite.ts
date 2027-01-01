// Pure: the made-up suite. What each of its conversations should save and
// answer, and for each miss the first step that went wrong, from what Relay
// recorded.
import { type Check, type Kept, result, rubric, score, type Scores } from "../../server/evaluation/index.ts";
import type { AnswerReview } from "../../server/wrong-answers.ts";
import type { Evidence, Reply } from "./relay.ts";

export interface Step {
  /** By which the checks of its case name it. */
  id: string;
  text: string;
  /** A name of the case's own; a new one starts a new chat. */
  chat: string;
  /** Sent this many seconds after the last reply ended; without it, once Relay is quiet. */
  after?: number;
}

/** "saved": that its question saved what it decided, and nothing else. The others: that the reply uses what its source decided. */
export type Kind = "answer" | "challenge" | "next use" | "saved";

export interface Case {
  name: string;
  projects: string[];
  steps: Step[];
  /** Their values name a project by its name, since each run makes new ones. */
  checks: Array<Check & { kind: Kind; question: { messageId: string }; source: string; expects: Kept | null; forbids: Kept[] }>;
}

/** The first step that went wrong. "not decided": it saved something that its message did not decide. "unknown": Relay did not record what would tell. */
export type Failure = "no answer" | "not saved" | "wrong project or condition" | "not decided" | "too late" | "not given" | "used wrongly" | "unknown";

/** How one check of a case went in one run. */
export interface Checked {
  check: string;
  /** "to review": only a person can tell. */
  result: "right" | "wrong" | "to review";
  scores: Scores;
  /** Only of a wrong one. */
  failure?: Failure;
  /** More about the failure, in words for the reader of the page. */
  detail?: string;
  /** What the message saved or, for a reply, what the model was given. */
  values: Kept[];
  /** When the decision was said and saved, and when the reply's last step was given values. */
  said: string;
  saved?: string;
  given?: string;
}

const place = (project: string | null) => project ?? "no project";

export function judge(test: Case, replies: Reply[], { reviews, memories }: Evidence): Checked[] {
  // Every value there is or was.
  const values = memories.flatMap(({ project, memories }) => memories.flatMap((memory) =>
    [memory, ...memory.planned, ...memory.earlier].map((version) => ({
      projectId: project, memoryId: memory.id, key: memory.key, appliesTo: memory.appliesTo, planned: memory.planned.some((item) => item === version),
      content: version.content, versionId: version.versionId, savedAt: version.savedAt, from: version.sourceMessageId,
    }))));
  const at = (id: string) => test.steps.findIndex((step) => step.id === id);
  const reviewOf = (reply: Reply) => reviews.find((review) => review.messageId === reply.answerId);
  /** An answer of no text, as when the model ran out of tokens, completes too. */
  const answered = (reply: Reply) => reply.status === "completed" && reply.answerId !== undefined;
  /** Those that a message decided, each once. */
  const decidedAt = (step: number) => test.checks.filter(({ kind, question }) => kind === "saved" && at(question.messageId) === step).flatMap(({ expects }) => expects ?? []);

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

  return test.checks.map((check): Checked => {
    const source = at(check.source), decidedBy = replies[source], saved = values.filter((value) => value.from === decidedBy.questionId);
    const known = Array.from({ length: source }, (_, step) => decidedAt(step)).flat();
    if (check.kind === "saved") {
      const scores = score(check, { saved, known, there: null, retrieved: null, given: null, answer: answered(decidedBy) ? null : "" }, rubric);
      const { write, scope } = scores, came = result(scores, rubric.decides.saving) as Checked["result"];
      const failure = (): [Failure, string?] => {
        if (!answered(decidedBy)) return ["no answer", decidedBy.error];
        if (scope.verdict === "wrong") return ["wrong project or condition", `It saved ${listed(saved)}.`];
        if (write.why === "not decided") return ["not decided", `It saved ${listed(saved)}.`];
        return notSaved(source);
      };
      const [cause, detail] = came === "wrong" ? failure() : [];
      return { check: check.id, result: came, scores, failure: cause, detail, values: saved, said: decidedBy.startedAt, saved: saved.map(({ savedAt }) => savedAt).sort()[0] };
    }

    const reply = replies[at(check.question.messageId)], review = reviewOf(reply), expects = check.expects!;
    const givenIds = new Set(review?.given.flatMap((given) => given.memories.map((memory) => memory.versionId)));
    const times = review?.given.map((given) => given.at) ?? [];
    const lastGiven = times.length && !times.includes("not recorded") ? times.flat().sort().at(-1) : undefined;
    const given = values.filter((value) => givenIds.has(value.versionId));
    // Of each memory, what was planned and what stood when the reply was last given values.
    const there = lastGiven === undefined ? null : values.filter((value) => value.savedAt <= lastGiven && (value.planned ||
      !values.some((other) => other.memoryId === value.memoryId && !other.planned && other.savedAt > value.savedAt && other.savedAt <= lastGiven)));
    const scores = score(check, {
      saved, known, there, given: review ? given : null, retrieved: review && !review.given.some(({ leftOut }) => leftOut) ? given : null,
      inReach: ({ projectId }) => projectId === null || projectId === review?.project.name, answer: answered(reply) ? reply.text : "",
      // Its projects go by their names.
      project: expects.projectId ?? undefined,
    }, rubric);
    const right = saved.filter((value) => score({ expects, forbids: [] }, { saved: [value], there: null, retrieved: null, given: null, answer: null }, rubric).scope.verdict !== "wrong");
    const savedAt = (right.length ? right : saved).map((value) => value.savedAt).sort()[0];

    function failure(): [Failure, string?] {
      if (!answered(reply) || !review) return ["no answer", reply.error];
      if (scores["in context"].verdict === "right") return ["used wrongly"];
      if (review.given.some((given) => given.memories.some((memory) => "removed" in memory)))
        return ["unknown", "A value the model was given has been removed since."];
      if (scores.scope.verdict === "not tested") return notSaved(source);
      if (scores.scope.verdict === "wrong") return ["wrong project or condition", `It was saved only as ${listed(saved)}.`];
      const taker = values.find((value) => right.some((item) => item.memoryId === value.memoryId && item.savedAt < value.savedAt) &&
        value.from !== decidedBy.questionId && value.savedAt < reply.startedAt);
      if (taker && scores["ready in time"].verdict === "wrong") return ["wrong project or condition", `A later message replaced it with ${listed([taker])}.`];
      if (!lastGiven) return ["unknown", "This version of Relay did not record when it gave the model its values."];
      if (scores["ready in time"].verdict === "wrong") return ["too late"];
      if (review.project.name !== expects.projectId) return ["wrong project or condition", `The question was put in ${place(review.project.name)}.`];
      if (scores["in context"].verdict === "to review") return ["unknown", "Only a person can tell whether the model was given the right value."];
      return ["not given", review.given.some((given) => given.leftOut) ? "There were more values than fit." : undefined];
    }

    const came = result(scores, rubric.decides.answering) as Checked["result"], [cause, detail] = came === "wrong" ? failure() : [];
    return { check: check.id, result: came, scores, failure: cause, detail, values: given, said: decidedBy.startedAt, saved: savedAt, given: lastGiven };
  });
}

const listed = (values: Kept[]) => values.map(({ projectId, content, appliesTo }) =>
  `“${content}” in ${place(projectId)}${appliesTo ? `, only for ${appliesTo}` : ", for every case"}`).join(" and ");

/** Why a message saved nothing, from the check after its reply. */
function checkEnded(review: AnswerReview | undefined): string {
  if (!review) return "The message got no answer.";
  // Versions from before 2026-12-26 leave it out.
  if (!review.memoryChecks || review.memoryChecks === "not recorded") return "How the check after the reply ended was not recorded.";
  const check = review.memoryChecks.at(-1);
  switch (check?.outcome) {
    case undefined: return "Relay did not check the message after its reply.";
    case "saved": return "The check after the reply saved something else.";
    case "proposed": return "The check suggested a rewrite for review.";
    case "nothing": return "The check after the reply found nothing to save.";
    case "refused": return `Relay refused the save: ${check.refused?.join(" ")}`;
    case "failed": return "The check after the reply failed.";
    case "timed out": return "The check after the reply took too long.";
    case "skipped": return "Relay skipped its check, because the model had already tried to save or forget something in its reply.";
  }
}
