import type { DatabaseSync } from "node:sqlite";
import type { WrongAnswer } from "../../shared/types.ts";
import type { Corrected, StoredValue } from "../memory/index.ts";
import type { Hono } from "hono";
import { type CaseRow, Cases } from "./cases.ts";
import { type Check, type Expected, messagesOf } from "./checks.ts";
import { Comparisons, type ComparisonView, type FoundForCheck } from "./comparisons.ts";
import { draft } from "./draft.ts";
import { Flags, type NewReport, type Report } from "./flags.ts";
import { forget } from "./forgotten.ts";
import type { EvaluationHost, LiveProvider, PaidModels } from "./host.ts";
import { type CaseInputs, exchange, inputsOf } from "./inputs.ts";
import { unsafePlace } from "./private-folder.ts";
import { type ListedCase, reviewRoutes } from "./review.ts";
import type { Kind } from "./sides.ts";
import { Usable } from "./usable.ts";
import { type CaseView, valuesIn } from "./view.ts";

// What was wrong with Relay's answers, and the private test cases made of it.
// It stands beside memory, which it judges, so that it outlives every way of
// remembering. The rest of Relay imports only this file.
export { exchange };
export { type Kept, measured, parts, result, score, type Scores } from "./score.ts";
export { rubric } from "./rubric.ts";
export { inCheckout } from "./private-folder.ts";
export type { Asking, EndedBy, Exact, Given, Rough, StudyModels } from "./study-permission.ts";
export { withoutSources } from "./study-prompt.ts";
export { type ArmResult, callFailed, type ChatResult, chatResults, consulted, independent, type Loss, studyResult } from "./study-result.ts";
export { type Arm, arms, type AppState, type Called, type Captured, charactersOf, type ChatCheck, type ChatPlace, type ChatRun, type Decision, type Delivered, type Draft, type Ending, type Evidence, type EvidenceSource, type ExpectedFact, type Frozen, type Offered, openStudy, type Outcome, type Place, type PlaceState, placeStates, type Plan, type Study, type StudyQuestion, type StudyRun, type Taken } from "./study.ts";
export { type Counted, counted, type Graded, type Shown, shown, type SpotCheck, supportOf, type Support, type Verdict, verdictOf, verdicts } from "./study-grading.ts";
export type { CaseView, Check, ComparisonView, EvaluationHost, FoundForCheck, Kind, ListedCase, LiveProvider, PaidModels };
export type { Recorded, RecordedCall } from "./recording.ts";
export type { Found, Had, ManagerAnswer, ManagerInputs, ManagerResult, ReplayAnswer, ReplayInputs, ReplayQuestion } from "./replay.ts";

export interface Evaluation {
  /**
   * Catches up with what happened without it: marks that an older release made
   * and chats that it deleted, and marks from while there were no cases. Call it
   * once, when the host can use this interface, which memory asks through it.
   */
  start(): void;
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
  /** Takes these values out of notes, checks and cases, also where there are no cases. Called inside the change that forgets them. */
  forgotten(values: StoredValue[]): void;
  /** Whether a case uses one of these values. One dismissed or withdrawn uses nothing any more. */
  inUse(versionIds: string[]): boolean;
  /** The chats that cases need: their own, and those of the messages that their checks rest on. */
  chatsInUse(): Set<string>;
  /** The cases as a kind of stored data, for the user to clear. */
  stored(): { id: string; name: string; description: string; defaultDays: null; items(): Array<{ id: string; at: number; bytes: number }>; forget(ids: string[]): void };
  /** Call it inside the transaction that deletes the chat, before memory's own. */
  chatDeleted(chatId: string): void;
  /** Hears of a reply of an earlier run that is stored only now. */
  recovered(chatId: string, message: { id: string; createdAt: string }): void;
  /** The user's review, and comparisons of versions of memory: `/api/cases`, `/api/comparisons` and `/api/attempts`. A refusal is thrown. */
  routes(models?: PaidModels): Hono;
}

/**
 * Opens evaluation in the host's database, whose connection it shares, and
 * makes or upgrades its tables. The host's own must be there. Without `cases`
 * it keeps only the marks, as a Relay must that is itself part of a test.
 */
export function openEvaluation(db: DatabaseSync, host: EvaluationHost, { cases: wanted }: { cases: boolean }): Evaluation {
  const flags = new Flags(db, host), cases = new Cases(db, () => host.memory.eraseUnneeded()), usable = new Usable(db, host), comparisons = new Comparisons(db, host, flags, cases, usable);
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

  /** Without the agent's note where something was forgotten in its chat: it still has that before it. */
  const reportOf = (chatId: string, { messageId, by, note, at }: WrongAnswer): NewReport =>
    ({ messageId, by, kind: "wrong", note: by === "agent" && usable.forgottenIn(chatId) ? null : note, at, foundIn: foundIn(chatId, messageId, at) });

  /** The cases that use something. One whose chat an older release deleted uses nothing, until `start` takes it out. */
  const using = () => cases.all().filter(({ status, messageId }) => status !== "dismissed" && status !== "withdrawn" && host.chatOf(messageId) !== undefined);

  function inUse(versionIds: string[]): boolean {
    return using().some((row) => {
      // One that waits will need what the model was given.
      const inputs = cases.latest(row.id, "inputs")?.data ?? inputsOf(host, usable, row.chatId, row.messageId);
      const ids = new Set(valuesIn(inputs, cases.latest(row.id, "expected")?.data, flags.of(row.id)));
      return versionIds.some((id) => ids.has(id));
    });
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

  /** The user's own delete, which leaves nothing of what they wrote in the file. */
  function erase(caseIds: string[]) {
    host.transaction(() => {
      caseIds.forEach(remove);
      host.erased();
    });
  }

  function chatDeleted(chatId: string) {
    comparisons.chatDeleted(chatId);
    cases.chatDeleted(chatId);
    flags.chatDeleted(chatId);
    usable.chatDeleted(chatId);
  }

  const start = () => host.transaction(() => {
    const carried = flags.carryMarks(reportOf);
    if (carried) {
      // An older release knows nothing of these tables: it leaves here what it deletes elsewhere.
      const gone = [...new Set([...flags.chats(), ...cases.all().map((row) => row.chatId), ...usable.chats()])].filter((chatId) => !host.chat(chatId, true));
      gone.forEach(chatDeleted);
      if (gone.length) host.erased();
      for (const { chatId, report } of carried) takeUp(chatId, report);
    }
    // Marks from before there were cases, or from while they were off.
    for (const { chatId, report } of flags.withoutCase()) takeUp(chatId, report);
    comparisons.start();
    host.memory.eraseUnneeded();
  });

  return {
    start,
    flag(chatId, messageId, by, note) {
      if (!host.chat(chatId)?.messages.some((message) => message.id === messageId && message.role === "assistant")) return undefined;
      report(chatId, reportOf(chatId, { messageId, by, note, at: now() }));
      return flags.marksIn(chatId).find((mark) => mark.messageId === messageId);
    },
    unflag(chatId, messageId) {
      // A case in Trash stays as it is.
      if (host.chatOf(messageId) !== chatId || !host.chat(chatId)) return;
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
            const inputs = inputsOf(host, usable, row.chatId, row.messageId);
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
    forgotten: (values) => forget(host, usable, flags, cases, comparisons, values),
    inUse,
    chatsInUse: () => new Set(using().flatMap(({ id, chatId }) => {
      const expected = cases.latest(id, "expected")?.data;
      return [chatId, ...[expected?.source ?? null, ...(expected?.checks ?? []).flatMap(messagesOf)].flatMap((source) => source && host.chatOf(source) || [])];
    })),
    stored: () => ({
      id: "test-cases", name: "Test cases", defaultDays: null,
      description: "Private tests that Relay makes of answers marked wrong. Deleting them leaves the marks. A value you have undone that only a test still held is deleted with it.",
      items() {
        const sizes = cases.sizes();
        return cases.all().map(({ id, createdAt }) => ({ id, at: Date.parse(createdAt), bytes: sizes.get(id) ?? 0 }));
      },
      forget: erase,
    }),
    chatDeleted,
    recovered: (chatId, message) => usable.recovered(chatId, message),
    routes(models) {
      const app = reviewRoutes(host, flags, cases, usable, { off, now, erase, propose: (row, source) => propose(row, cases.latest(row.id, "inputs")!.data, source) });
      return app.route("/", comparisons.routes(off, models));
    },
  };
}
