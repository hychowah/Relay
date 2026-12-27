import type { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import type { Memory, MemoryCheck, MemoryVersion, Message, Run, SavedMemory } from "../shared/types.ts";
import { memoryReading } from "./agent-tools.ts";
import { localDay, type MemoryScope, memoryScopes, scopeOf, tidy } from "./memory-store.ts";
import { undecided } from "./project-store.ts";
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
  app.get("/api/memories", (c) => c.json(store.memory.list(c.req.query("projectId") || c.req.query("botId") || null)));
  app.post("/api/memories", async (c) => {
    const body = await c.req.json();
    if (body.botId && !store.bot(body.botId)) throw new HTTPException(404, { message: "Bot not found." });
    if (body.projectId && !store.projects.get(body.projectId)) throw new HTTPException(404, { message: "Project not found." });
    // A memory has one owner.
    const owner = body.projectId ? { projectId: body.projectId } : { botId: body.botId || null };
    return c.json(store.memory.save({ ...owner, key: required(body.key, "Name").slice(0, 100) }, byHand(body)), 201);
  });
  // Changes what a memory says. Its case, and when a planned value takes effect, stay.
  app.post("/api/memories/:id", async (c) => {
    const body = await c.req.json();
    const memory = store.memory.get(c.req.param("id"));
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

const checkPrompt = (message: string, answer: string, bot: { name: string; objective: string } | undefined,
  project: string | undefined, others: string[], memories: unknown[]) => `<relay_memory_check>
Decide what a personal assistant should remember about its user from the one message below. Save only what will still be true next time and will change later answers. Most messages hold nothing to save. Read the message like this:
${memoryReading}
- A message that makes sense only with the reply before it, such as "Yes, do that": save nothing.
- Anything already saved: save nothing, unless the user states it again. Then give it again exactly as it is saved, because it counts from now on. To change a saved memory, use its scope, key and appliesTo as they are.${answer ? `
- The assistant's reply is below only to show whether it asked the user something. If it asks which project the message is for, or whether to save it: save nothing.` : ""}

Today: ${localDay()}
Bot: ${bot ? `${bot.name}: ${bot.objective}` : "none, so scope is never bot"}
Project: ${project ? `${project}. Scope project saves there: add "project":${JSON.stringify(project)}` : "none, so scope is never project"}
The user's other projects: ${others.length ? `${others.join(", ")}. If the message is, or may be, about one of these, save nothing of it` : "none"}
Saved memories, one per line:
${memories.map((memory) => JSON.stringify(memory)).join("\n") || "none"}

<user_message>
${message}
</user_message>
${answer && `
<assistant_reply>
${answer}
</assistant_reply>
`}
Answer with JSON only, in this shape, with the user's exact words. Add "appliesTo", "appliesFrom", "open" or "endsPlans" only where the examples do, and "inferred": true when it is your reading rather than what the user said:
{"memories":[{"scope":"shared","key":"short stable key","content":"one short sentence","words":"exact words from the user message"}]}
Answer {"memories":[]} when there is nothing to save.
</relay_memory_check>`;

/**
 * What the check may save from `reply`: at most three entries, each complete,
 * leaving out the model's own reading of what already stands word for word, with
 * the same conditions. Undefined for any other answer.
 */
function proposals(reply: string, saved: Memory[]): Array<Record<string, unknown>> | undefined {
  let list: unknown;
  try { list = JSON.parse(reply.slice(reply.indexOf("{"), reply.lastIndexOf("}") + 1)).memories; }
  catch { return undefined; }
  const filled = (value: unknown) => typeof value === "string" && value.trim() !== "";
  const valid = Array.isArray(list) && list.length <= 3 && list.every((entry) => entry && memoryScopes.includes(entry.scope) &&
    filled(entry.key) && filled(entry.content) && filled(entry.words));
  if (!valid) return undefined;
  const width = (scope: unknown) => memoryScopes.indexOf(scope as (typeof memoryScopes)[number]);
  const same = (stored: string | undefined, value: unknown) => tidy(stored ?? "") === tidy(typeof value === "string" ? value : "");
  return (list as Array<Record<string, unknown>>).filter((entry) => entry.inferred !== true || entry.endsPlans === true || !saved.some((memory) =>
    width(scopeOf(memory)) <= width(entry.scope) && same(memory.key, entry.key) && same(memory.appliesTo, entry.appliesTo) &&
    [memory, ...memory.planned].some((version) => version.content === entry.content &&
      same(version.appliesFrom, entry.appliesFrom) && Boolean(version.open) === (entry.open === true))));
}

/** What a save is about. Two saves of one message with the same name are for the same thing. */
const nameOf = ({ key, appliesTo, appliesFrom }: Record<string, unknown>) =>
  [key, appliesTo, appliesFrom].map((part) => tidy(String(part ?? ""))).join("\n");

/** A value as the agent reads it: what it says and when it holds, without Relay's own records. */
const forAgent = (version: MemoryVersion) => ({
  content: version.content,
  ...(version.appliesFrom ? { appliesFrom: version.appliesFrom } : {}),
  ...(version.open ? { open: true } : {}),
  ...(version.origin === "inferred" ? { inferred: true } : {}),
  stated: localDay(version.statedAt),
});

const memoryForAgent = (memory: Memory) => ({
  id: memory.id, scope: scopeOf(memory), key: memory.key,
  ...(memory.appliesTo ? { appliesTo: memory.appliesTo } : {}),
  ...forAgent(memory),
  ...(memory.planned.length ? { planned: memory.planned.map(forAgent) } : {}),
});

/** The characters of memories the model is given at each step. */
const givenLimit = 24_000;

/**
 * The agent's side of memory. Every save the agent makes goes through `save`,
 * so the scope rule, the check of the user's words and the store's rule on
 * which value stands apply the same way to each. All of it is for one run,
 * which sees and saves in the project its question is about, though the user
 * may move the conversation before the after-reply check ends. That check records
 * each save as a completed memory_save tool record on the run, the same shape
 * as the agent's own, so the chat shows both alike.
 */
export function agentMemories(store: Store) {
  const scope = (run: SavedRun): MemoryScope =>
    ({ botId: store.conversation(run.conversationId)!.botId, projectId: run.projectId ?? null });

  /**
   * Saves what the user said in `message` as a shared memory, the run's bot's
   * or its project's. Refuses words the message does not hold, so nothing from
   * a page, an app or an older message is saved as the user's.
   */
  function save(run: SavedRun, message: Pick<Message, "id" | "text" | "createdAt">,
    input: Record<string, unknown>): SavedMemory & { projectName?: string } {
    const { botId, projectId } = scope(run);
    const owner = input.scope === "shared" ? {} : input.scope === "bot" && botId ? { botId }
      : input.scope === "project" && projectId ? { projectId } : undefined;
    if (!owner) throw new Error("Choose shared preferences, or the memory of this conversation's own bot or this message's project.");
    if (input.scope === "project") {
      // Named, so that a save never lands in a project the agent did not mean, such as the last question's.
      const { name } = store.projects.get(projectId!)!, named = typeof input.project === "string" ? input.project : "";
      if (tidy(named) !== tidy(name) && (named || !store.conversation(run.conversationId)!.projectId))
        throw new Error(`This message is in the project ${name}. Give that name as project or, if this decision is for another one, call project_use with that one, without earlier, and save it again.`);
    }
    const words = required(input.words, "words").trim();
    if (!plain(message.text).includes(plain(words)))
      throw new Error("words must be copied exactly from the user's latest message. Save nothing the user did not say.");
    const optional = (name: string) => typeof input[name] === "string" && input[name].trim() ? input[name].trim().slice(0, 200) : undefined;
    const appliesFrom = optional("appliesFrom");
    const memory = store.memory.save({
      ...owner, key: required(input.key, "key").slice(0, 100), appliesTo: optional("appliesTo"),
    }, {
      content: required(input.content, "content").slice(0, 2000),
      origin: input.inferred === true ? "inferred" : "stated",
      words: words.slice(0, 1000), statedAt: message.createdAt,
      ...(appliesFrom ? { appliesFrom } : {}),
      ...(input.open === true ? { open: true } : {}),
      ...(input.endsPlans === true ? { endsPlans: true } : {}),
      sourceConversationId: run.conversationId, sourceMessageId: message.id,
    });
    if (!memory.projectId) return memory;
    store.projects.settle(run);
    return { ...memory, projectName: store.projects.get(memory.projectId)!.name };
  }

  /** Those of `memories` that fit the model's limit, as it is given them, the versions they show, and how many were left out. */
  function fitting(found: Memory[]) {
    const memories: Array<ReturnType<typeof memoryForAgent>> = [], versionIds: string[] = [];
    let characters = 0, leftOut = 0;
    for (const memory of found) {
      const entry = memoryForAgent(memory);
      const size = JSON.stringify(entry).length;
      if (characters + size > givenLimit) { leftOut++; continue; }
      characters += size;
      memories.push(entry);
      versionIds.push(memory.versionId, ...memory.planned.map((version) => version.versionId));
    }
    return { memories, versionIds, characters, leftOut };
  }

  /** What each step of the run gives the model. */
  const given = (run: SavedRun) => fitting(store.memory.visible(scope(run)));

  /**
   * The agent's own save, from the run's question, or from an earlier one once
   * the user has said which project they meant. One that this run has moved or
   * already saved from keeps its own project, whichever the run is in. Else it
   * may be the question before, if nobody has settled that one, which then
   * joins the run's project. Neither gives anything more once something saved
   * from it was forgotten, unless the user has now said it again.
   */
  function saveSaid(run: SavedRun, input: Record<string, unknown>) {
    const { messages, runs, tools, memoryVersions } = store.snapshot(run.conversationId)!;
    const asked = (messageId: string | undefined) => messages.find((message) => message.id === messageId);
    const holds = (item: Run) => plain(asked(item.messageId)?.text ?? "").includes(plain(String(input.words)));
    // What this chat's tools gave: a save and a move both name the question they are from.
    const outputs = tools.map((tool) => ({ runId: tool.runId, ...tool.output as Partial<SavedMemory> | null }));
    const joined = runs.find((item) => item.id !== run.id && item.projectId && holds(item) &&
      (input.project ? tidy(item.projectName ?? "") === tidy(String(input.project)) : item.projectId === run.projectId) &&
      outputs.some((entry) => entry.runId === run.id && entry.sourceMessageId && entry.sourceMessageId === item.messageId));
    const said = asked(run.messageId)!, saidNow = plain(said.text).includes(plain(String(input.words)));
    const before = runs[runs.findIndex((item) => item.id === run.id) - 1];
    const source = joined ?? (run.projectId && !saidNow && before && undecided(before) && holds(before) ? before : undefined);
    if (input.scope !== "project" || !source) return save(run, said, input);
    const question = asked(source.messageId)!;
    if (outputs.some((entry) => entry.versionId && !memoryVersions[entry.versionId] &&
      asked(entry.sourceMessageId ?? store.run(entry.runId)!.messageId)?.text === question.text)) {
      if (saidNow) return save(run, said, input);
      throw new Error("Something saved from that message was since forgotten or taken back. Ask the user to say again what to save.");
    }
    // Without projectBy, so that saving there does not settle the running question.
    if (joined) return save({ ...run, projectId: joined.projectId, projectBy: undefined }, question, input);
    const memory = save(run, question, input);
    store.projects.place(source.id, run.projectId!, "agent");
    return memory;
  }

  return {
    save,
    saveSaid,
    given,

    /** One project's own memories, for a run that compares with it. */
    ofProject: (projectId: string) => fitting(store.memory.visible({ botId: null, projectId }).filter((memory) => memory.projectId)),

    /** The 20 memories that best match the words of `query`, or the newest, with their history and where each value came from. */
    search(run: SavedRun, query: string) {
      const memories = store.memory.visible(scope(run));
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
     * Forgets a memory this run can see or, for a wrong save, takes back only
     * the value the agent saved last before the run's message. What the user
     * said or edited since that message stays, and the same message can still
     * say what to save instead.
     */
    forget(run: SavedRun, input: Record<string, unknown>) {
      const memory = store.memory.visible(scope(run)).find((item) => item.id === input.id);
      if (!memory) throw new Error("Memory is outside this conversation's scope.");
      const asked = run.startedAt, now = () => store.memory.get(memory.id)?.content;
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
     * After a completed reply, asks the model once, by `complete`, whether
     * `message` (the run's own user message) holds something lasting, and saves
     * what it proposes, as said when the message was sent. It leaves alone what
     * the agent saved in the reply, which the user may have taken back since,
     * and skips a reply that saved all it tried to, or that tried to forget
     * something, whose value the message may hold. Never throws: a check that
     * fails or times out saves nothing, and so does a save that is refused. The
     * run records how it ended (`MemoryCheck`). Where there are projects it
     * also sees the reply, so as not to save what the agent has just asked
     * about. `again` checks whatever the agent changed or asked, for a question
     * that the user has since put in another project.
     */
    async afterReply(run: SavedRun, message: { id: string; text: string },
      complete: (prompt: string, signal: AbortSignal) => Promise<string>, signal: AbortSignal, again = false) {
      const startedAt = new Date().toISOString(), timeout = AbortSignal.timeout(30_000), refused: string[] = [];
      const check = async (): Promise<MemoryCheck["outcome"]> => {
        const { messages, tools } = store.snapshot(run.conversationId)!;
        const called = (name: string) => again ? [] : tools.filter((tool) => tool.runId === run.id && tool.name === name);
        const saves = called("memory_save").map(({ input, output }) =>
          ({ name: nameOf(input as Record<string, unknown>), refused: Boolean((output as { error?: string } | null)?.error) }));
        const made = saves.filter((save) => !save.refused).map((save) => save.name);
        if (called("memory_forget").length || saves.length && saves.every((save) => made.includes(save.name))) return "skipped";
        const { botId, projectId } = scope(run);
        const projects = store.projects.list();
        const answer = again || !projects.length ? "" : messages.slice(messages.findIndex((item) => item.id === run.messageId) + 1).map((item) => item.text).join("\n");
        const reply = await complete(checkPrompt(message.text, answer, botId ? store.bot(botId) : undefined,
          projects.find((project) => project.id === projectId)?.name,
          projects.filter((project) => project.id !== projectId).map((project) => project.name), given(run).memories),
          AbortSignal.any([signal, timeout]));
        const proposed = proposals(reply, store.memory.visible(scope(run)))?.filter((entry) => !made.includes(nameOf(entry)));
        if (!proposed) return "failed";
        // While it was checked, the next answer may have put the question in a project and saved its decision there.
        const now = store.run(run.id)!, settled = now.projectId !== run.projectId || now.projectBy !== run.projectBy;
        for (const input of proposed) {
          let memory: SavedMemory;
          try {
            if (settled && input.scope === "project") throw new Error("The message was put in another project during the check.");
            memory = save(run, { ...message, createdAt: run.startedAt }, input);
          } catch (error) {
            refused.push((error as Error).message);
            continue;
          }
          store.finishTool(store.startTool(run.id, "memory_save", input).id, memory);
        }
        return proposed.length > refused.length ? "saved" : refused.length ? "refused" : "nothing";
      };
      const outcome = await check().catch(() => {
        if (!signal.aborted) console.warn("The after-reply memory check did not finish.");
        return timeout.aborted && !signal.aborted ? "timed out" as const : "failed" as const;
      });
      store.memory.recordCheck(run.id, { startedAt, endedAt: new Date().toISOString(), outcome, ...(refused.length ? { refused } : {}) });
    },
  };
}
