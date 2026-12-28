import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { Schema } from "effect";
import type { At, ManagerModule, MemoryHost, MemoryManager, RunRecord } from "../../server/memory/index.ts";
import type { MemoryCheck, SavedMemory } from "../../shared/types.ts";

// A memory made up for tests, with only what `ManagerModule` asks for. It takes
// only types from Relay's own, so that a copy of this file can stand in that
// one's place. It works in its own way, on tables of its own: one list for
// everybody, where the last value of a name stands, given whole at each step.
// Of a project it knows only the name.

class Refused extends Error { kind = "invalid"; }

export const memoryTools: ManagerModule["memoryTools"] = {
  memory_save: { description: "Keep what the user said.", input: Schema.Struct({ key: Schema.String, content: Schema.String, words: Schema.String }) },
  memory_search: { description: "Find what the user said.", input: Schema.Struct({ query: Schema.String }) },
};

export function openMemory(db: DatabaseSync, host: MemoryHost): MemoryManager {
  db.exec(`CREATE TABLE IF NOT EXISTS notes (seq INTEGER PRIMARY KEY, run_id TEXT, release_id TEXT, data TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS note_projects (id TEXT PRIMARY KEY, name TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS note_reads (run_id TEXT NOT NULL, data TEXT NOT NULL)`);
  const now = () => new Date(host.clock.now()).toISOString();
  const position = () => db.prepare("SELECT COALESCE(max(seq), 0) AS last FROM notes").get()!.last as number;
  const add = (runId: string | null, value: SavedMemory) => db.prepare("INSERT INTO notes (run_id, release_id, data) VALUES (?, ?, ?)").run(runId, host.release(), JSON.stringify(value));
  const questionOf = (runId: string) => {
    const { conversationId, messageId } = host.run(runId)!;
    return { conversationId, ...host.chat(conversationId)!.messages.find(({ id }) => id === messageId)! };
  };

  function read({ runId, step, toolId }: At, path: "context" | "memory_search", query = "") {
    const values = db.prepare("SELECT data FROM notes ORDER BY seq").all().map(({ data }) => JSON.parse(data as string) as SavedMemory);
    const found = [...new Map(values.map((value) => [value.key, value])).values()].filter(({ content }) => content.includes(query));
    const given = found.map(({ id, key, content, statedAt }) => ({ id, key, content, stated: statedAt.slice(0, 10) }));
    const record: RunRecord["reads"][number] = { step, path, toolId: toolId ?? null, position: position(), at: now(), releaseId: host.release(), projectId: null, model: null,
      returned: found.map(({ versionId }) => versionId), memories: found, leftOut: [], characters: JSON.stringify(given).length, page: null };
    db.prepare("INSERT INTO note_reads VALUES (?, ?)").run(runId, JSON.stringify(record));
    return given;
  }

  function save(runId: string, input: unknown) {
    const { key, content, words } = input as Record<string, string>, { conversationId, id, text, createdAt } = questionOf(runId);
    if (!text.includes(words)) throw new Refused("The user did not say that.");
    const value: SavedMemory = { id: key, versionId: randomUUID(), botId: null, projectId: null, key, appliesTo: "", content, words, origin: "stated",
      statedAt: createdAt, savedAt: now(), sourceConversationId: conversationId, sourceMessageId: id };
    add(runId, value);
    return value;
  }

  return {
    describe: () => ({ contract: 1, stages: {}, rest: "invented", limits: {}, prompts: {} }),
    position,
    projectName: (id) => db.prepare("SELECT name FROM note_projects WHERE id = ?").get(id)?.name as string | undefined,
    begin: (chatId) => ({ projectId: host.chat(chatId)!.projectId }),
    context: (at) => ({ guidance: "These are the user's own words.", projects: {}, memories: { notes: read(at, "context") } }),
    call(at, tool, input) {
      if (tool === "memory_save") return save(at.runId, input);
      if (tool === "memory_search") return read(at, tool, (input as { query: string }).query);
      throw new Refused("This memory cannot do that.");
    },
    async afterReply(runId, complete, signal) {
      const startedAt = now();
      let outcome: MemoryCheck["outcome"] = "failed";
      try {
        const found = JSON.parse(await complete(`What to keep of this?\n${questionOf(runId).text}`, signal)) as unknown[];
        for (const input of found) host.addTool(runId, "memory_save", input, save(runId, input));
        outcome = found.length ? "saved" : "nothing";
      } catch { /* It failed, as the run then says. */ }
      host.addCheck(runId, { startedAt, endedAt: now(), outcome });
    },
    record: (runId) => ({
      reads: db.prepare("SELECT data FROM note_reads WHERE run_id = ? ORDER BY rowid").all(runId).map(({ data }) => JSON.parse(data as string)),
      saves: db.prepare("SELECT seq, release_id AS releaseId, data FROM notes WHERE run_id = ? ORDER BY seq").all(runId).map(({ seq, releaseId, data }) => {
        const value = JSON.parse(data as string) as SavedMemory;
        return { value, position: seq as number, at: value.savedAt, releaseId: releaseId as string | null, ended: null };
      }),
      missing: [],
    }),
    load({ memories, projects }) {
      if (position()) throw new Refused("Only an empty memory can take a state.");
      for (const { id, name } of projects) db.prepare("INSERT INTO note_projects VALUES (?, ?)").run(id, name);
      for (const { versions, createdAt: _, ...memory } of memories) for (const version of versions) add(null, { ...memory, ...version });
    },
  };
}
