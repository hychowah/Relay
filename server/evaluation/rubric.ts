import type { Part } from "./score.ts";

/** What counts as right. It is apart from the scorer, which only finds out what happened, so that each has versions of its own. */
export interface Rubric {
  /** The parts that must be right for a check to come out right, by what was tried: a search on a past state, what a message saves, or an answer. */
  decides: Record<"retrieval" | "saving" | "answering", Part[]>;
  /** Words by which a clause may say that its value does not hold. An answer with one of them there goes to a person. */
  doubts: string[];
}

export const rubric: Rubric = {
  decides: { retrieval: ["in context"], saving: ["write", "scope", "answer"], answering: ["answer"] },
  doubts: ["not", "no", "never", "cannot", "instead", "rather", "unlike", "except", "wrong", "was", "were", "previously", "if", "unless"],
};
