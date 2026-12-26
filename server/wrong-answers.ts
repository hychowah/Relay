import type { Hono } from "hono";
import type { Store } from "./store.ts";

/**
 * "This was wrong": a mark on an answer, by the user or the agent. The review
 * list gives what Relay recorded for each, to find the first step that failed:
 * what was saved, given, searched and read.
 */
export function addWrongAnswers(app: Hono, store: Store) {
  /** The page as a step was given it, not as it is now. A version that Relay has no copy of has only its number. */
  const pageGiven = (projectId: string | null | undefined, version: number | null) => {
    if (!projectId || version === null) return null;
    const text = store.projects.pageAt(projectId, version);
    return text === undefined ? { version, removed: true } : { version, text };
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
    return wrongAnswers.map((mark) => {
      const at = messages.findIndex((message) => message.id === mark.messageId);
      const question = messages.slice(0, at).findLast((message) => message.role === "user");
      const run = runs.find((item) => item.messageId ? item.messageId === question?.id : item.startedAt === question?.createdAt);
      return {
        ...mark, conversationId: id, conversationTitle: title, question: question?.text, answer: messages[at].text,
        // Nothing here means Relay did not record it, not that the model was given nothing.
        given: run ? store.memory.given(run.id).map(({ pageVersion, ...step }) => ({ ...step, page: pageGiven(run.projectId, pageVersion) })) : [],
        project: run?.projectId ? store.projects.get(run.projectId)!.name : null,
        tools: tools.filter((tool) => tool.runId === run?.id).map(({ name, input, output }) => ({ name, input, output })),
      };
    });
  }).sort((a, b) => b.at.localeCompare(a.at))));
}
