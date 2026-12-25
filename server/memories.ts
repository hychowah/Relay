import type { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import type { Memory } from "../shared/types.ts";
import type { SavedRun, Store } from "./store.ts";
import { searchWords } from "./word-search.ts";

const required = (value: unknown, name: string): string => {
  if (typeof value !== "string" || !value.trim()) throw new HTTPException(400, { message: `${name} is required.` });
  return value;
};

/** The user's own memory routes: list, add, correct and forget. A user's save locks its key against the agent. */
export function addMemories(app: Hono, store: Store) {
  app.get("/api/memories", (c) => c.json(store.memory.list(c.req.query("botId") || null)));
  app.post("/api/memories", async (c) => {
    const body = await c.req.json();
    if (body.botId && !store.bot(body.botId)) throw new HTTPException(404, { message: "Bot not found." });
    return c.json(store.memory.save({ botId: body.botId || null, key: required(body.key, "Name").slice(0, 100),
      content: required(body.content, "Memory").slice(0, 2000) }), 201);
  });
  app.post("/api/memories/:id", async (c) => {
    const body = await c.req.json();
    const memory = [null, ...store.bots().map((bot) => bot.id)]
      .flatMap((botId) => store.memory.list(botId)).find((item) => item.id === c.req.param("id"));
    if (!memory) throw new HTTPException(404, { message: "Memory not found." });
    return c.json(store.memory.save({ ...memory, content: required(body.content, "Memory").slice(0, 2000) }, memory.id));
  });
  app.delete("/api/memories/:id", (c) => {
    store.memory.forget(c.req.param("id"));
    return c.json({ forgotten: true });
  });
}

/** Keys compare as the store keeps them: trimmed, lowercase, single spaces. */
const plain = (text: string) => text.trim().toLowerCase().replace(/\s+/g, " ");

function checkPrompt(message: string, bot: { name: string; objective: string } | undefined, saved: Memory[]) {
  return `<relay_memory_check>
Decide what a personal assistant should remember about its user from the one message below.
Save only what will still be true next time and will change later answers:
- a lasting preference ("I prefer", "always", "never", "from now on", "stop doing"): scope shared
- a correction about something that will come up again: reuse that saved memory's key
- a choice the bot should keep for its task: scope bot, only when a bot is named
- a fact about the user or their setup that will change later answers: scope shared
Do not save one-off requests ("just this time"), questions, app content that changes, secrets or passwords, or anything already saved. Most messages hold nothing to save.

Bot: ${bot ? `${bot.name}: ${bot.objective}` : "none"}
Saved memories (key: content):
${saved.map((memory) => `- ${memory.key}: ${memory.content}`).join("\n") || "none"}

<user_message>
${message}
</user_message>

Answer with JSON only, in this shape, with the user's exact words as evidence:
{"memories":[{"scope":"shared","key":"short stable key","content":"one short sentence","evidence":"exact words from the user message"}]}
Answer {"memories":[]} when there is nothing to save.
</relay_memory_check>`;
}

/**
 * What the check may save from `reply`: at most three entries, each with a
 * scope, key, content and evidence quoted from `said`, leaving out what is
 * already saved word for word. Any other answer proposes nothing.
 */
function proposals(reply: string, said: string, saved: Memory[]): Array<Record<string, string>> {
  let list: unknown;
  try { list = JSON.parse(reply.slice(reply.indexOf("{"), reply.lastIndexOf("}") + 1)).memories; }
  catch { return []; }
  const filled = (value: unknown): value is string => typeof value === "string" && value.trim() !== "";
  const valid = Array.isArray(list) && list.length <= 3 && list.every((entry) => entry && ["shared", "bot"].includes(entry.scope) &&
    filled(entry.key) && filled(entry.content) && filled(entry.evidence) && plain(said).includes(plain(entry.evidence)));
  if (!valid) return [];
  return (list as Array<Record<string, string>>).filter((entry) =>
    !saved.some((memory) => memory.key === plain(entry.key) && memory.content === entry.content));
}

/**
 * The agent's side of memory. Every save the agent makes goes through `save`,
 * so the scope rule and the store's guards (user-edited and forgotten keys are
 * locked; a source user message is required) apply the same way to each.
 * The after-reply check records each save as a completed memory_save tool
 * record on the run, the same shape as the agent's own, so the chat shows
 * both alike.
 */
export function agentMemories(store: Store) {
  /** Memories this conversation can see that best match the words of `query`, or all of them, newest first. */
  function find(conversationId: string, query = ""): Memory[] {
    const newest = store.visibleMemories(conversationId).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    if (!query.trim()) return newest;
    return searchWords(query, newest, (memory) => `${memory.key} ${memory.content}`).map(({ item }) => item);
  }

  /** Saves a shared preference, or a decision for this conversation's bot, citing the user message it came from. */
  function save(conversationId: string, sourceMessageId: string, input: Record<string, unknown>): Memory {
    const botId = store.conversation(conversationId)!.botId;
    if (!["shared", "bot"].includes(String(input.scope)) || (input.scope === "bot" && !botId))
      throw new Error("Choose shared preferences or the current bot's memory.");
    return store.memory.save({
      botId: input.scope === "bot" ? botId : null,
      key: required(input.key, "key").slice(0, 100),
      content: required(input.content, "content").slice(0, 2000),
      sourceConversationId: conversationId, sourceMessageId,
    }, undefined, true);
  }

  /** The newest memories that fit the 6,000 characters the model is shown each step. */
  function shown(conversationId: string): Memory[] {
    let remaining = 6000;
    return find(conversationId).filter((memory) => {
      const size = memory.key.length + memory.content.length;
      if (size > remaining) return false;
      remaining -= size;
      return true;
    });
  }

  return {
    find,
    save,
    shown,

    /**
     * After a completed reply in which the agent saved nothing, asks the model
     * once, by `complete`, whether `message` (the run's own user message)
     * holds something lasting, and saves what it proposes. Never throws: a
     * check that fails or times out saves nothing, and a locked key is left.
     */
    async afterReply(run: SavedRun, message: { id: string; text: string },
      complete: (prompt: string, signal: AbortSignal) => Promise<string>, signal: AbortSignal) {
      try {
        if (store.snapshot(run.conversationId)!.tools.some((tool) => tool.runId === run.id && tool.name === "memory_save")) return;
        const botId = store.conversation(run.conversationId)!.botId;
        const reply = await complete(checkPrompt(message.text, botId ? store.bot(botId) : undefined, shown(run.conversationId)),
          AbortSignal.any([signal, AbortSignal.timeout(30_000)]));
        for (const { scope, key, content } of proposals(reply, message.text, store.visibleMemories(run.conversationId))) {
          let memory: Memory;
          try { memory = save(run.conversationId, message.id, { scope, key, content }); }
          catch { continue; }
          store.finishTool(store.startTool(run.id, "memory_save", { scope, key, content }).id, memory);
        }
      } catch {
        if (!signal.aborted) console.warn("The after-reply memory check did not finish.");
      }
    },
  };
}
