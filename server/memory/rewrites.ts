import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { Hono } from "hono";
import type { MemoryDecision, MemoryProposal, MemoryRewrite, MemoryValue, Run } from "../../shared/types.ts";
import { MemoryError } from "./error.ts";
import type { History } from "./history.ts";
import { type MemoryHost, timeNow } from "./host.ts";
import type { MemoryStore } from "./memory-store.ts";
import type { ProjectStore } from "./project-store.ts";

type Decision = { proposalId: string; content?: string };

function decisions(body: { action?: unknown; changes?: Decision[] } | null) {
  const { action, changes } = body ?? {};
  if ((action !== "approve" && action !== "dismiss") || !Array.isArray(changes) || !changes.length ||
    changes.some((item) => typeof item?.proposalId !== "string" || (item.content !== undefined &&
      (action !== "approve" || typeof item.content !== "string" || !item.content.trim() || item.content.length > 2000))) ||
    new Set(changes.map((item) => item.proposalId)).size !== changes.length)
    throw new MemoryError("invalid", "Choose changes to review. Each memory needs text of up to 2,000 characters.");
  return { approve: action === "approve", changes };
}

/**
 * One pending rewrite per memory in a chat. Only an approval makes a version.
 * The tool keeps the original request and the decision, so a later edit or Undo
 * never changes what the agent proposed.
 */
export class MemoryRewrites {
  private db: DatabaseSync;
  private host: MemoryHost;
  private projects: ProjectStore;
  private history: History;
  private store: MemoryStore;

  constructor(db: DatabaseSync, host: MemoryHost, projects: ProjectStore, history: History, store: MemoryStore) {
    this.db = db;
    this.host = host;
    this.projects = projects;
    this.history = history;
    this.store = store;
  }

  offer(runId: string, targetId: string, baseVersionId: string, value: MemoryValue): MemoryProposal {
    const proposalId = randomUUID();
    // A check of an earlier message can finish after a later reply.
    const added = this.db.prepare(`INSERT INTO memory_rewrites VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(chat_id, memory_id) DO UPDATE SET id = excluded.id, base_id = excluded.base_id,
        run_id = excluded.run_id, data = excluded.data
      WHERE json_extract(excluded.data, '$.statedAt') >= json_extract(memory_rewrites.data, '$.statedAt')`)
      .run(proposalId, targetId, baseVersionId, runId, value.sourceConversationId!, JSON.stringify(value));
    if (!added.changes) throw new MemoryError("conflict", "A suggestion from a newer message already awaits review.");
    return { proposalId, targetId, baseVersionId, sourceMessageId: value.sourceMessageId };
  }

  changed(id: string) {
    this.db.prepare("DELETE FROM memory_rewrites WHERE memory_id = ?").run(id);
  }

  corrected(run: Run) {
    this.db.prepare("DELETE FROM memory_rewrites WHERE run_id = ? OR json_extract(data, '$.sourceMessageId') = ?")
      .run(run.id, run.messageId ?? null);
  }

  chatDeleted(chatId: string) {
    this.db.prepare("DELETE FROM memory_rewrites WHERE chat_id = ?").run(chatId);
  }

  /** Read the old wording from the version itself. A plan may have taken effect since the offer. */
  pending(chatId: string): MemoryRewrite[] {
    const rows = this.db.prepare(`SELECT id AS proposalId, memory_id AS targetId, base_id AS baseVersionId, run_id AS runId, data
      FROM memory_rewrites WHERE chat_id = ? ORDER BY rowid`).all(chatId);
    return rows.flatMap(({ data, ...row }) => {
      const proposal = row as unknown as MemoryProposal & { runId: string };
      const memory = this.store.get(proposal.targetId);
      if (!memory) return [];
      const base = [memory, ...memory.planned].find((version) => version.versionId === proposal.baseVersionId);
      if (!base) return [];
      const owner = memory.projectId ? `Project · ${this.projects.nameOf(memory.projectId)}`
        : memory.botId ? `Bot · ${this.host.bot(memory.botId)?.name}` : "Shared";
      return [{ ...proposal, key: memory.key, appliesTo: memory.appliesTo, owner, before: base.content, proposed: JSON.parse(data as string) }];
    });
  }

  routes(app: Hono) {
    app.post("/api/memories/rewrites/:run", async (c) => {
      const { approve, changes } = decisions(await c.req.json());
      const runId = c.req.param("run"), chatId = this.host.run(runId)?.conversationId;
      const stale = new MemoryError("conflict", "These suggestions have changed. Review the remaining changes in the chat.");
      if (!chatId || !this.host.chat(chatId)) throw stale;
      // The person changed memory. A replay of the agent's run cannot reproduce that decision.
      this.history.change(() => {
        const pending = this.pending(chatId).filter((item) => item.runId === runId);
        const decidedAt = timeNow(this.host), results = new Map<string, Pick<MemoryDecision, "decision" | "decidedAt"> & { projectName?: string }>();
        for (const { proposalId, content } of changes) {
          const change = pending.find((item) => item.proposalId === proposalId);
          if (!change) throw stale;
          if (!approve) {
            this.db.prepare("DELETE FROM memory_rewrites WHERE id = ?").run(proposalId);
            results.set(proposalId, { decision: "dismissed", decidedAt });
            continue;
          }
          const { proposed, baseVersionId, targetId } = change;
          const memory = this.store.get(targetId)!;
          const saved = this.store.save(memory, {
            ...proposed, content: content ?? proposed.content, origin: "approved", statedAt: decidedAt,
            approval: { proposalId, baseVersionId, sourceAt: proposed.statedAt, edited: content !== undefined && content !== proposed.content },
          });
          results.set(proposalId, { ...saved, decision: "approved", decidedAt,
            ...(memory.projectId ? { projectName: this.projects.nameOf(memory.projectId) } : {}) });
        }
        this.host.rewriteTools(["memory_save"], (record) => {
          const output = record.output as MemoryProposal | null;
          const result = output && results.get(output.proposalId);
          return result ? { ...record, output: { ...output, ...result } } : record;
        });
      }, { chatId });
      return c.body(null, 204);
    });
  }
}
