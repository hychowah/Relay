import type { Bot, Message, Run } from "../../shared/types.ts";
import type { Chat, MemoryRead } from "../memory/index.ts";
import type { Forgotten } from "./forgotten.ts";
import type { EvaluationHost } from "./host.ts";

/** One time that memory gave the run something, by ids. */
export type InputRead = Pick<MemoryRead, "step" | "path" | "toolId" | "position" | "at" | "projectId" | "returned" | "leftOut" | "characters"> &
  { included: string[]; pageVersion: number | null };

/**
 * What the step in question had when it wrote the answer. It holds ids and
 * numbers, which stay what they are, so nothing learned later gets in. Only
 * the bot's text is a copy, since Relay keeps no old version of it.
 */
export interface CaseInputs {
  questionId: string | null;
  runId: string | null;
  releaseId: string | null;
  effort: string | null;
  /** The model step that wrote the answer. Null: not recorded. */
  step: number | null;
  /** The state of memory in which that step began, and when. Null: not recorded. */
  cutoff: { position: number; at: string } | null;
  /** The project whose values it was given beside the bot's and the shared ones, with a null id for none. Null: not recorded. */
  project: { id: string | null } | null;
  /** Null for no bot. `changed`: its text of the time is not known any more, or says something forgotten. */
  bot: Pick<Bot, "id" | "name" | "objective" | "scope" | "appIds"> | { id: string; changed: true } | null;
  /** Up to that step, in order, or all of the run's when the step is not recorded. */
  reads: InputRead[];
}

/** The question that a message of a chat answers, or is, with its run and all that was answered. */
export function exchange({ messages, runs }: Pick<Chat, "messages" | "runs">, messageId: string): { question?: Message; run?: Run; answers: Message[] } {
  const asked = messages.slice(0, messages.findIndex((message) => message.id === messageId) + 1).findLastIndex((message) => message.role === "user");
  const question: Message | undefined = messages[asked], after = messages.slice(asked + 1), next = after.findIndex((message) => message.role === "user");
  return {
    question, answers: next < 0 ? after : after.slice(0, next),
    run: runs.find((item) => item.messageId ? item.messageId === question?.id : item.startedAt === question?.createdAt),
  };
}

/** The inputs of the case about a message, from what was recorded at the time. */
export function inputsOf(host: EvaluationHost, forgotten: Forgotten, chatId: string, messageId: string): CaseInputs {
  const chat = host.chat(chatId, true)!, { question, run } = exchange(chat, messageId);
  const wrote = run && host.steps.of(run.id).find((step) => step.messageId === messageId);
  const all = (run ? host.memory.record(run.id).reads : []).filter(({ path }) => path !== "check");
  // What a step looks up by a tool comes after the text it wrote.
  const reads = wrote ? all.filter(({ step, path }) => step !== null && (step < wrote.step || step === wrote.step && path === "context")) : all;
  // Without the step, only a project that every step had.
  const given = reads.filter(({ step, path }) => path === "context" && (!wrote || step === wrote.step)), [{ projectId }] = given.length ? given : [{ projectId: null }];
  const bot = chat.botId ? host.bot(chat.botId) : undefined;
  return {
    questionId: question?.id ?? null, runId: run?.id ?? null, releaseId: run?.releaseId ?? null, effort: run?.effort ?? null,
    step: wrote?.step ?? null, cutoff: wrote ? { position: wrote.seq, at: wrote.at } : null,
    project: given.length && given.every((read) => read.projectId === projectId) ? { id: projectId } : null,
    bot: !chat.botId ? null : bot && run && bot.updatedAt <= run.startedAt && bot.updatedAt > (forgotten.at(bot.id) ?? "")
      ? { id: bot.id, name: bot.name, objective: bot.objective, scope: bot.scope, appIds: bot.appIds } : { id: chat.botId, changed: true },
    reads: reads.map(({ step, path, toolId, position, at, projectId, returned, leftOut, characters, memories, page }) => ({
      step, path, toolId, position, at, projectId, returned, leftOut, characters,
      included: memories.map(({ versionId }) => versionId), pageVersion: page?.version ?? null,
    })),
  };
}
