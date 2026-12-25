import type { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import type { Memory, MemoryVersion, Message, SavedMemory } from "../shared/types.ts";
import { memoryReading } from "./agent-tools.ts";
import { localDay, tidy } from "./memory-store.ts";
import type { SavedRun, Store } from "./store.ts";
import { plain, searchWords } from "./word-search.ts";

const required = (value: unknown, name: string): string => {
  if (typeof value !== "string" || !value.trim()) throw new HTTPException(400, { message: `${name} is required.` });
  return value;
};

/** The user's own memory routes: list, add, correct, take back and forget. */
export function addMemories(app: Hono, store: Store) {
  const byHand = (body: { content: unknown }) => ({
    content: required(body.content, "Memory").slice(0, 2000), origin: "hand edit" as const, statedAt: new Date().toISOString(),
  });
  app.get("/api/memories", (c) => c.json(store.memory.list(c.req.query("botId") || null)));
  app.post("/api/memories", async (c) => {
    const body = await c.req.json();
    if (body.botId && !store.bot(body.botId)) throw new HTTPException(404, { message: "Bot not found." });
    return c.json(store.memory.save({ botId: body.botId || null, key: required(body.key, "Name").slice(0, 100) }, byHand(body)), 201);
  });
  // Changes what a memory says. Its case, and when a planned value takes effect, stay.
  app.post("/api/memories/:id", async (c) => {
    const body = await c.req.json();
    const memory = [null, ...store.bots().map((bot) => bot.id)]
      .flatMap((botId) => store.memory.list(botId)).find((item) => item.id === c.req.param("id"));
    if (!memory) throw new HTTPException(404, { message: "Memory not found." });
    return c.json(store.memory.save(memory, { ...byHand(body), ...(memory.appliesFrom ? { appliesFrom: memory.appliesFrom } : {}) }));
  });
  app.delete("/api/memories/:id", (c) => {
    store.memory.forget(c.req.param("id"));
    return c.json({ forgotten: true });
  });
  app.delete("/api/memories/versions/:id", (c) => {
    store.memory.undo(c.req.param("id"));
    return c.json({ undone: true });
  });
}

const checkPrompt = (message: string, bot: { name: string; objective: string } | undefined, memories: unknown[]) => `<relay_memory_check>
Decide what a personal assistant should remember about its user from the one message below. Save only what will still be true next time and will change later answers. Most messages hold nothing to save. Read the message like this:
${memoryReading}
- A message that makes sense only with the reply before it, such as "Yes, do that": save nothing.
- Anything already saved: save nothing, unless the user states it again. Then give it again exactly as it is saved, because it counts from now on. To change a saved memory, use its scope, key and appliesTo as they are.

Today: ${localDay()}
Bot: ${bot ? `${bot.name}: ${bot.objective}` : "none, so scope is always shared"}
Saved memories, one per line:
${memories.map((memory) => JSON.stringify(memory)).join("\n") || "none"}

<user_message>
${message}
</user_message>

Answer with JSON only, in this shape, with the user's exact words. Add "appliesTo", "appliesFrom", "open" or "endsPlans" only where the examples do, and "inferred": true when it is your reading rather than what the user said:
{"memories":[{"scope":"shared","key":"short stable key","content":"one short sentence","words":"exact words from the user message"}]}
Answer {"memories":[]} when there is nothing to save.
</relay_memory_check>`;

/**
 * What the check may save from `reply`: at most three entries, each complete,
 * leaving out the model's own reading of what already stands word for word, with
 * the same conditions. Any other answer proposes nothing.
 */
function proposals(reply: string, saved: Memory[]): Array<Record<string, unknown>> {
  let list: unknown;
  try { list = JSON.parse(reply.slice(reply.indexOf("{"), reply.lastIndexOf("}") + 1)).memories; }
  catch { return []; }
  const filled = (value: unknown) => typeof value === "string" && value.trim() !== "";
  const valid = Array.isArray(list) && list.length <= 3 && list.every((entry) => entry && ["shared", "bot"].includes(entry.scope) &&
    filled(entry.key) && filled(entry.content) && filled(entry.words));
  if (!valid) return [];
  const same = (stored: string | undefined, value: unknown) => tidy(stored ?? "") === tidy(typeof value === "string" ? value : "");
  return (list as Array<Record<string, unknown>>).filter((entry) => entry.inferred !== true || entry.endsPlans === true || !saved.some((memory) =>
    (!memory.botId || entry.scope === "bot") && same(memory.key, entry.key) && same(memory.appliesTo, entry.appliesTo) &&
    [memory, ...memory.planned].some((version) => version.content === entry.content &&
      same(version.appliesFrom, entry.appliesFrom) && Boolean(version.open) === (entry.open === true))));
}

/** A value as the agent reads it: what it says and when it holds, without Relay's own records. */
const forAgent = (version: MemoryVersion) => ({
  content: version.content,
  ...(version.appliesFrom ? { appliesFrom: version.appliesFrom } : {}),
  ...(version.open ? { open: true } : {}),
  ...(version.origin === "inferred" ? { inferred: true } : {}),
  stated: localDay(version.statedAt),
});

const memoryForAgent = (memory: Memory) => ({
  id: memory.id, scope: memory.botId ? "bot" : "shared", key: memory.key,
  ...(memory.appliesTo ? { appliesTo: memory.appliesTo } : {}),
  ...forAgent(memory),
  ...(memory.planned.length ? { planned: memory.planned.map(forAgent) } : {}),
});

/** The characters of memories the model is given at each step. */
const givenLimit = 24_000;

/**
 * The agent's side of memory. Every save the agent makes goes through `save`,
 * so the scope rule, the check of the user's words and the store's rule on
 * which value stands apply the same way to each. The after-reply check records
 * each save as a completed memory_save tool record on the run, the same shape
 * as the agent's own, so the chat shows both alike.
 */
export function agentMemories(store: Store) {
  /** The conversation's memories, its bot's before the shared ones, each newest first. */
  function newest(conversationId: string): Memory[] {
    return store.visibleMemories(conversationId).sort((a, b) =>
      Number(!a.botId) - Number(!b.botId) || b.statedAt.localeCompare(a.statedAt));
  }

  /**
   * Saves what the user said in `message` as a shared memory or this
   * conversation's bot's. Refuses words the message does not hold, so nothing
   * from a page, an app or an older message is saved as the user's.
   */
  function save(conversationId: string, message: Pick<Message, "id" | "text" | "createdAt">, input: Record<string, unknown>): SavedMemory {
    const botId = store.conversation(conversationId)!.botId;
    if (!["shared", "bot"].includes(String(input.scope)) || (input.scope === "bot" && !botId))
      throw new Error("Choose shared preferences or the current bot's memory.");
    const words = required(input.words, "words").trim();
    if (!plain(message.text).includes(plain(words)))
      throw new Error("words must be copied exactly from the user's latest message. Save nothing the user did not say.");
    const optional = (name: string) => typeof input[name] === "string" && input[name].trim() ? input[name].trim().slice(0, 200) : undefined;
    const appliesFrom = optional("appliesFrom");
    return store.memory.save({
      botId: input.scope === "bot" ? botId : null, key: required(input.key, "key").slice(0, 100), appliesTo: optional("appliesTo"),
    }, {
      content: required(input.content, "content").slice(0, 2000),
      origin: input.inferred === true ? "inferred" : "stated",
      words: words.slice(0, 1000), statedAt: message.createdAt,
      ...(appliesFrom ? { appliesFrom } : {}),
      ...(input.open === true ? { open: true } : {}),
      ...(input.endsPlans === true ? { endsPlans: true } : {}),
      sourceConversationId: conversationId, sourceMessageId: message.id,
    });
  }

  /** The memories that fit the model's limit, as it is given them, the versions they show, and how many were left out. */
  function given(conversationId: string) {
    const memories: Array<ReturnType<typeof memoryForAgent>> = [], versionIds: string[] = [];
    let characters = 0, leftOut = 0;
    for (const memory of newest(conversationId)) {
      const entry = memoryForAgent(memory);
      const size = JSON.stringify(entry).length;
      if (characters + size > givenLimit) { leftOut++; continue; }
      characters += size;
      memories.push(entry);
      versionIds.push(memory.versionId, ...memory.planned.map((version) => version.versionId));
    }
    return { memories, versionIds, characters, leftOut };
  }

  return {
    save,
    given,

    /** The 20 memories that best match the words of `query`, or the newest, with their history and where each value came from. */
    search(conversationId: string, query: string) {
      const memories = newest(conversationId);
      const found = query.trim() ? searchWords(query, memories, (memory) => [memory.key, memory.appliesTo, memory.content,
        ...memory.planned.map((version) => version.content)].join(" ")).map(({ item }) => item) : memories;
      const full = (version: MemoryVersion) => ({
        ...forAgent(version), origin: version.origin, words: version.words,
        sourceConversationId: version.sourceConversationId, sourceMessageId: version.sourceMessageId,
      });
      return found.slice(0, 20).map((memory) => ({
        ...memoryForAgent(memory), ...full(memory), planned: memory.planned.map(full), earlier: memory.earlier.map(full),
      }));
    },

    /**
     * Forgets a memory this conversation can see or, for a wrong save, takes
     * back only the value the agent saved last before that message. `asked` is
     * when the user's message was sent: what they said or edited later stays,
     * and the same message can still say what to save instead.
     */
    forget(conversationId: string, input: Record<string, unknown>, asked: string) {
      const memory = store.visibleMemories(conversationId).find((item) => item.id === input.id);
      if (!memory) throw new Error("Memory is outside this conversation's scope.");
      const now = () => store.visibleMemories(conversationId).find((item) => item.id === memory.id)?.content;
      if (input.wrongSave !== true) {
        store.memory.forget(memory.id, asked);
        const newer = now();
        return { forgotten: true, key: memory.key, ...(newer === undefined ? {} : { now: newer }) };
      }
      const last = [memory, ...memory.planned, ...memory.earlier]
        .filter((version) => version.origin !== "hand edit" && version.statedAt < asked)
        .toSorted((a, b) => b.savedAt.localeCompare(a.savedAt))[0];
      if (!last) throw new Error("The user wrote this memory themselves, or said it in or after this message.");
      store.memory.undo(last.versionId, asked);
      const before = now();
      // Its only value went, so the memory is forgotten, and this call's own record must not keep the value.
      return before === undefined ? { forgotten: true, key: memory.key } : { takenBack: last.content, key: memory.key, now: before };
    },

    /**
     * After a completed reply in which the agent changed no memory, asks the
     * model once, by `complete`, whether `message` (the run's own user message)
     * holds something lasting, and saves what it proposes, as said when the
     * message was sent. Never throws: a check that fails or times out saves
     * nothing, and so does a save that is refused.
     */
    async afterReply(run: SavedRun, message: { id: string; text: string },
      complete: (prompt: string, signal: AbortSignal) => Promise<string>, signal: AbortSignal) {
      try {
        if (store.snapshot(run.conversationId)!.tools.some((tool) => tool.runId === run.id &&
          ["memory_save", "memory_forget"].includes(tool.name))) return;
        const botId = store.conversation(run.conversationId)!.botId;
        const reply = await complete(checkPrompt(message.text, botId ? store.bot(botId) : undefined, given(run.conversationId).memories),
          AbortSignal.any([signal, AbortSignal.timeout(30_000)]));
        for (const input of proposals(reply, store.visibleMemories(run.conversationId))) {
          let memory: SavedMemory;
          try { memory = save(run.conversationId, { ...message, createdAt: run.startedAt }, input); }
          catch { continue; }
          store.finishTool(store.startTool(run.id, "memory_save", input).id, memory);
        }
      } catch {
        if (!signal.aborted) console.warn("The after-reply memory check did not finish.");
      }
    },
  };
}
