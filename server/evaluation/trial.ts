import { MemoryError, type MemoryState } from "../memory/index.ts";
import { type Check, type Expected, fields } from "./checks.ts";
import type { Found, Had, Missing, Past, ReplayAnswer } from "./replay.ts";
import type { Rubric } from "./rubric.ts";
import type { Outcome as Tried } from "./score.ts";

/** What every side is given, however it is tried. */
export interface Given {
  state: MemoryState;
  /** `projectId`: where the check asks it. */
  questions: Array<{ check: string; text: string; projectId: string | null }>;
}

/** What a side is given of a case, with the ids of what it holds text of: `messageIds` of what the checks rest on, `quotedIds` of the messages that values quote, `otherIds` of the rest. */
export interface Handed<I extends Given = Given> {
  inputs: I;
  messageIds: string[];
  quotedIds: string[];
  otherIds: string[];
  /** What else must still be so when the result comes. */
  places?: unknown;
  /** What only the sides with one model get beside the inputs, by its name. */
  forModel?: Record<string, object>;
}

/** An answer of a side. `projectId`: where it was asked. `compared`: the other projects that it was to look into, and those that the question was in at a lookup. */
export type Answer = ReplayAnswer & { projectId: string | null; compared: string[] };

/** What a side did with one case. It holds no text but that of `textsOf`. */
export interface Outcome<A extends Answer = Answer> {
  ms: number;
  /** The values that the side was given, by their ids. */
  there: string[];
  /** One for each check, and maybe one for none, with text for `textsOf`. */
  answers: A[];
  /**
   * What it was given of the user's records, so that what is forgotten or
   * deleted reaches it. Text of its own can say anything that it was given, so
   * then the messages that values quote are here too, and all else in `other`.
   */
  used: { values: string[]; messages: string[]; other: string[] };
}

/** What a comparison shows of one side of a case beside its checks, about the check of the question itself. */
export interface Timing {
  /** That check. */
  check: string;
  /** When the value that the check expects could be used, in milliseconds after the message that decided it. 0: before that. Null: not when it was needed nor later, or not known, which `unknown` then says. */
  usableMs: number | null;
  /** By when it was needed: the last reading for the question. */
  neededMs: number | null;
  replyMs: number;
  /** How much later than in the original a message was said at most, because the reply before it was not over. */
  lateMs: number;
  /** How many other values the side saved from the deciding message, which no check expects. */
  alsoSaved: number;
  /**
   * What nobody can tell, or what the numbers do not show. "usable": only a
   * person can tell whether a saved value is the one. "needed": this memory does
   * not tell when it was read. "reply": none came. "answer": no model answered,
   * so only what it would have been given is known. "chats": the model looked in
   * the chats, so its answer need not come from memory. "tools": it called one that a replay does not have.
   * "check": a recording does not tell what a check would have said. "refused":
   * nor what the model would have done about a call that this memory refused and
   * the original did not. "elsewhere":
   * in between, memory also changed by what is not said again, which no side got.
   */
  unknown: Array<"usable" | "needed" | "reply" | "answer" | "chats" | "tools" | "check" | "refused" | "elsewhere">;
}

/** A case that is tried: what can be read of it, and the checks that it is tried on. */
export type Tested = Past & { expected: Expected; checks: Check[] };

/** One way to try a case again. What is the same for each way is in `comparisons.ts`. */
export interface Trial<I extends Given = any, O extends Outcome = any> {
  /** What a side is given to be tried on these checks by sides with these models, or what the case lacks for it. A check that cannot be tried is left out. */
  hand(past: Past, checks: Check[], models: string[]): Handed<I> | { lacks: Missing[] };
  /** Reads what a side sent back. Throws for what is no result. */
  take(inputs: I, sent: Record<string, any>): Pick<O, "answers"> & Omit<O, "ms" | "there" | "used">;
  /** What the scorer needs to know of one answer. The rest is the same for all checks of an outcome, so it is worked out once. */
  tried(outcome: O, of: Tested): (answer: O["answers"][number], check: Check) => Tried;
  /** What to show beside the scores, where this way of trying shows any of it. */
  timing?(outcome: O, of: Tested): Timing | undefined;
  /** What to show of an answer beside what was found: what was saved from the message that decided the matter, and what was replied. */
  said?(outcome: O, answer: O["answers"][number], source: string | null): { saved: Found[]; reply: string | null };
  /** What decides whether a check came out right, by its name in the rubric. */
  decides: keyof Rubric["decides"];
}

/** The text that an outcome holds itself. All of it must stand in an answer as something retrieved or given, where a release from before 2026-12-29 looks for it too. */
export const textsOf = ({ answers }: Pick<Outcome, "answers">): string[] => answers.flatMap(({ retrieved, given }) => [...retrieved, ...given])
  .flatMap((item) => "content" in item ? `${item.key} ${item.appliesTo ?? ""} ${item.content}` : []);

export const invalid = (message: string) => new MemoryError("invalid", message);

/** Reads values that a side sent. One of the state that it was given is known by its id. */
export function valueReader({ memories }: MemoryState): (item: unknown) => Found {
  const there = new Set(memories.flatMap(({ versions }) => versions.map(({ versionId }) => versionId)));
  const text = (value: unknown, most: number) => {
    if (typeof value !== "string" || value.length > most) throw invalid("A value found has a name, a case and a content.");
    return value;
  };
  return (item) => {
    const { versionId, projectId, key, content, appliesTo } = fields(item);
    return there.has(versionId) ? { versionId } : { key: text(key, 1000), content: text(content, 100_000),
      ...projectId === undefined ? {} : { projectId: projectId === null ? null : text(projectId, 100) }, ...appliesTo === undefined ? {} : { appliesTo: text(appliesTo, 1000) } };
  };
}

/** Reads what a side sent of what the model had, beside an answer with so many values. */
export function hadOf(sent: unknown, values: number): Had {
  const { readings, characters, ms } = fields(sent), size = (value: unknown): number => {
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0) throw invalid("A size or a time is a number from 0.");
    return value;
  };
  return { characters: size(characters), ms: size(ms), readings: listOf(readings, (item) => {
    const { by, given } = fields(item);
    if (by !== "context" && by !== "memory_search" && by !== "project_read") throw invalid("A reading is of the context or a lookup.");
    return { by, given: listOf(given, (place) => {
      if (!Number.isInteger(place) || (place as number) < 0 || (place as number) >= values) throw invalid("A reading names what was given by its place.");
      return place as number;
    }) };
  }) };
}

/** Reads a list that a side sent. */
export function listOf<T>(list: unknown, read: (item: unknown) => T): T[] {
  if (!Array.isArray(list) || list.length > 10_000) throw invalid("Send what was found as a list.");
  return list.map(read);
}
