import type { Bot, MemoryCheck, Message, Run, ToolRecord } from "../../shared/types.ts";

/** A chat as memory reads it. The host may read each list only when it is asked for. */
export interface Chat {
  botId: string | null;
  /** The project the user chose for all of it. */
  projectId: string | null;
  readonly messages: Message[];
  readonly runs: Run[];
  readonly tools: ToolRecord[];
}

/** The project a question is in, who settled it, and what it was before the user corrected it. */
export type Placed = Pick<Run, "projectId" | "projectBy" | "projectFirst">;

/**
 * What memory needs from Relay. They share a database, but memory's queries
 * reach Relay's own records only through this, except one in `upgrade.ts`.
 *
 * One of memory's tables also has a foreign key to the host's `runs(id)`. A run
 * needs its row before `context` or `project_read`, and deleting a run deletes
 * what memory recorded of its steps.
 *
 * A forget is gone from the file's bytes only when the host opens the database
 * with `secure_delete` on.
 */
export interface MemoryHost {
  /** Undefined when it is deleted or in Trash. */
  chat(id: string): Chat | undefined;
  run(id: string): Run | undefined;
  bot(id: string): Pick<Bot, "name" | "objective"> | undefined;
  /** The project of the chat's last question or, in a new forward, that of the last message forwarded. */
  lastProject(chatId: string): string | null;
  setChatProject(chatId: string, projectId: string | null): void;
  /** Puts a question in a project: its run, and its message, by which other chats find it. `replyToo` takes the reply along. */
  setQuestionProject(runId: string, place: Placed, replyToo: boolean): void;
  /** Records on a run how a check after its reply ended. */
  addCheck(runId: string, check: MemoryCheck): void;
  /** Records a completed tool call on a run, as if the agent had made it. */
  addTool(runId: string, name: string, input: unknown, output: unknown): void;
  /** Rewrites the kept records of these tools in every chat, so that a forget reaches them. */
  rewriteTools(names: string[], rewrite: (record: ToolRecord) => ToolRecord): void;
  /** Runs `work` whole or not at all. Inside another transaction it is a part of that one, which can still fail as a whole. */
  transaction<T>(work: () => T): T;
  /** All of memory's times come from here. `after` ends early, with an error, when `signal` aborts. */
  clock: { now(): number; after(ms: number, signal: AbortSignal): Promise<void> };
}

/** The time now, as records hold it. */
export const timeNow = ({ clock }: Pick<MemoryHost, "clock">) => new Date(clock.now()).toISOString();
