import type { Hono } from "hono";
import type { Store } from "./store.ts";

/**
 * "This was wrong": a mark on an answer, by the user or the agent. The review
 * list gives what Relay recorded for each, to find the first step that failed:
 * what was saved, given, searched and read.
 */
export function addWrongAnswers(app: Hono, store: Store) {
  const nameOf = (projectId: string | null | undefined) => projectId ? store.projects.get(projectId)!.name : null;
  /** The page as a step was given it, not as it is now. A version that Relay has no copy of has only its number. */
  const pageGiven = (projectId: string | null | undefined, version: number | null) => {
    if (!projectId || version === null) return null;
    const text = store.projects.pageAt(projectId, version);
    return { project: nameOf(projectId), version, ...(text === undefined ? { removed: true } : { text }) };
  };
  const route = "/api/conversations/:id/messages/:messageId/wrong";
  app.put(route, async (c) => {
    const { note } = await c.req.json() as Record<string, unknown>;
    const mark = store.conversation(c.req.param("id")) &&
      store.markWrong(c.req.param("id"), c.req.param("messageId"), "user", typeof note === "string" ? note.trim().slice(0, 1000) : "");
    return mark ? c.json(mark) : c.json({ error: "Answer not found." }, 404);
  });
  app.delete(route, (c) => {
    store.unmarkWrong(c.req.param("id"), c.req.param("messageId"));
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
    return [...wrongAnswers, ...corrected].map((mark) => {
      const run = runOf(mark.messageId);
      return {
        ...mark, conversationId: id, conversationTitle: title, question: questionOf(mark.messageId)?.text,
        answer: messages.find((message) => message.id === mark.messageId)!.text,
        // Nothing here means Relay did not record it, not that the model was given nothing.
        // An older step has no project of its own: it was in the run's, as it was before any correction.
        given: run ? store.memory.given(run.id).map(({ pageVersion, projectId, ...step }) =>
          ({ ...step, page: pageGiven(projectId ?? (run.projectFirst ? run.projectFirst.id : run.projectId), pageVersion) })) : [],
        project: { name: nameOf(run?.projectId), by: run?.projectBy,
          ...(run?.projectFirst ? { first: { name: nameOf(run.projectFirst.id), by: run.projectFirst.by } } : {}) },
        tools: tools.filter((tool) => tool.runId === run?.id).map(({ name, input, output }) => ({ name, input, output })),
      };
    });
  }).sort((a, b) => b.at.localeCompare(a.at))));
}
