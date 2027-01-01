import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { MemoryError } from "./error.ts";
import { type EndedValue, type History, type RecordedValue, versionOf } from "./history.ts";
import type { Memory, MemoryDecision, MemoryProposal, MemoryValue, MemoryVersion, SavedMemory, Snapshot } from "../../shared/types.ts";
import { type MemoryHost, timeNow } from "./host.ts";
import type { ProjectStore } from "./project-store.ts";
import { localDay, type MemoryScope, scopeOf, tidy } from "./stages/contracts.ts";
import { MemoryRewrites } from "./rewrites.ts";
import { updates } from "./stages/updates.ts";

type Name = Partial<MemoryScope> & { key: string; appliesTo?: string };

/** Names a memory's owner in SQL. Bot and project ids never meet, and the shared memories' owner is ''. */
const owner = "COALESCE(memories.project_id, memories.bot_id, '')";

/** The memories, their values and what each run was given of them. */
export class MemoryStore {
  readonly rewrites: MemoryRewrites;
  private db: DatabaseSync;
  private host: Pick<MemoryHost, "rewriteTools" | "clock" | "forgotten">;
  private projects: Pick<ProjectStore, "forget" | "dropCopies">;
  private history: History;

  constructor(db: DatabaseSync, host: MemoryHost, projects: ProjectStore, history: History) {
    this.rewrites = new MemoryRewrites(db, host, projects, history, this);
    this.db = db;
    this.host = host;
    this.projects = projects;
    this.history = history;
  }

  /** Clears the records of past runs of every memory that is gone: before 2026-12-26 a forget left them as they were. */
  clearGone() {
    const exists = this.db.prepare("SELECT 1 FROM memories WHERE id = ?");
    this.clearRecords(({ id }) => id !== undefined && !exists.get(id));
  }

  private versions(memoryId: string): MemoryVersion[] {
    return this.db.prepare("SELECT data FROM memory_versions WHERE memory_id = ? ORDER BY rowid")
      .all(memoryId).map((row) => versionOf(row.data));
  }

  private read(where: string, value: string): Memory[] {
    const today = localDay(this.host.clock.now());
    return this.db.prepare(`SELECT id, bot_id AS botId, project_id AS projectId, key, applies_to AS appliesTo, created_at AS createdAt
      FROM memories WHERE ${where} ORDER BY made`).all(value).map((row) => {
      const versions = this.versions(row.id as string);
      const { now, planned } = updates.standing(versions, today);
      const value = now ?? planned.at(-1)!;
      const others = planned.filter((version) => version !== value);
      return {
        ...row as Pick<Memory, "id" | "botId" | "projectId" | "key" | "appliesTo" | "createdAt">, ...value, planned: others,
        earlier: versions.filter((version) => version !== value && !others.includes(version))
          .sort((a, b) => b.statedAt.localeCompare(a.statedAt)),
      };
    });
  }

  /** The memories of one bot or project, or the shared ones. */
  list(ownerId: string | null = null): Memory[] {
    return this.read(`${owner} = ?`, ownerId ?? "");
  }

  get(id: string): Memory | undefined {
    return this.read("id = ?", id)[0];
  }

  /** All that a reader sees: its project's memories, its bot's and the shared. Never another project's or bot's. A stage gives them their order. */
  visible({ botId, projectId }: MemoryScope): Memory[] {
    return [projectId, botId, ""].filter((id) => id !== null).flatMap((id) => this.list(id));
  }

  /** What tells a conversation how each save made in it stands now, though the conversation has moved to another project. */
  savesFrom(conversationId: string): Pick<Snapshot, "memoryIds" | "memoryVersions" | "undoneVersions"> {
    const saved = this.read(`id IN (SELECT memory_id FROM memory_versions
      WHERE json_extract(data, '$.sourceConversationId') = ?)`, conversationId);
    return {
      memoryIds: this.db.prepare("SELECT id FROM memories ORDER BY made").all().map((row) => row.id as string),
      memoryVersions: Object.fromEntries(saved.flatMap((memory) => [
        ...[memory, ...memory.planned].map((version) => [version, "stands"] as const),
        ...memory.earlier.map((version) => [version, "replaced"] as const),
      ]).filter(([version]) => version.sourceConversationId === conversationId)
        .map(([version, state]) => [version.versionId, state])),
      undoneVersions: this.history.undoneFrom(conversationId),
    };
  }

  /**
   * Adds a value to the memory these name, new or not. Refuses one that would
   * not stand: the user has said something newer, or an inferred value meets
   * anything the user said, edited or forgot. A run may instead leave a
   * proposed rewrite for the user to review.
   */
  save(name: Name, value: MemoryValue): SavedMemory;
  save(name: Name, value: MemoryValue, runId: string): SavedMemory | MemoryProposal;
  save(name: Name, value: MemoryValue, runId?: string): SavedMemory | MemoryProposal {
    const { botId = null, projectId = null } = name, ownerId = projectId ?? botId ?? "";
    const key = tidy(name.key), appliesTo = tidy(name.appliesTo ?? "");
    if (!key || !value.content.trim()) throw new MemoryError("invalid", "Memory key and content are required");
    const forgotten = this.db.prepare("SELECT forgotten_at AS at FROM forgotten_memories WHERE scope = ? AND key = ?")
      .get(ownerId, key);
    if (forgotten && !updates.outlives(value, (forgotten.at as string | null) ?? ""))
      throw new MemoryError("conflict", "The user forgot this memory. Save it only if they state it again.");
    return this.history.change(() => {
      const existing = this.db.prepare(`SELECT id FROM memories WHERE ${owner} = ? AND key = ? AND applies_to = ?`)
        .get(ownerId, key, appliesTo)?.id as string | undefined;
      const id = existing ?? randomUUID(), savedAt = timeNow(this.host);
      const version: MemoryVersion = { ...value, versionId: randomUUID(), savedAt };
      const versions = this.versions(id), today = localDay(this.host.clock.now());
      const { now, planned } = updates.standing([...versions, version], today);
      if (now !== version && !planned.includes(version)) {
        if (runId && existing && value.origin === "inferred") {
          const base = updates.rewriteBase(versions, version, today);
          if (base) return this.rewrites.offer(runId, id, base.versionId, value);
        }
        throw new MemoryError("conflict", "The user has already said something newer or plainer about this.");
      }
      if (existing) this.rewrites.changed(id);
      if (!existing) this.history.addMemory({ id, botId, projectId, key, appliesTo, createdAt: savedAt });
      this.history.save(id, version);
      return { id, botId, projectId, key, appliesTo, ...version };
    });
  }

  /**
   * Takes back one value, so the value before it stands again. It stays
   * privately in the history while its chat is there, from which the user can
   * forget it. Without a chat, false then, it goes for good, unless a test uses it. Taking back the only one also keeps its name
   * from being saved again, unless the user says it at `at` or later, and
   * clears the records of past runs. A wrong save says nothing against the
   * user's own page, but the agent's waiting suggestion may hold it.
   */
  undo(versionId: string, at = timeNow(this.host)): boolean {
    const found = this.db.prepare("SELECT memory_id, data FROM memory_versions WHERE id = ?").get(versionId);
    if (!found) throw new MemoryError("missing", "Memory not found.");
    const id = found.memory_id as string, memory = this.place(id)!, kept = versionOf(found.data).sourceConversationId !== undefined;
    this.history.change(() => {
      this.rewrites.changed(id);
      this.history.end(versionId);
      if (!kept) this.eraseUnneeded();
      if (this.versions(id).length) return;
      this.history.forgetName(memory, memory.key, at);
      this.projects.forget(memory.projectId, memory.key, [], []);
      this.db.prepare("DELETE FROM memories WHERE id = ?").run(id);
      this.clearMemory({ ...memory, id }, []);
    });
    return kept;
  }

  /** Whose a memory is, and its name. */
  private place(id: string) {
    return this.db.prepare("SELECT bot_id AS botId, project_id AS projectId, key FROM memories WHERE id = ?")
      .get(id) as unknown as MemoryScope & { key: string } | undefined;
  }

  /**
   * Takes the values `versionIds`, which a run saved, and those saved from its
   * question, `messageId`, out of project `from` to project `to`, as said when it was said, or takes it back when
   * `to` is null. The values before it stand again in `from`, where nothing
   * counts as forgotten. In `to` it is not saved when the user has said
   * something newer there. Gives each value taken and the one made of it, or
   * null for none. Call it within a change.
   */
  move({ messageId, versionIds }: { messageId?: string; versionIds: string[] }, from: string, to: { id: string; name: string } | null): Array<{ from: string; to: string | null }> {
    const saved = this.db.prepare(`SELECT memories.id, key, applies_to AS appliesTo, memory_versions.data FROM memory_versions
      JOIN memories ON memories.id = memory_id WHERE project_id = ? AND (json_extract(data, '$.sourceMessageId') = ? OR memory_versions.id IN (
        SELECT value FROM json_each(?))) ORDER BY memory_versions.rowid`)
      .all(from, messageId ?? null, JSON.stringify(versionIds));
    return saved.map(({ id, key, appliesTo, data }) => {
      const { versionId, savedAt: _, ...value } = versionOf(data);
      let moved: SavedMemory | undefined;
      try {
        if (to) moved = this.save({ projectId: to.id, key: key as string, appliesTo: appliesTo as string }, value);
      } catch (error) {
        if (!(error instanceof MemoryError)) throw error;
        // It does not stand there.
      }
      // The chat's line for the save says where it is now.
      const now = moved ? { ...moved, projectName: to!.name } : { takenBack: true, sourceMessageId: value.sourceMessageId };
      this.host.rewriteTools(["memory_save"], (record) => {
        const output = record.output as Partial<SavedMemory & MemoryDecision> | null;
        if (output?.versionId !== versionId) return record;
        const { proposalId, targetId, baseVersionId, decision, decidedAt } = output;
        return { ...record, output: proposalId ? { ...now, proposalId, targetId, baseVersionId, decision, decidedAt } : now };
      });
      this.rewrites.changed(id as string);
      this.history.end(versionId, moved?.versionId ?? null);
      const gone = this.db.prepare("DELETE FROM memories WHERE id = ? AND NOT EXISTS (SELECT 1 FROM memory_versions WHERE memory_id = memories.id)").run(id).changes > 0;
      // Forgetting it in `to` later would not reach the records of it here, such as a search that found it.
      this.clearRecords((entry) => entry.id === id && (gone || entry.versionId === undefined));
      return { from: versionId, to: moved?.versionId ?? null };
    });
  }

  /**
   * Forgets a memory with every value it had, or, when the user asked at
   * `asked` and the agent does it later, every value but those they said since.
   * Only what the user says then or later brings its key back. The pages of
   * the projects where the memory was seen may hold the values too. One that
   * has only undone or moved values left loses those.
   */
  forget(id: string, asked?: string) {
    const memory = this.place(id), ended = this.history.endedOf(id);
    if (!memory) return this.forgetEnded(ended);
    const versions = this.versions(id), kept = asked === undefined ? [] : versions.filter((version) => updates.outlives(version, asked));
    const gone = versions.filter((version) => !kept.includes(version));
    this.history.change(() => {
      this.rewrites.changed(id);
      this.history.forgetName(memory, memory.key, asked ?? timeNow(this.host));
      this.erase([...gone.map((version) => version.versionId), ...ended], memory);
      this.projects.forget(memory.projectId, memory.key, gone.map((version) => version.content), kept.map((version) => version.content));
      if (!kept.length) this.db.prepare("DELETE FROM memories WHERE id = ?").run(id);
      this.clearMemory({ ...memory, id }, kept.map((version) => version.versionId));
    });
  }

  /** Forgets one undone value for good. */
  forgetUndone(versionId: string) {
    this.forgetEnded(this.history.isUndone(versionId) ? [versionId] : []);
  }

  /** Forgets ended values of one memory. Its other values, and whether its name may be saved again, stay as they are. */
  private forgetEnded(versionIds: string[]) {
    const memory = versionIds.length ? this.history.endedPlace(versionIds[0]) : undefined;
    if (!memory) throw new MemoryError("missing", "Memory not found.");
    this.history.change(() => {
      this.erase(versionIds, memory);
      this.projects.forget(memory.projectId, memory.key, [], []);
      this.clearMemory(memory, [...this.versions(memory.id).map((version) => version.versionId), ...this.history.endedOf(memory.id)]);
    });
  }

  /** Erases values of a memory with their moved copies. Where they were seen, the kept versions of the page and, in a project they were moved from, the waiting suggestion may hold them too. */
  private erase(versionIds: string[], { projectId, key }: MemoryScope & { key: string }) {
    const forgotten = this.history.valuesById(this.history.withCopies(versionIds));
    if (forgotten.length) this.host.forgotten(forgotten);
    this.projects.dropCopies(projectId);
    for (const from of new Set(this.history.erase(versionIds).map((owner) => owner.projectId))) if (from !== projectId) {
      this.projects.dropCopies(from);
      this.projects.forget(from, key, [], []);
    }
  }

  /** Takes a memory's values but `keptIds` out of the records of past runs. */
  private clearMemory(memory: MemoryScope & { id: string; key: string }, keptIds: string[]) {
    this.clearRecords((entry) => entry.id === undefined
      ? tidy(entry.key ?? "") === memory.key && entry.scope === scopeOf(memory)
      : entry.id === memory.id && !keptIds.includes(entry.versionId ?? ""));
  }

  /**
   * Takes forgotten values out of the tool records of past runs. A search's
   * result and a save keep the memory's key; clients show a save's `content`,
   * so there the key stands in for it. A refused save has no memory's id.
   */
  private clearRecords(forgotten: (entry: { id?: string; versionId?: string; scope: string; key?: string }) => boolean) {
    this.host.rewriteTools(["memory_search", "memory_save", "memory_forget"], (record) => {
      const input = record.input as { id: string; scope: string; key: string }, output = record.output as Partial<SavedMemory & MemoryProposal> | null;
      if (Array.isArray(output)) record.output = output.map((entry) =>
        forgotten({ ...entry, versionId: undefined }) ? { id: entry.id, scope: entry.scope, key: entry.key, forgotten: true } : entry);
      else if (record.name === "memory_save" && output && forgotten({ ...input, id: output.id ?? output.targetId, versionId: output.versionId ?? output.baseVersionId })) {
        record.input = { scope: input.scope, key: input.key };
        if (output.id) record.output = { id: output.id, versionId: output.versionId, sourceMessageId: output.sourceMessageId, key: output.key, content: output.key, forgotten: true };
      } else if (record.name === "memory_forget" && output?.key && forgotten({ ...input, versionId: undefined }))
        record.output = { key: output.key, forgotten: true };
      return record;
    });
  }

  /** The keys forgotten among the memories a reader sees, and not stated again since. */
  forgottenKeys({ botId, projectId }: MemoryScope): string[] {
    return this.db.prepare(`SELECT DISTINCT key FROM forgotten_memories WHERE scope IN ('', ?, ?) AND NOT EXISTS (
      SELECT 1 FROM memories WHERE ${owner} = scope AND memories.key = forgotten_memories.key) ORDER BY key`)
      .all(botId, projectId).map((row) => row.key as string);
  }

  /**
   * Keeps the memories a deleted conversation left, without their link to it.
   * A value from it that is kept only privately goes, unless a test uses it.
   */
  chatDeleted(conversationId: string) {
    this.rewrites.chatDeleted(conversationId);
    this.eraseUnneeded(conversationId);
    this.db.prepare(`UPDATE memory_versions SET data = json_remove(data, '$.sourceConversationId', '$.sourceMessageId')
      WHERE json_extract(data, '$.sourceConversationId') = ?`).run(conversationId);
    this.history.unlink(conversationId);
  }

  /** Erases the values kept only privately that have no chat, or only this one, and that no test uses. */
  eraseUnneeded(chatId: string | null = null) {
    const gone = this.history.unneeded(chatId);
    if (gone.length) this.history.change(() => this.eraseEnded(gone));
  }

  /**
   * Erases values that are kept only privately, and clears the records of past
   * runs that hold them. Nobody asked to forget them, so unlike a forget this
   * leaves pages, their kept versions and waiting suggestions as they are:
   * their words can still stand there.
   */
  private eraseEnded(gone: EndedValue[]) {
    this.history.erase(gone.map(({ version }) => version.versionId));
    // A value has no source once its chat is deleted, but the record of a search from before that still names it.
    const isGone = (id: string, value: Partial<MemoryVersion>) => gone.some(({ memoryId, version }) => memoryId === id && version.content === value.content &&
      version.words === value.words && (version.sourceMessageId ?? value.sourceMessageId) === value.sourceMessageId);
    this.host.rewriteTools(["memory_search", "memory_forget"], (record) => {
      const { input, output } = record as { input: { id: string }; output: { key: string; takenBack?: string; now?: string } | null };
      if (Array.isArray(output)) return { ...record, output: output.map((found: Memory & { scope: string }) =>
        [found, ...found.planned ?? [], ...found.earlier ?? []].some((value) => isGone(found.id, value)) ? { id: found.id, scope: found.scope, key: found.key, forgotten: true } : found) };
      // Another chat can have taken it back, or been told that it stands.
      return output && gone.some(({ memoryId, version }) => memoryId === input.id && [output.takenBack, output.now].includes(version.content))
        ? { ...record, output: { key: output.key, forgotten: true } } : record;
    });
  }

  /** These values as they stand in memory, by their ids. One undone, moved or forgotten since has only its id. */
  valuesOf(versionIds: string[]): RecordedValue[] {
    const value = this.db.prepare(`SELECT memories.project_id AS projectId, memories.key, memories.applies_to AS appliesTo, memory_versions.data FROM memory_versions
      JOIN memories ON memories.id = memory_versions.memory_id WHERE memory_versions.id = ?`);
    return versionIds.map((versionId) => {
      const { data, ...place } = value.get(versionId) ?? {};
      return data ? { ...place as Pick<SavedMemory, "projectId" | "key" | "appliesTo">, ...versionOf(data) } : { versionId, removed: true };
    });
  }
}
