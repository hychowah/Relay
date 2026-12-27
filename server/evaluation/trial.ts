import type { Check, Expected } from "./checks.ts";
import type { CaseInputs } from "./inputs.ts";
import type { Found, ReplayAnswer, ReplayInputs, replays } from "./replay.ts";
import type { Rubric } from "./rubric.ts";
import type { Outcome as Tried } from "./score.ts";

/** What a side is given of a case, with the ids of what it holds text of: `messageIds` of what the checks rest on, `quotedIds` of the messages that values quote, `otherIds` of the rest. */
export interface Handed {
  inputs: ReplayInputs;
  messageIds: string[];
  quotedIds: string[];
  otherIds: string[];
}

/** An answer of a side. `projectId`: where it was asked. `compared`: the other projects that it was to look into, and those that the question was in at a lookup. */
export type Answer = ReplayAnswer & { projectId: string | null; compared: string[] };

/** What a side did with one case. It holds no text but that of `textsOf`. */
export interface Outcome {
  ms: number;
  /** The values that the side was given, by their ids. */
  there: string[];
  answers: Answer[];
  /**
   * What it was given of the user's records, so that what is forgotten or
   * deleted reaches it. Text of its own can say anything that it was given, so
   * then the messages that values quote are here too, and all else in `other`.
   */
  used: { values: string[]; messages: string[]; other: string[] };
}

/** One way to try a case again. What is the same for each way is in `comparisons.ts`. */
export interface Trial {
  /** What a side is given to be tried on these checks, or undefined when the case lacks something for it. A check that cannot be tried is left out. */
  hand(replay: ReturnType<typeof replays>, checks: Check[]): Handed | undefined;
  /** Reads what a side sent back. Throws for what is no result. */
  take(inputs: ReplayInputs, sent: Record<string, any>): Pick<Outcome, "answers">;
  /** What the scorer needs to know of one answer. The rest is the same for all checks of an outcome, so it is worked out once. */
  tried(outcome: Outcome, of: { inputs: CaseInputs; expected: Expected }): (answer: Answer) => Tried;
  /** What decides whether a check came out right, by its name in the rubric. */
  decides: keyof Rubric["decides"];
}

/** The text that an outcome holds itself. */
export const textsOf = ({ answers }: Pick<Outcome, "answers">): string[] => answers.flatMap(({ retrieved, given }) => [...retrieved, ...given])
  .flatMap((item: Found) => "content" in item ? `${item.key} ${item.appliesTo ?? ""} ${item.content}` : []);

