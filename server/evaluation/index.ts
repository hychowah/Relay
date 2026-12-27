import type { DatabaseSync } from "node:sqlite";
import type { WrongAnswer } from "../../shared/types.ts";
import type { Corrected } from "../memory/index.ts";
import type { Hono } from "hono";
import { type CaseRow, Cases } from "./cases.ts";
import type { Check, Expected } from "./checks.ts";
import { draft } from "./draft.ts";
import { Flags, type NewReport, type Report } from "./flags.ts";
import type { EvaluationHost } from "./host.ts";
import { type CaseInputs, exchange, inputsOf } from "./inputs.ts";
import { unsafePlace } from "./private-folder.ts";
import { reviewRoutes } from "./review.ts";
import type { CaseView } from "./view.ts";

// What was wrong with Relay's answers, and the private test cases made of it.
// It stands beside memory, which it judges, so that it outlives every way of
// remembering. The rest of Relay imports only this file.
export { exchange };
export type { CaseView, Check, EvaluationHost };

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
  /** Call it inside the transaction that deletes the chat. */
  chatDeleted(chatId: string): void;
  /** The user's review: `/api/cases`. A refusal is thrown. */
  routes(): Hono;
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
    const row = cases.get(report.caseId ?? "") ?? cases.about(report.messageId) ?? cases.create(chatId, report.messageId, now());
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

  function propose({ id, chatId, messageId }: CaseRow, inputs: CaseInputs, source?: string): Expected {
    const chat = host.chat(chatId, true)!, { question } = exchange(chat, messageId);
    const answer = chat.messages.find((message) => message.id === messageId && message.role === "assistant");
    return draft(host, { botId: chat.botId, inputs, question, answer, reports: flags.of(id).filter(({ withdrawnAt }) => withdrawnAt === null) }, source);
  }

  /** The reports that were taken back go with it, since only the case shows them. The others are still marks. */
  function remove(caseId: string) {
    host.transaction(() => {
      for (const { id, withdrawnAt } of flags.of(caseId)) if (withdrawnAt !== null) flags.remove(id);
      cases.remove(caseId);
    });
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
          remove(row.id);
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
      for (const row of waiting) {
        const { id } = row;
        try {
          host.transaction(() => {
            const inputs = inputsOf(host, row.chatId, row.messageId);
            cases.revise(id, "inputs", "relay", now(), inputs);
            cases.revise(id, "expected", "relay", now(), propose(row, inputs));
            cases.setStatus(id, "candidate");
          });
        } catch {
          if (!failed.has(id)) console.warn(`Relay could not prepare the test case ${id}. It tries again every ten minutes.`);
          failed.set(id, host.clock.now() + 10 * 60_000);
        }
      }
    },
    chatDeleted,
    routes: () => reviewRoutes(host, flags, cases, {
      off, now, remove, propose: (row, source) => propose(row, cases.latest(row.id, "inputs")!.data, source),
    }),
  };
}
