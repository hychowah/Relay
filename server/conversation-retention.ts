import type { Hono } from "hono";
import type { Store } from "./store.ts";
import type { StoredCategory } from "./stored-data.ts";

/** Pinning: a pinned conversation is never auto-cleaned or cleared, and is listed first. */
export function addConversationPins(app: Hono, store: Store) {
  app.put("/api/conversations/:id/pinned", async (c) => {
    const id = c.req.param("id");
    const { pinned } = await c.req.json() as Record<string, unknown>;
    if (typeof pinned !== "boolean") return c.json({ error: "Say whether the conversation is pinned." }, 400);
    if (!store.conversation(id)) return c.json({ error: "Conversation not found." }, 404);
    store.setPinned(id, pinned);
    return c.body(null, 204);
  });
}

/**
 * Conversations as Stored data. Its items leave out pinned conversations,
 * those that a test case needs, and those already in Trash. Forgetting one marks it past restoring, and [purge]
 * then deletes its agent session and records, retrying while the agent is
 * unavailable. One with a running reply stays until a later clean.
 */
export const conversationsData = (store: Store, purge: () => void): StoredCategory => ({
  id: "conversations",
  name: "Conversations",
  description: "Chats with the agent, with their screenshots and copied images. Auto-clean deletes them "
    + "for good, counting age from the last message; pinned conversations, and those that a test case needs, are always kept.",
  defaultDays: null,
  countLimit: true,
  items: () => store.conversationItems(),
  forget: (ids) => {
    for (const id of ids) store.discardConversation(id);
    purge();
  },
});
