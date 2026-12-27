import type { DatabaseSync } from "node:sqlite";
import type { Run } from "../../shared/types.ts";
import type { History } from "./history.ts";
import { type MemoryHost, timeNow } from "./host.ts";

/** How values reached a model: with a step's workspace text, by a tool, or for the check after the reply. */
export type ReadPath = "context" | "memory_search" | "project_read" | "check";

/** The values of one reading, by their ids. */
export interface Reading {
  /** All that was found, in order. */
  returned: string[];
  /** Those that the model was given. */
  included: string[];
  /** The memories that it was not given, for lack of room, each by the value that stands. */
  leftOut: string[];
  /** The length of what it was given. */
  characters: number;
}

/** A model step that reads, and its tool call when it reads by a tool. The step is null when it is not known, and for a check. */
export interface Reader {
  step: number | null;
  toolId?: string;
}

/**
 * What each step of a run was given of memory: a row for each reading, also
 * when it gave the same as the one before. It holds no value, only ids, so a
 * forget need not reach it. A row from before 2026-12-27 has no step, path,
 * state or release. It has the model, and only the number of those left out.
 */
export class Reads {
  private db: DatabaseSync;
  private host: Pick<MemoryHost, "clock" | "release">;
  private history: Pick<History, "position">;

  constructor(db: DatabaseSync, host: Pick<MemoryHost, "clock" | "release">, history: Pick<History, "position">) {
    this.db = db;
    this.host = host;
    this.history = history;
  }

  add(run: Run, path: ReadPath, { step, toolId }: Reader, { returned, included, leftOut, characters }: Reading,
    projectId: string | null = run.projectId ?? null, pageVersion: number | null = null) {
    this.db.prepare(`INSERT INTO memory_reads (run_id, chat_id, step, path, tool_id, seq, at, release_id, project_id, page_version, returned, included, left_out, characters)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(run.id, run.conversationId, step, path, toolId ?? null, this.history.position(), timeNow(this.host), this.host.release(), projectId, pageVersion,
        // Null: the same as those given. That is the usual case, and the list is the longest part of the row.
        leftOut.length ? JSON.stringify(returned) : null, JSON.stringify(included), JSON.stringify(leftOut), characters);
  }

  /** The readings of a run, in order. */
  of(runId: string) {
    return this.db.prepare(`SELECT step, path, tool_id AS toolId, seq AS position, at, release_id AS releaseId, model, project_id AS projectId,
      page_version AS pageVersion, returned, included, left_out AS leftOut, characters FROM memory_reads WHERE run_id = ? ORDER BY id`)
      .all(runId).map(({ returned, included, leftOut, ...row }) => {
        const given = JSON.parse(included as string) as string[], left = JSON.parse(leftOut as string) as string[] | number;
        return {
          ...row as { step: number | null; path: ReadPath | null; toolId: string | null; position: number | null; at: string | null;
            releaseId: string | null; model: string | null; projectId: string | null; pageVersion: number | null; characters: number },
          returned: returned !== null ? JSON.parse(returned as string) as string[] : typeof left === "number" && left ? null : given,
          included: given, leftOut: left,
        };
      });
  }

  chatDeleted(chatId: string) {
    this.db.prepare("DELETE FROM memory_reads WHERE chat_id = ?").run(chatId);
  }
}
