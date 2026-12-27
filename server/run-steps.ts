import type { DatabaseSync } from "node:sqlite";

/** One model step of a run: one request to the model. A retry, and what follows a compaction, is a step of its own. */
export interface StepRef {
  runId: string;
  step: number;
}

/** What the provider answered: its HTTP status, and the model it says it ran. */
export interface Delivery {
  status: number;
  model?: string;
}

export interface RunStep {
  /** From 1. */
  step: number;
  at: string;
  /** The number of the last change to memory when it began. */
  seq: number;
  /** Null: unknown. No answer of a provider came through Relay's gateway, which the scripted demo does not use. */
  delivered: Delivery | null;
  /** The agent's message that it wrote. Null: not recorded. */
  messageId: string | null;
}

/** Names the step in each request of the agent, for Relay's own gateway, which takes it off. */
export const stepHeader = "x-relay-step";
export const stepName = ({ runId, step }: StepRef) => `${runId}/${step}`;
export function stepNamed(name: string): StepRef {
  const [runId, step] = name.split("/");
  return { runId, step: Number(step) };
}

/** The model steps of each run. They go with their run. */
export class RunSteps {
  private db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec(`CREATE TABLE IF NOT EXISTS run_steps (
      run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE, step INTEGER NOT NULL, at TEXT NOT NULL, seq INTEGER NOT NULL,
      delivered TEXT, message_id TEXT, PRIMARY KEY (run_id, step)
    )`);
  }

  /** Records the next step of a run, which begins now. */
  begin(runId: string, seq: number): StepRef {
    const row = this.db.prepare(`INSERT INTO run_steps (run_id, step, at, seq)
      SELECT ?1, COALESCE(max(step), 0) + 1, ?2, ?3 FROM run_steps WHERE run_id = ?1 RETURNING step`).get(runId, new Date().toISOString(), seq)!;
    return { runId, step: row.step as number };
  }

  answered({ runId, step }: StepRef, delivered: Delivery) {
    this.db.prepare("UPDATE run_steps SET delivered = ? WHERE run_id = ? AND step = ?").run(JSON.stringify(delivered), runId, step);
  }

  /** Ties one of the agent's messages to the step that wrote it. The first tie of each stays. */
  wrote({ runId, step }: StepRef, messageId: string) {
    this.db.prepare(`UPDATE run_steps SET message_id = ?3 WHERE run_id = ?1 AND step = ?2 AND message_id IS NULL
      AND NOT EXISTS (SELECT 1 FROM run_steps WHERE run_id = ?1 AND message_id = ?3)`).run(runId, step, messageId);
  }

  /** Ties the agent's last message to the last step. That holds only for a run that completed: in any other, that step may have written nothing. */
  completed(runId: string, lastMessageId: string) {
    const last = this.of(runId).at(-1);
    if (last) this.wrote({ runId, step: last.step }, lastMessageId);
  }

  of(runId: string): RunStep[] {
    return this.db.prepare("SELECT step, at, seq, delivered, message_id AS messageId FROM run_steps WHERE run_id = ? ORDER BY step")
      .all(runId).map((row) => ({ ...row, delivered: row.delivered === null ? null : JSON.parse(row.delivered as string) }) as RunStep);
  }
}
