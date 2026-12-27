import type { DatabaseSync } from "node:sqlite";
import type { WrongAnswer } from "../../shared/types.ts";
import { Flags } from "./flags.ts";
import type { EvaluationHost } from "./host.ts";

// What was wrong with Relay's answers. It stands beside memory, which it
// judges, so that it outlives every way of remembering. The rest of Relay
// imports only this file.
export type { EvaluationHost };

export interface Evaluation {
  /** Marks one of the chat's answers as wrong, in place of an earlier mark, though the agent's never replaces the user's. Gives the mark that stands, or undefined when the chat has no such answer. */
  flag(chatId: string, messageId: string, by: WrongAnswer["by"], note: string): WrongAnswer | undefined;
  /** Takes back every mark on an answer. */
  unflag(chatId: string, messageId: string): void;
  marksIn(chatId: string): WrongAnswer[];
  /** Call it inside the transaction that deletes the chat. */
  chatDeleted(chatId: string): void;
}

/** Opens evaluation in the host's database, whose connection it shares, and makes or upgrades its tables. The host's own must be there. */
export function openEvaluation(db: DatabaseSync, host: EvaluationHost): Evaluation {
  return new Flags(db, host);
}
