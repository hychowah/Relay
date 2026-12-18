import type { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import type { Memory } from "../shared/types.ts";
import type { Store } from "./store.ts";

const required = (value: unknown, name: string): string => {
  if (typeof value !== "string" || !value.trim()) throw new HTTPException(400, { message: `${name} is required.` });
  return value;
};

/** The user's own memory routes: list, add, correct and forget. A user's save locks its key against the agent. */
export function addMemories(app: Hono, store: Store) {
  app.get("/api/memories", (c) => c.json(store.memories(c.req.query("botId") || null)));
  app.post("/api/memories", async (c) => {
    const body = await c.req.json();
    if (body.botId && !store.bot(body.botId)) throw new HTTPException(404, { message: "Bot not found." });
    return c.json(store.saveMemory({ botId: body.botId || null, key: required(body.key, "Name").slice(0, 100),
      content: required(body.content, "Memory").slice(0, 2000) }), 201);
  });
  app.post("/api/memories/:id", async (c) => {
    const body = await c.req.json();
    const memory = [null, ...store.bots().map((bot) => bot.id)]
      .flatMap((botId) => store.memories(botId)).find((item) => item.id === c.req.param("id"));
    if (!memory) throw new HTTPException(404, { message: "Memory not found." });
    return c.json(store.saveMemory({ ...memory, content: required(body.content, "Memory").slice(0, 2000) }, memory.id));
  });
  app.delete("/api/memories/:id", (c) => {
    store.forgetMemory(c.req.param("id"));
    return c.json({ forgotten: true });
  });
}

/**
 * The agent's side of memory. Every save the agent makes goes through `save`,
 * so the scope rule and the store's guards (user-edited and forgotten keys are
 * locked; a source user message is required) apply the same way to each.
 */
export function agentMemories(store: Store) {
  /** Memories this conversation can see whose key and text hold every word of `query`, newest first. */
  function find(conversationId: string, query = ""): Memory[] {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    return store.visibleMemories(conversationId)
      .filter((memory) => words.every((word) => `${memory.key} ${memory.content}`.toLowerCase().includes(word)))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  return {
    find,

    /** The newest memories that fit the 6,000 characters the model is shown each step. */
    shown(conversationId: string): Memory[] {
      let remaining = 6000;
      return find(conversationId).filter((memory) => {
        const size = memory.key.length + memory.content.length;
        if (size > remaining) return false;
        remaining -= size;
        return true;
      });
    },

    /** Saves a shared preference, or a decision for this conversation's bot, citing the user message it came from. */
    save(conversationId: string, sourceMessageId: string, input: Record<string, unknown>): Memory {
      const botId = store.conversation(conversationId)!.botId;
      if (!["shared", "bot"].includes(String(input.scope)) || (input.scope === "bot" && !botId))
        throw new Error("Choose shared preferences or the current bot's memory.");
      return store.saveMemory({
        botId: input.scope === "bot" ? botId : null,
        key: required(input.key, "key").slice(0, 100),
        content: required(input.content, "content").slice(0, 2000),
        sourceConversationId: conversationId, sourceMessageId,
      }, undefined, true);
    },
  };
}
