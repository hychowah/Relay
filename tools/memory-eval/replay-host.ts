// What a side's memory has in place of Relay: chats that are in this process
// alone. A side runs this from a copy beside its own source.
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import type { Found, Had } from "../../server/evaluation/index.ts";
import type { Chat, MemoryHost, MemoryRead } from "../../server/memory/index.ts";
import type { Bot, ToolRecord } from "../../shared/types.ts";

export interface HostedChat extends Chat {
  id: string;
  tools: ToolRecord[];
}

/** An empty database that is nowhere on the disk, and a host for memory with these chats, to which more can be added. */
export function replayHost(chats: HostedChat[], bots: Array<Pick<Bot, "id" | "name" | "objective">>, clock: MemoryHost["clock"]) {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys = ON; PRAGMA temp_store = MEMORY");
  const chat = (id: string) => chats.find((item) => item.id === id), run = (id: string) => chats.flatMap(({ runs }) => runs).find((item) => item.id === id);
  const host: MemoryHost = {
    chat, run,
    bot: (id) => bots.find((item) => item.id === id),
    lastProject: (id) => chat(id)!.runs.at(-1)?.projectId ?? null,
    setChatProject(id, projectId) { chat(id)!.projectId = projectId; },
    setQuestionProject(runId, place) { Object.assign(run(runId)!, place); },
    addCheck(runId, check) { (run(runId)!.memoryChecks ??= []).push(check); },
    addTool(runId, name, input, output) {
      chat(run(runId)!.conversationId)!.tools.push({ id: randomUUID(), runId, name, input, output, status: "completed", createdAt: new Date(clock.now()).toISOString() });
    },
    rewriteTools(names, rewrite) { for (const { tools } of chats) for (const [index, tool] of tools.entries()) if (names.includes(tool.name)) tools[index] = rewrite(tool); },
    // Nothing here is judged or kept, and no test holds a value.
    corrected() {}, inUse: () => false, forgotten() {}, erased() {},
    transaction(work) {
      const [begin, commit, rollback] = db.isTransaction ? ["SAVEPOINT part", "RELEASE part", "ROLLBACK TO part; RELEASE part"] : ["BEGIN", "COMMIT", "ROLLBACK"];
      db.exec(begin);
      try {
        const result = work();
        db.exec(commit);
        return result;
      } catch (error) {
        db.exec(rollback);
        throw error;
      }
    },
    clock,
    release: () => null,
  };
  return { db, host };
}

/** A refusal of a memory, which is an answer of it. */
export const isRefusal = (error: unknown) => (error as { kind?: unknown } | null)?.kind !== undefined;

/** What the readings of a run found and gave, each value once. `known`: the ids of the state that was loaded. `texts`: what the values saved here said, since memory does not tell it of one that was taken out later. */
export function foundIn(reads: MemoryRead[], known: Set<string>, texts = new Map<string, Found>()): { retrieved: Found[]; given: Found[] } {
  const given = (read: MemoryRead) => read.memories.map(({ versionId }) => versionId);
  const found = (of: (read: MemoryRead) => string[]): Found[] => [...new Map(reads.flatMap((read) => of(read).flatMap((versionId): Array<[string, Found]> => {
    if (known.has(versionId)) return [[versionId, { versionId }]];
    const value = read.memories.find((item) => item.versionId === versionId), said = value && "content" in value ? ownValue(value) : texts.get(versionId);
    return said ? [[versionId, said]] : [];
  }))).values()];
  return { retrieved: found((read) => read.returned ?? given(read)), given: found(given) };
}

/** What the model had by these readings, whose values `foundIn` found as `given`. */
export function hadIn(reads: MemoryRead[], given: Found[], ms: number): Had {
  // One of the side's own has no id there, so it is told by what it says.
  const places = new Map(given.map((value, place) => ["versionId" in value ? value.versionId : JSON.stringify(value), place]));
  return { ms, characters: reads.reduce((sum, { characters }) => sum + characters, 0), readings: reads.map(({ path, memories }) => ({
    by: path as Had["readings"][number]["by"],
    given: memories.flatMap((value) => places.get(value.versionId) ?? ("content" in value ? places.get(JSON.stringify(ownValue(value))) : undefined) ?? []),
  })) };
}

/** A value of a side's own. A version of memory from before 2026-12-28 does not tell its project and the case it is for. */
export const ownValue = ({ key, content, projectId, appliesTo }: Extract<MemoryRead["memories"][number], { content: string }>): Found => ({ key, content, projectId, appliesTo });
