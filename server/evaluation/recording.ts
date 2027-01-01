import type { ToolRecord } from "../../shared/types.ts";
import type { Chat } from "../memory/index.ts";
import type { EvaluationHost } from "./host.ts";
import { exchange } from "./inputs.ts";
import type { Usable } from "./usable.ts";

/**
 * One call, to be made again. The input is here only where a forget looks for
 * what it says, which is in calls for memory, projects and earlier chats.
 * `gave`: the id of the memory that it saved, if it did. Null: Relay refused it,
 * or did nothing.
 */
export interface RecordedCall {
  tool: string;
  input: unknown;
  gave: { id: string | null } | null;
}

/**
 * What the model really did about one message, to be done again. It holds what
 * the old memory was told to save, so it is for whoever plays it back: a side
 * only meets each call at its time. All times are in milliseconds.
 */
export interface Recorded {
  messageId: string;
  /** The steps of the answer that called tools. `ms`: from the step's start to its calls. `rest`: from these to the next step. */
  steps: Array<{ ms: number; calls: RecordedCall[]; rest: number }>;
  /** The step after them, which ended the answer. `text`: null when the run did not complete. */
  end: { ms: number; text: string | null };
  /** The check after the reply. `saved`: what it proposed and memory took, or null when it gave nothing to read. `whole`: that is all that the model proposed. Null: there was none, so nobody knows what it would have said. */
  check: { ms: number; saved: RecordedCall[] | null; whole: boolean } | null;
}

/** A suggested page that met another one waiting was not suggested. */
function callOf({ name, input, output }: ToolRecord): RecordedCall {
  const { error, waitingId, id, proposalId } = (output ?? { error: true }) as { error?: unknown; waitingId?: string; id?: string; proposalId?: string };
  return { tool: name, input: /^(memory|project|history)_/.test(name) ? input : {}, gave: error !== undefined || waitingId !== undefined ? null : { id: name === "memory_save" && !proposalId ? id ?? null : null } };
}

/** What was recorded of the answer to a message, or undefined when that is not all there, or says something forgotten. */
export function recorded(host: EvaluationHost, usable: Usable, chat: Chat, messageId: string): Recorded | undefined {
  const { run, answers } = exchange(chat, messageId), steps = run ? host.steps.of(run.id) : [];
  if (!run?.finishedAt || !steps.length) return undefined;
  const time = Date.parse, tools = chat.tools.filter(({ runId }) => runId === run.id), first = run.memoryChecks?.[0];
  /** Relay saved these itself: the first check, and not another after a correction. */
  const checked = tools.filter(({ step, name, createdAt }) => step === undefined && name === "memory_save" && first && createdAt >= first.startedAt && createdAt <= first.endedAt);
  const own = tools.filter((tool) => tool.step !== undefined), calls = [...own, ...checked].map(({ id }) => usable.call(id, tools)), texts = answers.map(({ id }) => usable.message(id, chat));
  // One from an older release does not tell its step.
  if (tools.some((tool) => tool.step === undefined && tool.createdAt < run.finishedAt!) || calls.some((call) => "unavailable" in call) || texts.some((text) => "unavailable" in text)) return undefined;
  const called = steps.map(({ step }) => own.filter((tool) => tool.step === step)), last = called.at(-1)!.length ? steps.length : steps.length - 1, ends = time(run.finishedAt);
  return {
    messageId,
    steps: steps.slice(0, last).map(({ at }, index) => {
      const next = index + 1 < steps.length ? time(steps[index + 1].at) : ends, from = called[index].length ? time(called[index][0].createdAt) : next;
      return { ms: from - time(at), calls: called[index].map(callOf), rest: next - from };
    }),
    end: { ms: last < steps.length ? ends - time(steps[last].at) : 0, text: run.status === "completed" ? texts.map((text) => "text" in text ? text.text : "").join("\n") : null },
    check: !first || first.outcome === "skipped" ? null : { ms: time(first.endedAt) - time(first.startedAt), whole: !first.refused?.length && first.outcome !== "timed out",
      saved: ["saved", "proposed", "nothing", "refused"].includes(first.outcome) ? checked.map(callOf) : null },
  };
}
