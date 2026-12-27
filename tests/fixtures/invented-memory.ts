import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { type At, MemoryError, type MemoryHost, type MemoryManager, type RunRecord } from "../../server/memory/index.ts";
import type { MemoryCheck, SavedMemory } from "../../shared/types.ts";

/**
 * A memory manager made up for tests, with only what `MemoryManager` asks for.
 * It works in its own way: one list for everybody, where the last value of a
 * name stands, given whole at each step. Of a project it knows only the name.
 */
export function openInventedMemory(db: DatabaseSync, host: MemoryHost): MemoryManager {
  const values: SavedMemory[] = [];
  const reads: Array<RunRecord["reads"][number] & { runId: string }> = [], saves: Array<RunRecord["saves"][number] & { runId: string }> = [];
  const now = () => new Date(host.clock.now()).toISOString();
  const questionOf = (runId: string) => {
    const { conversationId, messageId } = host.run(runId)!;
    return { conversationId, ...host.chat(conversationId)!.messages.find(({ id }) => id === messageId)! };
  };

  function read({ runId, step, toolId }: At, path: "context" | "memory_search", query = "") {
    const found = [...new Map(values.map((value) => [value.key, value])).values()].filter(({ content }) => content.includes(query));
    const given = found.map(({ id, key, content, statedAt }) => ({ id, scope: "shared" as const, key, content, stated: statedAt.slice(0, 10) }));
    reads.push({ runId, step, path, toolId: toolId ?? null, position: values.length, at: now(), releaseId: host.release(), projectId: null, model: null,
      returned: found.map(({ versionId }) => versionId), memories: found, leftOut: [], characters: JSON.stringify(given).length, page: null });
    return given;
  }

  function save(runId: string, input: unknown) {
    const { key, content, words } = input as Record<string, string>, { conversationId, id, text, createdAt } = questionOf(runId);
    if (!text.includes(words)) throw new MemoryError("invalid", "The user did not say that.");
    const value: SavedMemory = { id: key, versionId: randomUUID(), botId: null, projectId: null, key, appliesTo: "", content, words, origin: "stated",
      statedAt: createdAt, savedAt: now(), sourceConversationId: conversationId, sourceMessageId: id };
    values.push(value);
    saves.push({ runId, value, position: values.length, at: value.savedAt, releaseId: host.release(), ended: null });
    return value;
  }

  return {
    describe: () => ({ contract: 1, stages: {}, rest: "", limits: {}, prompts: {} }),
    position: () => values.length,
    projectName: (id) => db.prepare("SELECT name FROM projects WHERE id = ?").get(id)?.name as string | undefined,
    begin: (chatId) => ({ projectId: host.chat(chatId)!.projectId }),
    context: (at) => ({
      guidance: "These are the user's own words.",
      projects: { project: null, otherProjects: [] },
      memories: { today: now().slice(0, 10), memories: read(at, "context"), memoriesLeftOut: 0, forgottenKeys: [] },
    }),
    call(at, tool, input) {
      if (tool === "memory_save") return save(at.runId, input);
      if (tool === "memory_search") return read(at, tool, (input as { query: string }).query);
      throw new MemoryError("invalid", "This memory cannot do that.");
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
    record(runId) {
      const own = <T extends { runId: string }>(rows: T[]) => rows.filter((row) => row.runId === runId).map(({ runId: _, ...row }) => row);
      return { reads: own(reads), saves: own(saves), missing: [] };
    },
    load({ memories, projects }) {
      if (values.length) throw new MemoryError("conflict", "Only an empty memory can take a state.");
      for (const { id, name, createdAt } of projects) db.prepare("INSERT INTO projects (id, name, created_at) VALUES (?, ?, ?)").run(id, name, createdAt);
      for (const { versions, createdAt: _, ...memory } of memories) for (const version of versions) values.push({ ...memory, ...version });
    },
  };
}
