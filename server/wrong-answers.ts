import type { Hono } from "hono";
import type { MemoryCheck, Run, WrongAnswer } from "../shared/types.ts";
import type { MemoryRead } from "./memory/index.ts";
import type { Store } from "./store.ts";

/** Steps in a row that gave the model the same. */
interface GivenSteps extends Pick<MemoryRead, "memories" | "characters" | "page"> {
  model: string;
  steps: number;
  /** The time of each. */
  at: string[] | "not recorded";
  /** How many memories did not fit. */
  leftOut: number;
}

/**
 * What Relay recorded about one answer. "not recorded" means that nobody can
 * tell: the run is from before Relay kept it, or its check is not over yet.
 */
export interface AnswerReview extends WrongAnswer {
  conversationId: string;
  conversationTitle: string;
  question?: string;
  answer: string;
  /** What the steps and `project_read` gave the model, in order. Steps in a row that gave the same are one. None: Relay did not record it. */
  given: GivenSteps[];
  /** Each check of the question for something to remember. A run that did not complete gets none after its reply. */
  memoryChecks: MemoryCheck[] | "not recorded";
  project: { name: string | null; by?: Run["projectBy"]; first?: { name: string | null; by?: Run["projectBy"] } };
  tools: Array<{ name: string; input: unknown; output: unknown }>;
}

/**
 * "This was wrong": a mark on an answer, by the user or the agent. The review
 * list gives what Relay recorded for each, to find the first step that failed:
 * what was saved, given, searched and read.
 */
export function addWrongAnswers(app: Hono, store: Store) {
  const nameOf = (projectId: string | null | undefined) => projectId ? store.memory.projectName(projectId)! : null;
  function givenIn(reads: MemoryRead[]): GivenSteps[] {
    const groups: Array<GivenSteps & { same: string }> = [];
    // A search's result is in its tool record, and the check comes after the answer.
    for (const { path, releaseId, model, memories, leftOut, characters, page, at } of reads) if (path !== "memory_search" && path !== "check") {
      const step = { model: store.releases.manifest(releaseId)?.model ?? model ?? "not recorded", memories, characters, page,
        leftOut: typeof leftOut === "number" ? leftOut : leftOut.length };
      const same = JSON.stringify(step), last = groups.at(-1);
      if (last?.same !== same) groups.push({ ...step, steps: 1, at: at === null ? "not recorded" : [at], same });
      else {
        last.steps++;
        last.at = at === null || last.at === "not recorded" ? "not recorded" : [...last.at, at];
      }
    }
    return groups.map(({ same: _, ...group }) => group);
  }
  const route = "/api/conversations/:id/messages/:messageId/wrong";
  app.put(route, async (c) => {
    const { note } = await c.req.json() as Record<string, unknown>;
    const mark = store.conversation(c.req.param("id")) &&
      store.evaluation.flag(c.req.param("id"), c.req.param("messageId"), "user", typeof note === "string" ? note.trim().slice(0, 1000) : "");
    return mark ? c.json(mark) : c.json({ error: "Answer not found." }, 404);
  });
  app.delete(route, (c) => {
    store.evaluation.unflag(c.req.param("id"), c.req.param("messageId"));
    return c.body(null, 204);
  });
  app.get("/api/wrong-answers", (c) => c.json(store.conversations().flatMap(({ id, title }) => {
    const { messages, runs, tools, wrongAnswers } = store.snapshot(id)!;
    const questionOf = (answer: string) => messages.slice(0, messages.findIndex((message) => message.id === answer)).findLast((message) => message.role === "user");
    const runOf = (answer: string) => {
      const question = questionOf(answer);
      return runs.find((item) => item.messageId ? item.messageId === question?.id : item.startedAt === question?.createdAt);
    };
    // An answer in a project the user corrected is here too, marked or not.
    const marked = new Set(wrongAnswers.map((mark) => runOf(mark.messageId)?.id));
    const corrected = runs.filter((run) => run.projectFirst && !marked.has(run.id)).flatMap((run) => {
      const answer = messages.findLast((message) => message.role === "assistant" && questionOf(message.id)?.id === run.messageId);
      return answer ? [{ messageId: answer.id, by: "user" as const, note: "Wrong project", at: run.projectFirst!.at }] : [];
    });
    return [...wrongAnswers, ...corrected].map((mark): AnswerReview => {
      const run = runOf(mark.messageId);
      return {
        ...mark, conversationId: id, conversationTitle: title, question: questionOf(mark.messageId)?.text,
        answer: messages.find((message) => message.id === mark.messageId)!.text,
        given: run ? givenIn(store.memory.record(run.id).reads) : [],
        memoryChecks: run?.memoryChecks ?? (run && run.status !== "completed" ? [] : "not recorded"),
        project: { name: nameOf(run?.projectId), by: run?.projectBy,
          ...(run?.projectFirst ? { first: { name: nameOf(run.projectFirst.id), by: run.projectFirst.by } } : {}) },
        tools: tools.filter((tool) => tool.runId === run?.id).map(({ name, input, output }) => ({ name, input, output })),
      };
    });
  }).sort((a, b) => b.at.localeCompare(a.at))));
}
