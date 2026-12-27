import type { DatabaseSync } from "node:sqlite";
import type { WrongAnswer } from "../../shared/types.ts";
import type { Corrected } from "../memory/index.ts";
import { type CaseRow, Cases, type Revision } from "./cases.ts";
import { Flags, type NewReport, type Report } from "./flags.ts";
import type { EvaluationHost } from "./host.ts";
import { type CaseInputs, exchange, inputsOf } from "./inputs.ts";
import { unsafePlace } from "./private-folder.ts";

// What was wrong with Relay's answers, and the private test cases made of it.
// It stands beside memory, which it judges, so that it outlives every way of
// remembering. The rest of Relay imports only this file.
export { exchange };
export type { EvaluationHost };

/** A case with its reports and, once it is prepared, its inputs. */
export interface CaseRecord extends CaseRow {
  reports: Report[];
  inputs?: Revision<CaseInputs>;
}

export interface Evaluation {
  /**
   * Marks one of the chat's answers as wrong, in place of an earlier mark,
   * though the agent's never replaces the user's, and makes a case of it.
   * Gives the mark that stands, or undefined when the chat has no such answer.
   */
  flag(chatId: string, messageId: string, by: WrongAnswer["by"], note: string): WrongAnswer | undefined;
  /** Takes back every mark on an answer. A case that nothing else supports is withdrawn, unless a person has decided on it, or goes when it is not prepared yet. */
  unflag(chatId: string, messageId: string): void;
  marksIn(chatId: string): WrongAnswer[];
  /** The user's correction of a question's project is a report too. Called inside the change that made it. */
  corrected(event: Corrected): void;
  /** Prepares the cases that wait. Call it while no reply is under way, since what a run or its check does last belongs to the case. */
  prepare(): void;
  cases(): CaseRecord[];
  /** Call it inside the transaction that deletes the chat. */
  chatDeleted(chatId: string): void;
}

/**
 * Opens evaluation in the host's database, whose connection it shares, and
 * makes or upgrades its tables. The host's own must be there. Without `cases`
 * it keeps only the marks, as a Relay must that is itself part of a test.
 */
export function openEvaluation(db: DatabaseSync, host: EvaluationHost, { cases: wanted }: { cases: boolean }): Evaluation {
  const flags = new Flags(db, host), cases = new Cases(db);
  const now = () => new Date(host.clock.now()).toISOString();
  const off = () => wanted ? unsafePlace(db) : "This Relay makes no test cases.";
  /** Those that failed since this start, with the time to try them again. */
  const failed = new Map<string, number>();

  /** Puts a report in the case of its answer, making one if there is none. It opens a withdrawn case again, and the user's report also one they had dismissed. */
  function takeUp(chatId: string, report: Report) {
    if (off()) return;
    const known = cases.about(report.messageId), row = known ?? cases.create(chatId, report.messageId, 1, now());
    flags.putIn(row.id, report.id);
    if (row.status === "withdrawn" || row.status === "dismissed" && report.by === "user") cases.setStatus(row.id, "candidate");
  }

  function report(chatId: string, given: NewReport) {
    host.transaction(() => takeUp(chatId, flags.add(chatId, given)));
  }

  /** The user's last message after this one that was there at `at`, or null for none. */
  function foundIn(chatId: string, messageId: string, at: string): string | null {
    const { messages } = host.chat(chatId, true)!, later = messages.slice(messages.findIndex((message) => message.id === messageId) + 1);
    return later.findLast((message) => message.role === "user" && message.createdAt <= at)?.id ?? null;
  }

  function chatDeleted(chatId: string) {
    cases.chatDeleted(chatId);
    flags.chatDeleted(chatId);
  }

  host.transaction(() => {
    for (const chatId of flags.carryMarks(foundIn)) if (!host.chat(chatId, true)) chatDeleted(chatId);
    // Marks from before there were cases, or from while they were off.
    for (const { chatId, report } of flags.withoutCase()) takeUp(chatId, report);
  });

  return {
    flag(chatId, messageId, by, note) {
      if (!host.chat(chatId)?.messages.some((message) => message.id === messageId && message.role === "assistant")) return undefined;
      const at = now();
      report(chatId, { messageId, by, kind: "wrong", note, at, foundIn: foundIn(chatId, messageId, at) });
      return flags.marksIn(chatId).find((mark) => mark.messageId === messageId);
    },
    unflag(chatId, messageId) {
      if (host.chatOf(messageId) !== chatId) return;
      host.transaction(() => {
        for (const { id, kind, caseId } of flags.standing(messageId)) if (kind === "wrong") {
          const row = caseId === null ? undefined : cases.get(caseId);
          // Without its case nothing would show it any more.
          if (row) flags.withdraw(id, now());
          else flags.remove(id);
          if (!row || flags.of(row.id).some((report) => report.withdrawnAt === null)) continue;
          if (row.status === "candidate") cases.setStatus(row.id, "withdrawn");
          if (row.status !== "preparing") continue;
          for (const report of flags.of(row.id)) flags.remove(report.id);
          cases.remove(row.id);
        }
      });
    },
    marksIn: (chatId) => flags.marksIn(chatId),
    corrected({ runId, by, before, after, position }) {
      const { conversationId, messageId } = host.run(runId)!, { answers } = exchange(host.chat(conversationId)!, messageId!), target = answers.at(-1)?.id ?? messageId!, at = now();
      report(conversationId, { messageId: target, by, kind: "project", note: "", at, foundIn: foundIn(conversationId, target, at), position, moved: { before, after } });
    },
    prepare() {
      const waiting = cases.waiting().filter(({ id }) => (failed.get(id) ?? 0) <= host.clock.now());
      if (!waiting.length || off()) return;
      for (const { id, chatId, messageId } of waiting) {
        try {
          host.transaction(() => {
            cases.revise(id, "inputs", "relay", now(), inputsOf(host, chatId, messageId));
            cases.setStatus(id, "candidate");
          });
        } catch {
          if (!failed.has(id)) console.warn(`Relay could not prepare the test case ${id}. It tries again every ten minutes.`);
          failed.set(id, host.clock.now() + 10 * 60_000);
        }
      }
    },
    cases: () => cases.all().map((row) => ({ ...row, reports: flags.of(row.id), inputs: cases.latest(row.id, "inputs") })),
    chatDeleted,
  };
}
